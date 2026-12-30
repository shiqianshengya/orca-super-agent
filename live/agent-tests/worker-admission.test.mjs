import test from 'node:test'
import assert from 'node:assert/strict'
import {fork,spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {WorkerHub} from '../work/agent/worker-link.mjs'
import {Owner,grant,workspace,dbPath,LiveAgent} from './environment.mjs'

async function fixture(t,helloBehavior='allow'){
 const root=workspace('worker-admission')
 const owner=new Owner(),g=owner.add(grant(root))
 let behavior='allow',admissions=0
 const hub=new WorkerHub(()=>{
   admissions++
   if(behavior==='close'){hub.close();return true}
   if(behavior==='deny')return false
   if(behavior==='throw')throw Error('independent admission unavailable')
   return true
 })
 const agent=new LiveAgent(dbPath(root),owner,{receivers:hub,auto:false})
 const child=fork(new URL('./worker-admission-child.mjs',import.meta.url),[],{
   windowsHide:true,execArgv:[],stdio:['ignore','ignore','pipe','ipc']})
 const events=[]
 child.on('message',wire=>events.push(wire))
 child.stderr.on('data',b=>process.stderr.write(b))
 const until=async (predicate,label)=>{
   const end=Date.now()+3000
   while(!predicate()){
     if(child.exitCode!==null||Date.now()>=end)throw Error('actual child IPC timeout: '+label)
     await delay(5)
   }
 }
 t.after(async()=>{
   hub.close()
   if(child.connected){const done=once(child,'exit');child.send({fixture:'close'});await done}
   else if(child.exitCode===null&&child.signalCode===null)await once(child,'exit')
   await agent.close()
 })
 await until(()=>events.some(e=>e.fixture==='ready'),'ready')
 const detach=hub.connect(agent,g.binding,child)
 behavior=helloBehavior==='owner-close'?'allow':helloBehavior
 if(helloBehavior==='owner-close'){
   const current=owner.current.bind(owner);let entered=false
   owner.current=b=>{if(!entered){entered=true;hub.close()}return current(b)}
 }
 await until(()=>events.some(e=>e.fixture==='hello-sent'),'actual hello')
 if(helloBehavior==='allow')await until(()=>events.some(e=>e.fixture==='registered'),'registered')
 async function barrier(id){
   child.send({fixture:'barrier',id})
   await until(()=>events.some(e=>e.fixture==='barrier'&&e.id===id),'ordered IPC barrier')
   return events.find(e=>e.fixture==='barrier'&&e.id===id)
 }
 return {hub,g,child,agent,owner,detach,barrier,events,until,admissions:()=>admissions,behavior:value=>{behavior=value}}
}

test('actual idle child is not a connected Worker after independent admission revocation; cannot revive',async t=>{
 const f=await fixture(t)
 assert.equal(f.hub.connected(f.g.binding),true)
 f.behavior('deny')
 assert.equal(f.hub.connected(f.g.binding),false,'lost admission must not remain connected')
 f.behavior('allow')
 assert.equal(f.hub.connected(f.g.binding),false,'retired original must never reappear')
})

test('actual original mutation wire is not delivered if admission callback synchronously retires connection',async t=>{
 const f=await fixture(t)
 const stop=new AbortController(),receiver=f.hub.original(f.g.binding,{kind:'message.send'},stop.signal)
 assert.ok(receiver)
 f.behavior('close')
 const sent=receiver.mutate({operationId:'not-a-real-operation'},undefined)
 const observed=await f.barrier('after-original')
 stop.abort()
 assert.equal(await sent,null)
 assert.equal(observed.originals,0,'ordered actual IPC must contain no original mutation')
 assert.equal(f.hub.connected(f.g.binding),false)
})

test('actual original status admission exception is safely refused and retires instead of throwing',async t=>{
 const f=await fixture(t)
 const stop=new AbortController(),receiver=f.hub.original(f.g.binding,{kind:'message.send'},stop.signal)
 assert.ok(receiver);f.behavior('throw')
 let threw=false,result
 try{result=await receiver.status({operationId:'not-a-real-operation'})}catch{threw=true}
 const observed=await f.barrier('after-exception')
 assert.equal(observed.originals,0)
 assert.equal(threw,false,'admission exception is an unavailable authority, not a propagated failure')
 assert.equal(result,null)
 f.behavior('allow');assert.equal(f.hub.connected(f.g.binding),false)
})

test('actual hello is not registered if the admission callback retires its original connection',async t=>{
 const f=await fixture(t,'close')
 const observed=await f.barrier('after-hello')
 assert.equal(observed.registered,0,'retired connection must never register a new Worker')
 assert.equal(f.hub.connected(f.g.binding),false)
})

test('actual original hello admission exception cannot crash isolated owner process',async()=>{
 const child=spawn(process.execPath,[fileURLToPath(new URL('./worker-admission-throw-probe.mjs',import.meta.url))],
   {windowsHide:true,stdio:['ignore','pipe','pipe']})
 let stdout='',stderr=''
 child.stdout.on('data',x=>stdout+=String(x))
 child.stderr.on('data',x=>stderr+=String(x))
 const [code]=await once(child,'exit')
 assert.equal(code,0,'original isolated owner crashed: '+stderr)
 assert.match(stdout,/actual child hello admission throw safely retired/u)
})
test('actual detached original ChildProcess cannot be registered again with the old binding',async t=>{
 const f=await fixture(t)
 f.detach()
 assert.throws(()=>f.hub.connect(f.agent,f.g.binding,f.child),/owner process admission required/u)
 assert.equal(f.hub.connected(f.g.binding),false)
})

test('actual owner grant callback cannot register a Worker after it synchronously retires the transport',async t=>{
 const f=await fixture(t,'owner-close')
 const observed=await f.barrier('after-owner-callback')
 assert.equal(observed.registered,0,'owner callback retired original connection during register')
 assert.equal(f.hub.connected(f.g.binding),false)
})
for(const operation of ['mutate','status']){
 test('actual '+operation+' IPC denied when last owner callback revokes independent admission without detaching',async t=>{
   const f=await fixture(t),stop=new AbortController()
   const receiver=f.hub.original(f.g.binding,{kind:'message.send'},stop.signal)
   assert.ok(receiver)
   const current=f.owner.current.bind(f.owner)
   f.owner.current=b=>{f.behavior('deny');return current(b)}
   const sent=operation==='mutate'?receiver.mutate({operationId:'not-a-real-operation'},undefined):
     receiver.status({operationId:'not-a-real-operation'})
   const answer=await f.barrier('after-owner-revoke-'+operation)
   stop.abort();assert.equal(await sent,null)
   console.log('actual original '+operation+' after owner revocation wireCount='+answer.originals)
   assert.equal(answer.originals,0)
   f.behavior('allow');f.owner.current=current
   assert.equal(f.hub.connected(f.g.binding),false)
 })
}

test('actual event IPC cannot leave if its owner callback revokes independent admission without detaching',async t=>{
 const f=await fixture(t)
 f.child.send({fixture:'submit'})
 await f.until(()=>f.events.some(e=>e.fixture==='receipt-seen')&&f.events.some(e=>e.fixture==='event-seen'),'original real fixture submit and event')
 await new Promise(resolve=>setImmediate(resolve))
 const before=await f.barrier('event-before')
 assert.ok(before.events>=1)
 const current=f.owner.current.bind(f.owner),baseline=f.admissions()
 // Direct original Store note in this isolated synthetic job only; the
 // normal LiveAgent subscription then performs actual outbound event IPC.
 f.agent.db.transaction(()=>f.agent.db.note('fixture-job',{tool:'PowerShell',action:'check',target:'fixture',
   evidence:'new inert fixture event',next:'review',trust:'worker'}))
 f.owner.current=b=>{if(f.admissions()>baseline)f.behavior('deny');return current(b)}
 f.agent.wake()
 await new Promise(resolve=>setImmediate(resolve))
 const after=await f.barrier('event-after-owner-revoke')
 console.log('actual outbound event count before='+before.events+' after='+after.events)
 assert.equal(after.events,before.events)
 f.behavior('allow');f.owner.current=current
 assert.equal(f.hub.connected(f.g.binding),false)
})