import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync,writeFileSync,appendFileSync } from 'node:fs'
import { Owner,LiveAgent,dbPath,canonicalHash,grant,submit,evidenceRoot } from './environment.mjs'
import { ScopedDesktop } from '../work/agent/windows.mjs'
const [mode,root]=process.argv.slice(2)
assert.ok(['after-denial','during-team','during-owner','during-provider','restore'].includes(mode)&&root.startsWith(evidenceRoot+'\\')&&!root.includes('..'))
const grantPath=join(root,'grant.json'),calls=join(root,'provider.ndjson'),originalPath=join(root,'original.json')
let g
if(mode!=='restore'){
  g=grant(root);g.actions.push('window');g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('test exe'),windowClass:'ToyWindow',desktop:'ToyDesk',expires:g.expires,controls:[{
      index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  writeFileSync(grantPath,JSON.stringify(g))
}else g=JSON.parse(readFileSync(grantPath,'utf8'))
const owner=new Owner();owner.add(g);const agent=new LiveAgent(dbPath(root),owner,{auto:false}),db=agent.db
function record(op,q){appendFileSync(calls,JSON.stringify({op,id:q.operationId,pid:process.pid})+'\n')}
let crashProvider=false
function crash(phase){console.log(JSON.stringify({mode,pid:process.pid,phase}));process.exit(75)}
const host={registered(){if(crashProvider)crash('inside-provider');return true},
  inspect:async q=>{record('inspect',q);return {target:q.target,control:{index:q.control.index,automationId:q.control.automationId,runtimeId:q.control.runtimeId},
    foreground:q.target.hwnd,enabled:true,password:false,visible:true,focused:true,escaped:false,controlType:'Button'}},
  execute:async q=>{record('execute',q);return null},status:async q=>{record('status',q);return null}}
const desktop=new ScopedDesktop(host)
function admit(user,id){
  agent.submit(user,submit(id,'approved toy button',{kind:'window',target:'toy-click'}))
  db.transaction(()=>{
    assert.ok(db.acquire(id,[{key:'desktop-input',mode:'write'},{key:'window/1234',mode:'write'},{key:'control/1234/toy-click',mode:'write'}]))
    db.run("UPDATE jobs SET state='running' WHERE id=?",id)
  })
}
if(mode!=='restore'){
  const user=agent.register(g.binding,'user')
  admit(user,'unknown-original')
  assert.equal(await desktop.perform(db,db.get('unknown-original'),user,new AbortController().signal,false),null)
  const original=db.one('SELECT * FROM window_operations WHERE job=?','unknown-original')
  assert.equal(db.get('unknown-original').effect,'control')
  assert.equal(db.all('SELECT * FROM locks WHERE job=?','unknown-original').length,3)
  writeFileSync(originalPath,JSON.stringify(original))
  if(mode==='during-provider'){
    crashProvider=true
    await desktop.perform(db,db.get('unknown-original'),user,new AbortController().signal,true)
  }else db.transaction(()=>{
    if(mode==='during-team')owner.teamAllowsComputerUse=()=>crash('inside-team')
    if(mode==='during-owner')owner.current=()=>crash('inside-owner')
    owner.team=false
    assert.equal(user.team(),false)
    crash('after-denial-before-main-rollback')
  })
  assert.fail('expected abrupt process exit')
}else {
  try{
    const original=JSON.parse(readFileSync(originalPath,'utf8'))
    assert.deepEqual({...db.one('SELECT * FROM window_operations WHERE job=?','unknown-original')},original)
    assert.equal(db.get('unknown-original').effect,'control')
    assert.equal(db.one('SELECT count(*) n FROM sent WHERE id=?','unknown-original').n,1)
    assert.equal(db.all('SELECT * FROM locks WHERE job=?','unknown-original').length,3)
    assert.throws(()=>agent.register(g.binding,'user'),/window authorization retired or conflicting/)
    const renewed=structuredClone(g)
    renewed.binding.grantSHA256=canonicalHash(['independent',g.binding.grantSHA256])
    renewed.binding.goalRevision++;renewed.revision++
    owner.add(renewed)
    const fresh=agent.register(renewed.binding,'user')
    agent.submit(fresh,submit('fresh-held','another approved toy',{kind:'window',target:'toy-click'}))
    assert.equal(db.transaction(()=>db.acquire('fresh-held',[{key:'desktop-input',mode:'write'}])),false)
    await assert.rejects(desktop.perform(db,db.get('unknown-original'),fresh,new AbortController().signal,true),/window not granted/)
    console.log(JSON.stringify({mode,pid:process.pid,phase:'retired-original-held',fingerprint:original.fingerprint}))
  }finally{await agent.close()}
}