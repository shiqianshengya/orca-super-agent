import {createHash} from 'node:crypto'
import {listWorkerBoundTerminals} from '../worker-terminal/worker-bound-terminals'
import type {DaemonTarget} from '../../../../daemon/terminal-host/daemon-original-stop-receiver'
import type {OrcaRuntimeService} from '../../../orca-runtime'
import {canonicalRunV2} from '../runs/super-agent-native-run-create'
import {stopEntryTarget,targetHash} from './native-worker-entry'
import {nativeSingletonScopeClear,nativeScopeSealMatches} from './native-worker-resource-scope'
import {nativeWorkerStopFence,type NativeStopFenceHost} from './native-worker-stop-fence'
import {parseNativeWorkerIntent,verifyNativeWorkerStopFenceGrant} from './native-worker-preparation'
type LiveMain=Pick<OrcaRuntimeService,'getRuntimeId'|'getExistingOrchestrationDb'|'getTerminalPtyIdForHandle'|'getTerminalPaneKey'|'getTerminalProcessIncarnation'>
const sha=(v:unknown)=>createHash('sha256').update(canonicalRunV2(v)).digest('hex')
// Read-only source for an independently authenticated main/daemon transfer. Do not ship a
// shared DB connection/key or use the client's supplied anchor itself as the answer.
export function readMainDaemonStopAnchor(b:NativeStopFenceHost,input:unknown,epoch:number,
  t:Omit<DaemonTarget,'mainFenceSHA256'>,runtime:LiveMain,current:()=>boolean):string|null{
  const db=b.db,connection=db.db
  const readSnapshot=():string|null=>{
    if(b.db!==db||db.db!==connection||connection.isTransaction)return null // never attest an uncommitted native fence
    let opened=false
    try{
    connection.exec('BEGIN');opened=true
    const i=parseNativeWorkerIntent(input)
    if(!i||i.kind!=='worker.stop'||runtime.getRuntimeId()!==i.runtimeId||runtime.getExistingOrchestrationDb()!==b.db||
      t.helpersSHA256!==sha([])||!current())return null
    const observed=nativeWorkerStopFence(b,i,epoch,current,false)
    if(!('nativeEntry' in observed)||observed.nativeEntry!=='stop-fenced')return null
    const grant=verifyNativeWorkerStopFenceGrant(b,i,epoch)
    if(!grant||grant.n.requestId!==t.nativeId||grant.n.dispatchId!==t.dispatchId||grant.n.runId!==t.runId||
      grant.n.taskId!==t.taskId||grant.n.stopPinSHA256!==t.fencePinSHA256||
      !nativeScopeSealMatches(db,t.dispatchId,t.nativeId,t.fencePinSHA256)||!nativeSingletonScopeClear(db,t.dispatchId))return null
    const d=db.getDispatchContextById(t.dispatchId),w=db.getWorkerDispatch(t.dispatchId)
    const r=db.getWorkerTerminalResourceByOwner(t.dispatchId),h=t.terminalHandle
    if(!d||!w||!r||targetHash('orchestration.workerStop',i.runtimeId,stopEntryTarget(d,w))!==grant.n.stopPinSHA256||d.run_id!==t.runId||d.task_id!==t.taskId||d.creator_dispatch_id!==null||!d.capability_revoked_at||
      w.state!=='stopping'||w.runtime_epoch!==i.runtimeId||w.agent_terminal_handle!==h||w.worktree_id!==t.worktreeId||
      r.ownership_state!=='owned'||r.release_state!=='not_requested'||r.owner_dispatch_id!==t.dispatchId||
      r.origin_dispatch_id!==t.dispatchId||r.terminal_handle!==h||r.worktree_id!==t.worktreeId||
      !r.pane_key||r.pane_key!==d.assignee_pane_key||h!==d.assignee_handle||r.process_incarnation!==d.process_incarnation||
      r.process_incarnation!==t.sessionId+':'+t.incarnationId||db.getFederatedDispatch(t.dispatchId)||db.getRemoteDispatchAttachment(t.dispatchId)||
      db.listHelperDispatchIds(t.dispatchId).length||listWorkerBoundTerminals(db,t.dispatchId).length||
      runtime.getTerminalPtyIdForHandle(h)!==t.sessionId||
      runtime.getTerminalPaneKey(h)!==r.pane_key||runtime.getTerminalProcessIncarnation(h)!==r.process_incarnation)return null
    const anchor=sha({domain:'orca.main-owned-single-stop-anchor/v1',requestSHA256:i.requestSHA256,runtimeId:i.runtimeId,
      originalGrantSHA256:grant.wireSHA,mainCallerFingerprint:b.callerFingerprint,originalEpoch:epoch,resourceId:r.id,
      nativeId:t.nativeId,fencePinSHA256:t.fencePinSHA256,runId:t.runId,taskId:t.taskId,dispatchId:t.dispatchId,helpersSHA256:t.helpersSHA256,
      worktreeId:t.worktreeId,terminalHandle:h,sessionId:t.sessionId,incarnationId:t.incarnationId})
    if(!current()||verifyNativeWorkerStopFenceGrant(b,i,epoch)?.wireSHA!==grant.wireSHA||!current()||
      runtime.getExistingOrchestrationDb()!==db||runtime.getRuntimeId()!==i.runtimeId||
      runtime.getTerminalPtyIdForHandle(h)!==t.sessionId||runtime.getTerminalPaneKey(h)!==r.pane_key||
      runtime.getTerminalProcessIncarnation(h)!==r.process_incarnation||db.listHelperDispatchIds(t.dispatchId).length||
      listWorkerBoundTerminals(db,t.dispatchId).length||!nativeSingletonScopeClear(db,t.dispatchId)||
      !nativeScopeSealMatches(db,t.dispatchId,t.nativeId,t.fencePinSHA256))return null
    return b.db===db&&db.db===connection?anchor:null
    }catch{return null}finally{if(opened)connection.exec('ROLLBACK')}
  }
  try{const first=readSnapshot();return first&&readSnapshot()===first?first:null}catch{return null}
}
