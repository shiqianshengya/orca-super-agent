import {fixture} from '../mobile/test/fixture.mjs'
import {fork} from 'node:child_process'
import {join} from 'node:path'
import {once} from 'node:events'
import {writeFileSync} from 'node:fs'
import {Store} from '../outputs/orca-super-agent/controller.mjs'
import {strict as assert} from 'node:assert'
import test from 'node:test'

test('concurrent mobile consumers and a fresh process insert a single final notice', {timeout:30000},async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  const {config,store}=f
  writeFileSync(join(f.root,'delivery-policy.json'),JSON.stringify({schema:1,mode:'delivery',
    queue:config.dataDir,project:config.projectPath,afterEvent:0}))
  const root=store.create('isolated final result')
  async function consumer(){
    const child=fork(new URL('./consumer.mjs',import.meta.url),[f.root],{windowsHide:true,execArgv:['--no-warnings']})
    t.after(()=>{if(child.exitCode===null)child.kill()})
    const done=once(child,'exit')
    assert.equal((await once(child,'message'))[0],'ready')
    return async()=>{
      const result=once(child,'message')
      child.send('go')
      const [data]=await result
      assert.equal((await done)[0],0)
      return data.notices
    }
  }
  for(const version of [1,2]){
    const ready=await Promise.all(Array.from({length:4},consumer))
    store.change(root.id,{state:'completed',version,result:{version,summary:'test '+version}})
    const results=(await Promise.all(ready.map(go=>go()))).flat()
    assert.deepEqual(results,[[root.id,'task_completed']])
    store.change(root.id,{detail:'updated display only'})
    const replay=await consumer()
    assert.deepEqual(await replay(),[])
    assert.equal(store.statement('select count(*) n from mobile_notifications where task_id=?').get(root.id).n,version)
  }
})

test('repeat failed verdict after reopening the DB counts once and never reaches the threshold by itself',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  const config={...f.config,adaptiveRouting:'shadow',routingAutoRollback:{enabled:true,threshold:2}}
  const p=f.store.changeRoutingPolicy('shadow',0,'enabled','a'.repeat(64))
  for(let i=0;i<24;i++){
    const db=new Store(config.dataDir)
    try{
      const entry=db.recordRoutingReplay(config,p.revision,{hash:'a'.repeat(64),verdict:'regressed'})
      assert.equal(entry.recorded,i===0)
      assert.equal(entry.policy.mode,'enabled')
    }finally{db.close()}
  }
  const other=f.store.recordRoutingReplay(config,p.revision,{hash:'b'.repeat(64),verdict:'regressed'})
  assert.equal(other.policy.mode,'shadow')
  assert.equal(f.store.history(null,100,'routing_replay').length,2)
  assert.throws(()=>f.store.recordRoutingReplay(config,p.revision,{hash:'c'.repeat(64),verdict:'regressed'}),/stale/)
})
