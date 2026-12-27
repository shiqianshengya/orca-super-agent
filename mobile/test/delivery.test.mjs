import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fixture} from './fixture.mjs'

test('P6 desktop and authenticated mobile agree on one root delivery, not every child or quota',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  const {store,config}=f
  config.configPath=join(f.root,'project.json')
  const key=await f.pair()
  const old=store.create('prior')
  writeFileSync(join(f.root,'delivery-policy.json'),JSON.stringify({
    schema:1,mode:'delivery',project:config.projectPath,queue:config.dataDir,afterEvent:store.history(old.id).at(-1).seq}))
  const g=store.create('SUPER_AGENT_PLAN\n'+JSON.stringify({goal:'复核交付',tasks:['检查颜色','测试菜单','验证交付'].map((goal,i)=>({
    key:'test'+i,goal,readOnly:true,intensity:'low',acceptance:['C1'],dependsOn:i===2?['test0','test1']:[]}))}))
  const [a,b,c]=g.childIds
  const notices=()=>f.queue.syncNotifications().inserted
  store.event(a,'router_quota',{provider:'gemini'})
  store.pauseQuota('gemini',Date.now()+30000)
  store.change(a,{state:'needs_input'})
  store.settleGroups()
  assert.deepEqual(notices(),[])
  const complete=id=>store.change(id,{state:'completed',result:{version:1,summary:'fixture',files:['a.txt']}})
  complete(b);store.settleGroups()
  assert.deepEqual(notices().map(n=>[n.taskId,n.kind]),[[g.id,'env_blocked']])
  for(let i=0;i<4;i++){store.change(a,{detail:'edit '+i});assert.deepEqual(notices(),[])}
  complete(a);store.settleGroups()
  assert.deepEqual(notices(),[])
  complete(c);store.settleGroups()
  const done=notices()
  assert.deepEqual(done.map(n=>[n.taskId,n.kind]),[[g.id,'task_completed']])
  const result=(await f.api({op:'detail',id:g.id},key)).body
  assert.equal(result.reviewable,true)
  assert.equal(result.delivery.done,3)
  assert.deepEqual(result.delivery,f.cards.delivery(store.get(g.id)))
  assert.deepEqual(notices(),[])
  store.change(old.id,{state:'needs_input'})
  assert.equal(notices()[0]?.taskId,old.id)
})
test('P6 completed worker awaiting a requested handoff is not yet delivered',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  writeFileSync(join(f.root,'delivery-policy.json'),JSON.stringify({
    schema:1,mode:'delivery',project:f.config.projectPath,queue:f.config.dataDir,afterEvent:0}))
  const task=f.store.create('完成后创建本地交接分支')
  const done={state:'completed',worktreePath:'fixture',result:{version:1}}
  f.store.change(task.id,done)
  assert.deepEqual(f.queue.syncNotifications().inserted,[])
  const card={id:'x',kind:'handoff',taskId:task.id,version:1}
  for(const status of ['approved','applying','applied']){
    f.cards.put({...card,status})
    f.store.change(task.id,done)
    assert.equal(f.queue.syncNotifications().inserted.length,status==='applied'?1:0)
  }
})
