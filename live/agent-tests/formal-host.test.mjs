import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {FormalHostBridge} from '../work/agent/formal-host.mjs'
import {canonicalHash,bytesHash,intent} from '../work/agent/formal-ports.cjs'
const fp='a'.repeat(64),payload='b'.repeat(64),now=Date.now()
function fixture(t){
 const base=mkdtempSync(join(tmpdir(),'orca-original-mail-fixture-')),file=join(base,'native.sqlite')
 const writer=new DatabaseSync(file)
 // Exact field schema from fixed native create-core-tables-sql.ts; only
 // synthetic test rows. The observer runs the actual native SQL getter.
 writer.exec("CREATE TABLE mutation_receipts (caller_fingerprint TEXT NOT NULL, request_id TEXT NOT NULL, method TEXT NOT NULL, payload_hash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','completed')), receipt TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(caller_fingerprint,request_id))")
 const db=new DatabaseSync(file,{readOnly:true})
 t.after(()=>{db.close();writer.close();rmSync(base,{recursive:true,force:true})})
 const b={receiverId:'native-receiver',runtimeId:'native-runtime',queueScope:'queue',projectId:'project',ownerId:'owner',userId:'user',superId:'super',actorId:'actor',workerId:'worker',taskId:'task',runId:'run',runVersion:1,dispatchId:'dispatch',dispatchKey:'dispatch-key',attempt:1,worktreeId:'worktree',launchToken:'launch',sessionId:'session',windowId:'window',goalRevision:1,budgetSHA256:'c'.repeat(64),grantSHA256:'d'.repeat(64)}
 const scope=canonicalHash(b),op='live-message-1'
 const i=intent({receiverId:b.receiverId,runtimeId:b.runtimeId,queueScope:b.queueScope},{taskId:b.taskId,runVersion:b.runVersion,attempt:b.attempt,launchToken:b.launchToken,operationId:op,dispatchKey:canonicalHash([b.dispatchKey,b.dispatchId,op,'message.send']),grantSHA256:b.grantSHA256,budgetSHA256:b.budgetSHA256},'message.send',{scope,workerId:b.workerId},{scope,kind:'message.send'},{argumentsSHA256:'e'.repeat(64),contentSHA256:'f'.repeat(64),contextSHA256:'1'.repeat(64)})
 let alive=true
 const lease={source:'worker',actor:b.actorId,scope,grant:{binding:b,actions:['message','model'],modelId:'fixture-model',expires:now+60000},validity:()=>alive,team:()=>false,verify:()=>false}
 const g={bindingSHA256:scope,intentSHA256:i.requestSHA256,nativeRuntimeId:b.runtimeId,callerFingerprint:fp,nativeRequestId:'native-message-original',nativePayloadSHA256:payload,method:'orchestration.send',db,expiresAt:now+30000}
 function insert(state,receipt=null){writer.prepare('INSERT INTO mutation_receipts(caller_fingerprint,request_id,method,payload_hash,state,receipt) VALUES(?,?,?,?,?,?)').run(fp,g.nativeRequestId,g.method,payload,state,receipt)}
 return{writer,db,b,i,lease,g,insert,retire:()=>{alive=false}}
}
test('actual native read: absent pending completed are never delivery or retry authority',t=>{
 const f=fixture(t),none=new FormalHostBridge(),bridge=new FormalHostBridge({currentMail:()=>f.g,currentModel:()=>null})
 assert.equal(none.observeMail(f.lease,f.i).nativeState,'unavailable')
 assert.deepEqual(bridge.observeMail(f.lease,f.i),{state:'unknown',source:'native-original-receipt-diagnostic/v1',nativeState:'absent'})
 assert.equal(f.writer.prepare('SELECT count(*) AS n FROM mutation_receipts').get().n,0)
 f.insert('pending');assert.equal(bridge.observeMail(f.lease,f.i).nativeState,'pending')
 const saved=JSON.stringify({message:{id:'synthetic-message',body:'raw fixture content'},__orcaReplayNudge:{kind:'messages'}})
 f.writer.prepare("UPDATE mutation_receipts SET state='completed',receipt=? WHERE request_id=?").run(saved,f.g.nativeRequestId)
 const observed=bridge.observeMail(f.lease,f.i)
 assert.deepEqual(observed,{state:'unknown',source:'native-original-receipt-diagnostic/v1',nativeState:'completed',receiptSHA256:bytesHash(saved)})
 assert.ok(!JSON.stringify(observed).includes('raw fixture content'))
 assert.equal(f.writer.prepare('SELECT count(*) AS n FROM mutation_receipts').get().n,1)
})
test('same native row cannot cross original scope, caller, content, replay method or revoked lease',t=>{
 const f=fixture(t);f.insert('completed','{"message":{"id":"m"}}')
 const bridge=new FormalHostBridge({currentMail:()=>f.g,currentModel:()=>null})
 assert.equal(bridge.observeMail({...f.lease,validity:()=>false},f.i).nativeState,'unavailable')
 const check=g=>new FormalHostBridge({currentMail:()=>g,currentModel:()=>null}).observeMail(f.lease,f.i)
 assert.equal(check({...f.g,nativePayloadSHA256:'7'.repeat(64)}).nativeState,'unavailable')
 assert.equal(check({...f.g,intentSHA256:'8'.repeat(64)}).nativeState,'unavailable')
 assert.equal(check({...f.g,method:'orchestration.check'}).nativeState,'unavailable')
 assert.equal(check({...f.g,callerFingerprint:'7'.repeat(64)}).nativeState,'absent')
 assert.equal(check({...f.g,nativeRuntimeId:'different-runtime'}).nativeState,'unavailable')
 f.retire();assert.equal(bridge.observeMail(f.lease,f.i).nativeState,'unavailable')
})
test('independent current-authority changes during native observation deny the result',t=>{
 const f=fixture(t);f.insert('completed','{"message":{"id":"m"}}');let n=0
 const bridge=new FormalHostBridge({currentMail:()=>++n<3?f.g:{...f.g,nativeRequestId:'different'},currentModel:()=>null})
 assert.equal(bridge.observeMail(f.lease,f.i).nativeState,'unavailable')
 assert.equal(f.writer.prepare('SELECT count(*) AS n FROM mutation_receipts').get().n,1)
})
test('no registered paid provider/account: model route and readback refuse before transport',async t=>{
 const f=fixture(t);let called=0
 const bridge=new FormalHostBridge({currentMail:()=>null,currentModel:()=>null})
 assert.throws(()=>bridge.routeExistingClientModel(f.lease),/Independent current model authority required/)
 await assert.rejects(bridge.reconcileExistingClientModel(f.lease),/Independent current model authority required/)
 const peer={principal:{receiverId:'provider',runtimeId:'provider-runtime',queueScope:f.b.queueScope},registeredKinds:[],read:async()=>{called++},capability:async()=>{called++},mutate:async()=>{called++},status:async()=>{called++}}
 const ctx={db:{queueIdentity:()=>f.b.queueScope},owner:'client-owner',gateway:{peer,pin:peer.principal},task:{id:f.b.taskId,version:1,attempt:0},router:{model:'fixture-model'},system:'',input:{},quote:()=>null,policyHash:()=>''}
 const unavailable=new FormalHostBridge({currentMail:()=>null,currentModel:()=>({bindingSHA256:f.lease.scope,expiresAt:now+30000,context:ctx,routerSHA256:canonicalHash(ctx.router)})})
 assert.throws(()=>unavailable.routeExistingClientModel(f.lease),/Independent current model authority required/)
 assert.equal(called,0)
})

test('actual client Store and existing routeModel reject an unowned queue before creating billing intent',async t=>{
  // This is the actual client implementation on a new temporary database,
  // not a live user account. No owner acquired; no network/provider invoked.
  const {pathToFileURL}=await import('node:url')
  const source=process.env.ORCA_FORMAL_FIXTURE_CLIENT
  assert.ok(source,'fixed fixture client source required')
  const {Store}=await import(pathToFileURL(join(source,'outputs','orca-super-agent','controller-store.mjs')).href)
  const dir=mkdtempSync(join(tmpdir(),'orca-formal-client-fixture-'))
  const db=new Store(dir)
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const created=db.create('synthetic local routing authorization check')
  const task=db.get(created.id)
  const b={...fixture(t).b,taskId:task.id,runVersion:task.version,attempt:task.attempt+1,queueScope:db.queueIdentity()}
  const scope=canonicalHash(b)
  let calls=0
  const peer={principal:{receiverId:'fixture-provider',runtimeId:'fixture-provider-runtime',queueScope:b.queueScope},
    registeredKinds:['model.route'],read:async()=>{calls++},capability:async()=>{calls++},mutate:async()=>{calls++},status:async()=>{calls++}}
  const router={contract:'orca.contract/v2',provider:'fixture-provider',model:'fixture-model',modelVersion:'r1',endpoint:'https://model.invalid/route',retention:'none',maxCalls:1,maxCostMicros:5,accountId:'fixture-account',authorizationId:'fixture-authorization',authorizationExpiresAt:now+30000}
  const system='local unowned test only',input={}
  const auth={accountId:router.accountId,authorizationId:router.authorizationId,authorizationExpiresAt:router.authorizationExpiresAt,provider:router.provider,model:router.model,modelVersion:router.modelVersion,endpointSHA256:bytesHash(router.endpoint),retention:router.retention,maxCalls:router.maxCalls,maxCostMicros:router.maxCostMicros,receiverId:peer.principal.receiverId,runtimeId:peer.principal.runtimeId,queueScope:peer.principal.queueScope,budgetSHA256:b.budgetSHA256,quoteSHA256:canonicalHash({blocked:false,wouldBlock:false,units:1}),contentSHA256:bytesHash(JSON.stringify({system,input}))}
  const lease={source:'super',actor:b.superId,scope,grant:{binding:b,actions:['model'],modelId:'fixture-model',modelAuthorization:auth,expires:now+60000},validity:()=>true}
  const context={db,owner:'unowned-fixture-controller',gateway:{peer,pin:peer.principal},
    task,router,system,input,quote:()=>{throw Error('unexpected quote')},policyHash:()=>canonicalHash(router)}
  const bridge=new FormalHostBridge({currentMail:()=>null,currentModel:()=>({bindingSHA256:scope,expiresAt:now+30000,context,routerSHA256:canonicalHash(router)})})
  await assert.rejects(bridge.routeExistingClientModel(lease),e=>e.reason==='missing-router-reservation')
  assert.equal(calls,0)
  assert.equal(db.statement("SELECT count(*) AS n FROM events WHERE kind IN ('router_intent','budget_reserved','router_usage_v2')").get().n,0)
  assert.equal(db.get(task.id).routerIntent,undefined)
})

test('final native read authority callback replacement and revocation cannot disclose digest or revive lease',t=>{
 for(const mode of ['replace','revoke']){
   const f=fixture(t);f.insert('completed','{"message":{"id":"local-fixture"}}')
   let checks=0,alive=true
   const lease={...f.lease,validity:()=>alive}
   const source={currentModel:()=>null,currentMail:null}
   const current=()=>{if(++checks===4){if(mode==='replace')source.currentMail=()=>f.g;else alive=false}return f.g}
   source.currentMail=current
   const bridge=new FormalHostBridge(source)
   assert.equal(bridge.observeMail(lease,f.i).nativeState,'unavailable',mode)
   source.currentMail=current;alive=true
   assert.equal(bridge.observeMail(lease,f.i).nativeState,'unavailable','observed revocation cannot revive')
 }
})
async function paidFixture(t, mode){
 const {pathToFileURL}=await import('node:url')
 const sourceRoot=process.env.ORCA_FORMAL_FIXTURE_CLIENT
 const {Store}=await import(pathToFileURL(join(sourceRoot,'outputs','orca-super-agent','controller-store.mjs')).href)
 const dir=mkdtempSync(join(tmpdir(),'orca-formal-paid-fixture-'));const db=new Store(dir)
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const owner='fixture-controller';db.acquire(owner);const created=db.create('local synthetic routing target')
 db.change(created.id,row=>{row.state='routing'})
 const task=db.get(created.id)
 const b={...fixture(t).b,taskId:task.id,runVersion:task.version,attempt:task.attempt+1,queueScope:db.queueIdentity()}
 const scope=canonicalHash(b);let calls=0,capabilities=0,triggered=false,active=true
 const expiry=Date.now()+20000
 const router={contract:'orca.contract/v2',provider:'fixture-provider',model:'fixture-model',modelVersion:'r1',endpoint:'https://model.invalid/route',retention:'none',maxCalls:1,maxCostMicros:5,accountId:'fixture-account',authorizationId:'fixture-authorization',authorizationExpiresAt:expiry}
 const peer={principal:{receiverId:'fixture-provider-rx',runtimeId:'fixture-provider-runtime',queueScope:b.queueScope},registeredKinds:['model.route'],
 read:async()=>null,capability:async i=>{capabilities++;return {protocol:'orca.contract/v2',receiverId:i.receiverId,runtimeId:i.runtimeId,queueScope:i.queueScope,kind:i.kind,targetSHA256:i.targetSHA256,conditional:true,durableKey:true,operationStatus:true}},
 mutate:async()=>{calls++;return null},status:async()=>null}
 const quote={blocked:false,wouldBlock:false,units:1},system='local test only',input={}
 const auth={accountId:router.accountId,authorizationId:router.authorizationId,authorizationExpiresAt:expiry,provider:router.provider,model:router.model,modelVersion:router.modelVersion,endpointSHA256:bytesHash(router.endpoint),retention:router.retention,maxCalls:router.maxCalls,maxCostMicros:router.maxCostMicros,receiverId:peer.principal.receiverId,runtimeId:peer.principal.runtimeId,queueScope:peer.principal.queueScope,budgetSHA256:b.budgetSHA256,quoteSHA256:canonicalHash(quote),contentSHA256:bytesHash(JSON.stringify({system,input}))}
 const lease={source:'super',actor:b.superId,scope,grant:{binding:b,actions:['model'],modelId:'fixture-model',expires:Date.now()+60000,...(mode==='missing'?{}:{modelAuthorization:auth})},validity:()=>active}
 const ctx={db,owner,gateway:{peer,pin:peer.principal},task,router,system,input,quote:()=>quote,policyHash:()=>canonicalHash(router)}
 const g={bindingSHA256:scope,expiresAt:mode.endsWith('-expiry')?Date.now()+500:expiry,context:ctx,routerSHA256:canonicalHash(router)}
 const source={currentMail:()=>null,currentModel:null}
 const current=()=>{
   const stack=new Error().stack??''
   if(!triggered&&mode.endsWith('-expiry')&&stack.includes(mode==='capability-expiry'?'Object.capability':'Object.mutate')){
     triggered=true;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.max(0,g.expiresAt-Date.now()+10))
     assert.ok(Date.now()>=g.expiresAt,'real registration expiry crossed inside callback')
   }
   if(!triggered&&mode==='capability'&&stack.includes('Object.capability')){
     triggered=true;source.currentModel=()=>g
   }
   if(!triggered&&mode==='mutate'&&stack.includes('Object.mutate')){
     triggered=true;source.currentModel=()=>g
   }
   if(!triggered&&mode==='lease'&&stack.includes('Object.mutate')){
     triggered=true;active=false
   }
   return g
 }
 source.currentModel=current
 return {db,task,lease,source,bridge:new FormalHostBridge(source),current,restore:()=>{source.currentModel=current;active=true},renewFixtureOnly:()=>{g.expiresAt=Date.now()+5000},
 get counts(){return {calls,capabilities,triggered}}}
}
test('model source cannot self-authorize an account absent independent owner budget binding',async t=>{
 const f=await paidFixture(t,'missing')
 await assert.rejects(async()=>f.bridge.routeExistingClientModel(f.lease),/Independent current model authority required/)
 assert.equal(f.counts.calls,0);assert.equal(f.counts.capabilities,0)
 assert.equal(f.db.statement("SELECT count(*) AS n FROM events WHERE kind IN ('budget_reserved','router_intent','router_usage_v2')").get().n,0)
})
for(const mode of ['capability','mutate','lease'])test('current model callback '+mode+' cannot cross effect or revive after restore',async t=>{
 const f=await paidFixture(t,mode)
 await assert.rejects(async()=>f.bridge.routeExistingClientModel(f.lease))
 assert.equal(f.counts.triggered,true)
 assert.equal(f.counts.calls,0)
 if(mode==='capability')assert.equal(f.counts.capabilities,0)
 f.restore()
 await assert.rejects(async()=>f.bridge.routeExistingClientModel(f.lease),/Independent current model authority required/)
 assert.equal(f.counts.calls,0)
})

test('independent model terms cannot be substituted by same gateway/context',async t=>{
 for(const [field,value] of [['accountId','different-account'],['authorizationId','different-auth'],['maxCostMicros',6],
   ['receiverId','different-provider-receiver'],['budgetSHA256','0'.repeat(64)],['contentSHA256','2'.repeat(64)]]){
  const f=await paidFixture(t,'mismatch')
  f.lease.grant.modelAuthorization[field]=value
  await assert.rejects(async()=>f.bridge.routeExistingClientModel(f.lease),/Independent current model authority required/,field)
  assert.equal(f.counts.calls,0);assert.equal(f.counts.capabilities,0)
  assert.equal(f.db.statement("SELECT count(*) AS n FROM events WHERE kind IN ('budget_reserved','router_intent','router_usage_v2')").get().n,0)
 }
 const quoted=await paidFixture(t,'mismatch')
 quoted.lease.grant.modelAuthorization.quoteSHA256='1'.repeat(64)
 await assert.rejects(async()=>quoted.bridge.routeExistingClientModel(quoted.lease))
 assert.equal(quoted.counts.capabilities,0);assert.equal(quoted.counts.calls,0)
 assert.equal(quoted.db.statement("SELECT count(*) AS n FROM events WHERE kind IN ('budget_reserved','router_intent','router_usage_v2')").get().n,0)
})
test('real shorter native registration expiry crossed inside final callback cannot disclose digest or renew old lease',t=>{
 const f=fixture(t);f.insert('completed','{"message":{"id":"local-fixture"}}')
 f.g.expiresAt=Date.now()+250
 let checks=0,crossed=false
 const source={currentModel:()=>null,currentMail:()=>{
   if(++checks===4){
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.max(0,f.g.expiresAt-Date.now()+10))
    crossed=Date.now()>=f.g.expiresAt
   }
   return f.g
 }}
 const bridge=new FormalHostBridge(source)
 const observed=bridge.observeMail(f.lease,f.i)
 assert.equal(crossed,true);assert.equal(observed.nativeState,'unavailable');assert.equal(observed.receiptSHA256,undefined)
 f.g.expiresAt=Date.now()+5000
 assert.equal(bridge.observeMail(f.lease,f.i).nativeState,'unavailable')
})
for(const mode of ['capability-expiry','mutate-expiry'])test('real shorter model registration expiry crossed inside '+mode+' cannot authorize transport or revive',async t=>{
 const f=await paidFixture(t,mode)
 await assert.rejects(async()=>f.bridge.routeExistingClientModel(f.lease))
 assert.equal(f.counts.triggered,true)
 assert.equal(f.counts.calls,0)
 if(mode==='capability-expiry')assert.equal(f.counts.capabilities,0)
 f.renewFixtureOnly()
 await assert.rejects(async()=>f.bridge.routeExistingClientModel(f.lease),/Independent current model authority required/)
 assert.equal(f.counts.calls,0)
})