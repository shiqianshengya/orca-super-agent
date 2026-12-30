import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const [compiled,db]=process.argv.slice(2)
const {LiveAgent}=await import(pathToFileURL(join(compiled,'agent.mjs')))
const {serve}=await import(pathToFileURL(join(compiled,'presentation.mjs')))
const {canonicalHash}=await import(pathToFileURL(join(compiled,'scope.mjs')))
function grant(n) {
  return {binding:{projectId:'isolated',ownerId:'owner',userId:'user-'+n,superId:'super-'+n,
    actorId:'actor-'+n,workerId:'worker-'+n,taskId:'task-'+n,runId:'run-'+n,runVersion:1,
    dispatchId:'dispatch-'+n,dispatchKey:'key-'+n,attempt:1,worktreeId:'worktree-'+n,
    launchToken:'launch-'+n,sessionId:'session-'+n,windowId:'1234',goalRevision:1,
    receiverId:'receiver-'+n,runtimeId:'runtime-'+n,queueScope:'isolation',
    budgetSHA256:canonicalHash([n,1]),grantSHA256:canonicalHash([n,2])},
    goal:'scope '+n,expires:Date.now()+300000,actions:['read'],documents:[],allowedMilestones:[],
    maxSteps:2,maxMs:120000,revision:1}
}
const a=grant('a'),b=grant('b')
const grants=new Map([a,b].map(g=>[canonicalHash(g.binding),g]))
const owner={current:q=>grants.get(canonicalHash(q))??null,teamAllowsComputerUse:()=>false,verifyEvent:()=>false}
const agent=new LiveAgent(db,owner,{auto:false})
const ua=agent.register(a.binding,'user'),wa=agent.register(a.binding,'worker'),ub=agent.register(b.binding,'user')
for(const [id,link] of [['a-user',ua],['a-worker',wa],['b-user',ub]])
  if(!agent.db.get(id))agent.submit(link,{id,goal:'isolated '+id,priority:1,kind:'assist'})
if(!agent.db.get('held'))agent.hold('held','unbound question')
let current=null
process.on('message',m=>{
  if(m==='a')current=ua
  if(m==='worker')current=wa
  if(m==='spoof-a')current={...ua,validity:()=>true}
  if(m==='b')current=ub
  if(m==='none')current=null
  if(m==='revoke-a'){grants.delete(canonicalHash(a.binding));current=ua}
  if(m==='revoke-a-null'){grants.delete(canonicalHash(a.binding));current=null}
  if(m==='restore-a-old'){grants.set(canonicalHash(a.binding),a);current=ua}
  if(m==='fresh-a'){
    grants.set(canonicalHash(a.binding),a)
    agent.disconnect(ua)
    current=agent.register(a.binding,'user')
  }
  // Test fixture admission switch only, not product transport.
  process.send({mode:m})
})
serve(agent,()=>current,'isolated scoped fixture')
