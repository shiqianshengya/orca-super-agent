import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {WorkerHub} from '../work/agent/worker-link.mjs'
import {Owner,grant,workspace,dbPath,LiveAgent} from './environment.mjs'

// Intentionally invoked SEPARATELY as a remaining formal admission gate,
// not skipped or represented as a passing production test. This is an actual
// independent child IPC fixture, whose messages NEVER perform effects.
test('formal simultaneous owner/transport authority requires common monotonic admission; independent callbacks can still disagree',async t=>{
 const root=workspace('common-epoch-blocker'),owner=new Owner(),g=owner.add(grant(root))
 let armed=false,ownerRead=false,withdrawn=false
 const original=owner.current.bind(owner)
 owner.current=b=>{const value=original(b);if(armed)ownerRead=true;return value}
 const hub=new WorkerHub(()=>{
   // Last independent transport callback revokes the external owner after
   // owner was read. No local detach or process event yet. Outer local
   // membership still exists; no common durable revocation epoch is supplied.
   if(armed&&ownerRead){owner.enabled=false;withdrawn=true}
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
 hub.connect(agent,g.binding,child)
 await until(()=>events.some(e=>e.fixture==='registered'))
 const abort=new AbortController(),receiver=hub.original(g.binding,{kind:'message.send'},abort.signal)
 assert.ok(receiver)
 armed=true
 const pending=receiver.mutate({operationId:'inert epoch boundary fixture'},undefined)
 child.send({fixture:'barrier',id:'formal-common-epoch'})
 await until(()=>events.some(e=>e.fixture==='barrier'&&e.id==='formal-common-epoch'))
 const result=events.find(e=>e.fixture==='barrier'&&e.id==='formal-common-epoch')
 abort.abort()
 assert.equal(await pending,null,'fixture never confirms an effect')
 assert.equal(withdrawn,true)
 console.log('REAL local IPC counterexample: external owner withdrawn during last independent transport callback='+withdrawn+
   ' inert original wire count='+result.originals+' effect or receipt verified=false')
 assert.equal(result.originals,0,'FORMAL GATE NOT SATISFIED: no shared independent epoch; do not claim simultaneous authorization or enable production.')
})