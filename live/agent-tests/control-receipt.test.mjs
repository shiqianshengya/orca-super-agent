import test from 'node:test'
import assert from 'node:assert/strict'
import { workspace, dbPath, Owner, LiveAgent, grant, canonicalHash } from './environment.mjs'
test('original UI control is atomic, persistent, exact scope and never reapplied after later resume', async()=>{
 const root=workspace('control-receipt'),path=dbPath(root),owner=new Owner(),g=owner.add(grant(root,'a')),other=owner.add(grant(root,'b'))
 let agent=new LiveAgent(path,owner,{auto:false})
 try{
  const a=agent.register(g.binding,'user'),b=agent.register(other.binding,'user')
  agent.submit(a,{id:'long-user-task',goal:'independent user goal',kind:'assist',priority:1})
  agent.controlScope('pause',a,'control-original')
  assert.equal(agent.db.scopePaused(a.scope),true)
  assert.equal(agent.originalControl('control-original',a)?.action,'pause')
  assert.equal(agent.originalControl('control-original',b),null)
  assert.throws(()=>agent.controlScope('resume',a,'control-original'),/conflicting original UI control/)
  assert.throws(()=>agent.controlScope('pause',b,'control-original'),/conflicting original UI control/)
  agent.controlScope('resume',a,'control-resume')
  assert.equal(agent.db.scopePaused(a.scope),false)
  agent.controlScope('pause',a,'control-original')
  assert.equal(agent.db.scopePaused(a.scope),false,'duplicate old original changed later current state')
  assert.equal(agent.originalControl('absent',a),null)
 }finally{await agent.close()}
 agent=new LiveAgent(path,owner,{auto:false})
 try{
  const a=agent.register(g.binding,'user')
  assert.equal(agent.originalControl('control-original',a)?.action,'pause')
  assert.equal(agent.originalControl('control-resume',a)?.action,'resume')
  assert.equal(agent.db.scopePaused(a.scope),false)
  agent.controlScope('pause',a,'control-original')
  assert.equal(agent.db.scopePaused(a.scope),false,'restart must not reapply an original control')
  assert.throws(()=>agent.db.run("DELETE FROM ui_control_receipts WHERE id='control-original'"),/original UI control receipt retained/)
 }finally{await agent.close()}
})
test('failed durable control receipt rolls back queue mutation and no saved conclusion',async()=>{
 const root=workspace('atomic-control'),owner=new Owner(),g=owner.add(grant(root)),agent=new LiveAgent(dbPath(root),owner,{auto:false})
 try{
  const a=agent.register(g.binding,'user');agent.submit(a,{id:'long-user-task',goal:'independent user goal',kind:'assist',priority:1})
  agent.db.run("CREATE TRIGGER fixture_control_fail BEFORE INSERT ON ui_control_receipts BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
  assert.throws(()=>agent.controlScope('pause',a,'control-failure'),/fixture failure/)
  assert.equal(agent.db.scopePaused(a.scope),false)
  assert.equal(agent.db.get('long-user-task')?.state,'queued')
  assert.equal(agent.originalControl('control-failure',a),null)
 }finally{await agent.close()}
})
