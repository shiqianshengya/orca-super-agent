import { AgentLink } from '../work/agent/worker-client.mjs'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { protocol } from '../work/agent/worker-link.mjs'
import { performance } from 'node:perf_hooks'

let link,held,trace,delayId
let active=true
const report=(name,body={})=>process.send?.({test:name,pid:process.pid,at:Date.now(),...body})
const times=new Map()
process.on('disconnect',()=>{active=false;link?.close();process.exitCode=0})
process.on('message',wire=>{
  try {
    if(wire.test==='initialize') {
      const {binding,root,expires,hold}=wire
      trace=join(root,binding.workerId+'.ndjson')
      link=new AgentLink(binding,join(root,'worker-inbox.sqlite'),{
        current:()=>active&&Date.now()<expires,
        send:packet=>{
          if(packet.type==='response' && packet.id===delayId) {
            held=packet
            report('after-commit',{operationId:hold})
          } else process.send(packet)
        },
        onEvent:e=>report('event',{seq:e.seq,job:e.job,action:e.action,tool:e.tool,state:e.state})
      })
      link.on('ready',i=>report('registered',i))
      link.on('receipt',({id,value})=>report('receipt',{id,value,elapsed:times.has(id)?performance.now()-times.get(id):0}))
      link.on('original',e=>{
        appendFileSync(trace,JSON.stringify({...e,pid:process.pid,at:Date.now()})+'\n')
        if(e.op==='mutate'&&e.operationId===hold)delayId=e.channelId
        report('original',e)
      })
      link.on('mail',({id})=>report('mail',{id}))
      report('initialized')
    } else if(wire.test==='question') {
      times.set(wire.id,performance.now())
      const action=link.submit({id:wire.id,goal:'查询 503 重试日志',priority:2,kind:'assist',target:'retry.log'})
      report('requested',{id:wire.id,action})
    } else if(wire.test==='release') {
      if(!held)throw Error('missing held receipt')
      process.send(held)
      held=undefined
    } else if(wire.test==='close') {
      link?.disconnect()
      active=false
      process.disconnect()
    } else if(wire.protocol===protocol) link.accept(wire)
  } catch(error) {
    report('worker-error',{error:String(error),stack:error.stack})
    link?.close()
    process.exitCode=2
    if(process.connected)process.disconnect()
  }
})
