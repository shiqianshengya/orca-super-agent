import ports from './ports.cjs'
import type { Intent, Receiver } from './ports.cjs'
import { canonical, canonicalHash, bytesHash, exact, plain, requireThat, safeId,
  type Binding, type Lease } from './scope.mjs'
import type { Store, Row } from './store.mjs'

export type Mail = Readonly<{
  to:string, subject:string, type:'status'|'question', priority:'normal'|'high',
  body:string, payload:string, run:string, interrupt:false
}>
export type ModelRequest = Readonly<{
  taskId:string, runId:string, sessionId:string, modelId:string, operationId:string,
  goal:string, documents:string[], purpose:'choose-approved-sources'
}>
export type Packet = { kind:'message.send', body:Mail }|{kind:'model.route',body:ModelRequest}
export type DeliveryResult = { operationId:string, scope:string, workerId:string, delivered:true } |
  { operationId:string, scope:string, modelId:string, documents:string[] }
export interface ReceiverDirectory {
  // The owner authenticates this transport. There is no untrusted registration message.
  original(binding:Binding,packet:Packet,signal:AbortSignal):Receiver<DeliveryResult>|null
}
export function message(row:Row,link:Lease,body:string):Mail {
  const b=link.grant.binding
  const payload=ports.withMessageTaskId(canonical({scope:link.scope,operationId:row.id,
    runId:b.runId,workerId:b.workerId,dispatchId:b.dispatchId,attempt:b.attempt,
    runVersion:b.runVersion,sessionId:b.sessionId,actorId:b.actorId,revision:b.goalRevision}),b.taskId)
  requireThat(ports.parseMessageTaskId(payload)===b.taskId,'task identity')
  return Object.freeze({to:b.workerId,type:row.kind==='ask'?'question':'status',
    subject:row.kind==='ask'?'请说明当前进展':row.kind==='advise'?'基于证据的建议':'辅助结果',
    priority:row.kind==='ask'?'high':'normal',body:plain(body,500),payload,run:b.runId,interrupt:false})
}
export function makePacket(row:Row,link:Lease,kind:Intent['kind']):Packet {
  const b=link.grant.binding
  if (kind==='model.route') {
    const modelId=link.grant.modelId
    requireThat(modelId && link.grant.actions.includes('model') && row.kind==='model','model not authorized')
    return {kind,body:{taskId:b.taskId,runId:b.runId,sessionId:b.sessionId,modelId,
      operationId:row.id+'.plan',goal:plain(row.goal),documents:link.grant.documents
        .filter(d=>link.grant.actions.includes(d.kind==='web'?'web':'read')).map(d=>d.id),purpose:'choose-approved-sources'}}
  }
  requireThat(link.grant.actions.includes('message') && (row.source==='worker'||row.source==='supervisor'),
    'message not authorized')
  return {kind,body:message(row,link,row.kind==='ask'||row.kind==='advise'?row.goal:row.result)}
}
export function requestFor(row:Row,link:Lease,packet:Packet):Intent {
  const b=link.grant.binding
  const principal={receiverId:b.receiverId,runtimeId:b.runtimeId,queueScope:b.queueScope}
  const operationId=packet.kind==='model.route'?row.id+'.plan':row.id
  const subject={taskId:b.taskId,runVersion:b.runVersion,attempt:b.attempt,launchToken:b.launchToken,
    dispatchKey:canonicalHash([b.dispatchKey,b.dispatchId,operationId,packet.kind]),
    operationId,grantSHA256:b.grantSHA256,budgetSHA256:b.budgetSHA256}
  const target={scope:link.scope,runId:b.runId,dispatchId:b.dispatchId,actorId:b.actorId,sessionId:b.sessionId,
    workerId:b.workerId,windowId:b.windowId,modelId:packet.kind==='model.route'?packet.body.modelId:null}
  return ports.intent(principal,subject,packet.kind,target,{scope:link.scope,kind:packet.kind},{
    argumentsSHA256:canonicalHash(packet),contentSHA256:bytesHash(canonical(packet.body)),
    contextSHA256:canonicalHash({scope:link.scope,source:row.source,actor:row.actor,question:row.digest})})
}
function matches(result:unknown,packet:Packet,intent:Intent,link:Lease) {
  if(packet.kind==='message.send') {
    return exact(result,['operationId','scope','workerId','delivered']) && result.scope===link.scope &&
      result.operationId===intent.operationId && result.workerId===link.grant.binding.workerId && result.delivered===true
  }
  return exact(result,['operationId','scope','modelId','documents']) && result.scope===link.scope &&
    result.operationId===intent.operationId && result.modelId===packet.body.modelId &&
    Array.isArray(result.documents) && result.documents.length>0 && result.documents.length<=link.grant.maxSteps &&
    new Set(result.documents).size===result.documents.length &&
    result.documents.every(d=>safeId(d)&&packet.body.documents.includes(d))
}
export async function deliver(db:Store,link:Lease,row:Row,packet:Packet,port:Receiver<DeliveryResult>,
  signal:AbortSignal,observeOnly:boolean) {
  const intent=requestFor(row,link,packet)
  const canObserve=()=>!signal.aborted && link.validity() && db.get(row.id)?.scope===link.scope
  const current=()=>{
    const fresh=db.get(row.id)
    return canObserve() && !observeOnly && !db.paused && !db.scopePaused(row.scope) && !!fresh && fresh.state==='running' &&
      fresh.paused===0 && fresh.cancelled===0 && db.now()<fresh.deadline && (fresh.effect==='' || fresh.effect===packet.kind) &&
      link.grant.actions.includes(packet.kind==='message.send'?'message':'model')
  }
  const policy={
    current,observer:canObserve,allowRetry:false,
    validate:(result:DeliveryResult)=>matches(result,packet,intent,link),
    onAdmission:(original:Intent,retry?:string)=>{
      requireThat(current() && !retry && original.requestSHA256===intent.requestSHA256,'expired admission')
      // The b3 transaction also appends the admitted event here, before the IPC write.
      requireThat(db.run("UPDATE jobs SET effect=?,updated=? WHERE id=? AND effect=''",packet.kind,
        db.now(),row.id)===1,'duplicate admission')
      db.run('INSERT INTO sent VALUES(?,?,?,?)',intent.operationId,link.scope,db.now(),packet.kind)
      db.note(row.id,{tool:packet.kind,action:'登记原操作',target:packet.kind==='model.route'?packet.body.modelId:packet.body.to,
        evidence:'原操作 '+intent.operationId.slice(0,16),next:'核对接收端记录',trust:'queued'})
    }
  }
  const protectedPort:Receiver<DeliveryResult>={
    principal:port.principal,
    capability:i=>port.capability(i),
    status:i=>port.status(i),
    mutate:async(i,key)=>{
      const fresh=db.get(row.id)
      requireThat(!observeOnly && !key && canObserve() && !db.paused && !db.scopePaused(row.scope) && fresh?.effect===packet.kind &&
        fresh.state==='running' && !fresh.cancelled && !fresh.paused && db.now()<fresh.deadline,
        'transmission no longer authorized')
      return port.mutate(i)
    }
  }
  return ports.operate(db,intent,protectedPort,policy,observeOnly)
}
