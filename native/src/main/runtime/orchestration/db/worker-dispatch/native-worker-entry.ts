import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../orchestration-records'

export type WorkerMutationKey = Readonly<{
  callerFingerprint: string; requestId: string; method: string; payloadHash: string
}>
export type EntryTarget = Readonly<{
  dispatchId: string; runId: string; taskId: string; contractVersion: number
}>
type StopPin = EntryTarget & Readonly<{
  consumerGeneration: number; terminalHandle: string | null; paneKey: string | null
  orcaSessionId: string | null; processIncarnation: string | null
  worktreeId: string | null; workerRuntimeEpoch: string | null
}>
type WeakRead = { prepare(sql: string): { get(...args: string[]): unknown } }
export type NativeWorkerEntry = Readonly<{
  phase: 'start-claimed' | 'stop-fenced'; physicalOutcome: 'unknown'
}>

export const NATIVE_WORKER_ENTRY_SCHEMA = `
CREATE TABLE IF NOT EXISTS native_worker_entry_checkpoints (
  caller_fingerprint TEXT NOT NULL, request_id TEXT NOT NULL,
  method TEXT NOT NULL, payload_hash TEXT NOT NULL, target_hash TEXT NOT NULL,
  PRIMARY KEY(caller_fingerprint,request_id),
  FOREIGN KEY(caller_fingerprint,request_id)
    REFERENCES mutation_receipts(caller_fingerprint,request_id) ON DELETE CASCADE
) WITHOUT ROWID;`

const start = 'orchestration.workerStart'
const stop = 'orchestration.workerStop'
export function targetHash(method: string, runtimeId: string, pin: EntryTarget | StopPin): string | null {
  const facts = [runtimeId, pin.runId, pin.taskId, pin.dispatchId, pin.contractVersion]
  if (method === stop && 'workerRuntimeEpoch' in pin) {
    // Null/contradictory process identity can never support a pinned stop observation.
    if (pin.workerRuntimeEpoch !== runtimeId || !pin.paneKey || !pin.processIncarnation ||
        !pin.worktreeId || !pin.terminalHandle) return null
    return digest([...facts,pin.consumerGeneration,pin.terminalHandle,pin.paneKey,
      pin.orcaSessionId,pin.processIncarnation,pin.worktreeId,pin.workerRuntimeEpoch])
  }
  return method === start ? digest(facts) : null
}

const digest = (facts: readonly (string | number | null)[]) =>
  createHash('sha256').update(JSON.stringify(facts)).digest('hex')

export function stopEntryTarget(dispatch: DispatchContextRow, worker: WorkerDispatchRow): StopPin {
  return {dispatchId:dispatch.id,runId:dispatch.run_id,taskId:dispatch.task_id,
    contractVersion:dispatch.contract_version,consumerGeneration:dispatch.consumer_generation,
    terminalHandle:dispatch.assignee_handle,paneKey:dispatch.assignee_pane_key,
    orcaSessionId:dispatch.assignee_orca_session_id,processIncarnation:dispatch.process_incarnation,
    worktreeId:worker.worktree_id,workerRuntimeEpoch:worker.runtime_epoch}
}

// Called only under the native claim/CAS transaction. No ledger row creates authority.
// Retention follows its native receipt; absence, even after pruning, is always UNKNOWN.
export function captureNativeWorkerEntry(db: OrchestrationDb, method: typeof start | typeof stop,
  key: WorkerMutationKey | undefined, runtimeId: string | undefined, target: EntryTarget | StopPin): void {
  if (!runtimeId || !key || key.method !== method) return
  const hash = targetHash(method, runtimeId, target)
  if (!hash) return
  const added = db.db.prepare(`INSERT INTO native_worker_entry_checkpoints
    (caller_fingerprint,request_id,method,payload_hash,target_hash)
    SELECT r.caller_fingerprint,r.request_id,r.method,r.payload_hash,? FROM mutation_receipts r
    JOIN mutation_caller_identities c ON c.transport='local_authenticated_transport'
      AND c.caller_fingerprint=r.caller_fingerprint
    WHERE r.caller_fingerprint=? AND r.request_id=? AND r.method=? AND r.payload_hash=? AND r.state='pending'
    ON CONFLICT(caller_fingerprint,request_id) DO NOTHING`)
    .run(hash,key.callerFingerprint,key.requestId,method,key.payloadHash)
  if (Number(added.changes) === 1) {
    // Observation only: this original native invocation still uses its own existing authorization.
    db.db.prepare(`UPDATE native_worker_preparations SET entry_target_hash=? WHERE entry_target_hash IS NULL
      AND caller_fingerprint=? AND native_request_id=? AND native_method=? AND native_payload_hash=?
      AND runtime_id=? AND native_run_id=? AND native_task_id=? AND native_stop_id IS ? AND native_stop_pin IS ?`)
      .run(hash,key.callerFingerprint,key.requestId,method,key.payloadHash,runtimeId,target.runId,target.taskId,
        method===stop?target.dispatchId:null,method===stop?hash:null)
  }
}

// This attaches a bounded observation to an already authorized, exactly pinned private read.
export function readNativeWorkerEntry(db: WeakRead, key: WorkerMutationKey, runtimeId: string,
  target: StopPin): NativeWorkerEntry | undefined {
  if (key.method !== start && key.method !== stop) return undefined
  const hash=targetHash(key.method,runtimeId,target)
  if (!hash || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_worker_entry_checkpoints'").get()) return undefined
  const found=db.prepare(`SELECT 1 FROM native_worker_entry_checkpoints
    WHERE caller_fingerprint=? AND request_id=? AND method=? AND payload_hash=? AND target_hash=?`)
    .get(key.callerFingerprint,key.requestId,key.method,key.payloadHash,hash)
  return found ? {phase:key.method===start?'start-claimed':'stop-fenced',physicalOutcome:'unknown'} : undefined
}