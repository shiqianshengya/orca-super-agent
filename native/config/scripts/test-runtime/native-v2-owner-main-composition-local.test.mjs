import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as nodeModule from 'node:module'
import { mkdtempSync, existsSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// Node24/26's native transform path uses the same relative TS resolver as
// the existing native V2 test files. Node22.13.1 has no registerHooks and uses
// the prior external, existing TS loader; no test branch changes assertions.
if(typeof nodeModule.registerHooks==='function')nodeModule.registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){
  for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}
 }
 return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {NATIVE_RUN_GRANT_PROTOCOL}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-grant-writer.ts')
const {installNativeOwnerMain}=await import('../../../src/main/runtime/rpc/super-agent-native-owner-main-composition.ts')
const {RuntimeMessageWaiters}=await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
const sha=v=>createHash('sha256').update(v).digest('hex'),d=v=>sha(canonicalRunV2(v))
const callerFingerprint=sha('ISOLATED composition fixture only'),principal={receiverId:'receiver_fixture',queueScope:'queue_fixture',runtimeId:'runtime_fixture'}
const handle='term_fixture',paneKey='pane_fixture',processIncarnation='pty:fixture',workspaceId='repo::fixture'
const claimTable='super_agent_native_rpc_request_claims'
const count=(db,table)=>Number(db.db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n)
const exists=db=>!!db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(claimTable)
const runMethod='superAgentV2.runCreateAdmit',statusMethod='superAgentV2.runCreateStatus'
function clean(dir){
 for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm']){const file=join(dir,name);if(existsSync(file))unlinkSync(file)}
 rmdirSync(dir)
}
function fixture(path,reuse,options={}){
 const dir=path===undefined?mkdtempSync(join(tmpdir(),'orca-owner-compose-fixture-')):null
 const db=new OrchestrationDb(dir?join(dir,'native.sqlite'):path),keys=reuse?.keys??generateKeyPairSync('ed25519')
 const now=reuse?.now??Date.now(),publicKeyDer=keys.publicKey.export({format:'der',type:'spki'})
 const approved={protocol:NATIVE_RUN_GRANT_PROTOCOL,runtimeId:principal.runtimeId,callerFingerprint,
  signerPin:sha(publicKeyDer),signerEpoch:1,publicKeyDer,notBefore:now-1000,notAfter:now+3600000}
 if(!reuse)db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)')
   .run('local_authenticated_transport',callerFingerprint)
 const target={scope:'initial-supervision',handle,objective:'Local Super-agent durable worker management [orca-supervision:op_1]',operationId:'op_1'}
 const operationId='op_1-run.create',argv=['orchestration','run-create','--from',handle,'--objective',target.objective],content=Buffer.from(JSON.stringify(argv))
 const body={protocol:'receiver-envelope/v2',...principal,kind:'run.create',taskId:'coordinator',runVersion:1,attempt:1,launchToken:operationId,operationId,dispatchKey:operationId,grantSHA256:d(['fixture-grant']),budgetSHA256:d(null),targetSHA256:d(target),resourceSHA256:d(['coordinator','initial-supervision']),argumentsSHA256:sha(JSON.stringify(argv)),contentSHA256:sha(content),contextSHA256:d(['run.create',operationId,target,['coordinator','initial-supervision']])}
 const intent={...body,requestSHA256:d(body)}
 const grant={grantSHA256:body.grantSHA256,target,coordinator:{terminalHandle:handle,paneKey,orcaSessionId:null},processIncarnation,workspaceId}
 const payload={protocol:NATIVE_RUN_GRANT_PROTOCOL,action:'grant',principal,runtimeId:principal.runtimeId,callerFingerprint,signerPin:approved.signerPin,signerEpoch:approved.signerEpoch,
   epoch:1,previousEpoch:0,previousProofSHA256:null,issuedAt:now,expiresAt:now+120000,grant}
 const signed=reuse?.signed??canonicalRunV2({payload,signature:sign(null,Buffer.from(NATIVE_RUN_GRANT_PROTOCOL+'\x00'+canonicalRunV2(payload)),keys.privateKey).toString('base64')})
 let registered=!!reuse,host=true,currentDb=db,signer=approved,requestHash='',pin={runtimeId:principal.runtimeId,handle,paneKey,processIncarnation,workspaceId},ingress,detached=0,channelCurrent=true,queued=[],enqueueOutcome=()=>true
 const channelModes=[]
 let dbClosed=false,cleaned=false
 db.onClose(()=>{dbClosed=true})
 const waiters=new RuntimeMessageWaiters()
 let readGrant=null
 // Only ephemeral keys and explicitly test-only source/sink. Native DB/owner,
 // signed grant writer and response fence are the actual implementations.
 const runtime={runtimeId:principal.runtimeId,isCurrent:()=>host,currentDb:()=>currentDb,
  readPinnedTerminalIdentity:h=>h===handle?pin:null,
  captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)}
 const enrollment={callerFingerprint,authority:{
  isHostCurrent:(r,c)=>host&&r===principal.runtimeId&&c===callerFingerprint,
  currentSigner:()=>signer,
  isRegistrationCurrent:b=>b.runtimeId===principal.runtimeId&&b.callerFingerprint===callerFingerprint&&b.signerPin===approved.signerPin&&b.signerEpoch===1&&b.requestSHA256===requestHash,
  isGrantCurrent:b=>{
   channelModes.push(db.db.prepare('PRAGMA synchronous').get().synchronous)
   return registered&&b.ownerProofSHA256===sha(signed)&&b.grantEpoch===1&&b.signerPin===approved.signerPin&&b.signerEpoch===1&&b.callerFingerprint===callerFingerprint&&b.grantSHA256===grant.grantSHA256&&canonicalRunV2(b.principal)===canonicalRunV2(principal)
  }},
  readSource:{current:key=>{options.onReadCurrent?.();return readGrant&&canonicalRunV2(readGrant.key)===canonicalRunV2(key)?readGrant:null}},
  attach(i){ingress=i;return()=>{detached++}}}
 let originalPrivateBinding=null
 const privateHandoffs=[]
 if(options.privateTransport===true)enrollment.privateResponseTransport={
  callerFingerprint,connectionIdentity:sha('ISOLATED TEST ONLY original connection'),
  isConnectionCurrent:()=>channelCurrent,
  isRequestCurrent:b=>channelCurrent&&originalPrivateBinding!==null&&canonicalRunV2(b)===canonicalRunV2(originalPrivateBinding),
  enqueueOriginalOnce(b,bytes){
   assert.equal(b.responseSHA256,sha(bytes));assert.ok(b.notAfter>Date.now())
   privateHandoffs.push({inTransaction:db.db.isTransaction,binding:b})
   queued.push(JSON.parse(Buffer.from(bytes)));return enqueueOutcome()
  }
 }
 const owner=installNativeOwnerMain(runtime,enrollment)
 assert.ok(owner)
 function grantRegister(wire=signed){requestHash=sha(wire);return ingress.registerRunGrant(wire)}
 function request(id='request_1',method=runMethod,params=method===runMethod?{intent,argv,contentBase64:content.toString('base64'),target}:intent){
   return canonicalRunV2({id,method,params})
 }
 function receive(wire,bindingOverride={},sinkOverride={}){
  const method=JSON.parse(wire).method,binding={callerFingerprint,grantEpoch:1,method,requestSHA256:sha(wire),...bindingOverride}
  return ingress.receive(wire,binding,{isChannelCurrent:b=>channelCurrent&&b.callerFingerprint===callerFingerprint&&b.grantEpoch===1&&b.method===method&&b.requestSHA256===sha(wire),
   enqueueIfChannelCurrent(b,bytes){assert.equal(b.responseSHA256,sha(bytes));assert.ok(b.notAfter>Date.now());queued.push(JSON.parse(Buffer.from(bytes)));return enqueueOutcome()},...sinkOverride})
 }
 function receivePrivate(wire,bindingOverride={}){
  const b={callerFingerprint,grantEpoch:1,method:JSON.parse(wire).method,requestSHA256:sha(wire),...bindingOverride}
  originalPrivateBinding=b
  try{return ingress.receivePrivate(wire,b)}finally{originalPrivateBinding=null}
 }
 return {db,keys,now,runtime,enrollment,signed,request,register:grantRegister,receive,receivePrivate,queued,privateHandoffs,channelModes,attest:()=>registered=true,
  setDb:v=>currentDb=v,setHost:v=>host=v,setSigner:v=>signer=v,setPin:v=>pin=v,setChannel:v=>channelCurrent=v,setReadGrant:v=>readGrant=v,
  setEnqueueOutcome:v=>enqueueOutcome=v,detached:()=>detached,close(){
   owner();for(const k of waiters.map.keys())waiters.cancel(k);if(!dbClosed)db.close()
   if(dir&&!cleaned){clean(dir);cleaned=true}
  }}
}
if(process.argv[2]==='native-owner-composition-restart-child'){
 const [path,der,nowText,wireText,requestText]=process.argv.slice(3)
 const publicKey=createPublicKey({key:Buffer.from(der,'base64'),format:'der',type:'spki'})
 const f=fixture(path,{keys:{publicKey},now:Number(nowText),signed:Buffer.from(wireText,'base64').toString('utf8')})
 try{
  assert.equal(f.receive(Buffer.from(requestText,'base64').toString('utf8')),false)
  assert.equal(f.queued.length,0)
  assert.equal(f.receive(f.request('status_after_restart',statusMethod)),true)
  assert.equal(f.queued[0].result.proof.state,'applied')
  assert.equal(count(f.db,claimTable),2)
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  console.log('independent child: original wire refused; only fresh status observed original persisted receipt; public key only')
 }finally{f.close()}
 process.exit(0)
}
test('stock is not enrolled; missing existing DB or qualified signer creates no claim or native state',()=>{
 assert.equal(installNativeOwnerMain({runtimeId:'unused'}),null)
 const f=fixture(),memory=new OrchestrationDb(':memory:');try{
  f.setDb(null);assert.equal(f.register(),'refused');assert.equal(f.receive(f.request()),false)
  f.setDb(memory);assert.equal(f.register(),'refused');assert.equal(f.receive(f.request()),false);assert.equal(exists(memory),false)
  f.setDb(f.db);f.setSigner(null);assert.equal(f.register(),'refused');assert.equal(f.receive(f.request()),false)
  assert.equal(exists(f.db),false);assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{memory.close();f.close()}
})
test('signed grant + native owner + exact SQLite response fence compose; dropped enqueue never rebuilds same ID',()=>{
 const f=fixture();try{
  assert.equal(f.register(),'committed')
  assert.equal(f.receive(f.request()),false,'signed row without independent current grant')
  assert.equal(exists(f.db),false)
  f.attest()
  assert.equal(f.receive(f.request(),{requestSHA256:sha('wrong bytes')}),false)
  assert.equal(exists(f.db),false)
  const synchronous=f.db.db.prepare('PRAGMA synchronous').get().synchronous
  assert.equal(synchronous,1)
  f.setEnqueueOutcome(()=>{throw Error('ISOLATED ambiguous enqueue')})
  assert.equal(f.receive(f.request()),false)
  assert.equal(f.db.db.prepare('PRAGMA synchronous').get().synchronous,synchronous)
  assert.ok(f.channelModes.includes(2),'actual connection held FULL at original admission')
  assert.equal(count(f.db,claimTable),1);assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  assert.equal(f.queued.length,1);assert.equal(f.queued[0].result.proof.state,'applied')
  f.setEnqueueOutcome(()=>true)
  assert.equal(f.receive(f.request()),false,'same wire cannot rebuild response lease')
  assert.equal(f.receive(f.request('request_1',statusMethod)),false,'same id with a different method cannot replace claim')
  assert.equal(f.queued.length,1)
  assert.equal(f.receive(f.request('fresh_status',statusMethod)),true)
  assert.equal(f.queued[1].result.proof.state,'applied')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1);assert.equal(count(f.db,claimTable),2)
  const original=f.db.db.prepare('SELECT * FROM '+claimTable+' WHERE request_id=?').get('request_1')
  assert.equal(original.request_sha256,sha(f.request()))
  for(const sql of ['UPDATE '+claimTable+' SET method=\'other\'','DELETE FROM '+claimTable,
    'INSERT OR REPLACE INTO '+claimTable+' SELECT caller,request_id,request_sha256,runtime_id,method,epoch FROM '+claimTable+' WHERE request_id=\'request_1\''])
    assert.throws(()=>f.db.db.exec(sql),/immutable|already claimed/)
  assert.equal(count(f.db,claimTable),2)
 }finally{f.close()}
})
test('existing SQLite transaction is never rolled back; restore failure cannot dispatch owner or release original ID',()=>{
 const f=fixture();try{
  assert.equal(f.register(),'committed');f.attest()
  f.db.db.exec('BEGIN IMMEDIATE')
  assert.equal(f.receive(f.request()),false)
  f.db.db.exec('ROLLBACK') // still the caller's original real transaction; no nested rollback
  assert.equal(exists(f.db),false)
  const connection=f.db.db,exec=connection.exec.bind(connection)
  let injected=false
  connection.exec=sql=>{
   if(sql==='PRAGMA synchronous=1'){injected=true;throw Error('ISOLATED injected restore failure')}
   return exec(sql)
  }
  try{
   assert.equal(f.receive(f.request()),false)
   assert.equal(injected,true)
   assert.equal(count(f.db,claimTable),1,'original ID committed before restoration failed')
   assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
   assert.equal(f.queued.length,0)
  }finally{connection.exec=exec;exec('PRAGMA synchronous=1')}
  assert.equal(f.receive(f.request()),false)
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{f.close()}
})
test('retired host or changed DB cannot revive; no stale queue delivery, no newly bound DB',()=>{
 const f=fixture(),other=new OrchestrationDb(':memory:');try{
  assert.equal(f.register(),'committed');f.attest()
  f.setChannel(false);assert.equal(f.receive(f.request()),false)
  assert.equal(exists(f.db),false)
  f.setChannel(true);f.setDb(other);assert.equal(f.receive(f.request()),false)
  f.setDb(f.db);assert.equal(f.receive(f.request()),false)
  assert.equal(exists(other),false);assert.equal(exists(f.db),false)
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{other.close();f.close()}
})
test('replacing current enrolled authority or original read source irreversibly retires the captured owner',()=>{
 for(const key of ['authority','readSource']){
  const f=fixture();try{
   assert.equal(f.register(),'committed');f.attest()
   const original=f.enrollment[key]
   f.enrollment[key]={...original}
   assert.equal(f.receive(f.request()),false,key+' replaced while old callbacks otherwise remain valid')
   f.enrollment[key]=original
   assert.equal(f.receive(f.request()),false,key+' old reference restored must not revive')
   assert.equal(exists(f.db),false)
   assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
  }finally{f.close()}
 }
})
test('original authenticated sink cannot be changed in place during a current-channel callback',()=>{
 const f=fixture();try{
  assert.equal(f.register(),'committed');f.attest()
  let wrongChannel=0
  assert.equal(f.receive(f.request(),{},{
   isChannelCurrent(){
    this.enqueueIfChannelCurrent=()=>{wrongChannel++;return true}
    return true
   }
  }),false)
  assert.equal(wrongChannel,0)
  assert.equal(exists(f.db),false)
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{f.close()}
})
test('only the separately authorized original read route may report unknown; no worker prepare response contract',()=>{
 const f=fixture();try{
  const key={...principal,operationId:'op_read',dispatchKey:'op_read',requestSHA256:sha('original operation bytes')}
  const grant={key,epoch:1,expiresAt:Date.now()+120000,ownerProofSHA256:sha('ISOLATED independent reader fixture only'),
    callerFingerprint,method:'orchestration.runCreate',requestId:'native_original',payloadHash:sha('original native payload'),dispatch:null}
  f.db.db.prepare('INSERT INTO super_agent_native_original_read_grants(identity,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)')
    .run(canonicalRunV2(key),grant.epoch,grant.expiresAt,canonicalRunV2(grant))
  const read=f.request('original_read','superAgentV2.originalNativeRead',key)
  assert.equal(f.receive(read),false,'database row is not independent read authority')
  f.setReadGrant({...grant,callerFingerprint:sha('different caller')})
  assert.equal(f.receive(read),false)
  f.setReadGrant(grant)
  assert.equal(f.receive(read),true)
  assert.deepEqual(f.queued[0].result,{state:'unknown',reason:'native-absent'})
  assert.equal(count(f.db,'mutation_receipts'),0)
  assert.equal(f.receive(f.request('worker_prep','superAgentV2.workerIntentPrepare',{})),false)
  assert.equal(count(f.db,claimTable),1)
 }finally{f.close()}
})
test('actual SQLite close and independent process restart retain ambiguous send claim; fresh status can observe',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-owner-compose-')),path=join(dir,'native.sqlite')
 let a
 try{
  a=fixture(path);assert.equal(a.register(),'committed');a.attest()
  a.setEnqueueOutcome(()=>false)
  assert.equal(a.receive(a.request()),false)
  assert.equal(count(a.db,claimTable),1);assert.equal(count(a.db,'super_agent_run_v2_receipts'),1)
  const original=a.request()
  const der=a.keys.publicKey.export({format:'der',type:'spki'}).toString('base64')
  a.db.close();assert.equal(a.detached(),1);assert.equal(a.receive(original),false)
  const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),'native-owner-composition-restart-child',
    path,der,String(a.now),Buffer.from(a.signed).toString('base64'),Buffer.from(original).toString('base64')],{encoding:'utf8',timeout:20000})
  assert.equal(child.status,0,child.stderr+'\n'+child.stdout)
  assert.match(child.stdout,/original wire refused; only fresh status observed original persisted receipt; public key only/)
  console.log(child.stdout.trim())
 }finally{a?.close();clean(dir)}
})

test('private channel enrollment has no legacy sink downgrade; real DB and receiver handoff after commit only',()=>{
 const f=fixture(undefined,undefined,{privateTransport:true});try{
  assert.equal(f.register(),'committed');f.attest()
  assert.equal(f.receive(f.request()),false,'private enrollment cannot use caller-supplied legacy sink')
  assert.equal(exists(f.db),false);assert.equal(f.queued.length,0)
  assert.equal(f.receivePrivate(f.request()),true)
  assert.equal(count(f.db,claimTable),1);assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  assert.equal(f.queued.length,1);assert.equal(f.queued[0].result.proof.state,'applied')
  assert.equal(f.privateHandoffs[0].inTransaction,false,'actual private handoff follows receiver SQLite commit')
  assert.equal(f.receivePrivate(f.request()),false,'original durable request cannot be rebuilt')
  assert.equal(f.queued.length,1)
  assert.equal(f.receivePrivate(f.request('fresh_private_status',statusMethod)),true)
  assert.equal(f.queued.length,2);assert.equal(f.queued[1].result.proof.state,'applied')
 }finally{f.close()}
})
test('private channel uncertain actual handoff preserves original real receipt and refuses additional writes',()=>{
 const f=fixture(undefined,undefined,{privateTransport:true});try{
  assert.equal(f.register(),'committed');f.attest()
  f.setEnqueueOutcome(()=>{throw Error('ISOLATED post-commit original handoff unknown')})
  assert.equal(f.receivePrivate(f.request()),false)
  assert.equal(count(f.db,claimTable),1);assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  assert.equal(f.privateHandoffs.length,1)
  f.setEnqueueOutcome(()=>true)
  assert.equal(f.receivePrivate(f.request()),false)
  assert.equal(f.receivePrivate(f.request('new_status_after_unknown',statusMethod)),false,'uncertain channel irreversible')
  assert.equal(f.privateHandoffs.length,1)
  assert.equal(count(f.db,claimTable),1,'no second native admission')
 }finally{f.close()}
})
test('private channel original connection loss cannot revive when the old callback later says true',()=>{
 const f=fixture(undefined,undefined,{privateTransport:true});try{
  assert.equal(f.register(),'committed');f.attest()
  f.setChannel(false);assert.equal(f.receivePrivate(f.request()),false)
  f.setChannel(true);assert.equal(f.receivePrivate(f.request()),false)
  assert.equal(f.receive(f.request()),false)
  assert.equal(f.privateHandoffs.length,0);assert.equal(exists(f.db),false)
 }finally{f.close()}
})

for(const rollbackAt of [1,2])test('original private read authorization cannot recover elapsed source deadline after UTC rollback at observation '+rollbackAt,()=>{
  const previous=Date.now,wall=previous();let now=wall,reads=0;Date.now=()=>now
  const f=fixture(undefined,undefined,{privateTransport:true,onReadCurrent:()=>{
   reads++
   if(reads===rollbackAt){now=wall-2000;const started=process.hrtime.bigint()
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,650)
    assert.ok(process.hrtime.bigint()-started>=350000000n)
   }
  }})
  try{
   const key={...principal,operationId:'early_read',dispatchKey:'early_read',requestSHA256:sha('real SQLite original read fixture')}
   const grant={key,epoch:1,expiresAt:wall+350,ownerProofSHA256:sha('ISOLATED independent read source fixture'),
    callerFingerprint,method:'orchestration.runCreate',requestId:'native_original',payloadHash:sha('native payload'),dispatch:null}
   f.db.db.prepare('INSERT INTO super_agent_native_original_read_grants(identity,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)')
    .run(canonicalRunV2(key),grant.epoch,grant.expiresAt,canonicalRunV2(grant))
   f.setReadGrant(grant)
   const result=f.receivePrivate(f.request('early_read','superAgentV2.originalNativeRead',key))
   assert.ok(reads>=rollbackAt);assert.equal(Date.now(),wall-2000)
   console.log('actual private read source boundary '+rollbackAt+': accepted='+result+' local handoffs='+f.privateHandoffs.length)
   assert.equal(result,false,'expired earliest original lease cannot authorize private handoff')
   assert.equal(f.privateHandoffs.length,0)
   assert.equal(exists(f.db),false,'expired lease before original claim cannot create claim')
   assert.equal(count(f.db,'mutation_receipts'),0)
  }finally{f.close();Date.now=previous}
})
test('original private read durable wire claim survives real commit then UTC rollback and elapsed deadline, no handoff',()=>{
 const previous=Date.now,wall=previous();let now=wall;Date.now=()=>now
 const f=fixture(undefined,undefined,{privateTransport:true})
 try{
  const key={...principal,operationId:'claim_read',dispatchKey:'claim_read',requestSHA256:sha('real SQLite claim fixture')}
  const grant={key,epoch:1,expiresAt:wall+350,ownerProofSHA256:sha('ISOLATED independent read source fixture'),
   callerFingerprint,method:'orchestration.runCreate',requestId:'native_original',payloadHash:sha('native payload'),dispatch:null}
  f.db.db.prepare('INSERT INTO super_agent_native_original_read_grants(identity,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)')
   .run(canonicalRunV2(key),grant.epoch,grant.expiresAt,canonicalRunV2(grant))
  f.setReadGrant(grant)
  const connection=f.db.db,exec=connection.exec.bind(connection)
  let waited=false
  connection.exec=sql=>{
   exec(sql)
   if(sql==='COMMIT'&&!waited&&exists(f.db)&&count(f.db,claimTable)===1){
    waited=true;now=wall-2000;const started=process.hrtime.bigint()
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,650)
    assert.ok(process.hrtime.bigint()-started>=350000000n)
   }
  }
  const wire=f.request('claim_read','superAgentV2.originalNativeRead',key)
  try{
   const result=f.receivePrivate(wire)
   assert.equal(waited,true);assert.equal(count(f.db,claimTable),1)
   console.log('real original DB claim committed before elapsed: accepted='+result+' local handoffs='+f.privateHandoffs.length)
   assert.equal(result,false)
   assert.equal(f.privateHandoffs.length,0)
  }finally{connection.exec=exec}
  assert.equal(f.receivePrivate(wire),false,'original committed ID not replayed')
  assert.equal(f.privateHandoffs.length,0);assert.equal(count(f.db,claimTable),1)
 }finally{f.close();Date.now=previous}
})
