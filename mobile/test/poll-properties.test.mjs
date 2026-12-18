import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createECDH,randomBytes} from 'node:crypto'
import {fixture} from './fixture.mjs'
import {connectQueue} from '../queue.mjs'

function subscription(id) {
  return {endpoint:'https://push.example.invalid/'+id,keys:{
    p256dh:createECDH('prime256v1').generateKeys().toString('base64url'), auth:randomBytes(16).toString('base64url')}}
}

test('foreground reads cannot swallow push; retries, simultaneous timers and device expiry', async t=>{
  let attempts=0,fail=false
  const f=await fixture(t,{pushIntervalMs:0,fetchImpl:async()=>{
    attempts++;await new Promise(r=>setImmediate(r))
    return {ok:!fail,status:fail?503:201}
  }})
  const token=await f.pair()
  const sub=subscription('live')
  assert.equal((await f.api({op:'push_subscribe',subscription:sub},token)).status,200)
  const send=()=>f.service.dispatchPush()
  let expected=0
  for(const order of [[],['home'],['notifications'],['home','notifications'],['notifications','home']]){
    for(const retry of [false,true]){
      const {id}=f.store.create('isolated')
      f.store.change(id,{state:'completed'})
      for(const op of order)f.queue.request({op})
      fail=retry
      await Promise.all([send(),send(),send()])
      fail=false
      await send();await send()
      expected+=retry?2:1
      assert.equal(attempts,expected,JSON.stringify({order,retry}))
    }
  }
  f.advance(7*86400000+1)
  f.store.event(null,'router_quota',{provider:'fixture'})
  await send()
  assert.equal(attempts,expected)
  assert.equal(f.queue.pushSubscriptions().length,0)
})

test('subscriptions belong to a paired device and cannot be removed from another device',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  const first=await f.pair(),other=await f.pair()
  const sub=subscription('one')
  await f.api({op:'push_subscribe',subscription:sub},first)
  for(const keys of [sub.keys,subscription('different').keys]){
    assert.equal((await f.api({op:'push_subscribe',subscription:{...sub,keys}},other)).status,409)
  }
  await f.api({op:'push_unsubscribe',endpoint:sub.endpoint},other)
  assert.equal(f.queue.pushSubscriptions().length,1)
  await f.api({op:'push_unsubscribe',endpoint:sub.endpoint},first)
  assert.equal(f.queue.pushSubscriptions().length,0)
})

test('task pages and notifications agree with full scans across transactions and reconnects',async t=>{
  let reader
  t.after(()=>reader?.close())
  const f=await fixture(t,{pushIntervalMs:0})
  reader=await connectQueue(f.root)
  const sink=new Set()
  const sync=()=>{
    const tasks=f.store.list().reverse()
    for(const x of tasks)if(x.state==='completed'&&!x.parentId)sink.add(x.id+'/'+x.version)
    const notes=reader.request({op:'notifications',limit:100})
    assert.deepEqual(new Set(notes.items.map(n=>n.taskId+'/'+n.version)),sink)
    assert.equal(notes.items.length,sink.size)
    for(const query of ['','A-0','İ','样板','not found']){
      const rows=tasks.filter(x=>query?(x.id+' '+x.goal).toLowerCase().includes(query.toLowerCase()):!x.parentId)
      for(const page of [0,1,2,999]){
        const result=reader.request({op:'tasks',query,page})
        assert.equal(result.total,rows.length)
        assert.deepEqual(result.items.map(x=>x.id),rows.slice(page*20,page*20+20).map(x=>x.id))
      }
    }
  }
  for(let i=1;i<=65;i++){
    const id='A-'+String(i).padStart(3,'0')
    f.store.put({id,goal:i%3?'样板':'İ',version:1,state:i%2?'queued':'completed',parentId:i%5?null:'A-001'})
    if(i%8===0)sync()
  }
  sync()
  for(let i=1;i<=8;i++){
    const id='A-00'+i
    assert.throws(()=>f.store.transaction(()=>{f.store.put({...f.store.get(id),version:97,state:'completed'});throw Error('rollback')}),/rollback/)
    sync()
    f.store.change(id,{version:2,state:'completed'})
    if(i%2===0){ reader.close();reader=await connectQueue(f.root) }
    sync()
  }
})

test('quota cursor crosses batch boundaries even after long unrelated tails',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  f.store.transaction(()=>{
    for(let i=0;i<401;i++)f.store.event(null,'router_quota',{provider:'mock'})
    for(let i=0;i<300;i++)f.store.event(null,'noise')
  })
  assert.deepEqual(Array.from({length:4},()=>f.queue.syncNotifications().inserted.length),[200,200,1,0])
  f.store.event(null,'router_quota',{provider:'mock'})
  assert.equal(f.queue.syncNotifications().unreadCount,402)
})

test('cached pages follow a second writer and never resurrect rolled back data',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  const {group}=f.seed()
  const home=()=>f.queue.request({op:'home'})
  const tasks=()=>f.queue.request({op:'tasks'})
  const original=home().counts.reviews
  home().counts.reviews=-1
  assert.equal(home().counts.reviews,original)
  f.cards.review(group.id,group.version)
  assert.equal(home().counts.reviews,original-1)
  for(let i=0;i<25;i++){
    const n=tasks().total
    const goal='queue-'+i
    if(i%2){
      assert.throws(()=>f.store.transaction(()=>{f.store.insertTask(goal);throw Error('rollback')}),/rollback/)
      assert.equal(tasks().total,n)
    }else{
      f.store.create(goal)
      assert.equal(tasks().total,n+1)
      tasks().items[0].goal='poison'
      assert.equal(tasks().items[0].goal,goal)
      assert.equal(home().recent[0].goal,goal)
    }
  }
})

test('a submit never copies unrelated request fields into audit entries',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  const token=await f.pair()
  for(const key of ['cardId','decision','questionId','scope','childId']){
    const result=await f.api({op:'submit',requestId:'mobile-'+randomBytes(16).toString('hex'),
      text:'private-text', [key]:'private-'+key},token)
    assert.equal(result.status,200)
  }
  const records=f.queue.request({op:'audit'}).items.filter(r=>r.action==='submit')
  assert.equal(records.length,5)
  assert.doesNotMatch(JSON.stringify(records),/private-/)
})

test('a disconnected relay invalidates the pairing invitation even after republishing',async t=>{
  const f=await fixture(t,{pushIntervalMs:0})
  for(const role of ['member','owner']){
    const session=await f.pair()
    const {code}=await f.admin('issue',{role})
    f.service.unpublish(f.service.internal)
    await f.service.publish(f.service.internal)
    assert.equal((await f.api({op:'pair',code})).status,401)
    assert.equal((await f.api({op:'home'},session)).status,200)
  }
})

test('sessions survive same-origin reconnects but cannot migrate to another relay',async t=>{
  const {request}=await import('node:http')
  const f=await fixture(t,{localOnly:false,pushIntervalMs:0})
  const a='https://fixture0001.app.lhr.life',b='https://fixture0002.app.lhr.life'
  // All requests terminate on the fixture's ephemeral loopback listener.
  function relay(origin,body,cookie=''){
    return new Promise((resolve,reject)=>{
      const req=request(f.service.internal+'/api',{method:'POST',headers:{
        host:new URL(origin).host,origin,cookie,'x-forwarded-proto':'https','content-type':'application/json',
        'x-orca-client':'mobile-2'}},res=>{
          res.resume()
          resolve({status:res.statusCode,cookie:res.headers['set-cookie']?.[0].split(';')[0]})
        })
      req.on('error',reject)
      req.end(JSON.stringify(body))
    })
  }
  await f.service.publish(a)
  const {cookie}=await relay(a,{op:'pair',code:(await f.admin('issue')).code})
  assert.ok(cookie)
  for(const [origin,expected] of [[a,200],[a,200],[b,401],[a,401]]){
    f.service.unpublish()
    await f.service.publish(origin)
    const {status}=await relay(origin,{op:'home'},cookie)
    assert.equal(status,expected)
    assert.equal((await f.admin('status')).devices.length,expected===200?1:0)
  }
})
