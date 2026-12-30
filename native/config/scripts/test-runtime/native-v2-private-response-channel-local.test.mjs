import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import * as nodeModule from 'node:module'
import {existsSync} from 'node:fs'
if(typeof nodeModule.registerHooks==='function')nodeModule.registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL)for(const suffix of ['.ts','/index.ts']){
  const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)
 }
 return next(specifier,context)
}})
const {createNativeOwnerMainPrivateResponseChannel}=await import('../../../src/main/runtime/rpc/super-agent-native-private-response-channel.ts')
const sha=value=>createHash('sha256').update(value).digest('hex')
const callerFingerprint=sha('ISOLATED fixture, NOT production enrollment')
const method='superAgentV2.runCreateStatus'
const packet=id=>{const wire=JSON.stringify({id,method,params:{}})
 return {wire,binding:{callerFingerprint,grantEpoch:1,requestSHA256:sha(wire),method},bytes:Buffer.from(JSON.stringify({id,result:{state:'unknown'}}))}
}
function fixture(){
 let owner=true,connection=true,request=true,currentPacket=null,writes=[],write=()=>true
 const source={
  callerFingerprint,connectionIdentity:sha('ISOLATED original connection'),
  isConnectionCurrent:()=>connection,
  isRequestCurrent:binding=>request&&!!currentPacket&&binding.requestSHA256===currentPacket.binding.requestSHA256&&
    binding.grantEpoch===currentPacket.binding.grantEpoch&&binding.callerFingerprint===callerFingerprint&&binding.method===method,
  enqueueOriginalOnce(binding,bytes){writes.push({binding,bytes:Buffer.from(bytes)});return write(binding,bytes)}
 }
 const channel=createNativeOwnerMainPrivateResponseChannel(callerFingerprint,source,()=>owner);assert.ok(channel)
 const receive=(p,dispatch)=>{currentPacket=p;try{return channel.receive(p.wire,p.binding,dispatch)}finally{currentPacket=null}}
 const stage=(p,sink,override={},bytes=p.bytes)=>{
  // A standalone isolated slot fixture explicitly supplies the local receiver deadline.
  const b={...p.binding,responseSHA256:sha(bytes),notAfter:Date.now()+10000,...override}
  const delta=Number.isSafeInteger(b.notAfter)?Math.max(0,b.notAfter-Date.now()):0
  return sink.enqueueIfChannelCurrent(Object.freeze({monotonicNotAfterNanos:process.hrtime.bigint()+BigInt(delta)*1000000n,...b}),bytes)
 }
 return {channel,source,writes,receive,stage,
  owner:v=>owner=v,connection:v=>connection=v,request:v=>request=v,write:v=>write=v}
}
test('private response slot contains only exact authenticated bytes and is not exposed before dispatch returns success',()=>{
 const f=fixture(),p=packet('one')
 assert.equal(f.receive(p,(_wire,binding,sink)=>{
  assert.deepEqual(binding,p.binding);assert.equal(sink.isChannelCurrent(binding),true)
  assert.equal(f.stage(p,sink),true)
  assert.equal(f.writes.length,0,'no handoff under receiver native lock')
  assert.equal(f.stage(p,sink),false,'no second staging')
  return true
 }),true)
 assert.deepEqual(f.writes.map(x=>x.bytes),[p.bytes])
 assert.equal(f.writes[0].binding.responseSHA256,sha(p.bytes))
})
test('private response slot finite property: failed/throw/unknown dispatch after staging never delivers and cannot replay',()=>{
 for(const fail of [()=>false,()=>{throw Error('unknown COMMIT')},()=>Promise.resolve(true),()=>Promise.reject(Error('unknown async'))]){
  const f=fixture(),p=packet('one')
  assert.equal(f.receive(p,(_w,_b,sink)=>{assert.equal(f.stage(p,sink),true);return fail()}),false)
  assert.equal(f.writes.length,0)
  assert.equal(f.receive(p,()=>{throw Error('must not invoke')}),false)
  assert.equal(f.writes.length,0)
 }
})
test('private response slot finite property: wrong original identity, epoch, hash, method, bytes and expiry cannot hand off',()=>{
 for(const override of [
  {callerFingerprint:sha('else')},{grantEpoch:2},{requestSHA256:sha('other wire')},
  {method:'superAgentV2.runCreateAdmit'},{responseSHA256:sha('different bytes')},{notAfter:0},
  {notAfter:Number.MAX_VALUE},{extra:true},{monotonicNotAfterNanos:'not local bigint'},
  {monotonicNotAfterNanos:0n}
 ]){
  const f=fixture(),p=packet('one')
  assert.equal(f.receive(p,(_w,_b,sink)=>{assert.equal(f.stage(p,sink,override),false);return false}),false)
  assert.equal(f.writes.length,0)
 }
 const f=fixture(),p=packet('getter');let inspected=0
 Object.defineProperty(p.binding,'grantEpoch',{enumerable:true,get(){inspected++;return 1}})
 assert.equal(f.receive(p,()=>{throw Error('invalid source must not dispatch')}),false)
 assert.equal(inspected,0);assert.equal(f.writes.length,0)
})
test('private response original owner/connection/request loss at three boundaries prevents handoff and cannot revive',()=>{
 for(const lose of ['owner','connection','request'])for(const boundary of ['before-dispatch','before-stage','after-stage']){
  const f=fixture(),p=packet(lose+boundary)
  if(boundary==='before-dispatch')f[lose](false)
  const result=f.receive(p,(_w,_b,sink)=>{
   assert.notEqual(boundary,'before-dispatch')
   if(boundary==='before-stage')f[lose](false)
   assert.equal(f.stage(p,sink),boundary==='after-stage')
   if(boundary==='after-stage')f[lose](false)
   return boundary==='after-stage'
  })
  assert.equal(result,false,lose+':'+boundary)
  f[lose](true)
  assert.equal(f.receive(p,()=>{throw Error('must remain closed')}),false)
  assert.equal(f.writes.length,0)
 }
})
test('private response original transport method or identity replacement permanently refuses; no late sink substitution',()=>{
 for(const change of ['connectionIdentity','isConnectionCurrent','isRequestCurrent','enqueueOriginalOnce']){
  const f=fixture(),p=packet(change),before=f.source[change]
  assert.equal(f.receive(p,(_w,_b,sink)=>{
    assert.equal(f.stage(p,sink),true)
    f.source[change]=change==='connectionIdentity'?sha('other connection'):()=>true
    return true
  }),false)
  f.source[change]=before
  assert.equal(f.receive(p,()=>{throw Error('must remain closed')}),false)
  assert.equal(f.writes.length,0)
 }
})
test('private response finite property: transport false/throw/Promise/lost-after-enqueue unknown is sticky; re-entry rejected',()=>{
 for(const write of [()=>false,()=>{throw Error('uncertain write')},()=>Promise.resolve(true),()=>Promise.reject(Error('unknown async')),null]){
  const f=fixture(),p=packet('one')
  f.write((...args)=>{
    assert.equal(f.channel.receive(p.wire,p.binding,()=>{throw Error('no reentry')}),false)
    if(write===null){f.connection(false);return true}
    return write(...args)
  })
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink)),false)
  f.connection(true);f.write(()=>true)
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink)),false)
  assert.equal(f.writes.length,1)
 }
})
test('actual separate local OS IPC child receives one original committed response; test identity is not production trust',{timeout:10000},async()=>{
 const child=spawn(process.execPath,['-e',`process.on('message',m=>{process.send({id:m.id,body:m.body});});`],
   {stdio:['ignore','ignore','ignore','ipc'],windowsHide:true})
 // Exact original child object and real local IPC are test-only connection proof;
 // no project signer, formal role grant, network, actual user device, or production registration.
 const p=packet('private_os_child'),writes=[]
 const source={callerFingerprint,connectionIdentity:sha('ISOLATED original child connection'),
  isConnectionCurrent:()=>child.connected&&child.exitCode===null,
  isRequestCurrent:b=>b.requestSHA256===p.binding.requestSHA256&&b.grantEpoch===p.binding.grantEpoch&&b.callerFingerprint===callerFingerprint,
  enqueueOriginalOnce(b,bytes){
   writes.push(b.responseSHA256)
   return child.send({id:p.binding.requestSHA256,body:Buffer.from(bytes).toString('base64')})
  }}
 const channel=createNativeOwnerMainPrivateResponseChannel(callerFingerprint,source,()=>true);assert.ok(channel)
 try{
  const received=once(child,'message')
  assert.equal(channel.receive(p.wire,p.binding,(_w,_b,sink)=>{
   assert.equal(sink.enqueueIfChannelCurrent({...p.binding,responseSHA256:sha(p.bytes),notAfter:Date.now()+5000,monotonicNotAfterNanos:process.hrtime.bigint()+5000000000n},p.bytes),true)
   assert.equal(writes.length,0)
   return true
  }),true)
  const [message]=await received
  assert.equal(message.id,p.binding.requestSHA256);assert.deepEqual(Buffer.from(message.body,'base64'),p.bytes)
  assert.deepEqual(writes,[sha(p.bytes)])
  child.disconnect()
  assert.equal(channel.receive(p.wire,p.binding,()=>{throw Error('cannot reuse disconnected original child')}),false)
  assert.equal(writes.length,1)
 }finally{
  channel.close()
  if(child.connected)child.disconnect()
  if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited}
 }
})

test('private response original monotonic expiry before actual handoff despite held-back UTC fixture',()=>{
 const f=fixture(),p=packet('monotonic-expiry')
 const previous=Date.now,wall=previous();let utc=wall
 Date.now=()=>utc // No OS clock change; emulate rollback with actual monotonic wait.
 try{
  const result=f.receive(p,(_w,_b,sink)=>{
   assert.equal(f.stage(p,sink,{notAfter:wall+250}),true)
   utc=wall-1000
   const started=process.hrtime.bigint()
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500)
   assert.ok(process.hrtime.bigint()-started>=250000000n,'actual monotonic time exceeded original observed deadline')
   assert.equal(Date.now(),wall-1000,'UTC fixture moved backwards')
   return true
  })
  assert.equal(result,false,'elapsed original deadline cannot be restored by UTC rollback')
  assert.equal(f.writes.length,0,'no actual transport handoff after expiration')
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink)),false,'unknown original channel remains retired')
 }finally{Date.now=previous}
})
test('private response monotonic deadline must cover final original transport one-shot, unknown after callback remains sticky',()=>{
 const f=fixture(),p=packet('monotonic-handoff')
 const previous=Date.now,wall=previous()
 Date.now=()=>wall
 let accepted=0,sawDeadline=false
 try{
  f.write((binding,bytes)=>{
   assert.equal(binding.requestSHA256,p.binding.requestSHA256)
   assert.equal(binding.grantEpoch,p.binding.grantEpoch)
   assert.deepEqual(bytes,p.bytes)
   sawDeadline=typeof binding.monotonicNotAfterNanos==='bigint'
   if(!sawDeadline)return false
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500)
   if(process.hrtime.bigint()>=binding.monotonicNotAfterNanos)return false
   accepted++
   return true
  })
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink,{notAfter:wall+250})),false)
  assert.equal(sawDeadline,true,'local transport receives same process monotonic deadline')
  assert.equal(accepted,0,'fixture transport independently checks at actual enqueue edge')
  assert.equal(f.writes.length,1,'one handoff attempted, uncertainty retires channel')
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink)),false)
  assert.equal(f.writes.length,1)
 }finally{Date.now=previous}
})
test('private response forward UTC expiry remains required even while monotonic time remains',()=>{
 const f=fixture(),p=packet('utc-forward')
 const previous=Date.now,wall=previous();let current=wall
 Date.now=()=>current
 try{
  assert.equal(f.receive(p,(_w,_b,sink)=>{
   assert.equal(f.stage(p,sink,{notAfter:wall+2000}),true)
   current=wall+2000
   return true
  }),false)
  assert.equal(f.writes.length,0)
 }finally{Date.now=previous}
})

test('private response actual attempted write returns after original monotonic expiry: unknown and no re-entry',()=>{
 const f=fixture(),p=packet('late-original-callback'),previous=Date.now,wall=previous()
 Date.now=()=>wall
 try{
  f.write(()=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500);return true})
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink,{notAfter:wall+250})),false)
  assert.equal(f.writes.length,1,'the attempted effect is unknown, not retried')
  assert.equal(f.receive(p,(_w,_b,sink)=>f.stage(p,sink)),false)
  assert.equal(f.writes.length,1)
 }finally{Date.now=previous}
})

test('private response monotonic deadline is pinned before external current callback at original staging edge',()=>{
 const p=packet('prestage-deadline'),previous=Date.now,wall=previous()
 Date.now=()=>wall;let observed=0,writes=0
 const source={callerFingerprint,connectionIdentity:sha('ISOLATED prestage source'),
  isConnectionCurrent:()=>true,
  isRequestCurrent:b=>{
   observed++;assert.equal(b.requestSHA256,p.binding.requestSHA256)
   if(observed===2)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500)
   return true
  },
  enqueueOriginalOnce(){writes++;return true}
 }
 const channel=createNativeOwnerMainPrivateResponseChannel(callerFingerprint,source,()=>true)
 try{
  assert.ok(channel)
  assert.equal(channel.receive(p.wire,p.binding,(_w,_b,sink)=>sink.enqueueIfChannelCurrent(
   {...p.binding,responseSHA256:sha(p.bytes),notAfter:wall+250,monotonicNotAfterNanos:process.hrtime.bigint()+250000000n},p.bytes)),false,
   'elapsed during original authority callback must deny staging')
  assert.ok(observed>=2)
  assert.equal(writes,0)
 }finally{channel?.close();Date.now=previous}
})

test('private response slot rejects missing original receiver deadline and cannot extend earlier original deadline',()=>{
 const p=packet('missing-original-deadline'),f=fixture()
 assert.equal(f.receive(p,(_wire,_binding,sink)=>sink.enqueueIfChannelCurrent(
  {...p.binding,responseSHA256:sha(p.bytes),notAfter:Date.now()+5000},p.bytes)),false)
 assert.equal(f.writes.length,0)
 const g=fixture(),q=packet('earliest-original-deadline')
 const earlier=process.hrtime.bigint()+5000000000n
 assert.equal(g.receive(q,(_wire,_binding,sink)=>g.stage(q,sink,{notAfter:Date.now()+15000,monotonicNotAfterNanos:earlier})),true)
 assert.equal(g.writes.length,1);assert.equal(g.writes[0].binding.monotonicNotAfterNanos,earlier)
})