import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
import {request} from 'node:http'
import {check,probe,relayHealth,relaySchedule,fixedAddress} from '../probe.mjs'

test('probe cadence survives jitter and an unbounded fixed-origin outage never rotates the host',async()=>{
  const once=relaySchedule(0)
  assert.equal(once.result(0,true),'publish')
  for(let i=1;i<=3;i++){
    assert.equal(once.due(i*30000-1),false)
    assert.equal(once.due(i*30000),true)
    assert.equal(once.result(i*30000,false),i===3?'reconnect':'wait')
  }
  const same=relaySchedule(0,true)
  assert.equal(same.result(0,true),'wait')
  assert.equal(same.result(5000,true),'publish')
  for(let i=1;i<=100;i++)assert.equal(same.result(i*300000,false),i<3?'wait':'offline')
  assert.equal(same.result(30300000,true),'wait')
  assert.equal(same.result(30305000,false),'offline')
  assert.equal(same.result(30315000,true),'wait')
  assert.equal(same.result(30320000,true),'publish')
  for(const [expected,status] of [['marker-mismatch',200],['http-429',429],['http-503',503]])
    assert.equal(await check('https://example.org','expected',null,async()=>new Response(null,{status})),expected)
  for(const value of ['','http://a.bbb','https://a.bbb/','https://a.bbb:443','https://x@y.net','https://127.0.0.1',
    'https://a.local','https://app.lhr.life','https://x.trycloudflare.com','https://a.bbb/path','https://*.net','https://foo.bar?x'])
    assert.throws(()=>fixedAddress(value))
})

const fixedOrigin='https://phone.example.org'
const forward=(service,method,body,cookie='',headers={})=>new Promise((resolve,reject)=>{
  const r=request(service.internal+(body?'/api':'/'),{method,headers:{host:new URL(fixedOrigin).host,origin:fixedOrigin,
    'x-forwarded-proto':'https','content-type':'application/json','x-orca-client':'mobile-2',cookie,...headers}},res=>{
    let data=''
    res.on('data',b=>data+=b)
    res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,
      cookie:res.headers['set-cookie']?.[0].split(';')[0],body:body&&data?JSON.parse(data):null}))
  })
  r.on('error',reject)
  r.end(body?JSON.stringify(body):null)
})

test('pinned host across disconnects preserves role, not invitations or expired authorization',async t=>{
  const {service:s,admin,advance,launches}=await fixture(t,{localOnly:false,fixedOrigin,pushIntervalMs:0})
  assert.notEqual(s.internal,s.adminOrigin)
  const post=(body,cookie,headers)=>forward(s,'POST',body,cookie,headers)
  s.prepare(fixedOrigin)
  assert.equal((await forward(s,'HEAD')).headers['x-orca-center'],s.marker)
  assert.equal((await forward(s,'GET')).status,503)
  assert.equal((await admin('status')).url,undefined)
  assert.equal((await post({op:'status'})).status,403)
  await assert.rejects(s.publish('https://abcdefgh.app.lhr.life'))
  await s.publish(fixedOrigin)
  assert.equal((await forward(s,'GET')).status,200)
  const code=(await admin('issue',{role:'member'})).code
  const paired=await post({op:'pair',code})
  assert.equal(paired.status,200)
  const {cookie}=paired
  const pending=(await admin('issue')).code
  s.unpublish(fixedOrigin)
  assert.equal((await post({op:'home'},cookie)).status,403)
  s.prepare(fixedOrigin)
  await s.publish(fixedOrigin)
  assert.equal((await admin('status')).url,fixedOrigin)
  assert.equal((await post({op:'pair',code:pending})).status,401)
  assert.equal((await post({op:'home'},cookie)).status,200)
  assert.equal((await admin('status')).devices[0].role,'member')
  assert.equal((await post({op:'stop'},cookie)).status,400)
  assert.equal((await post({op:'home'},cookie)).status,200)
  for(const h of [{host:'other.example.org'},{origin:'https://other.example.org'},{'x-forwarded-proto':'http'}])
    assert.equal((await post({op:'home'},cookie,h)).status,403)
  advance(8*86400000)
  assert.equal((await post({op:'home'},cookie)).status,401)
  assert.deepEqual(launches,[])
})

test('probe identifies the paired gateway without downloading a body or following redirects',async t=>{
  const {service:s}=await fixture(t,{pushIntervalMs:0})
  for(const origin of [s.internal,s.adminOrigin]){
    const r=await fetch(origin,{method:'HEAD'})
    assert.equal(r.status,200)
    assert.equal((await r.arrayBuffer()).byteLength,0)
    assert.equal(r.headers.get('set-cookie'),null)
    assert.ok(await probe(origin,s.marker))
    assert.equal(await probe(origin,'wrong'),false)
  }
  for(const status of [200,204,302,403,503]){
    let request
    const ok=await probe('https://example.invalid',s.marker,undefined,async(url,opts)=>{
      request=opts
      return {status,headers:new Headers({'x-orca-center':s.marker}),text(){throw Error('no page download')}}
    })
    assert.equal(request.method,'HEAD')
    assert.equal(request.redirect,'error')
    assert.equal(ok,status===200)
  }
  assert.equal(await probe(s.internal,s.marker,AbortSignal.abort()),false)
  s.unpublish(s.internal)
  assert.equal(await probe(s.internal,s.marker),false)
  assert.ok(await probe(s.adminOrigin,s.marker))
})

test('all length-12 probe histories: after connection, three consecutive misses, never fewer',()=>{
  for(let mask=0;mask<4096;mask++){
    const disconnected=relayHealth()
    for(let i=0;i<12;i++){
      const success=!!(mask & (1<<i))
      const missedLastThree=i>=2 && (mask & (7<<(i-2)))===0
      assert.equal(disconnected(success),missedLastThree)
    }
  }
})
