import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as nodeModule from 'node:module'
import { existsSync,mkdtempSync,unlinkSync,rmdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Run with pinned Node 24 --experimental-transform-types --test.
// Real upstream DB methods. The grant source and terminal identity are explicitly
// unsigned local test fixtures, not a production registration/authorization.
nodeModule.registerHooks?.({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){
  for(const candidate of [specifier+'.ts',specifier+'/index.ts']){
   const url=new URL(candidate,context.parentURL)
   if(existsSync(url))return next(url.href,context)
  }
 }
 return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {readOriginalNativeMutation}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-original-native-read.ts')
const {hashCanonical}=await import('../../../src/main/runtime/rpc/orchestration/mutations/orchestration-mutation-receipt.ts')
const h=value=>createHash('sha256').update(value).digest('hex')
const key={receiverId:'receiver_fixture',queueScope:'queue_fixture',runtimeId:'runtime_fixture',operationId:'operation_fixture',dispatchKey:'dispatch_fixture',requestSHA256:h('exact original V2 wire')}
const callerFingerprint=h('fixture caller'),requestId='request_fixture'
const method='orchestration.workerStop',payloadHash=hashCanonical({method,params:{dispatch:'ctx_fixture'}})
function setup({local=true,method:method0=method,payloadHash:hash0=payloadHash,dispatch=null,path=':memory:'}={}){
 const db=new OrchestrationDb(path)
 if(local)db.db.prepare('INSERT INTO mutation_caller_identities (transport,caller_fingerprint) VALUES (?,?)').run('local_authenticated_transport',callerFingerprint)
 const grant={key,epoch:1,expiresAt:Date.now()+120000,ownerProofSHA256:h('UNSIGNED test grant only'),callerFingerprint,method:method0,requestId,payloadHash:hash0,dispatch}
 const install=()=>db.db.prepare('INSERT OR REPLACE INTO super_agent_native_original_read_grants(identity,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(canonicalRunV2(key),grant.epoch,grant.expiresAt,canonicalRunV2(grant))
 install()
 let runtimeGetterCalls=0
 const context={runtimeId:key.runtimeId,db:db.db}
 for(const name of ['getRuntimeId','getOrchestrationDb','getExistingOrchestrationDb','getLiveTerminalPaneKey','getTerminalProcessIncarnation','getTerminalWorktreeIdForHandle','getLivePtyForHandle','issuePtyHandle','setPtyHandle','deliverPendingMessagesForPty']) {
  Object.defineProperty(context,name,{get(){runtimeGetterCalls++;throw Error('forbidden runtime getter: '+name)}})
 }
 const source={current:()=>grant}
 const read=input=>readOriginalNativeMutation(context,input??key,source)
 const identity=()=>({callerFingerprint,requestId,method:grant.method,payloadHash:grant.payloadHash})
 const changes=()=>db.db.prepare('SELECT total_changes() AS n').get().n
 return {db,grant,install,context,source,read,identity,changes,runtimeGetterCalls:()=>runtimeGetterCalls,close:()=>db.close()}
}
function readNoChanges(a,fn=()=>a.read()){
 const before=a.changes(), forbidden=['getMutationReceipt','getLocalMutationCallerFingerprint','getOrCreateLocalMutationCallerFingerprint','getDispatchContextById','getWorkerDispatch','getFederatedDispatch','getWorkerTerminalResourceByOwner','listHelperDispatchIds']
 const originals=forbidden.map(name=>[name,a.db[name]])
 let domainCalls=0
 for(const [name] of originals)a.db[name]=()=>{domainCalls++;throw Error('forbidden domain cache getter: '+name)}
 try {
  const r=fn()
  assert.equal(a.changes(),before,'diagnostic never writes DB')
  assert.equal(a.runtimeGetterCalls(),0,'never access runtime/PTY identity getters')
  assert.equal(domainCalls,0,'never access domain/cache methods')
  assert.equal(r.state,'unknown')
  return r
 }finally{for(const [name,original] of originals)a.db[name]=original}
}
test('absent source and local identity never mints caller or exposes a fabricated registration',()=>{
 const a=setup({local:false})
 try{
  assert.equal(readNoChanges(a,()=>readOriginalNativeMutation(a.context,key,undefined)).reason,'denied-or-unavailable')
  assert.equal(readNoChanges(a).reason,'denied-or-unavailable')
  assert.equal(a.db.db.prepare('SELECT count(*) AS n FROM mutation_caller_identities').get().n,0)
 }finally{a.close()}
})
test('authorized absent original is UNKNOWN; never a negative receipt',()=>{
 const a=setup()
 try{
  assert.deepEqual(readNoChanges(a),{state:'unknown',reason:'native-absent'})
  assert.equal(a.db.getMutationReceipt(callerFingerprint,requestId),undefined)
 }finally{a.close()}
})
test('unpinned pending workerStop remains minimal UNKNOWN despite the native resumable route',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  const old=a.db.getMutationReceipt(callerFingerprint,requestId)
  const r=readNoChanges(a)
  assert.deepEqual(r,{state:'unknown',reason:'native-pending'})
  assert.deepEqual(a.db.getMutationReceipt(callerFingerprint,requestId),old)
  assert.ok(!Object.hasOwn(r,'native'))
 }finally{a.close()}
})
test('native completed non-worker receipt remains UNKNOWN with a bound diagnostic digest, not applied or retry permission',()=>{
 const a=setup({method:'orchestration.runCreate',payloadHash:hashCanonical({method:'orchestration.runCreate',params:{from:'term_fixture'}})})
 try{
  a.db.beginMutationReceipt(a.identity())
  const receipt=JSON.stringify({state:'stopped',mutation:{requestId,replayed:false},privateText:'NOT returned'})
  a.db.completeMutationReceipt({...a.identity(),receipt})
  const r=readNoChanges(a)
  assert.equal(r.reason,'native-completed-not-v2-proof');assert.equal(r.native.receiptSHA256,h(receipt))
  assert.ok(!JSON.stringify(r).includes('privateText'))
  assert.ok(!Object.hasOwn(r,'proof'))
 }finally{a.close()}
})
test('foreign caller/request mapping, revoked/expired grant, wrong native method or payload all deny without writes',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  assert.equal(readNoChanges(a,()=>a.read({...key,requestSHA256:h('other')})).reason,'denied-or-unavailable')
  a.grant.payloadHash=h('different');a.install()
  assert.equal(readNoChanges(a).reason,'native-mismatch')
  a.grant.payloadHash=payloadHash;a.grant.method='orchestration.workerRelease';a.install()
  assert.equal(readNoChanges(a).reason,'native-mismatch')
  a.grant.method=method;a.grant.callerFingerprint=h('foreign');a.install()
  assert.equal(readNoChanges(a).reason,'denied-or-unavailable')
  a.grant.callerFingerprint=callerFingerprint;a.install()
  a.db.db.prepare('UPDATE super_agent_native_original_read_grants SET revoked=1').run()
  assert.equal(readNoChanges(a).reason,'denied-or-unavailable')
  a.grant.expiresAt=Date.now()-1;a.install()
  assert.equal(readNoChanges(a).reason,'denied-or-unavailable')
 }finally{a.close()}
})
test('terminal prompt requires full original base+incarnation hash, not recomputed base hash',()=>{
 const a=setup({method:'terminal.send',payloadHash:h('base')+':'+h('incarnation')})
 try{
  a.db.beginMutationReceipt(a.identity())
  assert.equal(readNoChanges(a).reason,'native-pending')
  a.grant.payloadHash=h('base');a.install()
  assert.equal(readNoChanges(a).reason,'denied-or-unavailable')
 }finally{a.close()}
})
test('malformed and generic settled receipts without exact mutation request identity never get a completed diagnostic',()=>{
 const a=setup({method:'orchestration.runCreate',payloadHash:hashCanonical({method:'orchestration.runCreate',params:{from:'term_fixture'}})})
 try{
  a.db.beginMutationReceipt(a.identity())
  for(const receipt of ['broken JSON','{}',JSON.stringify({mutation:{requestId:'wrong'}})]){
   a.db.completeMutationReceipt({...a.identity(),receipt})
   assert.equal(readNoChanges(a).reason,'native-mismatch')
  }
 }finally{a.close()}
})
test('real workerStart atomic acceptance checkpoint binds raw dispatch/worker, no worker-show settlement',()=>{
 const a=setup({method:'orchestration.workerStart',payloadHash:hashCanonical({method:'orchestration.workerStart',params:{from:'term_parent'}})})
 try{
  const run=a.db.createRun({objective:'fixture',coordinatorHandle:'term_parent',coordinatorPaneKey:'pane_parent',coordinatorOrcaSessionId:null})
  const task=a.db.createTask({runId:run.id,spec:'fixture work'})
  const accepted=a.db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:Number.MAX_SAFE_INTEGER,mutationReceipt:a.identity()})
  a.db.prepareStartingWorkerAuthority({dispatchId:accepted.dispatch.id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'pty:inc_fixture',worktreeId:'repo::fixture',effects:[],setupState:'ready',terminalOwnership:'external'})
  const dispatch=a.db.getDispatchContextById(accepted.dispatch.id),worker=a.db.getWorkerDispatch(dispatch.id)
  a.grant.dispatch={dispatchId:dispatch.id,runId:dispatch.run_id,taskId:dispatch.task_id,contractVersion:dispatch.contract_version,consumerGeneration:dispatch.consumer_generation,terminalHandle:dispatch.assignee_handle,paneKey:dispatch.assignee_pane_key,orcaSessionId:dispatch.assignee_orca_session_id,processIncarnation:dispatch.process_incarnation,worktreeId:worker.worktree_id,workerRuntimeEpoch:worker.runtime_epoch}
  a.install()
  const pending=readNoChanges(a)
  assert.equal(pending.reason,'native-pending');assert.equal(pending.dispatch.id,dispatch.id);assert.equal(pending.dispatch.persistedOriginalIdentity,'matched');assert.equal(pending.dispatch.liveProcess,'not-observed')
  assert.equal(pending.dispatch.workerState,'starting');assert.equal(a.db.getWorkerDispatch(dispatch.id).state,'starting')
  // Even an exact stored process identity provides no live process observation.
  const missing=readNoChanges(a)
  assert.equal(missing.reason,'native-pending');assert.equal(missing.dispatch.liveProcess,'not-observed');assert.ok(!Object.hasOwn(missing.dispatch,'liveOriginalBinding'))
  assert.equal(missing.state,'unknown','missing process is not proof of exit')
  a.db.completeMutationReceipt({...a.identity(),receipt:JSON.stringify({dispatchId:dispatch.id,mutation:{requestId,replayed:false}})})
  assert.equal(readNoChanges(a).reason,'native-completed-not-v2-proof')
  a.db.db.prepare('UPDATE dispatch_contexts SET consumer_generation=consumer_generation+1 WHERE id=?').run(dispatch.id)
  assert.equal(readNoChanges(a).reason,'native-mismatch')
 }finally{a.close()}
})
test('actual helper lineage is queried from the original dispatch only and never converted to stop proof',()=>{
 const a=setup({method:'orchestration.workerStart',payloadHash:hashCanonical({method:'orchestration.workerStart',params:{from:'term_parent'}})})
 try{
  const run=a.db.createRun({objective:'fixture',coordinatorHandle:'term_parent',coordinatorPaneKey:'pane_parent',coordinatorOrcaSessionId:null})
  const task=a.db.createTask({runId:run.id,spec:'root work'})
  const accepted=a.db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:Number.MAX_SAFE_INTEGER,mutationReceipt:a.identity()})
  a.db.prepareStartingWorkerAuthority({dispatchId:accepted.dispatch.id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'pty:inc_fixture',worktreeId:'repo::fixture',effects:[],setupState:'ready',terminalOwnership:'external'})
  a.db.markWorkerDispatchReady(accepted.dispatch.id)
  const dispatch=a.db.getDispatchContextById(accepted.dispatch.id),worker=a.db.getWorkerDispatch(dispatch.id)
  a.grant.dispatch={dispatchId:dispatch.id,runId:dispatch.run_id,taskId:dispatch.task_id,contractVersion:dispatch.contract_version,consumerGeneration:dispatch.consumer_generation,terminalHandle:dispatch.assignee_handle,paneKey:dispatch.assignee_pane_key,orcaSessionId:dispatch.assignee_orca_session_id,processIncarnation:dispatch.process_incarnation,worktreeId:worker.worktree_id,workerRuntimeEpoch:worker.runtime_epoch}
  a.install()
  const helperTask=a.db.createTask({runId:run.id,spec:'helper work'})
  const helper=a.db.createStartingWorkerDispatch({taskId:helperTask.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'terminal',handle:dispatch.assignee_handle,paneKey:dispatch.assignee_pane_key,processIncarnation:dispatch.process_incarnation},maxDepth:Number.MAX_SAFE_INTEGER,requiredCreatorDispatchId:dispatch.id})
  assert.equal(helper.dispatch.creator_dispatch_id,dispatch.id)
  const unrelatedTask=a.db.createTask({runId:run.id,spec:'unrelated work'})
  const unrelated=a.db.createStartingWorkerDispatch({taskId:unrelatedTask.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:Number.MAX_SAFE_INTEGER})
  const evidence=readNoChanges(a)
  assert.equal(evidence.reason,'native-pending');assert.equal(evidence.dispatch.persistedHelperListingComplete,true)
  assert.equal(evidence.dispatch.helpers.length,1)
  assert.equal(evidence.dispatch.helpers[0].id,helper.dispatch.id)
  assert.equal(evidence.dispatch.helpers[0].workerState,'starting')
  assert.notEqual(evidence.dispatch.helpers[0].id,unrelated.dispatch.id)
  assert.ok(!Object.hasOwn(evidence,'proof'))
 }finally{a.close()}
})
test('a current authority source lost after the read snapshot does not expose previous diagnostic',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  let calls=0
  const source={current:()=>++calls===1?a.grant:null}
  assert.equal(readNoChanges(a,()=>readOriginalNativeMutation(a.context,key,source)).reason,'denied-or-unavailable')
  assert.equal(calls,2)
 }finally{a.close()}
})
test('unpinned completed workerStop is minimal UNKNOWN, not a receipt digest',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  a.db.completeMutationReceipt({...a.identity(),receipt:JSON.stringify({dispatchId:'ctx_fixture',state:'stopped',mutation:{requestId,replayed:false}})})
  assert.deepEqual(readNoChanges(a),{state:'unknown',reason:'native-completed-not-v2-proof'})
 }finally{a.close()}
})
test('raw read can run on an already-open actual SQLite read-only connection without runtime initialization',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-original-read-')),path=join(dir,'read.db')
 const a=setup({path,method:'orchestration.runCreate',payloadHash:hashCanonical({method:'orchestration.runCreate',params:{from:'term_fixture'}})})
 let ro
 try{
  a.db.beginMutationReceipt(a.identity())
  a.db.completeMutationReceipt({...a.identity(),receipt:JSON.stringify({mutation:{requestId,replayed:false}})})
  a.close()
  ro=new DatabaseSync(path,{readOnly:true})
  const context=Object.freeze({runtimeId:key.runtimeId,db:ro})
  const before=ro.prepare('SELECT total_changes() AS n').get().n
  const evidence=readOriginalNativeMutation(context,key,a.source)
  assert.equal(evidence.reason,'native-completed-not-v2-proof')
  assert.equal(evidence.state,'unknown')
  assert.equal(ro.prepare('SELECT total_changes() AS n').get().n,before)
 }finally{
  ro?.close()
  try{a.close()}catch{}
  for(const n of ['read.db','read.db-wal','read.db-shm']){const p=join(dir,n);if(existsSync(p))unlinkSync(p)}
  rmdirSync(dir)
 }
})
test('lazy DB or runtimeId property getter is rejected without invoking either accessor',()=>{
 const a=setup()
 try{
  let getterCalls=0
  const lazy={get runtimeId(){getterCalls++;return key.runtimeId},get db(){getterCalls++;return a.db.db}}
  assert.equal(readNoChanges(a,()=>readOriginalNativeMutation(lazy,key,a.source)).reason,'denied-or-unavailable')
  assert.equal(getterCalls,0)
 }finally{a.close()}
})
test('raw helper traversal uses SQL LIMIT and returns no more than the 256 original descendants',()=>{
 const a=setup({method:'orchestration.workerStart',payloadHash:hashCanonical({method:'orchestration.workerStart',params:{from:'term_parent'}})})
 try{
  const run=a.db.createRun({objective:'fixture',coordinatorHandle:'term_parent',coordinatorPaneKey:'pane_parent',coordinatorOrcaSessionId:null})
  const root=a.db.createTask({runId:run.id,spec:'root work'})
  const accepted=a.db.createStartingWorkerDispatch({taskId:root.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:Number.MAX_SAFE_INTEGER,mutationReceipt:a.identity()})
  a.db.prepareStartingWorkerAuthority({dispatchId:accepted.dispatch.id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'pty:inc_fixture',worktreeId:'repo::fixture',effects:[],setupState:'ready',terminalOwnership:'external'})
  a.db.markWorkerDispatchReady(accepted.dispatch.id)
  const dispatch=a.db.getDispatchContextById(accepted.dispatch.id),worker=a.db.getWorkerDispatch(dispatch.id)
  a.grant.dispatch={dispatchId:dispatch.id,runId:dispatch.run_id,taskId:dispatch.task_id,contractVersion:dispatch.contract_version,consumerGeneration:dispatch.consumer_generation,terminalHandle:dispatch.assignee_handle,paneKey:dispatch.assignee_pane_key,orcaSessionId:dispatch.assignee_orca_session_id,processIncarnation:dispatch.process_incarnation,worktreeId:worker.worktree_id,workerRuntimeEpoch:worker.runtime_epoch}
  a.install()
  for(let i=0;i<258;i++){
   const helper=a.db.createTask({runId:run.id,spec:'helper fixture '+i})
   a.db.createStartingWorkerDispatch({taskId:helper.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'terminal',handle:dispatch.assignee_handle,paneKey:dispatch.assignee_pane_key,processIncarnation:dispatch.process_incarnation},maxDepth:Number.MAX_SAFE_INTEGER,requiredCreatorDispatchId:dispatch.id})
  }
  assert.equal(a.db.listHelperDispatchIds(dispatch.id).length,258)
  const prepare=a.db.db.prepare.bind(a.db.db); const limits=[]
  const instrumented={exec:sql=>a.db.db.exec(sql),prepare(sql){
   const statement=prepare(sql)
   if(!sql.includes('WHERE creator_dispatch_id=?'))return statement
   assert.ok(sql.includes('LIMIT ?'))
   return {all(...args){const max=args[1];assert.ok(max>0&&max<=257);const rows=statement.all(...args);assert.ok(rows.length<=max);limits.push(max);return rows}}
  }}
  const observed=readNoChanges(a,()=>readOriginalNativeMutation({runtimeId:key.runtimeId,db:instrumented},key,a.source))
  assert.equal(observed.reason,'native-pending')
  assert.equal(observed.dispatch.helpers.length,256)
  assert.equal(observed.dispatch.persistedHelperListingComplete,false)
  assert.ok(limits.length>0)
 }finally{a.close()}
})
test('a source revoked after the read snapshot exits is withheld at the additional return guard',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  let calls=0
  const source={current:()=>++calls<=2?a.grant:null}
  assert.equal(readNoChanges(a,()=>readOriginalNativeMutation(a.context,key,source)).reason,'denied-or-unavailable')
  assert.equal(calls,3)
 }finally{a.close()}
})
test('worker read without a pinned Dispatch never selects the native receipt payload column',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  a.db.completeMutationReceipt({...a.identity(),receipt:JSON.stringify({dispatchId:'ctx_fixture',mutation:{requestId,replayed:false},body:'private payload'})})
  const prepare=a.db.db.prepare.bind(a.db.db)
  let restricted=0
  const connection={exec:sql=>a.db.db.exec(sql),prepare(sql){
   if(sql.includes('FROM mutation_receipts WHERE')){assert.ok(sql.includes('NULL AS receipt'));restricted++}
   return prepare(sql)
  }}
  assert.deepEqual(readNoChanges(a,()=>readOriginalNativeMutation({runtimeId:key.runtimeId,db:connection},key,a.source)),{state:'unknown',reason:'native-completed-not-v2-proof'})
  assert.equal(restricted,1)
 }finally{a.close()}
})
test('opaque unpinned worker receipt body cannot affect the minimal UNKNOWN answer even if malformed',()=>{
 const a=setup()
 try{
  a.db.beginMutationReceipt(a.identity())
  a.db.completeMutationReceipt({...a.identity(),receipt:'malformed OPAQUE unpinned receipt'})
  const result=readNoChanges(a)
  assert.deepEqual(result,{state:'unknown',reason:'native-completed-not-v2-proof'})
  assert.ok(!Object.hasOwn(result,'native'))
  assert.ok(!Object.hasOwn(result,'proof'))
 }finally{a.close()}
})

test('private original read returns the actual native entry checkpoint after reopen, never a physical verdict',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-entry-')), dbPath=join(dir,'entry.sqlite')
 let a
 try {
  a=setup({path:dbPath,method:'orchestration.workerStart',payloadHash:h('fixture start payload')})
  const run=a.db.createRun({objective:'fixture',coordinatorHandle:'term_f',coordinatorPaneKey:'pane_f',coordinatorOrcaSessionId:null})
  const task=a.db.createTask({runId:run.id,spec:'fixture'})
  const id=a.db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:2,mutationReceipt:a.identity()}).dispatch.id
  a.db.prepareStartingWorkerAuthority({dispatchId:id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'pty:fixture',worktreeId:'work::fixture',effects:[],setupState:'ready',terminalOwnership:'external'})
  a.db.markWorkerDispatchReady(id)
  const d=a.db.getDispatchContextById(id),w=a.db.getWorkerDispatch(id)
  const pin={dispatchId:id,runId:d.run_id,taskId:d.task_id,contractVersion:d.contract_version,consumerGeneration:d.consumer_generation,terminalHandle:d.assignee_handle,paneKey:d.assignee_pane_key,orcaSessionId:d.assignee_orca_session_id,processIncarnation:d.process_incarnation,worktreeId:w.worktree_id,workerRuntimeEpoch:w.runtime_epoch}
  a.grant.dispatch=pin;a.install()
  assert.deepEqual(readNoChanges(a).nativeEntry,{phase:'start-claimed',physicalOutcome:'unknown'})
  const stop={callerFingerprint,requestId:'stop_fixture',method:'orchestration.workerStop',payloadHash:h('fixture stop payload')}
  a.db.beginMutationReceipt(stop)
  assert.equal(a.db.beginWorkerStop(id,key.runtimeId,stop).disposition,'stopping')
  a.grant.requestId=stop.requestId;a.grant.method=stop.method;a.grant.payloadHash=stop.payloadHash;a.install()
  assert.deepEqual(readNoChanges(a).nativeEntry,{phase:'stop-fenced',physicalOutcome:'unknown'})
  const grant=structuredClone(a.grant)
  a.close();a=null
  const reopened=new OrchestrationDb(dbPath)
  try{
   const read=(g)=>readOriginalNativeMutation({runtimeId:key.runtimeId,db:reopened.db},key,{current:()=>g})
   const result=read(grant)
   assert.deepEqual(result.nativeEntry,{phase:'stop-fenced',physicalOutcome:'unknown'})
   assert.equal(result.state,'unknown');assert.equal(result.reason,'native-pending')
   assert.ok(!Object.hasOwn(result,'proof')&&!Object.hasOwn(result,'retrySafe'))
   const wrong={...grant,dispatch:{...pin,processIncarnation:'foreign'}}
   assert.ok(!Object.hasOwn(read(wrong),'nativeEntry'))
   assert.ok(!Object.hasOwn(read(null),'nativeEntry'))
  }finally{reopened.close()}
 }finally{a?.close();for(const name of ['','-shm','-wal']){const file=dbPath+name;if(existsSync(file))unlinkSync(file)}rmdirSync(dir)}
})

test('a failure recording native entry rolls back the dispatch claim and the real stop fence',()=>{
 const a=setup({method:'orchestration.workerStart',payloadHash:h('atomic start')})
 try{
  const run=a.db.createRun({objective:'entry transaction',coordinatorHandle:'term_fixture',coordinatorPaneKey:'pane_fixture',coordinatorOrcaSessionId:null})
  const task=a.db.createTask({runId:run.id,spec:'work'})
  const start=()=>a.db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:2,mutationReceipt:a.identity()})
  const fault=()=>a.db.db.exec("CREATE TEMP TRIGGER audit_fault BEFORE INSERT ON native_worker_entry_checkpoints BEGIN SELECT RAISE(ABORT,'fixture entry failure'); END")
  const clear=()=>a.db.db.exec('DROP TRIGGER audit_fault')
  fault();assert.throws(start,/fixture entry failure/);clear()
  assert.equal(a.db.getMutationReceipt(callerFingerprint,requestId),undefined)
  assert.equal(a.db.getTask(task.id).status,'ready')
  assert.equal(a.db.db.prepare('SELECT count(*) AS n FROM worker_dispatches').get().n,0)
  const id=start().dispatch.id
  a.db.prepareStartingWorkerAuthority({dispatchId:id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'pty:fixture',worktreeId:'work::fixture',effects:[],setupState:'ready',terminalOwnership:'external'})
  a.db.markWorkerDispatchReady(id)
  const m={callerFingerprint,requestId:'stop_rollback',method:'orchestration.workerStop',payloadHash:h('stop payload')}
  a.db.beginMutationReceipt(m);fault()
  assert.throws(()=>a.db.beginWorkerStop(id,key.runtimeId,m),/fixture entry failure/)
  clear()
  assert.equal(a.db.getWorkerDispatch(id).state,'ready')
  assert.equal(a.db.getDispatchContextById(id).capability_revoked_at,null)
  assert.equal(a.db.db.prepare('SELECT count(*) AS n FROM native_worker_entry_checkpoints WHERE request_id=?').get(m.requestId).n,0)
 }finally{a.close()}
})
test('absent, foreign-mutation, and implicit helper stop requests do not acquire entry evidence',()=>{
 const a=setup({method:'orchestration.workerStart',payloadHash:h('start payload')})
 try{
  const r=a.db.createRun({objective:'entry identity',coordinatorHandle:'term_fixture',coordinatorPaneKey:'pane_fixture',coordinatorOrcaSessionId:null})
  for(const kind of ['absent','mismatched','not-local','helper']){
   const t=a.db.createTask({runId:r.id,spec:'local fixture'})
   const id=a.db.createStartingWorkerDispatch({taskId:t.id,startOptions:{},runtimeEpoch:key.runtimeId,creator:{kind:'system'},maxDepth:2}).dispatch.id
   a.db.prepareStartingWorkerAuthority({dispatchId:id,handle:'term_'+kind,paneKey:'pane_'+kind,processIncarnation:'pty:'+kind,worktreeId:'workspace::'+kind,effects:[],setupState:'ready',terminalOwnership:'external'})
   a.db.markWorkerDispatchReady(id)
   const m={callerFingerprint:kind==='not-local'?h('foreign caller'):callerFingerprint,requestId:'stop_'+kind,method:'orchestration.workerStop',payloadHash:h('original stop payload')}
   if(kind!=='absent')a.db.beginMutationReceipt(m)
   a.db.beginWorkerStop(id,key.runtimeId,kind==='helper'?undefined:kind==='mismatched'?{...m,payloadHash:h('other payload')}:m)
   assert.equal(a.db.getWorkerDispatch(id).state,'stopping','unqualified diagnostic never changes legacy stop')
   assert.equal(a.db.db.prepare('SELECT count(*) AS n FROM native_worker_entry_checkpoints WHERE request_id=?').get(m.requestId).n,0)
  }
 }finally{a.close()}
})
