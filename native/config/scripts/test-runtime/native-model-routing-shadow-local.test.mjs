import assert from 'node:assert/strict'
import test from 'node:test'
import { ModelRoutingRegistry, decideModelRoutingShadow } from '../../../src/main/runtime/orchestration/model-routing/verified-model-routing.ts'

const now = 1_700_000_000_000
const scope = { runtimeId: 'runtime', runId: 'run', generation: 4, callerFingerprint: 'caller', requestId: 'request', payloadHash: 'a'.repeat(64) }
const requirements = { purpose:'implement', requiredCapabilities:['coding'], requiredPermissions:['read','write'], contextTokens:8000,maxLatencyMs:10000,maxCostMicros:1000,currency:'USD',independentReview:true }
const request = { scope, requirements, operation:'fresh', explicitLauncher:null, explicitModel:null, explicitEffort:'high' }
const fact = value => ({ state:'verified',value,observedAt:now-100,expiresAt:now+1000 })
const unknown = { state:'unknown' }, denied={state:'denied'}
const expired = value => ({ ...fact(value), expiresAt: now })
const future = value => ({ ...fact(value), observedAt: now+1 })
function record(model='model-a', overrides={}) {
  return { identity:{launcher:'local-agent',provider:'proven-provider',model,accountFingerprint:'b'.repeat(64),endpointFingerprint:'c'.repeat(64)},scope,authorityId:'test-only-authority',authorityEpoch:1,evidenceId:`evidence-${model}`,sequence:1,membership:fact(true),available:fact(true),capability:{coding:fact(true)},grant:fact(['read','write']), contextTokens:fact(10000),efforts:fact(['high']),lock:fact('free'),family:fact('registered-family-A'),producerFamily:fact('registered-family-B'),quote:fact({currency:'USD',costMicros:500,reservedMicros:700,remainingMicros:1000}),latencyP95Ms:fact(5000),reasoningQualityBasisPoints:fact(8000),loadBasisPoints:fact(1000), ...overrides }
}
function registry(records, authority={id:'test-only-authority',epoch:1,verify:()=>true}) {
  const r=new ModelRoutingRegistry(()=>authority)
  for (const row of records) assert.equal(r.register(row),true)
  return r
}
const decide=(r, req=request)=>decideModelRoutingShadow(req,r,now)

test('historical role/label cannot manufacture capability, family or effort proof', () => {
  const r=registry([record('gpt-role-only',{capability:{},family:unknown,efforts:unknown})])
  const d=decide(r);assert.equal(d.state,'hold');assert.equal(d.eligible,0);assert.equal(d.rejected.capability,1)
  assert.equal(decide(new ModelRoutingRegistry(()=>null)).reason,'authority-unavailable')
  assert.equal(new ModelRoutingRegistry(()=>null).register(record()),false)
})

test('finite membership x availability x coding tri-state/freshness product: only all verified true can recommend', () => {
  const states=[fact(true),fact(false),unknown,denied,expired(true),future(true)]
  let cells=0
  for (let i=0;i<states.length;i++) for(let j=0;j<states.length;j++) for(let k=0;k<states.length;k++) {
    const d=decide(registry([record('x',{membership:states[i],available:states[j],capability:{coding:states[k]}})]))
    assert.equal(d.state, i===0&&j===0&&k===0?'recommend':'hold');cells++
  }
  assert.equal(cells,216)
})

test('hard filters never admit a mismatched identity, context, permission, effort, lock, family, quote, latency or load', () => {
  const cases=[
    ['permission',{grant:fact(['read'])}],['permission',{grant:fact(['read','write','network'])}],['permission',{grant:unknown}],
    ['context',{contextTokens:fact(7999)}],['context',{contextTokens:expired(10000)}],['effort',{efforts:fact(['low'])}],['effort',{efforts:unknown}],
    ['lock',{lock:fact('held')}],['lock',{lock:unknown}],['independence',{family:unknown}],['independence',{producerFamily:unknown}],['independence',{family:fact('registered-family-B')}],
    ['budget',{quote:unknown}],['budget',{quote:expired({currency:'USD',costMicros:1,reservedMicros:1,remainingMicros:1})}],['budget',{quote:fact({currency:'EUR',costMicros:500,reservedMicros:700,remainingMicros:1000})}],['budget',{quote:fact({currency:'USD',costMicros:1001,reservedMicros:1200,remainingMicros:2000})}],['budget',{quote:fact({currency:'USD',costMicros:500,reservedMicros:499,remainingMicros:1000})}],['budget',{quote:fact({currency:'USD',costMicros:500,reservedMicros:700,remainingMicros:699})}],
    ['latency',{latencyP95Ms:fact(10001)}],['latency',{latencyP95Ms:unknown}],['quality',{reasoningQualityBasisPoints:fact(10001)}],['quality',{reasoningQualityBasisPoints:unknown}],['load',{loadBasisPoints:fact(-1)}],['load',{loadBasisPoints:unknown}]
  ]
  for(const [expected,patch] of cases) {
    const d=decide(registry([record('x',patch)]));assert.equal(d.state,'hold');assert.equal(d.rejected[expected],1,expected)
  }
  assert.equal(decide(registry([record()]),{...request,explicitModel:'other'}).rejected['wrong-explicit-model'],1)
  assert.equal(decide(registry([record()]),{...request,explicitLauncher:'other'}).rejected['wrong-explicit-launcher'],1)
  for(const field of ['runtimeId','runId','generation','callerFingerprint','requestId','payloadHash']) {
    const changed={...scope,[field]:field==='generation'?5:field==='payloadHash'?'d'.repeat(64):'wrong'}
    const d=decide(registry([record()]),{...request,scope:changed});assert.equal(d.state,'hold');assert.equal(d.eligible,0)
  }
  for(const field of ['accountFingerprint','endpointFingerprint']) {
    const invalid={...record(),identity:{...record().identity,[field]:'unknown'}}
    assert.equal(new ModelRoutingRegistry(()=>({id:'test-only-authority',epoch:1,verify:()=>true})).register(invalid),false)
  }
})

test('unknown, entered, settled, and claimed nonentry never switch an original operation: a new authorized fresh scope is required', () => {
  for(const operation of ['unknown','entered','settled','authoritative-not-started']) {
    const d=decide(registry([record()]),{...request,operation});assert.equal(d.reason,'previous-operation-not-replaceable');assert.equal(d.recommendation,undefined)
  }
  assert.equal(decide(registry([record()]),{...request,scope:null}).reason,'invalid-scope')
  assert.equal(decide(registry([record()]),{...request,requirements:null}).reason,'requirements-unknown')
})

test('zero budget requires a verified exact zero quote; a claimed or missing zero does not route', () => {
  const req={...request,requirements:{...requirements,maxCostMicros:0}}
  const q=record('zero',{quote:fact({currency:'USD',costMicros:0,reservedMicros:0,remainingMicros:0})})
  assert.equal(decide(registry([q]),req).state,'recommend')
  assert.equal(decide(registry([record('fake-zero',{quote:unknown})]),req).state,'hold')
})

test('deterministic score and tie-breaking: 64 seeded reorderings; better measured facts win', () => {
  const entries=[record('a'),record('b'),record('cheap',{quote:fact({currency:'USD',costMicros:1,reservedMicros:1,remainingMicros:1})}),record('lower-quality',{reasoningQualityBasisPoints:fact(1)})]
  let seed=14315721
  const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed}
  const baseline=decide(registry(entries)); assert.equal(baseline.recommendation.identity.model,'cheap')
  for(let step=0;step<64;step++) {
    const reordered=[...entries];for(let i=reordered.length-1;i>0;i--){const j=next()%(i+1);[reordered[i],reordered[j]]=[reordered[j],reordered[i]]}
    const result=decide(registry(reordered));assert.equal(result.recommendation.identity.model,'cheap');assert.equal(result.recommendation.score,baseline.recommendation.score)
  }
  assert.equal(decide(registry([record('b'),record('a')])).recommendation.identity.model,'a')
})

test('authority replacement, epoch mutation during verifying, forged proof and record alias cannot resurrect', () => {
  let current={id:'test-only-authority',epoch:1,verify:()=>true}
  const r=new ModelRoutingRegistry(()=>current)
  const original=record();assert.equal(r.register(original),true)
  original.identity.model='mutated-after-register';assert.equal(decide(r).recommendation.identity.model,'model-a')
  const edit={...record(),capability:{coding:unknown}};assert.equal(r.register(edit),false)
  current={id:'test-only-authority',epoch:2,verify:()=>true};assert.equal(decide(r).eligible,0)
  current={id:'test-only-authority',epoch:1,verify:()=>{current.epoch++;return true}}
  assert.equal(r.register(record()),false)
  current={id:'test-only-authority',epoch:1,verify:()=>false};assert.equal(r.register(record()),false);assert.equal(decide(r).eligible,0)
})

test('observed withdrawal or epoch/source swap is sticky; newer denial cannot be replayed out of order', () => {
  let current={id:'test-only-authority',epoch:1,verify:()=>true}
  const originalAuthority=current
  const old=record()
  const r=new ModelRoutingRegistry(()=>current)
  assert.equal(r.register(old),true)
  const newer={...record(),sequence:2,evidenceId:'new-denial',available:denied}
  assert.equal(r.register(newer),true);assert.equal(decide(r).state,'hold')
  assert.equal(r.register(old),false);assert.equal(decide(r).state,'hold')
  assert.equal(r.register({...old,sequence:3}),false);assert.equal(decide(r).state,'hold')
  current=null;assert.equal(decide(r).reason,'authority-unavailable')
  current=originalAuthority;assert.equal(r.register({...record(),sequence:3,evidenceId:'old-source'}),false)
  assert.equal(decide(r).reason,'authority-unavailable')
  current={id:'test-only-authority',epoch:2,verify:()=>true}
  assert.equal(r.register({...record(),authorityEpoch:2,sequence:1,evidenceId:'new-epoch'}),true)
  assert.equal(decide(r).state,'recommend')
  assert.equal(r.register({...record('different'),authorityEpoch:2,evidenceId:'new-epoch'}),false)
})

test('individual verifier withdrawal and failed authority read cannot resurrect old evidence', () => {
  let permitted=true, failed=false
  const authority={id:'test-only-authority',epoch:1,verify:()=>permitted}
  const r=new ModelRoutingRegistry(()=>{if(failed)throw Error('authority unavailable');return authority})
  const initial=record()
  assert.equal(r.register(initial),true);assert.equal(decide(r).state,'recommend')
  permitted=false;assert.equal(decide(r).state,'hold')
  permitted=true;assert.equal(decide(r).state,'hold');assert.equal(r.register(initial),false)
  assert.equal(r.register({...initial,evidenceId:'replacement-same-epoch',sequence:2}),true)
  failed=true;assert.equal(decide(r).state,'hold')
  failed=false;assert.equal(decide(r).state,'hold')
})

test('register observes rejection of the exact old signed evidence and cannot resurrect it later', () => {
  let allowed=true
  const current={id:'test-only-authority',epoch:1,verify:()=>allowed}
  const r=new ModelRoutingRegistry(()=>current), old=record()
  assert.equal(r.register(old),true)
  assert.equal(decide(r).state,'recommend')
  allowed=false;assert.equal(r.register(old),false)
  allowed=true;assert.equal(decide(r).state,'hold')
  assert.equal(r.register(old),false)
  assert.equal(r.register({...old,sequence:2,evidenceId:'new-issued-after-withdrawal'}),true)
  assert.equal(decide(r).state,'recommend')
})

test('a tampered replay of an evidence ID does not falsely retire a genuinely independently reverified original', () => {
  let allowOriginal=true
  const current={id:'test-only-authority',epoch:1,verify:e=>allowOriginal&&e.membership.state==='verified'}
  const r=new ModelRoutingRegistry(()=>current), old=record()
  assert.equal(r.register(old),true)
  const tampered={...old,membership:unknown}
  assert.equal(r.register(tampered),false);assert.equal(decide(r).state,'recommend')
  allowOriginal=false;assert.equal(r.register(tampered),false)
  allowOriginal=true;assert.equal(decide(r).state,'hold')
})

test('an original reservation must also fit the user task cap, even at a cheap quoted cost', () => {
  const over=record('over-reserved',{quote:fact({currency:'USD',costMicros:1,reservedMicros:1001,remainingMicros:2000})})
  assert.equal(decide(registry([over])).state,'hold')
  const at=record('at-cap',{quote:fact({currency:'USD',costMicros:1,reservedMicros:1000,remainingMicros:2000})})
  assert.equal(decide(registry([at])).state,'recommend')
  assert.equal(decide(registry([record('zero-but-reserved',{quote:fact({currency:'USD',costMicros:0,reservedMicros:1,remainingMicros:2})})]),{...request,requirements:{...requirements,maxCostMicros:0}}).state,'hold')
})

test('route evidence has a bounded exact data envelope before cloning or calling its authenticated verifier', () => {
  let calls=0
  const current={id:'test-only-authority',epoch:1,verify:()=>{calls++;return true}}
  const r=new ModelRoutingRegistry(()=>current)
  const extra={...record(),extra:'x'.repeat(65536)}
  const giant={...record(),efforts:fact(Array.from({length:2048},()=> 'high'))}
  const nested={...record(),capability:{coding:{...fact(true),hidden:'x'.repeat(65536)}}}
  const accessor={...record(),identity:{...record().identity}}
  let read=0;Object.defineProperty(accessor.identity,'model',{enumerable:true,get(){read++;return 'model-a'}})
  const arrayHole={...record(),efforts:fact(new Array(4))}
  for(const bad of [extra,giant,nested,accessor,arrayHole])assert.equal(r.register(bad),false)
  assert.equal(read,0);assert.equal(calls,0)
  assert.equal(r.register(record()),true);assert.equal(calls,1)
})
