// Explicit finite-state exploration, independent of scheduling and wall time.
// Authentication, atomic peer validation and durable key lookup are assumptions.
// No real provider is invoked. Negative controls must yield counterexamples.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {classify,matchingReadback,stopped,canonicalHash,quotaEvidence,ENVELOPE} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {sample} from './peer.mjs';

function explore(initial,edges,invariant,mutant=''){
  const queue=[{s:initial,path:[]}],seen=new Set([JSON.stringify(initial)]),covered=new Set();
  let transitions=0,maxDepth=0;
  for(let index=0;index<queue.length;index++){
    const {s,path}=queue[index];
    maxDepth=Math.max(maxDepth,path.length);
    for(const [name,patch] of edges(s,mutant)){
      const n={...s,...patch},failure=invariant(s,n,name);
      transitions++;covered.add(name);
      if(failure)return {mutant,failure,path:[...path,name]};
      const key=JSON.stringify(n);
      if(!seen.has(key)){seen.add(key);queue.push({s:n,path:[...path,name]})}
    }
    assert(queue.length<200000,'unexpectedly unbounded model');
  }
  return {states:queue.length,transitions,maxDepth,covered:[...covered].sort()};
}
const launch={phase:'empty',grant:'original',runtime:'same',pin:true,budget:true,cap:true,calls:0,effects:0,
  receiver:'absent',retryProof:false,token:false,recovered:false,unknown:false};
const live=s=>s.grant==='original'&&s.runtime==='same'&&s.pin&&s.budget&&s.cap;
function* transitions(s,m){
  if(s.grant==='original'){
    yield ['handoff',{grant:'successor',token:false}];
    yield ['revoke',{grant:'revoked',token:false}];
  }
  if(s.runtime==='same')yield ['replace-generation',{runtime:'new'}];
  if(s.pin)yield ['target-or-payload-drift',{pin:false}];
  if(s.budget)yield ['reservation-changed',{budget:false}];
  if(s.cap)yield ['capability-revoked',{cap:false}];
  if(s.phase==='empty'&&live(s))yield ['prepare',{phase:'prepared'}];
  if((s.phase==='prepared'||s.phase==='proved')&&live(s))
    yield [s.retryProof?'admit-original-retry':'admit',{phase:'admitted',token:true}];
  if(s.phase==='admitted'&&s.token&&(live(s)||m==='stale-authority'))
    yield ['submit',{phase:'sent',calls:s.calls+1,token:false}];
  if(['admitted','sent','awaiting-history','proved'].includes(s.phase))
    yield ['crash',{phase:'frozen',token:false,unknown:true,recovered:true,grant:'successor'}];
  if(s.phase==='sent'){
    yield ['transport-error',{phase:'frozen',unknown:true}];
    if(s.runtime==='same'&&s.cap&&s.pin){
      yield ['receiver-commit',{phase:'awaiting-history',receiver:'applied',effects:s.effects+1}];
      yield ['safety-refusal',{phase:'veto',receiver:'refused'}];
      if(s.calls===1)yield ['receiver-proves-not-started',{phase:'awaiting-history',receiver:'not-started'}];
    }
  }
  if(s.phase==='awaiting-history'){
    yield ['ack-lost',{phase:'frozen',unknown:true}];
    yield ['conflicting-history',{phase:'conflict'}];
    if(s.receiver==='not-started'&&live(s)&&s.calls===1)
      yield ['same-key-negative-history',{phase:'proved',retryProof:true}];
  }
  if(['awaiting-history','frozen'].includes(s.phase)&&s.receiver==='applied'&&s.runtime==='same'&&s.pin&&s.grant!=='revoked')
    yield ['original-receipt-and-history',{phase:'closed'}];
  if(m==='error-is-safe'&&s.phase==='frozen'&&s.calls===1)yield ['unproved-retry',{phase:'sent',calls:2}];
  if(m==='fresh-key'&&s.phase==='frozen')yield ['replace-attempt',{phase:'prepared',calls:0}];
  if(m==='trust-ack'&&s.phase==='awaiting-history')yield ['ack-alone',{phase:'closed'}];
  if(m==='bypass-veto'&&s.phase==='veto')yield ['change-provider',{phase:'sent',calls:2}];
}
function dispatchInvariant(old,s,action){
  if(s.calls>2||s.effects>1||s.effects>s.calls)return 'duplicate or impossible effect';
  if(old.phase==='veto'&&s.phase!==old.phase)return 'refusal outranked';
  if(old.unknown&&(s.calls!==old.calls||!['closed','frozen'].includes(s.phase)))return 'unknown admitted a replacement';
  if(s.calls>old.calls&&(!live(old)||!old.token||old.phase!=='admitted'||s.calls===2&&!old.retryProof))
    return 'shipment without original grant or retry proof';
  if(s.phase==='closed'&&old.phase!=='closed'&&(action!=='original-receipt-and-history'||s.receiver!=='applied'||s.effects!==1))
    return 'closure without readback';
  return '';
}

const stop={phase:'watch',quota:false,sent:0,owner:true,same:true,stopped:false,helpers:false,bound:false,
  veto:false,report:false,workKnown:false,reassign:0};
function* termination(s,m){
  if(['closed','reassigned'].includes(s.phase))return;
  if(s.owner)yield ['handoff',{owner:false}];
  if(s.same)yield ['receipt-replaced',{same:false}];
  if(!s.veto)yield ['provider-refusal',{veto:true}];
  if(!s.report)yield ['late-report',{report:true}];
  if(!s.workKnown)yield ['no-work-proof',{workKnown:true}];
  if(!s.quota)yield ['provider-quota-history',{quota:true}];
  if(s.phase==='watch'&&s.same&&s.owner){
    yield ['cancel-admit',{phase:'cancel'}];
    if(s.quota&&s.workKnown&&!s.veto&&!s.report)yield ['quota-admit',{phase:'quota'}];
  }
  if(s.phase==='watch')return;
  if(!s.sent&&s.owner&&s.same&&(s.phase==='cancel'||(!s.report&&!s.veto)))
    yield ['issue-stop',{sent:1}];
  if(s.sent===1){
    if(m==='duplicate-stop')yield ['timeout-reissue',{sent:2}];
    if(!s.bound)yield ['read-original-stop-key',{bound:true}];
    if(!s.stopped)yield ['process-stopped',{stopped:true}];
    if(!s.helpers)yield ['helpers-complete',{helpers:true}];
    if(s.bound&&s.stopped&&(s.helpers||m==='weak-helper')&&(s.same||m==='wrong-worker')){
      if(s.phase==='cancel'||s.report||s.veto)yield ['settle-once',{phase:'closed'}];
      if(s.phase==='quota'&&(!s.veto||m==='ignore-refusal')&&s.quota&&!s.report&&s.workKnown)
        yield ['reassign-once',{phase:'reassigned',reassign:1}];
    }
  }
}
function stopInvariant(old,s){
  if(s.sent>1)return 'duplicate stop';
  if(s.sent>old.sent&&(!old.owner||!old.same))return 'issued against stale receipt or owner';
  if(['closed','reassigned'].includes(s.phase)&&!(s.bound&&s.helpers&&s.stopped&&s.same&&s.sent===1))
    return 'weak or unrelated terminal proof';
  if(s.reassign&&(!s.workKnown||s.report||s.veto||!s.quota))return 'quota outranked a veto, report or unknown work';
  return '';
}
// One paid request per reservation. A synchronous decision and an audited
// recovery have different authority: only the former may guide dispatch.
const meter={phase:'new',owner:'original',budget:true,pin:true,history:'none',sent:0,charged:0,
  stale:false,usage:false,dispatch:0};
const billable=s=>s.owner==='original'&&s.budget&&s.pin&&!s.stale;
function* accounting(s,m){
  if(s.phase==='frozen'||s.phase==='refused'||s.phase==='consumed')return;
  if(s.owner==='original')yield ['controller-died',{owner:'successor',stale:true}];
  if(s.budget)yield ['reservation-edited',{budget:false}];
  if(s.pin)yield ['changed-endpoint-or-model',{pin:false}];
  if(s.phase==='new'&&billable(s))yield ['reserve-key-and-cap',{phase:'reserved'}];
  if(s.phase==='reserved'&&billable(s))yield ['commit-admission',{phase:'admitted'}];
  if(s.phase==='admitted'&&(billable(s)||m==='ignore-budget'&&!s.budget))
    yield ['call-provider',{phase:'issued',sent:1}];
  if(s.phase==='issued'){
    yield ['refusal',{phase:'refused',history:'refused'}];
    yield ['provider-commit',{phase:'confirm',history:'applied'}];
    yield ['unknown-503',{phase:'unknown',stale:true}];
  }
  if(s.phase==='unknown'){
    yield ['late-commit',{history:'applied',phase:'confirm'}];
    if(m==='repeat-payment')yield ['send-again',{sent:2}];
  }
  if(s.phase==='confirm'){
    yield ['lost-ack',{stale:true}];
    yield ['wrong-id-or-charge',{phase:'frozen'}];
    if(s.budget&&s.pin)yield ['verify-original-history',{phase:'verified',usage:true}];
    if(m==='charge-without-usage')yield ['accept-provisional-bill',{phase:'consumed',charged:1}];
  }
  if(s.phase==='verified'&&s.budget&&s.pin){
    if(billable(s)||m==='stale-decision')yield ['settle-and-route',{phase:'consumed',charged:1,dispatch:1}];
    if(s.stale)yield ['settle-usage-only',{phase:'consumed',charged:1}];
    if(m==='duplicate-usage')yield ['settle-twice',{phase:'consumed',charged:2}];
  }
}
function accountInvariant(old,s){
  if(s.sent>1||s.charged>s.sent)return 'duplicate charge or payment';
  if(s.sent>old.sent&&(!billable(old)||old.phase!=='admitted'))return 'invalid cost or authority';
  if(s.charged&&(!s.usage||s.history!=='applied'||!s.budget||!s.pin))return 'unbound provider usage';
  if(s.dispatch&&(!s.charged||s.stale||s.owner!=='original'))return 'stale routing suggestion';
  return '';
}
const records=[];
for(const [name,initial,edges,invariant,mutants,positive] of [
  ['dispatch',launch,transitions,dispatchInvariant,['stale-authority','error-is-safe','fresh-key','trust-ack','bypass-veto'],
    ['receiver-commit','admit-original-retry','original-receipt-and-history','crash','ack-lost']],
  ['paid-router',meter,accounting,accountInvariant,['ignore-budget','repeat-payment','charge-without-usage','stale-decision','duplicate-usage'],
    ['provider-commit','verify-original-history','wrong-id-or-charge','settle-and-route','settle-usage-only','lost-ack','refusal','late-commit']],
  ['termination',stop,termination,stopInvariant,['duplicate-stop','weak-helper','wrong-worker','ignore-refusal'],
    ['issue-stop','reassign-once','settle-once','receipt-replaced','provider-refusal','late-report']]]){
  const safe=explore(initial,edges,invariant);
  assert.equal(safe.failure,undefined,JSON.stringify(safe));
  for(const event of positive)assert(safe.covered.includes(event),event);
  const counterexamples=mutants.map(m=>explore(initial,edges,invariant,m));
  for(const failure of counterexamples)assert(failure.failure,'negative control did not fail');
  records.push({name,safe,counterexamples});
}

// Execute the *compiled* pure predicates over a finite Cartesian product, with
// expected outcomes derived independently from the selected axes.
const i=sample(),result={marker:'verified'};
const base={requestId:'receipt-one',revision:2,intent:i},ack={...base,state:'applied',receiptId:'r',
  resultSHA256:canonicalHash(result),effects:1};
const axes=[false,true];let truth=0,negatives=0;
const check=(actual,expected)=>{assert.equal(actual,expected);truth++;if(!expected)negatives++};
for(let bits=0;bits<1024;bits++){
  const b=n=>!!(bits&(1<<n));
  const pin={...i,...(b(0)&&{runtimeId:'other'}),...(b(1)&&{queueScope:'other'})};
  const wire={...base,intent:pin,requestId:b(2)?'other':base.requestId,state:'not-started',
    executionStarted:b(3),retrySafe:!b(4),effects:+b(5),objectExists:b(6),
    ...(b(7)&&{error:{kind:'content_filter'}}),...(b(8)&&{extra:1}),...(b(9)&&{revision:0})};
  check(classify(i,wire,base.requestId).state==='not-started',bits===0);
  const done={...ack,intent:pin,requestId:wire.requestId,revision:b(3)?1:2,receiptId:b(4)?'other':'r',
    effects:b(5)?2:1,...(b(6)&&{resultSHA256:canonicalHash({})}),...(b(7)&&{blocked:true}),...(b(8)&&{extra:1})};
  check(matchingReadback(i,ack,done,b(9)?{}:result).state==='applied',bits===0);
  const identity={runId:'run',dispatchId:'dispatch',sessionId:'session',workerId:'w',runtimeId:'a',stopRequestId:'s'};
  const helper={id:'helper',outcome:b(6)?'running':'exited',lastError:b(7)?'unknown':null};
  const proof={...identity,stage:b(0)?'already_stopped':'process_stopped',helpersComplete:!b(1),
    helpers:b(2)?null:b(3)?[helper,helper]:[helper],lastError:b(4)?'unknown':null,
    ...(b(5)&&{sessionId:'new'}),...(b(8)&&{runtimeId:'new'}),...(b(9)&&{stopRequestId:'new'})};
  check(stopped(identity,proof),bits===0);
}
const route={provider:'p',model:'m',modelVersion:'v',endpointSHA256:canonicalHash('local'),operationId:'o',
  turnId:'t',sessionId:'s',runtimeId:'r',queueScope:'q'};
for(const k of Object.keys(route))for(const correct of axes)for(const veto of axes)for(const ended of axes){
  const receipt={...route,[k]:correct?route[k]:'other',protocol:ENVELOPE,source:'provider-operation-history',kind:'quota',
    providerRequestId:'request',at:100,resetAt:200,usage:0,turnClosed:ended,...(veto&&{error:{code:'content_filter'}})};
  check(quotaEvidence(route,receipt).state==='confirmed',correct&&!veto&&ended);
}
const output={node:process.version,records,truth,negatives};
if(process.env.S5_EVIDENCE)writeFileSync(join(process.env.S5_EVIDENCE,'model-report.json'),JSON.stringify(output,null,2)+'\n',{flag:'wx'});
console.log('PASS',JSON.stringify({states:records.map(r=>r.safe.states),transitions:records.map(r=>r.safe.transitions),
  mutantCounterexamples:records.flatMap(r=>r.counterexamples).length,truth,negatives}));
