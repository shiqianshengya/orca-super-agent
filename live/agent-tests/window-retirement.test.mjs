import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync,writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setup,submit,grant,Owner,LiveAgent,workspace,dbPath,canonicalHash,drain } from './environment.mjs'
import { LocalMailbox } from '../work/agent/local-mailbox.mjs'
import { DatabaseSync } from 'node:sqlite'
import { ScopedDesktop } from '../work/agent/windows.mjs'
function configure(g){
  g.actions.push('window')
  g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('toy exe'),windowClass:'ToyWindow',desktop:'ToyDesk',expires:g.expires,
    controls:[{index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',
      action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  return g
}
function admit(agent,user,id){
  const db=agent.db
  agent.submit(user,submit(id,'click approved toy',{kind:'window',target:'toy-click'}))
  db.transaction(()=>{
    assert.ok(db.acquire(id,[{key:'desktop-input',mode:'write'},{key:'window/1234',mode:'write'},{key:'control/1234/toy-click',mode:'write'}]))
    db.run("UPDATE jobs SET state='running' WHERE id=?",id)
  })
  return db.get(id)
}
function settled(agent,id,state='done'){
  agent.db.transaction(()=>{
    agent.db.run("UPDATE jobs SET effect='',state=? WHERE id=?",state,id)
    agent.db.release(id)
  })
}
function provider(){
  let online=true
  const calls=[]
  function proof(q){return {operationId:q.operationId,scope:q.scope,fingerprint:q.fingerprint,receiptId:'receipt-'+q.operationId,revision:1,
    outcome:'applied',path:'accessibility',observedSHA256:q.control.expectedSHA256,target:q.target,effects:1}}
  const host={
    registered(){return online},
    async inspect(q){calls.push(['inspect',q.operationId]);return {target:q.target,
      control:{index:q.control.index,automationId:q.control.automationId,runtimeId:q.control.runtimeId},
      foreground:q.target.hwnd,enabled:true,password:false,visible:true,focused:true,escaped:false,controlType:'Button'}},
    async execute(q){calls.push(['execute',q.operationId]);return proof(q)},
    async status(q){calls.push(['status',q.operationId]);return proof(q)}
  }
  return {calls,host,online:value=>{online=value},didExecute:id=>calls.some(([op,key])=>op==='execute'&&key===id)}
}
const sig=()=>new AbortController().signal
async function attempt(agent,desktop,user,id){
  if(!user)return null
  try{return await desktop.perform(agent.db,admit(agent,user,id),user,sig(),false)}catch{return null}
}
function register(agent,binding){
  try{return agent.register(binding,'user')}catch{return null}
}
function renew(root,owner,prior){
  const g=configure(grant(root,'A',Date.now()+1))
  g.binding={...prior.binding,grantSHA256:canonicalHash(['renewed-window-grant',prior.binding.grantSHA256]),goalRevision:prior.binding.goalRevision+1}
  g.revision=g.binding.goalRevision
  owner.add(g);return g
}
test('observed registration loss retires same window lease and same grant after a new lease; independent renewal only',async t=>{
  const {agent,root,g,bind,owner}=setup(t);configure(g);let user=bind('user')
  const p=provider(),desktop=new ScopedDesktop(p.host)
  assert.ok(await attempt(agent,desktop,user,'first-known'));settled(agent,'first-known')
  p.online(false)
  assert.equal(await attempt(agent,desktop,user,'revoked-observed'),null)
  assert.equal(p.didExecute('revoked-observed'),false)
  if(agent.db.get('revoked-observed'))settled(agent,'revoked-observed','cancelled')
  p.online(true)
  assert.equal(await attempt(agent,desktop,user,'same-lease-restored'),null)
  assert.equal(p.didExecute('same-lease-restored'),false)
  if(agent.db.get('same-lease-restored'))settled(agent,'same-lease-restored','cancelled')
  agent.disconnect(user)
  user=register(agent,g.binding)
  assert.equal(await attempt(agent,desktop,user,'same-grant-rebound'),null)
  assert.equal(p.didExecute('same-grant-rebound'),false)
  if(agent.db.get('same-grant-rebound'))settled(agent,'same-grant-rebound','cancelled')
  const renewed=renew(root,owner,g)
  const fresh=agent.register(renewed.binding,'user')
  assert.ok(await attempt(agent,desktop,fresh,'new-independent-grant'))
})
test('known window registration retirement survives close and reopen; same grant disguise cannot create a new authorization',async t=>{
  const root=workspace('window-retired'),owner=new Owner(),g=owner.add(configure(grant(root)))
  let agent=new LiveAgent(dbPath(root),owner,{auto:false});t.after(()=>agent.close())
  const p=provider();let desktop=new ScopedDesktop(p.host),user=agent.register(g.binding,'user')
  assert.ok(await attempt(agent,desktop,user,'bound-original'));settled(agent,'bound-original')
  p.online(false)
  assert.equal(await attempt(agent,desktop,user,'revoke-before-restart'),null)
  if(agent.db.get('revoke-before-restart'))settled(agent,'revoke-before-restart','cancelled')
  await agent.close()
  p.online(true)
  agent=new LiveAgent(dbPath(root),owner,{auto:false});desktop=new ScopedDesktop(p.host)
  user=register(agent,g.binding)
  assert.equal(await attempt(agent,desktop,user,'restored-after-restart'),null)
  assert.equal(p.didExecute('restored-after-restart'),false)
  if(agent.db.get('restored-after-restart'))settled(agent,'restored-after-restart','cancelled')
  const disguised=structuredClone(g)
  disguised.binding.attempt++;owner.add(disguised)
  assert.equal(await attempt(agent,desktop,register(agent,disguised.binding),'disguised-same-grant'),null)
  assert.equal(p.didExecute('disguised-same-grant'),false)
  if(agent.db.get('disguised-same-grant'))settled(agent,'disguised-same-grant','cancelled')
  assert.ok(await attempt(agent,desktop,agent.register(renew(root,owner,g).binding,'user'),'renewed-after-restart'))
})
test('actual upper Registry observes owner/team retirement and same window lease may not revive',async t=>{
  const {agent,root,g,bind,owner}=setup(t);configure(g);const user=bind('user')
  const p=provider(),desktop=new ScopedDesktop(p.host)
  assert.ok(await attempt(agent,desktop,user,'known-upper'));settled(agent,'known-upper')
  owner.team=false
  assert.equal(user.team(),false)
  owner.team=true
  assert.equal(user.team(),false)
  assert.equal(await attempt(agent,desktop,user,'team-restored'),null)
  assert.equal(p.didExecute('team-restored'),false)
  if(agent.db.get('team-restored'))settled(agent,'team-restored','cancelled')
  const renewed=renew(root,owner,g),fresh=agent.register(renewed.binding,'user')
  assert.ok(await attempt(agent,desktop,fresh,'fresh-after-team'));settled(agent,'fresh-after-team')
  owner.enabled=false
  assert.equal(fresh.validity(),false)
  owner.enabled=true
  assert.equal(fresh.validity(),false)
  assert.equal(await attempt(agent,desktop,fresh,'owner-restored'),null)
  assert.equal(p.didExecute('owner-restored'),false)
  const repurposed=structuredClone(renewed)
  repurposed.actions=['read'];delete repurposed.window
  owner.add(repurposed)
  assert.throws(()=>agent.register(repurposed.binding,'user'),/window authorization cannot be repurposed/)
  const normal=owner.add(grant(root,'ordinary'))
  const normalLease=agent.register(normal.binding,'user')
  assert.equal(agent.submit(normalLease,submit('ordinary-research')).state,'queued')
})
test('initial absent provider can become first registered source; subsequent observed loss cannot revive',async t=>{
  const {agent,g,bind}=setup(t);configure(g);const user=bind('user')
  const p=provider(),desktop=new ScopedDesktop(p.host)
  p.online(false)
  assert.equal(await attempt(agent,desktop,user,'not-yet-registered'),null)
  assert.deepEqual({...agent.db.one('SELECT provider_seen,retired FROM window_authorities WHERE scope=?',user.scope)},
    {provider_seen:0,retired:0})
  settled(agent,'not-yet-registered','cancelled')
  p.online(true)
  assert.ok(await attempt(agent,desktop,user,'first-registration'))
  assert.deepEqual({...agent.db.one('SELECT provider_seen,retired FROM window_authorities WHERE scope=?',user.scope)},
    {provider_seen:1,retired:0})
  settled(agent,'first-registration')
  p.online(false)
  assert.equal(await attempt(agent,desktop,user,'after-known-loss'),null)
  assert.deepEqual({...agent.db.one('SELECT provider_seen,retired FROM window_authorities WHERE scope=?',user.scope)},
    {provider_seen:1,retired:1})
})
test('revocation observed inside a rolled-back action transaction durably retires grant and preserves unknown original lock',async t=>{
  let mailbox
  const receivers={original:(binding,packet)=>({
    principal:{receiverId:binding.receiverId,runtimeId:binding.runtimeId,queueScope:binding.queueScope},
    capability:async i=>mailbox.receive('capability',i,packet),
    mutate:async i=>mailbox.receive('mutate',i,packet),
    status:async i=>mailbox.receive('status',i,packet)
  })}
  const {agent,root,g,bind,owner}=setup(t,{receivers});configure(g);const user=bind('user'),worker=bind('worker')
  mailbox=new LocalMailbox(join(root,'mixed-worker-inbox.sqlite'),g.binding,()=>owner.current(g.binding)!==null)
  t.after(()=>mailbox.close())
  const p=provider();p.host.execute=async q=>{p.calls.push(['execute',q.operationId]);return null}
  const desktop=new ScopedDesktop(p.host)
  assert.equal(await attempt(agent,desktop,user,'uncertain-window'),null)
  assert.equal(agent.db.get('uncertain-window').effect,'control')
  assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?','uncertain-window').length===3)
  assert.throws(()=>agent.db.transaction(()=>{
    owner.team=false
    assert.equal(user.team(),false)
    throw Error('intentional action rollback')
  }),/intentional action rollback/)
  owner.team=true
  assert.equal(user.validity(),true)
  assert.equal(user.team(),false)
  assert.equal(agent.submit(user,submit('mixed-grant-read')).state,'queued')
  assert.equal(worker.validity(),true)
  assert.equal(worker.team(),false)
  assert.equal(agent.submit(worker,submit('mixed-grant-worker')).state,'queued')
  await drain(agent,8)
  assert.equal(agent.db.get('mixed-grant-read').state,'done')
  assert.ok(agent.remember(user,'task').some(m=>m.source==='mixed-grant-read'))
  assert.equal(agent.db.get('mixed-grant-worker').state,'done')
  const mixedReceiver=new DatabaseSync(join(root,'mixed-worker-inbox.sqlite'),{readOnly:true})
  try{assert.equal(mixedReceiver.prepare('SELECT count(*) n FROM inbox WHERE operation=?').get('mixed-grant-worker').n,1)}
  finally{mixedReceiver.close()}
  assert.deepEqual({...agent.db.one('SELECT provider_seen,retired FROM window_authorities WHERE scope=?',user.scope)},
    {provider_seen:1,retired:1})
  assert.throws(()=>agent.db.run('UPDATE window_authorities SET retired=0,retired_at=NULL WHERE scope=?',user.scope))
  assert.throws(()=>agent.db.run('DELETE FROM window_authorities WHERE scope=?',user.scope))
  assert.throws(()=>agent.db.run('INSERT OR REPLACE INTO window_authorities(grant_id,scope,grant_digest,registered_at) VALUES(?,?,?,?)',
    g.binding.grantSHA256,user.scope,canonicalHash(g),agent.db.now()))
  await assert.rejects(desktop.perform(agent.db,agent.db.get('uncertain-window'),user,sig(),true),/window not granted/)
  assert.deepEqual(p.calls,[['inspect','uncertain-window'],['execute','uncertain-window']])
  assert.equal(agent.db.get('uncertain-window').effect,'control')
  assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?','uncertain-window').length===3)
  const fresh=agent.register(renew(root,owner,g).binding,'user')
  await assert.rejects(desktop.perform(agent.db,agent.db.get('uncertain-window'),fresh,sig(),true),/window not granted/)
  agent.submit(fresh,submit('fresh-but-held','click another toy',{kind:'window',target:'toy-click'}))
  assert.equal(agent.db.transaction(()=>agent.db.acquire('fresh-but-held',[{key:'desktop-input',mode:'write'}])),false)
})
test('observed provider retirement survives abrupt original OS process death; reopened owner cannot reuse grant',()=>{
  const root=workspace('window-retirement-process'),child=fileURLToPath(new URL('./window-retirement-child.mjs',import.meta.url))
  function run(mode,expected){
    const result=spawnSync(process.execPath,[child,mode,root],{encoding:'utf8',windowsHide:true,timeout:15000,
      env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root,ORCA_BACKGROUND_LAUNCH:'1'}})
    writeFileSync(join(root,mode+'.raw.json'),JSON.stringify({exit:result.status,signal:result.signal,stdout:result.stdout,stderr:result.stderr}))
    assert.equal(result.status,expected,result.stderr||result.error?.message)
    return JSON.parse(result.stdout.trim().split('\n').at(-1))
  }
  const before=run('retire',74),after=run('restore',0)
  assert.notEqual(before.pid,after.pid)
  assert.equal(before.grant,after.grant);assert.equal(after.retired,1)
  const events=readFileSync(join(root,'provider.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(events.map(e=>[e.op,e.id]),[['inspect','known'],['execute','known'],['status','known'],
    ['inspect','fresh-independent'],['execute','fresh-independent'],['status','fresh-independent']])
})
