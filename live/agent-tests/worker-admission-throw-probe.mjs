import {fork} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {WorkerHub} from '../work/agent/worker-link.mjs'
import {Owner,grant,workspace,dbPath,LiveAgent} from './environment.mjs'
const root=workspace('worker-admission')
const owner=new Owner(),g=owner.add(grant(root))
let behavior='allow'
const hub=new WorkerHub(()=>{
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
const close=async ()=>{
 hub.close()
 if(child.connected){const done=once(child,'exit');child.send({fixture:'close'});await done}
 else if(child.exitCode===null&&child.signalCode===null)await once(child,'exit')
 await agent.close()
}
await until(()=>events.some(e=>e.fixture==='ready'),'ready')
hub.connect(agent,g.binding,child)
behavior='throw' // actual hello authentication callback throws
try {
 await until(()=>events.some(e=>e.fixture==='hello-sent'),'hello')
 child.send({fixture:'barrier',id:'throw-hello'})
 await until(()=>events.some(e=>e.fixture==='barrier'&&e.id==='throw-hello'),'barrier')
 const answer=events.find(e=>e.fixture==='barrier'&&e.id==='throw-hello')
 if(answer.registered!==0||answer.originals!==0||hub.connected(g.binding))throw Error('retired hello accepted')
 console.log('actual child hello admission throw safely retired')
} finally {await close()}