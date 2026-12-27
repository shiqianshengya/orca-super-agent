// Explicit opt-in. Uses an isolated fixture queue and a one-use server invite.
import {fixture} from './fixture.mjs'
import {runRelay} from '../relay-client.mjs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
if(!process.env.ORCA_TEST_INVITE)throw Error('Missing one-use invite')
const r=await fetch('https://mobile.qssghhyapi.xyz/enroll',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({invite:process.env.ORCA_TEST_INVITE}),redirect:'error'})
assert.equal(r.status,200)
const device=await r.json()
console.log('TEST_DEVICE_ID='+device.id)
let close
const f=await fixture({after(fn){close=fn}},{localOnly:false,fixedOrigin:device.origin,pushIntervalMs:0})
f.service.prepare(device.origin);await f.service.publish(device.origin)
const stop=new AbortController()
const running=runRelay(device,f.service.internal,stop.signal)
async function wait(fn){for(let n=0;n<45;n++){if(await fn())return;await delay(1000)}throw Error('Timeout')}
const post=(op,data={},cookie='')=>fetch(device.origin+'/api',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
  headers:{origin:device.origin,'content-type':'application/json','x-orca-client':'mobile-2',cookie},body:JSON.stringify({op,...data})})
try{
  await wait(async()=>await fetch(device.origin,{method:'HEAD',signal:AbortSignal.timeout(5000)}).then(r=>r.headers.get('x-orca-center')===f.service.marker).catch(()=>false))
  assert.equal((await post('home')).status,401)
  const paired=await post('pair',{code:(await f.admin('issue')).code})
  assert.equal(paired.status,200)
  const cookie=paired.headers.get('set-cookie').split(';')[0]
  const data={text:'isolated relay test',requestId:'mobile-'+'b'.repeat(32)}
  const one=await (await post('submit',data,cookie)).json()
  const two=await (await post('submit',data,cookie)).json()
  assert.equal(one.id,two.id)
  assert.equal(f.store.list().length,1)
  console.log('PASS real HTTPS, pairing, isolated queue, duplicate submit')
}finally{stop.abort();await running;close()}
