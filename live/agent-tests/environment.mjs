import { mkdirSync,writeFileSync,readFileSync,mkdtempSync,realpathSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { LiveAgent } from '../work/agent/agent.mjs'
import { canonicalHash,bytesHash,canonical } from '../work/agent/scope.mjs'
export const evidenceRoot=realpathSync(resolve(fileURLToPath(new URL('..',import.meta.url))))+'\\evidence'
mkdirSync(evidenceRoot,{recursive:true})
export function workspace(name='case') {
  const root=mkdtempSync(join(evidenceRoot,name+'-'))
  writeFileSync(join(root,'retry.log'),'502 recovered\nHTTP 503 retry held, query original receipt\nHTTP 200 no duplicate\n')
  writeFileSync(join(root,'other.log'),'200 accepted\n')
  writeFileSync(join(root,'notes.md'),'# Worker\nCheckpoint received, waiting for an acknowledgement.\n')
  return root
}
export const dbPath=root=>join(root,'agent.sqlite')
export function grant(root,name='A',now=Date.now()) {
  const docs=['other.log','retry.log','notes.md'].map(relative=>({
    kind:relative.endsWith('.log')?'log':'file',id:relative,relative,root,sha256:bytesHash(readFileSync(join(root,relative)))
  }))
  return {binding:{projectId:'OrcaLive',ownerId:'owner-main',userId:'user1',superId:'super1',
    actorId:'actor-'+name,workerId:'worker-'+name,taskId:'task-'+name,runId:'run-'+name,runVersion:1,
    dispatchId:'dispatch-'+name,dispatchKey:'dispatch-key-'+name,attempt:1,worktreeId:'isolated',
    launchToken:'launch-id-'+name,sessionId:'session-'+name,windowId:'1234',goalRevision:1,
    receiverId:'isolated-worker-mailbox-'+name,runtimeId:'runtime-'+name,queueScope:'isolation',
    budgetSHA256:canonicalHash([name,10]),grantSHA256:canonicalHash([name,root,now])},
    goal:'核对隔离项目的 503 重试证据',expires:now+300_000,actions:['read','memory','message'],
    documents:docs,allowedMilestones:['investigate','verify'],maxSteps:6,maxMs:120000,revision:1}
}
export class Owner {
  grants=new Map()
  verified=new Set()
  enabled=true
  team=true
  add(g) {this.grants.set(canonicalHash(g.binding),g);return g}
  current(b){return this.enabled?this.grants.get(canonicalHash(b))??null:null}
  verifyEvent(b,e){return this.current(b)!==null && this.verified.has(canonicalHash(e))}
  teamAllowsComputerUse(b){return this.current(b)!==null && this.team}
}
export function setup(t,options={}) {
  let time=Date.now()
  const root=workspace()
  const owner=new Owner()
  const g=owner.add(grant(root,'A',time))
  const agent=new LiveAgent(dbPath(root),owner,{auto:false,now:()=>time,...options})
  t.after(()=>agent.close())
  return {root,owner,g,agent,now:()=>time,advance:n=>time+=n,bind:role=>agent.register(g.binding,role)}
}
export function submit(id,goal='查询 503 重试日志',extra={}) {
  return {id,goal,kind:'assist',priority:1,...extra}
}
export async function drain(agent,steps=6) {
  for(let i=0;i<steps;i++) await agent.step()
}
export const uuid=()=>randomUUID()
export {canonical,canonicalHash,bytesHash,LiveAgent}
