import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync,existsSync,unlinkSync,rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'

// Run with the pinned Node 24: node --experimental-transform-types --test
// config/scripts/test-runtime/native-v2-owner-local.test.mjs
registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL) {
    for (const path of [specifier + '.ts', specifier + '/index.ts']) {
      const url = new URL(path, context.parentURL)
      if (existsSync(url)) return next(url.href, context)
    }
  }
  return next(specifier, context)
}})
const { OrchestrationDb } = await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const { RuntimeMessageWaiters } = await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
const { nativeRuntimeRunCreateV2 } = await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-owner.ts')
const { canonicalRunV2 } = await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')

// Actual upstream DB and RuntimeMessageWaiters. Authorization and live terminal
// identity below are test fixtures. This does not provision a trusted signer or
// register a native host, and never contacts an external endpoint.
const h=v=>createHash('sha256').update(v).digest('hex')
const d=v=>h(canonicalRunV2(v))
const callerFingerprint=h('UNSIGNED local owner test caller only'),caller={callerFingerprint,epoch:1}
const principal={receiverId:'receiver_owner_fixture',queueScope:'queue_owner_fixture',runtimeId:'runtime_owner_fixture'}
const handle='term_fixture',pane='pane_fixture',incarnation='pty:owner-incarnation',workspace='repo::local-fixture'
function fixture(){
 const operationId='op_1-run.create',target={scope:'initial-supervision',handle,objective:'Local Super-agent durable worker management [orca-supervision:op_1]',operationId:'op_1'}
 const argv=['orchestration','run-create','--from',handle,'--objective',target.objective],content=Buffer.from(JSON.stringify(argv))
 const body={protocol:'receiver-envelope/v2',...principal,kind:'run.create',taskId:'coordinator',runVersion:1,attempt:1,launchToken:operationId,operationId,dispatchKey:operationId,grantSHA256:d(['fixture-grant']),budgetSHA256:d(null),targetSHA256:d(target),resourceSHA256:d(['coordinator','initial-supervision']),argumentsSHA256:h(JSON.stringify(argv)),contentSHA256:h(content),contextSHA256:d(['run.create',operationId,target,['coordinator','initial-supervision']])}
 const grant={principal,callerFingerprint,grantSHA256:body.grantSHA256,target,coordinator:{terminalHandle:handle,paneKey:pane,orcaSessionId:null},epoch:1,expiresAt:Date.now()+120000,ownerProofSHA256:d('fixture unsigned test ONLY'),processIncarnation:incarnation,workspaceId:workspace}
 return {intent:{...body,requestSHA256:d(body)},packet:{argv,content,target},grant}
}
function setup(path=':memory:',initialize=true){
 const db=new OrchestrationDb(path),waiters=new RuntimeMessageWaiters(),f=fixture()
 if(initialize)db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',callerFingerprint)
 if(initialize)db.db.prepare('INSERT INTO super_agent_run_v2_owner_grants(principal,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(canonicalRunV2(principal),f.grant.epoch,f.grant.expiresAt,canonicalRunV2(f.grant))
 else f.grant=JSON.parse(db.db.prepare('SELECT body FROM super_agent_run_v2_owner_grants WHERE principal=?').get(canonicalRunV2(principal)).body)
 let observedPane=pane,observedIncarnation=incarnation,observedWorkspace=workspace,calls=0,hook=()=>{}
 const runtime={
  getOrchestrationDb:()=>db,getRuntimeId:()=>principal.runtimeId,
  getLiveTerminalPaneKey:()=>observedPane,getTerminalProcessIncarnation:()=>observedIncarnation,
  getTerminalWorktreeIdForHandle:()=>observedWorkspace,
  captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)
 }
 const source={current:()=>{hook(++calls);return f.grant}}
 const port=nativeRuntimeRunCreateV2(runtime,source,caller)
 return {db,waiters,f,runtime,port,source,hook:fn=>hook=fn,remint:()=>observedIncarnation='pty:new-process',pane:()=>observedPane='new-pane',workspace:()=>observedWorkspace='repo::other',
  close(){for(const key of [...waiters.map.keys()])waiters.cancel(key);db.close()}}
}
function n(db,table){return db.db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n}
function assertNoCancellation(a){
 assert.ok(a.waiters.has(handle),'old waiter remains, no unsafe cancellation')
 assert.equal(n(a.db,'super_agent_run_v2_waiter_lifecycle'),0)
 assert.equal(a.db.db.prepare('SELECT reconciliation FROM super_agent_run_v2_receipts').get()?.reconciliation,'entered')
}
function tmp(){const dir=mkdtempSync(join(tmpdir(),'orca-native-owner-'));return {dir,path:join(dir,'run.db')}}
function clean(dir){for(const file of ['run.db','run.db-wal','run.db-shm']){const p=join(dir,file);if(existsSync(p))unlinkSync(p)}rmdirSync(dir)}
const childMode=process.argv[2]
if(childMode==='try-revoke-locked'){
 const sql=new DatabaseSync(process.argv[3])
 try{
  sql.exec('PRAGMA busy_timeout=0')
  assert.throws(()=>sql.prepare('UPDATE super_agent_run_v2_owner_grants SET revoked=1 WHERE principal=?').run(canonicalRunV2(principal)),/locked|busy/i)
 }finally{sql.close()}
 process.exit(0)
}
if(childMode==='crash-after-cancel'||childMode==='crash-after-ledger'){
 const a=setup(process.argv[3])
 if(childMode==='crash-after-cancel'){
  const capture=a.runtime.captureMessageWaiterCancellation
  a.runtime.captureMessageWaiterCancellation=(address)=>{
   const cancel=capture(address)
   return ()=>{assert.equal(cancel(),1);process.exit(86)}
  }
 }else{
  const prepare=a.db.db.prepare.bind(a.db.db)
  a.db.db.prepare=sql=>sql.includes("SET ready=1,reconciliation='ready'")?{run(){process.exit(87)}}:prepare(sql)
 }
 a.waiters.wait(handle,{timeoutMs:60000})
 const owner=nativeRuntimeRunCreateV2(a.runtime,a.source,caller)
 owner.admit(a.f.intent,undefined,a.f.packet)
 assert.fail('expected crash boundary')
}
if(childMode==='rebind'||childMode==='revoke'||childMode==='current-run'){
 const db=new OrchestrationDb(process.argv[3])
 try{
  if(childMode==='revoke')db.db.prepare('UPDATE super_agent_run_v2_owner_grants SET revoked=1 WHERE principal=?').run(canonicalRunV2(principal))
  else if(childMode==='rebind'){
   const runId=db.db.prepare('SELECT native_run_id FROM super_agent_run_v2_receipts').get().native_run_id
   const rebound=db.bindRun({runId,coordinatorHandle:'term_rebound',coordinatorPaneKey:'pane_rebound',coordinatorOrcaSessionId:null})
   assert.equal(rebound.coordinator_handle,'term_rebound')
  }else db.createRun({objective:'later original coordinator Run',coordinatorHandle:handle,coordinatorPaneKey:pane,coordinatorOrcaSessionId:null})
 }finally{db.close()}
 process.exit(0)
}
// Deterministically run a separate native SQLite writer after the outer
// persisted entry claim but before the actual owner obtains its guarded lock.
function injectAfterClaim(a,mode,path,additional){
 const prepare=a.db.db.prepare.bind(a.db.db)
 let intercepted=false
 a.db.db.prepare=(sql)=>{
  const stmt=prepare(sql)
  if(sql.includes("SET reconciliation='entered' WHERE")&&!intercepted){
   return {run(...args){
    const result=stmt.run(...args)
    assert.equal(Number(result.changes),1)
    intercepted=true
    if(mode){
      const child=spawnSync(process.execPath,['--no-warnings','--experimental-transform-types',fileURLToPath(import.meta.url),mode,path],{encoding:'utf8'})
      assert.equal(child.status,0,child.stderr)
    }
    additional?.()
    return result
   }}
  }
  return stmt
 }
 return ()=>assert.ok(intercepted,'must interleave after persisted entered claim')
}
test('unsigned/no registered grant source is unavailable even with a forged durable registration row',()=>{
 const a=setup()
 try{
  const noSource=nativeRuntimeRunCreateV2(a.runtime)
  assert.equal(noSource.capability(a.f.intent),null)
  assert.throws(()=>noSource.admit(a.f.intent,undefined,a.f.packet))
  assert.equal(n(a.db,'super_agent_run_v2_receipts'),0)
  assert.equal(n(a.db,'super_agent_run_v2_waiter_lifecycle'),0)
 }finally{a.close()}
})
test('real waiter owner cancels only captured native waiter, never a new same-handle waiter',async()=>{
 const a=setup()
 try{
  const old=a.waiters.wait(handle,{timeoutMs:60000})
  let later
  const check=injectAfterClaim(a,null,null,()=>{later=a.waiters.wait(handle,{timeoutMs:60000})})
  const reply=a.port.admit(a.f.intent,undefined,a.f.packet)
  check()
  assert.ok(reply)
  assert.equal(await old,'cancelled')
  assert.equal(a.waiters.get(handle).size,1)
  const row=a.db.db.prepare('SELECT * FROM super_agent_run_v2_waiter_lifecycle').get()
  assert.equal(row.cancelled_terminal,1);assert.equal(row.cancelled_dispatch,0)
  assert.equal(row.grant_epoch,1)
  assert.deepEqual(a.port.admit(a.f.intent,undefined,a.f.packet),reply)
  assert.equal(a.waiters.get(handle).size,1)
  assert.equal(n(a.db,'super_agent_run_v2_waiter_lifecycle'),1)
  a.waiters.cancel(handle)
  assert.equal(await later,'cancelled')
 }finally{a.close()}
})
test('real original dispatch routing cancels original captured dispatch waiter only',async()=>{
 const a=setup()
 try{
  const parent=a.db.createRun({objective:'original parent',coordinatorHandle:'term_parent',coordinatorPaneKey:'pane_parent',coordinatorOrcaSessionId:null})
  const task=a.db.createTask({runId:parent.id,spec:'work'})
  const dispatch=a.db.createDispatchContext({taskId:task.id,assigneeHandle:handle,assigneePaneKey:pane,processIncarnation:incarnation,creator:{kind:'system'},maxDepth:Number.MAX_SAFE_INTEGER})
  const address='dispatch:'+dispatch.id, old=a.waiters.wait(address,{timeoutMs:60000})
  let later
  const check=injectAfterClaim(a,null,null,()=>{later=a.waiters.wait(address,{timeoutMs:60000})})
  const reply=a.port.admit(a.f.intent,undefined,a.f.packet)
  check()
  assert.ok(reply)
  assert.equal(await old,'cancelled')
  assert.equal(a.waiters.get(address).size,1)
  assert.equal(a.db.db.prepare('SELECT cancelled_dispatch FROM super_agent_run_v2_waiter_lifecycle').get().cancelled_dispatch,1)
  a.waiters.cancel(address)
  assert.equal(await later,'cancelled')
 }finally{a.close()}
})
for(const mode of ['rebind','revoke','current-run']){
 test('separate real SQLite process '+mode+' after outer claim prevents the old waiter effect',async()=>{
  const {dir,path}=tmp(),a=setup(path)
  try{
   const old=a.waiters.wait(handle,{timeoutMs:60000})
   const check=injectAfterClaim(a,mode,path,()=>a.waiters.wait(handle,{timeoutMs:60000}))
   assert.equal(a.port.admit(a.f.intent,undefined,a.f.packet),null)
   check();assertNoCancellation(a);assert.equal(a.waiters.get(handle).size,2)
   assert.equal(n(a.db,'super_agent_run_v2_receipts'),1)
   // Status may reject stale grants/bindings; neither a null nor rejection allows replay.
   try{assert.equal(a.port.status(a.f.intent),null)}catch(e){assert.match(e.message,/denied/)}
   a.waiters.cancel(handle);assert.equal(await old,'cancelled')
  }finally{a.close();clean(dir)}
 })
}
for(const method of ['remint','pane','workspace']){
 test('same host live '+method+' changes after outer claim, no old or new waiters cancelled',async()=>{
  const a=setup()
  try{
   const old=a.waiters.wait(handle,{timeoutMs:60000})
   const check=injectAfterClaim(a,null,null,()=>{a[method]();a.waiters.wait(handle,{timeoutMs:60000})})
   assert.equal(a.port.admit(a.f.intent,undefined,a.f.packet),null)
   check();assertNoCancellation(a);assert.equal(a.waiters.get(handle).size,2)
   a.waiters.cancel(handle);assert.equal(await old,'cancelled')
  }finally{a.close()}
 })
}
test('separate writer cannot revoke inside actual waiter-effect SQLite boundary',async()=>{
 const {dir,path}=tmp(),a=setup(path)
 try{
  const capture=a.runtime.captureMessageWaiterCancellation
  let lockTested=false
  a.runtime.captureMessageWaiterCancellation=(address)=>{
   const cancel=capture(address)
   return ()=>{
    const child=spawnSync(process.execPath,['--no-warnings','--experimental-transform-types',fileURLToPath(import.meta.url),'try-revoke-locked',path],{encoding:'utf8'})
    assert.equal(child.status,0,child.stderr)
    lockTested=true
    return cancel()
   }
  }
  const owner=nativeRuntimeRunCreateV2(a.runtime,a.source,caller)
  const old=a.waiters.wait(handle,{timeoutMs:60000})
  assert.ok(owner.admit(a.f.intent,undefined,a.f.packet))
  assert.ok(lockTested)
  assert.equal(await old,'cancelled')
  assert.equal(a.db.db.prepare('SELECT revoked FROM super_agent_run_v2_owner_grants').get().revoked,0)
  assert.equal(n(a.db,'super_agent_run_v2_waiter_lifecycle'),1)
 }finally{a.close();clean(dir)}
})
for(const [mode,code,ledger] of [['crash-after-cancel',86,0],['crash-after-ledger',87,1]]){
 test('actual process '+mode+' keeps original lifecycle entered and never repeats against replacement waiters',async()=>{
  const {dir,path}=tmp()
  try{
   const child=spawnSync(process.execPath,['--no-warnings','--experimental-transform-types',fileURLToPath(import.meta.url),mode,path],{encoding:'utf8'})
   assert.equal(child.status,code,child.stderr)
   const a=setup(path,false)
   try{
    const fresh=a.waiters.wait(handle,{timeoutMs:60000})
    assert.equal(n(a.db,'super_agent_run_v2_receipts'),1)
    assert.equal(a.db.db.prepare('SELECT reconciliation FROM super_agent_run_v2_receipts').get().reconciliation,'entered')
    assert.equal(n(a.db,'super_agent_run_v2_waiter_lifecycle'),ledger)
    assert.equal(a.port.status(a.f.intent),null)
    assert.equal(a.port.reconcileOriginal(a.f.intent),null)
    assert.equal(a.port.admit(a.f.intent,undefined,a.f.packet),null)
    assert.equal(a.waiters.get(handle).size,1)
    a.waiters.cancel(handle);assert.equal(await fresh,'cancelled')
   }finally{a.close()}
  }finally{clean(dir)}
 })
}
test('native run owner denies missing/different authenticated caller and epoch, and never mints native caller',()=>{
 const a=setup()
 try{
  for(const binding of [undefined,{callerFingerprint:h('other test caller'),epoch:1},{callerFingerprint,epoch:2}]){
   const owner=nativeRuntimeRunCreateV2(a.runtime,a.source,binding)
   assert.equal(owner.capability(a.f.intent),null)
   assert.throws(()=>owner.admit(a.f.intent,undefined,a.f.packet))
  }
  // Persisted grant has the right caller but local original native identity is absent.
  a.db.db.prepare('DELETE FROM mutation_caller_identities WHERE transport=?').run('local_authenticated_transport')
  assert.equal(a.port.capability(a.f.intent),null)
  assert.throws(()=>a.port.admit(a.f.intent,undefined,a.f.packet))
  assert.equal(n(a.db,'mutation_caller_identities'),0)
  assert.equal(n(a.db,'super_agent_run_v2_receipts'),0)
  assert.equal(n(a.db,'super_agent_run_v2_waiter_lifecycle'),0)
 }finally{a.close()}
})
