// Actual coached Worker receiver. Fixture commands only orchestrate timing;
 // every original passes through the production AgentLink and LocalMailbox.
import {AgentLink} from '../work/agent/worker-client.mjs'
import {protocol} from '../work/agent/worker-link.mjs'
let link,held=[],hold=false,drop=false,closed=false,mutates=0,mail=0
const report=(x)=>{if(process.connected)process.send(x)}
function accept(wire){
 try{link.accept(wire)}catch(e){report({test:'denied',op:wire.op,reason:String(e)})}
}
process.on('message',wire=>{
 if(wire.test==='initialize'){
  link=new AgentLink(wire.binding,wire.path,{current:()=>!closed,commonEpoch:wire.epoch,
   send:v=>{if(drop&&v.type==='response'){report({test:'dropped'});return}report(v)}})
  link.on('ready',()=>report({test:'ready'}))
  link.on('mail',()=>{mail++;report({test:'mail',mail})})
  link.on('original',e=>{if(e.op==='mutate')mutates++;report({test:'original',...e,mutates})})
  report({test:'initialized'})
 }else if(wire.test==='hold'){hold=true;report({test:'holding'})}
 else if(wire.test==='drop'){drop=true;report({test:'dropping'})}
 else if(wire.test==='release'){hold=false;for(const w of held)accept(w);held=[];report({test:'released'})}
 else if(wire.test==='crash'){process.exit(74)}
 else if(wire.test==='close'){closed=true;link?.close();process.disconnect()}
 else if(wire.test==='replay'){accept(wire.original)}
 else if(wire.test==='barrier'){report({test:'barrier',id:wire.id,mail,mutates})}
 else if(wire.protocol===protocol){
   if(wire.type==='original')report({test:'wire',wire})
   if(hold&&wire.type==='original'&&wire.op==='mutate'){held.push(wire);report({test:'held'})}
   else accept(wire)
 }
})
process.on('disconnect',()=>{if(!closed){closed=true;link?.close()}})
report({test:'child'})
