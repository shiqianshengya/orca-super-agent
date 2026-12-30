// Review-only private child transport. Deliberately NEVER acknowledges pause, never executes any effect.
import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
const root=dirname(fileURLToPath(import.meta.url))
let seq=0
const scope='a'.repeat(64)
function send(reply='',id=''){
 process.stdout.write(JSON.stringify({protocol:'orca-live.ui/1',seq:++seq,reply,id,profile:'private lost ACK fixture',agent:'fixture-agent',session:'fixture-session',model:'unregistered',bound:true,intakeAllowed:true,controlScopeStamp:scope,paused:false,selected:'',goal:'fixture goal',activity:'actual local IPC, no worker',evidence:'none',next:'explicit recovery',progress:'none',context:'isolated fixture',count:0,queue:[],tree:[],memory:[],results:[],approvals:[],details:[]})+'\n')
}
appendFileSync(join(root,'child-pids.ndjson'),JSON.stringify({pid:process.pid})+'\n')
createInterface({input:process.stdin}).on('line',line=>{
 const msg=JSON.parse(line);appendFileSync(join(root,'requests.ndjson'),JSON.stringify(msg)+'\n')
 if(msg.action==='control_lookup')send('unknown',msg.id)
 else if(msg.action!=='pause')send('denied',msg.id)
 // pause acknowledgement deliberately lost: UI must not resend after process restart.
})
send('ready')
