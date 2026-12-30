import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, existsSync, realpathSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, basename, join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import * as nodeModule from 'node:module'
if(typeof nodeModule.registerHooks==='function')nodeModule.registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith('.')&&context.parentURL){
    for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}
  }
  return next(specifier,context)
}})
// ORCA_MODEL_PARENT is used only for the actual fixed historical parent replay.
const base=process.env.ORCA_MODEL_PARENT?pathToFileURL(process.env.ORCA_MODEL_PARENT+'/'):new URL('../../../',import.meta.url)
const load = p=>import(new URL(p,base))
const {OrchestrationDb}=await load('src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2}=await load('src/main/runtime/orchestration/db/runs/native-run-v2-canonical-wire.ts')
const {installNativeOwnerMain}=await load('src/main/runtime/rpc/super-agent-native-owner-main-composition.ts')
const {NATIVE_RUN_GRANT_PROTOCOL}=await load('src/main/runtime/orchestration/db/runs/super-agent-native-run-grant-writer.ts')
const sha=x=>createHash('sha256').update(x).digest('hex')
const caller=sha('isolated fixture caller'),runtimeId='runtime-model-test',authorityId='isolated-synthetic-model-authority'
const domain='orca.native-model-routing-observation/v1',right='observe-original-worker-route-only'
const epochTable='native_model_observation_epochs',proofTable='native_model_observations'
const exists=(db,t)=>!!db.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)
const count=(db,t)=>Number(db.db.prepare('SELECT count(*) AS n FROM '+t).get().n)
const reqs={purpose:'implement',requiredCapabilities:['coding'],requiredPermissions:['read'],contextTokens:500,maxLatencyMs:1000,maxCostMicros:200,currency:'USD',independentReview:false}
const now=Date.now()
const fact=value=>({state:'verified',value,observedAt:now-100,expiresAt:now+120000})
function fixture(path,options={}){
  const dir=path?null:mkdtempSync(join(tmpdir(),'orca-native-model-'))
  const db=new OrchestrationDb(path??join(dir,'orchestration.sqlite'))
  if(!db.db.prepare('SELECT 1 FROM mutation_caller_identities WHERE transport=?').get('local_authenticated_transport')){
    db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',caller)
  }
  const run=options.runId?db.getRun(options.runId):db.createRun({objective:'inert synthetic model route fixture',coordinatorHandle:'term_fixture',coordinatorPaneKey:null})
  const scope={runtimeId,runId:run.id,generation:run.consumer_generation,callerFingerprint:caller,requestId:'request-original',payloadHash:sha('original')}
  const runKeys=options.runKeys??generateKeyPairSync('ed25519'),modelKeys=options.modelKeys??generateKeyPairSync('ed25519')
  const runDer=runKeys.publicKey.export({format:'der',type:'spki'}),modelDer=modelKeys.publicKey.export({format:'der',type:'spki'})
  const runSigner={protocol:NATIVE_RUN_GRANT_PROTOCOL,runtimeId,callerFingerprint:caller,signerPin:sha(runDer),signerEpoch:1,publicKeyDer:runDer,notBefore:now-1000,notAfter:now+180000}
  const modelSigner={domain,runtimeId,callerFingerprint:caller,authorityId,signerPin:sha(modelDer),signerEpoch:options.epoch??1,publicKeyDer:modelDer,notBefore:now-1000,notAfter:now+180000}
  const wireById=new Map()
  let ingress,live=true,closed=false,signedSource=modelSigner,runSource=runSigner
  const source={currentSigner:()=>signedSource,currentWire:e=>wireById.get(e)??null}
  db.onClose(()=>closed=true)
  const enrollment={callerFingerprint:caller,authority:{isHostCurrent:()=>live,currentSigner:()=>runSource,isRegistrationCurrent:()=>false,isGrantCurrent:()=>false},
    readSource:{current:()=>null},...(options.noModel?{}:{modelObservationSource:source}),attach(i){ingress=i;return()=>{}}}
  const detach=installNativeOwnerMain({runtimeId,isCurrent:()=>live,currentDb:()=>db,readPinnedTerminalIdentity:()=>null,captureMessageWaiterCancellation:()=>null},enrollment)
  assert.ok(detach)
  function evidence(patch={}){
    return {identity:{launcher:'codex',provider:'fixture-provider',model:'fixture-model',accountFingerprint:sha('private fixture account'),endpointFingerprint:sha('synthetic endpoint')},scope,
      authorityId,authorityEpoch:modelSigner.signerEpoch,evidenceId:'evidence-original',sequence:1,membership:fact(true),available:fact(true),capability:{coding:fact(true)},grant:fact(['read']),contextTokens:fact(1000),efforts:fact(['high']),lock:fact('free'),
      family:fact('fixture-family-a'),producerFamily:fact('fixture-family-b'),quote:fact({currency:'USD',costMicros:100,reservedMicros:150,remainingMicros:1000}),latencyP95Ms:fact(500),reasoningQualityBasisPoints:fact(8000),loadBasisPoints:fact(1000),...patch}
  }
  function wire(e=evidence(),patch={},keys=modelKeys){
    const payload={domain,right,signerPin:modelSigner.signerPin,signerEpoch:modelSigner.signerEpoch,issuedAt:now,expiresAt:now+120000,sourceRecordSha:sha('synthetic fixture source'),quoteReceiptSha:sha('synthetic quote proof'),latencyReceiptSha:sha('synthetic latency witness'),evidence:e,...patch}
    return canonicalRunV2({payload,signature:sign(null,Buffer.from(domain+'\0'+canonicalRunV2(payload)),keys.privateKey).toString('base64')})
  }
  function entry(e=evidence(),patch={},keys=modelKeys){const text=wire(e,patch,keys);wireById.set(e.evidenceId,text);return text}
  function submit(e=evidence(),patch={},keys=modelKeys){return ingress.registerModelRoutingEvidence(entry(e,patch,keys))}
  async function observe(patch={}){
    const {evaluateNativeModelObservation}=await load('src/main/runtime/orchestration/model-routing/native-model-observation-authority.ts')
    return evaluateNativeModelObservation(db,{scope,requirements:reqs,operation:'fresh',explicitLauncher:'codex',explicitModel:'fixture-model',explicitEffort:'high',...patch})
  }
  function close(){detach();if(!closed)db.close();if(dir){const real=realpathSync(dir);if(dirname(real)!==realpathSync(tmpdir())||!basename(real).startsWith('orca-native-model-'))throw Error('unexpected fixture cleanup');rmSync(real,{recursive:true,force:true})}}
  return {db,dir,run,scope,runKeys,modelKeys,runSigner,modelSigner,source,enrollment,ingress,evidence,entry,submit,observe,close,wireById,setSigner:s=>signedSource=s,setRunSigner:s=>runSource=s,setLive:v=>live=v}
}

if(process.argv[2]==='model-registration-crash-child'){
 const f=fixture(process.argv[3])
 assert.equal(f.submit(),true)
 console.log(JSON.stringify({runId:f.run.id,wireSha:sha(f.wireById.get('evidence-original'))}))
 // Intentionally lose the local ACK/lease without releasing the real committed SQLite epoch.
 process.exit(74)
}

test('qualified native owner ingress distinguishes the model observation domain from a worker launch',async()=>{
 const f=fixture()
 try{
  assert.equal(typeof f.ingress.registerModelRoutingEvidence,'function','the actual private native owner did not expose a qualified model observation ingress')
  const wire=f.entry()
  assert.equal(f.ingress.registerModelRoutingEvidence(wire),true)
  assert.equal(count(f.db,epochTable),1);assert.equal(count(f.db,proofTable),1)
  const obs=await f.observe()
  assert.equal(obs.decision.state,'recommend');assert.equal(obs.observationSha256,sha(wire))
  assert.equal(count(f.db,'worker_dispatches'),0);assert.equal(count(f.db,'mutation_receipts'),0)
  assert.equal(f.ingress.registerModelRoutingEvidence(wire),false,'already consumed immutable original observation')
  for(const operation of ['unknown','entered','settled','authoritative-not-started']){
    assert.equal((await f.observe({operation})).decision.reason,'previous-operation-not-replaceable')
  }
  for(const k of Object.keys(f.scope)){
    const scope={...f.scope,[k]:k==='generation'?f.scope.generation+1:k==='payloadHash'?sha('different'):'wrong-identity'}
    assert.equal((await f.observe({scope})).decision.state,'hold')
  }
  // A different native entry can commit the same original mutation before a route is consumed.
  const accepted=f.db.beginMutationReceipt({callerFingerprint:caller,requestId:f.scope.requestId,method:'orchestration.workerStart',payloadHash:f.scope.payloadHash})
  assert.equal(accepted.disposition,'started')
  assert.equal((await f.observe()).decision.reason,'previous-operation-not-replaceable')
  assert.equal(f.submit(f.evidence({evidenceId:'late-original',sequence:2})),false)
  assert.equal(count(f.db,proofTable),1)
  assert.equal(count(f.db,'worker_dispatches'),0)
 }finally{f.close()}
})
test('stock, unregistered independent source, wrong-domain/key, scope and expiry never yield advisory execution evidence',async()=>{
 const stock=fixture(undefined,{noModel:true}),f=fixture()
 try{
   assert.equal(stock.ingress.registerModelRoutingEvidence(stock.entry()),false);assert.equal(exists(stock.db,epochTable),false)
   // All independently signed invalid variants have an exact current-wire claim.
   for(const p of [{domain:'orca.native-worker-preparation/v1'},{right:'execute'},{signerPin:f.runSigner.signerPin},{signerEpoch:2},{expiresAt:now-1},{quoteReceiptSha:'unverified'}]){
     assert.equal(f.submit(f.evidence(),p),false)
   }
   assert.equal(f.submit(f.evidence(),{},f.runKeys),false)
   for(const k of Object.keys(f.scope)){
     const scope={...f.scope,[k]:k==='generation'?f.scope.generation+1:k==='payloadHash'?sha('different'):'wrong'}
     // requestId and payloadHash are independently chosen actual future request fields; changing
     // them is not itself invalid registration. They must never match the original scope.
     if(k==='requestId'||k==='payloadHash')continue
     assert.equal(f.submit(f.evidence({scope})),false)
   }
   assert.equal(count(f.db,proofTable),0)
   assert.equal(f.submit(),true)
   assert.equal((await f.observe()).decision.state,'recommend')
   assert.equal(f.db.db.prepare('PRAGMA synchronous').get().synchronous,1)
 }finally{stock.close();f.close()}
})
test('revoked exact wire, higher denial, and authority source replacement cannot resurrect prior recommendations',async()=>{
 const f=fixture()
 try{
   assert.equal(f.submit(),true);const wire=f.wireById.get('evidence-original')
   f.wireById.delete('evidence-original')
   assert.equal((await f.observe()).decision.state,'hold')
   f.wireById.set('evidence-original',wire)
   assert.equal((await f.observe()).decision.state,'hold')
   assert.equal(f.submit(f.evidence({evidenceId:'new-proof',sequence:2})),true)
   assert.equal((await f.observe()).decision.state,'recommend')
   assert.equal(f.submit(f.evidence({evidenceId:'deny',sequence:3,available:{state:'denied'}})),true)
   assert.equal((await f.observe()).decision.state,'hold')
   assert.equal(f.submit(f.evidence({evidenceId:'lower',sequence:2})),false)
   const old=f.source.currentWire;f.source.currentWire=()=>null
   assert.equal((await f.observe()).decision.state,'hold')
   f.source.currentWire=old
   assert.equal(f.submit(f.evidence({evidenceId:'revived',sequence:4})),false)
   assert.equal(count(f.db,proofTable),3)
   assert.equal(count(f.db,'worker_dispatches'),0)
   for(const table of [epochTable,proofTable]){
     assert.throws(()=>f.db.db.exec('DELETE FROM '+table),/immutable/)
     assert.throws(()=>f.db.db.exec('UPDATE '+table+' SET caller=caller'),/immutable/)
     assert.throws(()=>f.db.db.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table),/already consumed/)
   }
 }finally{f.close()}
})
test('model and run key must be independently pinned; same-run key never consumes model epoch',()=>{
 const keys=generateKeyPairSync('ed25519')
 const f=fixture(undefined,{runKeys:keys,modelKeys:keys})
 try{assert.equal(f.submit(),false);assert.equal(exists(f.db,epochTable),false)}finally{f.close()}
})
test('real file reopen retires same epoch and same ID; only new authorized epoch+new evidence may be observed',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-model-reopen-')),path=join(dir,'orchestration.sqlite')
 let f=fixture(path)
 try{
   assert.equal(f.submit(),true);const options={runKeys:f.runKeys,modelKeys:f.modelKeys,runId:f.run.id}
   f.close();f=fixture(path,options)
   assert.equal(f.submit(),false);assert.equal((await f.observe()).decision.state,'hold')
   assert.equal(count(f.db,epochTable),1);assert.equal(count(f.db,proofTable),1)
   f.close();f=fixture(path,{...options,epoch:2})
   assert.equal(f.submit(),false,'exact old evidence ID never reused')
   assert.equal(f.submit(f.evidence({evidenceId:'epoch-two-new'})),true)
   assert.equal((await f.observe()).decision.state,'recommend')
   assert.equal(count(f.db,epochTable),2);assert.equal(count(f.db,proofTable),2)
 }finally{f.close();const r=realpathSync(dir);if(dirname(r)!==realpathSync(tmpdir())||!basename(r).startsWith('orca-native-model-reopen-'))throw Error('unexpected');rmSync(r,{recursive:true,force:true})}
})
test('independent actual process exit leaves SQL epoch/observation tombstones; restart cannot replay any old lease',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-model-crash-')),path=join(dir,'orchestration.sqlite')
 let f
 try{
   const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),'model-registration-crash-child',path],{encoding:'utf8',timeout:15000})
   assert.equal(child.status,74,child.stderr)
   const handoff=JSON.parse(child.stdout.trim())
   f=fixture(path,{runId:handoff.runId})
   assert.equal(count(f.db,epochTable),1);assert.equal(count(f.db,proofTable),1)
   assert.equal(f.db.db.prepare('SELECT wire_sha FROM '+proofTable).get().wire_sha,handoff.wireSha)
   assert.equal(f.submit(),false)
   assert.equal((await f.observe()).decision.state,'hold')
   assert.equal(count(f.db,'worker_dispatches'),0);assert.equal(count(f.db,'mutation_receipts'),0)
 }finally{f?.close();const r=realpathSync(dir);if(dirname(r)!==realpathSync(tmpdir())||!basename(r).startsWith('orca-native-model-crash-'))throw Error('unexpected');rmSync(r,{recursive:true,force:true})}
})
test('a newer committed epoch fences the old live connection, even when its process still reports its original signer',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-model-dual-')),path=join(dir,'orchestration.sqlite')
 let a=fixture(path),b
 try{
   assert.equal(a.submit(),true)
   assert.equal((await a.observe()).decision.state,'recommend')
   b=fixture(path,{runId:a.run.id,epoch:2})
   assert.equal(b.submit(b.evidence({evidenceId:'epoch-two-independent'})),true)
   assert.equal((await b.observe()).decision.state,'recommend')
   assert.equal((await a.observe()).decision.state,'hold')
   assert.equal(a.submit(a.evidence({evidenceId:'late-old-source',sequence:2})),false)
   assert.equal(count(a.db,epochTable),2);assert.equal(count(a.db,proofTable),2)
 }finally{b?.close();a.close();const r=realpathSync(dir);if(dirname(r)!==realpathSync(tmpdir())||!basename(r).startsWith('orca-native-model-dual-'))throw Error('unexpected');rmSync(r,{recursive:true,force:true})}
})
