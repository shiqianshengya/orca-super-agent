import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
import {probe,relayHealth} from '../probe.mjs'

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
