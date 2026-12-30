import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup,workspace,dbPath,grant,Owner,LiveAgent,submit,drain,canonicalHash } from './environment.mjs'
import { approvedUrl } from '../work/agent/research.mjs'
import { redact } from '../work/agent/scope.mjs'
import ports from '../work/agent/ports.cjs'

test('durable intake for user, super-agent and worker, no untrusted binding or ambiguous duplicate',async t=>{
  const {agent,root,g,bind,owner}=setup(t)
  const u=bind('user'),s=bind('super'),w=bind('worker')
  const records=[[u,'u'],[s,'s'],[w,'w']]
  const reader=new DatabaseSync(dbPath(root),{readOnly:true})
  for(const [link,id] of records) {
    const ack=agent.submit(link,submit(id))
    assert.equal(ack.state,'queued')
    assert.equal(reader.prepare('SELECT source FROM jobs WHERE id=?').get(id).source,link.source)
    assert.equal(agent.submit(link,submit(id)).duplicate,true)
    assert.throws(()=>agent.submit(link,submit(id,'changed')),/reused/)
  }
  reader.close()
  assert.throws(()=>agent.submit({...w},submit('x')),/stale/)
  assert.throws(()=>agent.submit(w,submit('u')),/reused/)
  assert.throws(()=>agent.submit(w,submit('x','a',{kind:'preference'})),/unauthorized/)
  assert.throws(()=>agent.register({...g.binding,attempt:2},'worker'),/owner/)
  assert.throws(()=>agent.register({...g.binding,windowId:'999'},'worker'),/owner/)
  assert.throws(()=>new LiveAgent(dbPath(root),owner),/locked/)
  assert.equal(agent.hold('held','查询 503').state,'unbound')
  assert.throws(()=>agent.bindHeld(w,'held','查询 503'))
  assert.throws(()=>agent.bindHeld(u,'held','changed'))
  agent.bindHeld(u,'held','查询 503')
  assert.equal(agent.db.get('held').state,'queued')
  assert.throws(()=>agent.submit(u,submit('bad','password = DoNotPersist')),/sensitive/)
  assert.equal(agent.db.get('bad'),undefined)
  agent.disconnect(w)
  assert.throws(()=>agent.submit(w,submit('x')),/stale/)
  owner.enabled=false
  assert.throws(()=>agent.submit(u,submit('x')),/stale/)
  await drain(agent)
  assert.equal(agent.db.get('u').state,'queued')
})

test('actual PowerShell file research, alternative source, durable result and scoped memory',async t=>{
  const {agent,bind,g,owner,root,advance}=setup(t)
  const u=bind('user')
  const events=[]
  const off=agent.subscribe(u,0,e=>events.push(e))
  agent.submit(u,submit('first'))
  await drain(agent)
  await new Promise(r=>setImmediate(r))
  off()
  const row=agent.db.get('first')
  assert.equal(row.state,'done',JSON.stringify(agent.db.all('SELECT * FROM timeline')))
  assert.equal(row.cursor,2)
  assert.match(row.result,/retry.log 第 2 行/)
  assert.equal(JSON.parse(row.plan)[0].state,'miss')
  assert.ok(events.some(e=>e.tool==='PowerShell' && e.target==='retry.log' && e.trust==='verified'))
  assert.ok(events.every((e,i)=>!i||events[i-1].seq<e.seq))
  assert.equal(agent.remember(u,'task').length,1)
  assert.equal(agent.remember(u,'experience').length,1)
  agent.submit(u,submit('pref','检索先看原始日志',{kind:'preference'}))
  await drain(agent)
  assert.equal(agent.remember(u,'preference').length,1)
  const next=owner.add(grant(root,'B'))
  const u2=agent.register(next.binding,'user')
  assert.equal(agent.remember(u2,'task').length,0)
  assert.equal(agent.remember(u2,'preference').length,1)
  assert.equal(agent.remember(u2,'experience').length,1)
  const other=grant(root,'C')
  other.binding.userId='other'
  const u3=agent.register(owner.add(other).binding,'user')
  assert.equal(agent.remember(u3,'preference').length,0)
  assert.equal(agent.forget(u,'preference'),1)
  assert.equal(agent.remember(u2,'preference').length,0)
  assert.equal(agent.db.get('pref').state,'done')
  assert.throws(()=>agent.remember(bind('worker'),'preference'))
  advance(301000)
  assert.throws(()=>agent.remember(u,'task'),/stale/)
  assert.equal(g.documents.length,3)
})

test('priority, checkpoints, pause, restart, explicit fresh binding, cancel and scope change',async t=>{
  const root=workspace(),owner=new Owner(),g=owner.add(grant(root)),path=dbPath(root)
  let agent=new LiveAgent(path,owner,{auto:false,maxParallel:1})
  t.after(()=>agent.close())
  const u=agent.register(g.binding,'user')
  const identity=agent.identity
  agent.submit(u,submit('low','check Worker',{priority:0}))
  agent.submit(u,submit('hi','check Worker',{priority:3,target:'notes.md'}))
  await agent.step()
  assert.equal(agent.db.get('low').started,0)
  assert.equal(JSON.parse(agent.db.get('hi').plan).length,1)
  agent.control('pause')
  await agent.close()
  agent=new LiveAgent(path,owner,{auto:false,maxParallel:1})
  assert.equal(identity.agentId,agent.identity.agentId)
  assert.notEqual(identity.sessionId,agent.identity.sessionId)
  assert.equal(agent.identity.lifecycle,'paused')
  agent.control('resume')
  await drain(agent)
  assert.equal(agent.db.get('hi').state,'queued')
  assert.throws(()=>agent.submit(u,submit('forged')))
  const current=agent.register(g.binding,'user')
  agent.control('stop','low',current)
  await drain(agent)
  assert.equal(agent.db.get('low').state,'cancelled')
  assert.equal(agent.db.get('hi').state,'done')
  g.allowedMilestones=['other']
  assert.throws(()=>agent.submit(current,submit('stale')))
})

test('deny missing scope, risk, private input, no-replay veto, clock expiry and pinned file drift',async t=>{
  const {agent,g,root,advance,bind}=setup(t)
  g.documents[0].relative='../escape.log'
  g.documents[1].relative='password.log'
  writeFileSync(join(root,'notes.md'),'unexpected mutation')
  const u=bind('user')
  agent.submit(u,submit('deny','把凭据发邮件',{priority:3}))
  agent.submit(u,submit('doc','Worker'))
  agent.submit(u,submit('bad-control','请点按钮',{kind:'window',target:'button'}))
  agent.submit(u,submit('model','选择资料',{kind:'model'}))
  await drain(agent)
  assert.equal(agent.db.get('deny').state,'approval')
  assert.equal(agent.db.get('doc').state,'failed')
  assert.equal(agent.db.get('bad-control').state,'approval')
  assert.equal(agent.db.get('model').state,'approval')
  assert.equal(agent.db.all('SELECT * FROM sent').length,0)
  agent.submit(u,submit('expired'))
  advance(120001)
  await agent.step()
  assert.equal(agent.db.get('expired').state,'expired')
  assert.ok(ports.rejection({nested:{retrySafe:false}}))
  assert.ok(ports.rejection({error:{noReplay:true}}))
  for(const x of ['https://127.0.0.1/','http://nodejs.org/docs/','https://other:password@nodejs.org/docs/',
    'https://nodejs.org/docs/a?secret=x','https://nodejs.org/docs/../other','https://nodejs.org:444/docs/']) {
    assert.throws(()=>approvedUrl(x))
  }
  for(const x of ['sk-1234567890987','token=abc123','Authorization: Bearer aaa','密码：输入内容','Cookie: session=foo'])
    assert.equal(redact(x),'[敏感内容已隐藏]')
})

test('rate limits are durable and exact duplicates keep their original ID',async t=>{
  const {agent,bind}=setup(t),u=bind('user')
  for(let i=0;i<60;i++)agent.submit(u,submit('op-'+i))
  assert.throws(()=>agent.submit(u,submit('extra')),/limit/)
  assert.equal(agent.submit(u,submit('op-0')).duplicate,true)
  assert.equal(agent.db.all('SELECT id FROM jobs').length,60)
})
