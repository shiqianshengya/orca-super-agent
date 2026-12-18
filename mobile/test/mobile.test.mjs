import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'

test('pair codes are one use, time limited, throttled and only available on the PC',async t=>{
  const f=await fixture(t)
  for(const op of ['home','issue','status','submit','decide','rework'])assert.equal((await f.api({op})).status,401)
  const old=await f.admin('issue')
  f.advance(300001)
  assert.equal((await f.api({op:'pair',code:old.code})).status,401)
  const fresh=await f.admin('issue')
  for(let i=0;i<6;i++)assert.equal((await f.api({op:'pair',code:'no'})).status,401)
  assert.equal((await f.api({op:'pair',code:fresh.code})).status,401)
  const {code}=await f.admin('issue')
  const r=await Promise.all([f.api({op:'pair',code}),f.api({op:'pair',code})])
  assert.deepEqual(r.map(o=>o.status).sort(),[200,401])
  const key=r.find(o=>o.cookie).cookie
  assert.equal((await f.api({op:'home'},key,{origin:'https://other.invalid'})).status,403)
  assert.equal((await f.api({op:'status'},key)).status,400)
  assert.equal((await f.api({op:'issue'},key)).status,400)
  assert.equal((await f.api({op:'submit',text:'x'.repeat(65000)},key)).status,413)
  const second=await f.pair()
  await f.admin('revoke',{id:(await f.admin('status')).devices[0].id})
  assert.equal((await f.api({op:'home'},key)).status,401)
  assert.equal((await f.api({op:'home'},second)).status,200)
  f.advance(7*86400000)
  assert.equal((await f.api({op:'home'},second)).status,401)
  assert.deepEqual(f.store.list(),[])
})

test('phone and dispatcher share one idempotency receipt, real controller launches exactly one simulated Worker per round',async t=>{
  const f=await fixture(t),key=await f.pair()
  const request={op:'submit',text:'调整移动版样式',requestId:'mobile-'+'c'.repeat(32)}
  const results=await Promise.all(Array.from({length:8},()=>f.api(request,key)))
  for(const r of results)assert.deepEqual(r.body,{id:'A-001',version:1})
  assert.equal(f.mcp('submit_task',{goal:request.text,requestId:request.requestId}).id,'A-001')
  assert.equal((await f.api({...request,text:'different'},key)).status,409)
  await f.worker.tick()
  assert.equal(f.launches.length,1)
  const [task]=f.mcp('task_status',{taskId:'A-001'}).tasks
  assert.equal(task.state,'running')
  for(let i=0;i<5;i++)await f.worker.tick()
  assert.equal((await f.api({op:'detail',id:'A-001'},key)).body.state,'completed')
  assert.equal(f.launches.length,2)
  assert.equal(f.store.list().length,1)
  writeFileSync(f.target,'different.json')
  assert.equal((await f.api({op:'home'},key)).status,409)
})

test('versioned answers, supplements, approval decisions and rework preserve desktop contracts',async t=>{
  const f=await fixture(t),key=await f.pair()
  const {t:question,group,a,b}=f.seed()
  const request=(op,id,more={})=>f.api({op,id,version:1,...more},key)
  const original=f.store.get(question.id)
  assert.equal((await request('supplement',question.id,{text:'skip'})).status,409)
  const answer={questionId:'v1-r2',text:'iOS Safari 与鸿蒙浏览器'}
  assert.equal((await request('answer',question.id,answer)).body.duplicate,false)
  assert.equal(f.mcp('answer_task',{questionId:answer.questionId,answer:answer.text,version:1,taskId:question.id}).duplicate,true)
  for(const k of ['version','evidence','worktreeId','acceptance'])assert.deepEqual(f.store.get(question.id)[k],original[k])
  assert.equal((await request('supplement',b.id,{text:'已恢复'})).body.version,2)
  assert.equal((await request('supplement',b.id,{text:'已恢复'})).status,409)
  assert.equal((await request('pause',b.id,{pausedAt:null,version:2})).status,200)
  assert.equal((await request('unpause',b.id,{pausedAt:'wrong',version:2})).status,409)
  assert.equal((await request('unpause',b.id,{pausedAt:f.store.get(b.id).pausedAt,version:2})).status,200)
  const {card}=(await request('detail',a.id)).body
  const approve={cardId:card.id,decision:'approve',fingerprint:card.fingerprint}
  assert.equal((await request('decide',a.id,{...approve,version:2})).status,409)
  assert.equal((await request('decide',a.id,{...approve,fingerprint:'changed'})).status,409)
  assert.equal((await request('decide',a.id,approve)).body.status,'approved')
  assert.equal((await request('decide',a.id,approve)).status,409)
  assert.equal(f.store.history(a.id,10,'approval_decided').length,1)
  const reason={scope:'all',text:'保留全部验收标准'}
  assert.equal((await request('rework',group.id,{...reason,text:'  '})).status,409)
  assert.equal((await request('rework',group.id,reason)).status,200)
  assert.equal((await request('rework',group.id,reason)).status,409)
  group.childIds.forEach((id,i)=>{
    const child=f.store.get(id)
    assert.deepEqual([child.worktreeId,child.version,child.state,child.acceptance[0].text],[id,2,'queued','标准 '+i])
    assert.ok(child.instructions.at(-1).text.includes(reason.text))
  })
})

test('rejection is final and single rework changes only the chosen dependency closure',async t=>{
  const f=await fixture(t)
  const {a,group}=f.seed()
  const token=await f.pair()
  const send=(op,id,more={})=>f.api({op,id,version:1,...more},token)
  const {card}=(await send('detail',a.id)).body
  const reject={cardId:card.id,decision:'reject',fingerprint:card.fingerprint}
  assert.equal((await send('decide',a.id,reject)).body.status,'rejected')
  assert.equal((await send('decide',a.id,{...reject,decision:'approve'})).status,409)
  const selected={scope:'one',childId:group.childIds[0],text:'补齐验证'}
  assert.equal((await send('rework',group.id,{...selected,childId:a.id})).status,409)
  assert.equal((await send('rework',group.id,selected)).status,200)
  assert.deepEqual(group.childIds.map(id=>f.store.get(id).version),[2,1,2])
})

test('acceptance from one phone is final for a second device with a stale form',async t=>{
  const f=await fixture(t)
  const {group}=f.seed()
  const phone=await f.pair(),other=await f.pair()
  const base={id:group.id,version:group.version}
  assert.equal((await f.api({op:'review',...base},phone)).status,200)
  assert.equal((await f.api({op:'detail',...base},other)).body.reviewable,false)
  assert.equal((await f.api({op:'rework',...base,scope:'all',text:'stale'},other)).status,409)
  assert.deepEqual(group.childIds.map(id=>f.store.get(id).version),[1,1,1])
})

test('a dropped relay tunnel republishes a new origin without restarting the pairing port',async t=>{
  const f=await fixture(t),key=await f.pair()
  const {internal,adminOrigin}=f.service
  const issueStatus=async()=>(await fetch(adminOrigin+'/api',{method:'POST',headers:{'content-type':'application/json',
    'x-orca-client':'mobile-2',origin:adminOrigin},body:JSON.stringify({op:'issue'})})).status
  assert.equal((await f.admin('status')).url,internal)
  // Republishing while an origin is already set used to throw; a reconnect needs it to succeed.
  await f.service.publish(internal)
  assert.equal((await f.admin('status')).url,internal)
  await f.service.unpublish(internal)
  assert.equal((await f.admin('status')).url,undefined)
  assert.equal((await f.admin('status')).qr,undefined)
  assert.equal(await issueStatus(),409)
  await f.service.publish(internal)
  assert.equal((await f.admin('status')).url,internal)
  assert.ok((await f.admin('status')).qr)
  assert.equal(await issueStatus(),200)
  assert.equal((await f.api({op:'home'},key)).status,200)
  // The local admin listener is untouched by the tunnel reconnect.
  assert.equal(f.service.adminOrigin,adminOrigin)
  await assert.rejects(()=>f.service.publish('https://abcdefgh12.app.lhr.life'),/Invalid mobile origin/)
  await assert.rejects(()=>f.service.publish(internal+'/x'),/Invalid mobile origin/)
})

test('a mobile approval advances an isolated Git branch once, branch drift invalidates the decision',async t=>{
  const f=await fixture(t)
  const key=await f.pair()
  const project=f.config.projectPath
  const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath=NUL','-c','commit.gpgsign=false',
    '-c','user.name=Mobile Test','-c','user.email=phone@example.invalid',...args],
    {cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
  const commit=(path,name)=>{
    writeFileSync(join(path,name),name)
    git(path,'add',name)
    git(path,'commit','-m',name)
    return git(path,'rev-parse','HEAD')
  }
  git(project,'init','-b','main')
  const base=commit(project,'base.txt')
  const tree=join(f.root,'worker')
  git(project,'worktree','add','-b','worker',tree)
  const source=commit(tree,'worker.txt')
  for(const move of [false,true]){
    const branch=move?'moved':'stable'
    git(project,'branch',branch,base)
    const {id}=f.store.change(f.store.create('review').id,{state:'completed',worktreePath:tree,result:{version:1,verifiedCommit:source}})
    const card=await f.cards.prepareMerge(id,1,branch)
    const snapshot=(await f.api({op:'detail',id},key)).body
    const change={op:'decide',id,version:1,cardId:card.id,decision:'approve',fingerprint:snapshot.card.fingerprint}
    assert.equal((await f.api(change,key)).status,200)
    assert.equal(git(project,'rev-parse',branch),base)
    if(move)git(project,'branch','-f',branch,commit(project,'drift.txt'))
    const current=git(project,'rev-parse',branch)
    await f.cards.execute()
    await f.cards.execute()
    assert.equal(git(project,'rev-parse',branch),move?current:source)
    assert.equal(f.cards.get(card.id).status,move?'stale':'applied')
    assert.equal(f.store.history(id,10,'approval_applied').length,move?0:1)
  }
})
