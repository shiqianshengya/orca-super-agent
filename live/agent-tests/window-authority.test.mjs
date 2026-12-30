import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync,writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setup,submit,grant,Owner,LiveAgent,workspace,dbPath,canonicalHash } from './environment.mjs'
import { ScopedDesktop } from '../work/agent/windows.mjs'

function configure(g){
  g.actions.push('window')
  g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('toy exe'),windowClass:'ToyWindow',desktop:'ToyDesk',
    expires:g.expires,controls:[{index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',
      action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  return g
}
function admit(agent,user,id,withLocks=true){
  const db=agent.db
  agent.submit(user,submit(id,'click approved toy button',{kind:'window',target:'toy-click'}))
  db.transaction(()=>{
    if(withLocks)assert.equal(db.acquire(id,[{key:'desktop-input',mode:'write'},{key:'window/1234',mode:'write'},
      {key:'control/1234/toy-click',mode:'write'}]),true)
    db.run("UPDATE jobs SET state='running' WHERE id=?",id)
  })
  return db.get(id)
}
function snapshot(q){
  return {target:q.target,control:{index:q.control.index,automationId:q.control.automationId,runtimeId:q.control.runtimeId},
    foreground:q.target.hwnd,enabled:true,password:false,visible:true,focused:true,escaped:false,controlType:'Button'}
}
function proof(q,receipt='toy-receipt'){
  return {operationId:q.operationId,scope:q.scope,fingerprint:q.fingerprint,receiptId:receipt,revision:1,
    outcome:'applied',path:'accessibility',observedSHA256:q.control.expectedSHA256,target:q.target,effects:1}
}
function port(calls){
  return {registered(){return true},async inspect(q){calls.push('inspect');return snapshot(q)},
    async execute(q){calls.push('execute');return null},async status(q){calls.push('status');return null}}
}
const signal=()=>new AbortController().signal

test('direct window admission without original desktop/window/control write locks never invokes provider',async t=>{
  const {agent,g,bind}=setup(t);configure(g);const user=bind('user'),row=admit(agent,user,'missing-lock',false)
  const calls=[];const desktop=new ScopedDesktop(port(calls))
  await desktop.perform(agent.db,row,user,signal(),false).catch(()=>null)
  assert.ok(!calls.includes('execute'),'provider invoked without exclusive desktop lock')
  assert.equal(agent.db.get(row.id).effect,'')
})
test('registration callback replacing execute function during inspection cannot redirect the original window operation',async t=>{
  const {agent,g,bind}=setup(t);configure(g);const user=bind('user'),row=admit(agent,user,'port-swap')
  const calls=[],host=port(calls)
  host.inspect=async q=>{calls.push('inspect');host.execute=async()=>{calls.push('wrong-execute');return null};return snapshot(q)}
  const desktop=new ScopedDesktop(host)
  await desktop.perform(agent.db,row,user,signal(),false).catch(()=>null)
  assert.ok(!calls.includes('wrong-execute')&&!calls.includes('execute'))
  assert.equal(agent.db.get(row.id).effect,'')
})
test('revocation inside final registration check after durable admission never enters provider; effect remains unknown',async t=>{
  const {agent,g,bind,owner}=setup(t);configure(g);const user=bind('user'),row=admit(agent,user,'post-admission-revoke')
  const calls=[],host=port(calls);host.registered=()=>{if(agent.db.get(row.id).effect==='control')owner.enabled=false;return true}
  const desktop=new ScopedDesktop(host)
  await desktop.perform(agent.db,row,user,signal(),false).catch(()=>null)
  assert.ok(!calls.includes('execute'),'revoked provider invoked')
  assert.equal(agent.db.get(row.id).effect,'control')
  assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?',row.id).length>0)
})
test('persist original request; unknown status after close/reopen uses exact stored request only, never execute',async t=>{
  const root=workspace('window-original'),owner=new Owner(),g=owner.add(configure(grant(root)))
  let agent=new LiveAgent(dbPath(root),owner,{auto:false})
  t.after(()=>agent.close())
  let user=agent.register(g.binding,'user'),row=admit(agent,user,'window-unknown')
  const calls=[],host=port(calls);let original
  host.execute=async q=>{calls.push('execute');original=q;return null}
  const desktop=new ScopedDesktop(host)
  await desktop.perform(agent.db,row,user,signal(),false)
  assert.equal(agent.db.get(row.id).effect,'control')
  const record=agent.db.one('SELECT * FROM window_operations WHERE job=?',row.id)
  assert.equal(record.fingerprint,original.fingerprint)
  assert.equal(JSON.parse(record.request_json).fingerprint,original.fingerprint)
  await agent.close()
  agent=new LiveAgent(dbPath(root),owner,{auto:false});user=agent.register(g.binding,'user')
  row=agent.db.get('window-unknown')
  assert.equal(row.state,'checking');assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?',row.id).length>0)
  const later=port(calls);later.status=async q=>{calls.push('status');assert.deepEqual(q,original);return proof(q)}
  const recovered=new ScopedDesktop(later)
  assert.deepEqual(await recovered.perform(agent.db,row,user,signal(),true),proof(original))
  assert.deepEqual(calls,['inspect','execute','status'])
  assert.equal(agent.db.one('SELECT receipt_id FROM window_operations WHERE job=?',row.id).receipt_id,'toy-receipt')
})
test('legacy unknown without immutable original and changed same-binding request never query or re-execute',async t=>{
  const {agent,g,bind,owner}=setup(t);configure(g)
  let user=bind('user'),legacy=admit(agent,user,'legacy-unknown')
  agent.db.transaction(()=>{
    agent.db.run("UPDATE jobs SET effect='control' WHERE id=?",legacy.id)
    agent.db.run("INSERT INTO sent VALUES(?,?,?,'control')",legacy.id,user.scope,agent.db.now())
  })
  const calls=[],host=port(calls),desktop=new ScopedDesktop(host)
  assert.equal(await desktop.perform(agent.db,agent.db.get(legacy.id),user,signal(),true),null)
  assert.deepEqual(calls,[])
  // Settle the fixture legacy row in this test only to permit a separate original operation's locks.
  agent.db.transaction(()=>{agent.db.run("UPDATE jobs SET effect='',state='cancelled' WHERE id=?",legacy.id);agent.db.release(legacy.id)})
  const row=admit(agent,user,'exact-original')
  await desktop.perform(agent.db,row,user,signal(),false)
  assert.deepEqual(calls,['inspect','execute'])
  const saved=agent.db.one('SELECT * FROM window_operations WHERE job=?',row.id)
  agent.disconnect(user)
  g.window.controls[0].expectedSHA256=canonicalHash('different effect')
  // Stronger retirement contract refuses changed same-grant registration before any original read.
  assert.throws(()=>agent.register(g.binding,'user'),/window authorization retired or conflicting/)
  await assert.rejects(desktop.perform(agent.db,agent.db.get(row.id),user,signal(),true),/window not granted/)
  assert.deepEqual(calls,['inspect','execute'])
  assert.equal(agent.db.one('SELECT fingerprint FROM window_operations WHERE job=?',row.id).fingerprint,saved.fingerprint)
  assert.equal(agent.db.get(row.id).effect,'control')
  assert.equal(agent.db.all('SELECT * FROM locks WHERE job=?',row.id).length,3)
})
test('actual original row rejects overwrite/delete and cannot reuse receiver receipt ID across operations',async t=>{
  const {agent,g,bind}=setup(t);configure(g);const user=bind('user')
  const calls=[],host=port(calls)
  host.execute=async q=>{calls.push('execute');return proof(q,'one-receiver-receipt')}
  host.status=async q=>{calls.push('status');return proof(q,'one-receiver-receipt')}
  const desktop=new ScopedDesktop(host),first=admit(agent,user,'first-window')
  assert.ok(await desktop.perform(agent.db,first,user,signal(),false))
  const saved=agent.db.one('SELECT * FROM window_operations WHERE job=?',first.id)
  assert.equal(saved.receipt_id,'one-receiver-receipt')
  assert.throws(()=>agent.db.run("UPDATE window_operations SET request_json='{}' WHERE job=?",first.id))
  assert.throws(()=>agent.db.run("DELETE FROM window_operations WHERE job=?",first.id))
  assert.throws(()=>agent.db.run("INSERT OR REPLACE INTO window_operations(job,scope,fingerprint,request_json) VALUES(?,?,?,?)",
    first.id,user.scope,canonicalHash('different'),'{}'))
  assert.throws(()=>agent.db.run("UPDATE window_operations SET receipt_id='other-receipt' WHERE job=?",first.id))
  agent.db.transaction(()=>{agent.db.run("UPDATE jobs SET effect='',state='done' WHERE id=?",first.id);agent.db.release(first.id)})
  const second=admit(agent,user,'second-window')
  assert.equal(await desktop.perform(agent.db,second,user,signal(),false),null)
  assert.equal(agent.db.get(second.id).effect,'control')
  assert.equal(agent.db.one('SELECT receipt_id FROM window_operations WHERE job=?',second.id).receipt_id,null)
  assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?',second.id).length>0)
  assert.equal(agent.db.one('SELECT receipt_id FROM window_operations WHERE job=?',first.id).receipt_id,'one-receiver-receipt')
})
test('independent sender OS process exits before synthetic receiver ACK and reopens exact original query only',()=>{
  const root=workspace('window-process-restart')
  const child=fileURLToPath(new URL('./window-restart-child.mjs',import.meta.url))
  function run(mode,expected){
    const result=spawnSync(process.execPath,[child,mode,root],{encoding:'utf8',windowsHide:true,timeout:15000,
      env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root,ORCA_BACKGROUND_LAUNCH:'1'}})
    writeFileSync(join(root,mode+'.process.log'),JSON.stringify({exit:result.status,signal:result.signal,stdout:result.stdout,stderr:result.stderr}))
    assert.equal(result.status,expected,result.stderr||result.error?.message)
    return JSON.parse(result.stdout.trim().split('\n').at(-1))
  }
  const before=run('admit',74),after=run('recover',0)
  assert.notEqual(before.pid,after.pid)
  assert.equal(before.fingerprint,after.fingerprint)
  assert.equal(after.receiptId,'toy-independent-receipt')
  const calls=readFileSync(join(root,'calls.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(calls.map(x=>x.op),['inspect','execute','status'])
  assert.deepEqual(calls.map(x=>x.pid),[before.pid,before.pid,after.pid])
})
