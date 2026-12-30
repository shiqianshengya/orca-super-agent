import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync,writeFileSync,appendFileSync } from 'node:fs'
import { Owner,LiveAgent,dbPath,canonicalHash,grant,submit,evidenceRoot } from './environment.mjs'
import { ScopedDesktop } from '../work/agent/windows.mjs'
const [mode,root]=process.argv.slice(2)
assert.ok(['retire','restore'].includes(mode)&&root.startsWith(evidenceRoot+'\\')&&!root.includes('..'))
const grantPath=join(root,'grant.json'),calls=join(root,'provider.ndjson')
function event(op,q){appendFileSync(calls,JSON.stringify({op,id:q.operationId,pid:process.pid})+'\n')}
let g
if(mode==='retire'){
  g=grant(root);g.actions.push('window');g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('test exe'),windowClass:'ToyWindow',desktop:'ToyDesk',expires:g.expires,controls:[{
      index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  writeFileSync(grantPath,JSON.stringify(g))
}else g=JSON.parse(readFileSync(grantPath,'utf8'))
const owner=new Owner();owner.add(g);const agent=new LiveAgent(dbPath(root),owner,{auto:false}),db=agent.db
let online=true
function proof(q){return {operationId:q.operationId,scope:q.scope,fingerprint:q.fingerprint,receiptId:'toy-'+q.operationId,revision:1,
  outcome:'applied',path:'accessibility',observedSHA256:q.control.expectedSHA256,target:q.target,effects:1}}
const host={registered:()=>online,
  inspect:async q=>{event('inspect',q);return {target:q.target,control:{index:q.control.index,automationId:q.control.automationId,runtimeId:q.control.runtimeId},
    foreground:q.target.hwnd,enabled:true,password:false,visible:true,focused:true,escaped:false,controlType:'Button'}},
  execute:async q=>{event('execute',q);return proof(q)},status:async q=>{event('status',q);return proof(q)}}
const desktop=new ScopedDesktop(host)
async function run(user,id){
  agent.submit(user,submit(id,'approved toy button',{kind:'window',target:'toy-click'}))
  db.transaction(()=>{
    assert.ok(db.acquire(id,[{key:'desktop-input',mode:'write'},{key:'window/1234',mode:'write'},{key:'control/1234/toy-click',mode:'write'}]))
    db.run("UPDATE jobs SET state='running' WHERE id=?",id)
  })
  try{return await desktop.perform(db,db.get(id),user,new AbortController().signal,false)}catch{return null}
}
function finish(id){db.transaction(()=>{db.run("UPDATE jobs SET state='done',effect='' WHERE id=?",id);db.release(id)})}
if(mode==='retire'){
  const user=agent.register(g.binding,'user')
  assert.ok(await run(user,'known'));finish('known')
  online=false
  assert.equal(await run(user,'retired'),null)
  const record=db.one('SELECT retired,provider_seen FROM window_authorities WHERE scope=?',user.scope)
  assert.deepEqual({...record},{retired:1,provider_seen:1})
  console.log(JSON.stringify({mode,pid:process.pid,grant:g.binding.grantSHA256,retired:record.retired}))
  process.exit(74)
}else{
  try{
    assert.throws(()=>agent.register(g.binding,'user'),/window authorization retired or conflicting/)
    const record=db.one('SELECT retired,provider_seen FROM window_authorities WHERE grant_id=?',g.binding.grantSHA256)
    assert.deepEqual({...record},{retired:1,provider_seen:1})
    const renewed=structuredClone(g)
    renewed.binding.grantSHA256=canonicalHash(['independent',g.binding.grantSHA256])
    renewed.binding.goalRevision++;renewed.revision++
    owner.add(renewed)
    assert.ok(await run(agent.register(renewed.binding,'user'),'fresh-independent'))
    console.log(JSON.stringify({mode,pid:process.pid,grant:g.binding.grantSHA256,retired:record.retired}))
  }finally{await agent.close()}
}
