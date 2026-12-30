import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {WorkerHub} from '../work/agent/worker-link.mjs'
import {Owner,grant,workspace,dbPath,LiveAgent} from './environment.mjs'

async function fixture(t){
 const root=workspace('transport-property'),owner=new Owner(),g=owner.add(grant(root))
 let transport='allow'
 const hub=new WorkerHub(()=>{
   if(transport==='deny')return false
   if(transport==='throw')throw Error('independent transport unavailable')
   if(transport==='close'){hub.close();return true}
   return true
 })
 const agent=new LiveAgent(dbPath(root),owner,{receivers:hub,auto:false})
 const child=fork(new URL('./worker-admission-child.mjs',import.meta.url),[],{windowsHide:true,execArgv:[],stdio:['ignore','ignore','pipe','ipc']})
 const events=[];child.on('message',v=>events.push(v))
 child.stderr.on('data',b=>process.stderr.write(b))
 const until=async fn=>{const end=Date.now()+3000;while(!fn()){
   if(child.exitCode!==null||Date.now()>=end)throw Error('actual child IPC timeout')
   await delay(5)
 }}
 t.after(async()=>{
   hub.close()
   if(child.connected){const done=once(child,'exit');child.send({fixture:'close'});await done}
   else if(child.exitCode===null&&child.signalCode===null)await once(child,'exit')
   await agent.close()
 })
 await until(()=>events.some(e=>e.fixture==='ready'))
 const detach=hub.connect(agent,g.binding,child)
 await until(()=>events.some(e=>e.fixture==='registered'))
 const barrier=async id=>{
   child.send({fixture:'barrier',id})
   await until(()=>events.some(e=>e.fixture==='barrier'&&e.id===id))
   return events.find(e=>e.fixture==='barrier'&&e.id===id)
 }
 return {hub,g,owner,detach,barrier,transport:v=>{transport=v}}
}
for(const operation of ['mutate','status'])for(const transition of ['normal','transport-deny','transport-throw','transport-close','owner-invalid','owner-detach','owner-revokes-transport']){
 test('property actual original child IPC '+operation+' / '+transition,async t=>{
   const f=await fixture(t),stop=new AbortController(),receiver=f.hub.original(f.g.binding,{kind:'message.send'},stop.signal)
   assert.ok(receiver)
   const current=f.owner.current.bind(f.owner)
   if(transition.startsWith('transport-'))f.transport(transition.slice('transport-'.length))
   if(transition==='owner-invalid')f.owner.enabled=false
   if(transition==='owner-detach')f.owner.current=b=>{f.detach();return current(b)}
   if(transition==='owner-revokes-transport')f.owner.current=b=>{f.transport('deny');return current(b)}
   const pending=operation==='mutate'?receiver.mutate({operationId:'inert property original'},undefined):receiver.status({operationId:'inert property original'})
   const observed=await f.barrier('property-original')
   stop.abort();assert.equal(await pending,null)
   const ok=transition==='normal'
   assert.equal(observed.originals,+ok)
   f.transport('allow');f.owner.current=current;f.owner.enabled=true
   assert.equal(f.hub.connected(f.g.binding),ok,'retired original cannot resume')
 })
}