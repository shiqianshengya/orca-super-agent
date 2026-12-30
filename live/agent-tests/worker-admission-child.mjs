import {protocol} from '../work/agent/worker-link.mjs'
let registered=0, originals=0, events=0, receipts=0, correlation, scope
const send=value=>{if(process.connected)process.send(value)}
process.on('message',wire=>{
  if(wire?.fixture==='barrier'){
    send({fixture:'barrier',id:wire.id,registered,originals,events,receipts})
  }else if(wire?.fixture==='submit'){
    send({protocol,correlation,scope,type:'submit',id:'fixture-job',goal:'check independent fixture',priority:1,kind:'assist',target:''})
  }else if(wire?.fixture==='close'){
    if(process.connected)process.disconnect()
  }else if(wire?.protocol===protocol){
    if(wire.type==='bind'){
      correlation=wire.correlation;scope=wire.scope
      send({protocol,correlation:wire.correlation,scope:wire.scope,type:'hello',pid:process.pid,after:0})
      send({fixture:'hello-sent'})
    }else if(wire.type==='registered'){
      registered++;send({fixture:'registered'})
    }else if(wire.type==='event'){
      events++;send({fixture:'event-seen'})
    }else if(wire.type==='receipt'){
      receipts++;send({fixture:'receipt-seen'})
    }else if(wire.type==='original'){
      // Actual original IPC reached the child. This inert fixture NEVER
      // performs a provider effect or issues a success receipt.
      originals++
      send({fixture:'original-seen'})
    }
  }
})
process.on('disconnect',()=>{process.exitCode=0})
send({fixture:'ready'})