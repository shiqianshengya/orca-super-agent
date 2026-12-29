import {listWorkerBoundTerminals} from '../worker-terminal/worker-bound-terminals'
import { canonicalRunV2 } from '../runs/super-agent-native-run-create'
import { stopEntryTarget, targetHash } from './native-worker-entry'
import { nativeSingletonScopeClear, nativeScopeSealMatches } from './native-worker-resource-scope'
import { parseNativeWorkerIntent, verifyNativeWorkerStopFenceGrant,
  type BoundNativeWorkerPreparation, type NativeMapping, type NativeWorkerIntent } from './native-worker-preparation'

// Private native source only. Do not register this standalone phase as worker.stop:
// coordinating the subsequent provider action needs its own exact incarnation/lease.
export interface NativeStopFenceHost extends BoundNativeWorkerPreparation {
  // The signed product registration must independently verify the *exclusive*, fresh original
  // issuance, not infer it from an absent receipt. No shipping host supplies this source.
  currentFirstHandoff(intent: NativeWorkerIntent, mapping: Readonly<NativeMapping>): boolean
}
export const NATIVE_WORKER_STOP_FENCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS native_worker_stop_fences (
  principal TEXT NOT NULL, dispatch_key TEXT NOT NULL, operation_id TEXT NOT NULL,
  native_id TEXT NOT NULL UNIQUE, intent TEXT NOT NULL, original_target_hash TEXT NOT NULL UNIQUE,
  grant_sha TEXT NOT NULL, grant_epoch INTEGER NOT NULL, caller_fingerprint TEXT NOT NULL,
  PRIMARY KEY(principal, dispatch_key), UNIQUE(principal, operation_id)
) WITHOUT ROWID;
-- REPLACE can delete a conflicting row without firing a DELETE trigger. Reject it first,
-- independent of recursive_triggers and on every original uniqueness dimension.
CREATE TRIGGER IF NOT EXISTS native_worker_stop_fence_original_not_replaced BEFORE INSERT ON native_worker_stop_fences
WHEN EXISTS (SELECT 1 FROM native_worker_stop_fences WHERE
  (principal=NEW.principal AND (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id))
  OR native_id=NEW.native_id OR original_target_hash=NEW.original_target_hash)
BEGIN SELECT RAISE(ABORT,'native worker stop fence is retained'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_stop_fence_not_prepared BEFORE INSERT ON native_worker_stop_fences
WHEN EXISTS (SELECT 1 FROM native_worker_preparations WHERE
  (principal=NEW.principal AND (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id))
  OR native_request_id=NEW.native_id)
BEGIN SELECT RAISE(ABORT,'original already bound for observation'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_preparation_not_fenced BEFORE INSERT ON native_worker_preparations
WHEN EXISTS (SELECT 1 FROM native_worker_stop_fences WHERE
  (principal=NEW.principal AND (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id))
  OR native_id=NEW.native_request_id)
BEGIN SELECT RAISE(ABORT,'original already bound for stop fence'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_preparation_not_fenced_on_update
BEFORE UPDATE OF principal,dispatch_key,operation_id,native_request_id ON native_worker_preparations
WHEN EXISTS (SELECT 1 FROM native_worker_stop_fences WHERE
  (principal=NEW.principal AND (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id))
  OR native_id=NEW.native_request_id)
BEGIN SELECT RAISE(ABORT,'original already bound for stop fence'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_stop_fence_id_excluded_on_update
BEFORE UPDATE OF request_id ON mutation_receipts WHEN NEW.request_id GLOB 'stopf_*' AND
  EXISTS (SELECT 1 FROM native_worker_stop_fences WHERE native_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'private native stop fence is not a public receipt'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_stop_fence_id_excluded_from_ordinary_receipts
BEFORE INSERT ON mutation_receipts WHEN NEW.request_id GLOB 'stopf_*' AND
  EXISTS (SELECT 1 FROM native_worker_stop_fences WHERE native_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'private native stop fence is not a public receipt'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_stop_fence_no_update BEFORE UPDATE ON native_worker_stop_fences
BEGIN SELECT RAISE(ABORT,'native worker stop fence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_stop_fence_no_delete BEFORE DELETE ON native_worker_stop_fences
BEGIN SELECT RAISE(ABORT,'native worker stop fence is retained'); END;`
// Historic ordinary receipts (including an accidental same-prefix ID) retain their ordinary
// route. An allocated private native ID is not a new/replayable public mutation.
export function isConsumedPrivateWorkerFenceId(db: BoundNativeWorkerPreparation['db'], id: string): boolean {
  return /^stopf_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) &&
    !!db.db.prepare('SELECT 1 FROM native_worker_stop_fences WHERE native_id=?').get(id)
}
// Deliberately not a mutation_receipts FK: GC, grant expiration and signer rotation cannot
// make this once-entered original reusable. Full ledger refuses rather than evicting.
const denied = Object.freeze({state:'unknown',reason:'denied-or-unavailable'})
export function nativeWorkerStopFence(b: NativeStopFenceHost, input: unknown,
  epoch: number, current: () => boolean, enter: boolean) {
  try {
    const i=parseNativeWorkerIntent(input)
    if(!i||i.kind!=='worker.stop'||!current())return denied
    const grant=()=>verifyNativeWorkerStopFenceGrant(b,i,epoch)
    const g=grant()
    if(!g||!g.n.dispatchId||!g.n.stopPinSHA256||!current())return denied
    const principal=canonicalRunV2([i.receiverId,i.queueScope,i.runtimeId]), wire=canonicalRunV2(i)
    const sql=b.db.db,n=g.n
    const row=()=>sql.prepare('SELECT * FROM native_worker_stop_fences WHERE principal=? AND dispatch_key=?').get(principal,i.dispatchKey)
    const known=()=>{const r=row();return !!r&&r.intent===wire&&r.operation_id===i.operationId&&r.native_id===n.requestId&&
      r.original_target_hash===n.stopPinSHA256&&r.caller_fingerprint===b.callerFingerprint&&r.grant_epoch===epoch&&r.grant_sha===g.wireSHA}
    const sameOriginalResources=(dispatchId:string)=>{
      // Bound-terminal ownership is indexed by the original resource's first Dispatch, not the
      // reassigned current worker. The singleton native scope never admits a reused terminal.
      const resource=b.db.getWorkerTerminalResourceByOwner(dispatchId)
      if(resource&&resource.origin_dispatch_id!==dispatchId)return false
      return nativeSingletonScopeClear(b.db,dispatchId)&&!b.db.listHelperDispatchIds(dispatchId).length&&!listWorkerBoundTerminals(b.db,dispatchId).length
    }
    const confirm=()=>{if(!current()||grant()?.wireSHA!==g.wireSHA||!current())throw Error('stop fence grant not current')}
    if(enter&&!row()){
      const fresh=()=>{confirm();if(b.currentFirstHandoff(i,Object.freeze({...n}))!==true)throw Error('no exclusive first handoff');confirm()}
      b.db.beginWorkerStop(n.dispatchId!,i.runtimeId,undefined,{
        enter(d,w){
          fresh()
          if(d.id!==n.dispatchId||d.run_id!==n.runId||d.task_id!==n.taskId||w.runtime_epoch!==i.runtimeId||
            d.assignee_handle!==w.agent_terminal_handle||!w.agent_terminal_handle||d.capability_revoked_at!==null||d.creator_dispatch_id!==null||
            b.db.getFederatedDispatch(d.id)||b.db.getRemoteDispatchAttachment(d.id)||!sameOriginalResources(d.id)||
            targetHash('orchestration.workerStop',i.runtimeId,stopEntryTarget(d,w))!==n.stopPinSHA256||
            sql.prepare('SELECT 1 FROM mutation_receipts WHERE request_id=?').get(n.requestId)||
            sql.prepare('SELECT 1 FROM native_worker_preparations WHERE (principal=? AND (dispatch_key=? OR operation_id=?)) OR native_request_id=?')
              .get(principal,i.dispatchKey,i.operationId,n.requestId)||
            Number(sql.prepare('SELECT COUNT(*) AS n FROM native_worker_stop_fences').get()?.n)>=8192)
            throw Error('stop fence original or target unavailable')
          sql.prepare('INSERT INTO native_worker_stop_fences(principal,dispatch_key,operation_id,native_id,intent,original_target_hash,grant_sha,grant_epoch,caller_fingerprint) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(principal,i.dispatchKey,i.operationId,n.requestId,wire,n.stopPinSHA256,g.wireSHA,epoch,b.callerFingerprint)
          sql.prepare('INSERT INTO native_worker_scope_seals(dispatch_id,native_id,target_hash,terminal_handle,pane_key,process_incarnation,orca_session_id) VALUES(?,?,?,?,?,?,?)')
            .run(d.id,n.requestId,n.stopPinSHA256,d.assignee_handle,d.assignee_pane_key,d.process_incarnation,d.assignee_orca_session_id)
        },
        confirm(){fresh();if(!known()||!nativeScopeSealMatches(b.db,n.dispatchId!,n.requestId,n.stopPinSHA256!)||!sameOriginalResources(n.dispatchId!))throw Error('singleton stop fence scope changed')}
      })
    }
    confirm()
    if(!known())return denied
    confirm()
    return {state:'unknown',nativeEntry:'stop-fenced',physicalOutcome:'unknown',requestSHA256:i.requestSHA256}
  } catch {return denied}
}
