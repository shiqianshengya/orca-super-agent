import { createHash } from 'node:crypto'
import type { DispatchContextRow, MutationReceiptRow, WorkerDispatchRow } from '../orchestration-records'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import { readNativeWorkerEntry, type NativeWorkerEntry } from '../worker-dispatch/native-worker-entry'
import { canonicalRunV2 } from './super-agent-native-run-create'

/**
 * Internal diagnostic readback of an original *native* mutation. This is
 * deliberately NOT a receiver-envelope/v2 proof or a retry authorization.
 * Existing native request-show can create a caller identity, and worker-show
 * can settle a stranded worker. Neither RPC is used here.
 */
type OriginalKey = Readonly<{
  receiverId: string
  queueScope: string
  runtimeId: string
  operationId: string
  dispatchKey: string
  requestSHA256: string
}>
type OriginalDispatch = Readonly<{
  dispatchId: string
  runId: string
  taskId: string
  contractVersion: number
  consumerGeneration: number
  terminalHandle: string | null
  paneKey: string | null
  orcaSessionId: string | null
  processIncarnation: string | null
  worktreeId: string | null
  workerRuntimeEpoch: string | null
}>
export type VerifiedOriginalNativeReadGrant = Readonly<{
  key: OriginalKey
  epoch: number
  expiresAt: number
  ownerProofSHA256: string
  callerFingerprint: string
  method: string
  requestId: string
  payloadHash: string
  dispatch: OriginalDispatch | null
}>
/**
 * A formal registration source must verify the host identity/signature and
 * supply the original, already-bound native key (including the payload hash
 * captured at native admission), never recompute against today's live pane.
 * Registration/revocation must commit in the same native DB. No registration
 * implementation or public endpoint is supplied by this module.
 */
export interface VerifiedOriginalNativeReadSource {
  current(key: OriginalKey): VerifiedOriginalNativeReadGrant | null
}
/**
 * A trusted owner supplies an already-open native connection and its bound
 * runtime identity. Never open/init a database from a diagnostic read, never
 * call a runtime/PTY accessor, and never expose an execution-capable method.
 */
interface ReadConnection {
  exec(sql: string): unknown
  prepare(sql: string): {
    get(...args: (string | number)[]): unknown
    all(...args: (string | number)[]): unknown[]
  }
}
export interface NativeOriginalReadContext {
  readonly runtimeId: string
  readonly db: ReadConnection
}
type ReadGrantRow = { epoch: number; expires_at: number; revoked: number; body: string }
type NativeReceiptSummary = Readonly<{
  requestId: string
  method: string
  payloadHash: string
  nativeState: 'pending' | 'completed'
  receiptSHA256: string | null
}>
type HelperSummary = Readonly<{
  id: string
  creatorDispatchId: string
  dispatchState: string
  workerState: string | null
  workerStage: string | null
  workerError: boolean
  consumerGeneration: number
}>
type DispatchSummary = Readonly<{
  id: string
  runId: string
  taskId: string
  consumerGeneration: number
  dispatchState: string
  workerState: string | null
  workerStage: string | null
  workerError: boolean
  persistedOriginalIdentity: 'matched'
  liveProcess: 'not-observed'
  terminalResource: null | { ownershipState: string; releaseState: string; releaseError: boolean }
  helpers: readonly HelperSummary[]
  persistedHelperListingComplete: boolean
}>
type Diagnostic = Readonly<{
  state: 'unknown'
  reason: 'denied-or-unavailable' | 'native-absent' | 'native-pending' | 'native-completed-not-v2-proof' | 'native-mismatch'
  nativeEntry?: NativeWorkerEntry
  native?: NativeReceiptSummary
  dispatch?: DispatchSummary
}>
const unknown = (reason: Diagnostic['reason']): Diagnostic => Object.freeze({ state: 'unknown', reason })
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(value)
const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const supported = new Set([
  'orchestration.runCreate', 'orchestration.runUse', 'orchestration.workerStart',
  'orchestration.workerStop', 'orchestration.workerRelease', 'orchestration.peerRunCancel',
  'orchestration.send', 'agent.send', 'terminal.send'
])

type Dict = Record<string, unknown>
const object = (value: unknown): value is Dict =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype

function keyOf(input: unknown): OriginalKey | null {
  if (!object(input)) return null
  const names = ['receiverId','queueScope','runtimeId','operationId','dispatchKey','requestSHA256'] as const
  if (Reflect.ownKeys(input).length !== names.length || !names.every(name => {
    const descriptor = Object.getOwnPropertyDescriptor(input,name)
    return !!descriptor?.enumerable && 'value' in descriptor
  })) return null
  if (!names.slice(0,5).every(name=>identifier(input[name])) || !hex(input.requestSHA256)) return null
  return Object.freeze(JSON.parse(canonicalRunV2(input)) as OriginalKey)
}
/** Internal exact original read key validation reused by the native response grant fence. */
export function parseNativeOriginalReadKey(value: unknown): OriginalKey | null {
  return keyOf(value)
}
function originalDispatch(value: unknown): value is OriginalDispatch {
  if (!object(value)) return false
  return ['dispatchId','runId','taskId'].every(k=>identifier(value[k])) &&
    Number.isSafeInteger(value.contractVersion) && Number(value.contractVersion)>0 &&
    Number.isSafeInteger(value.consumerGeneration) && Number(value.consumerGeneration)>0 &&
    ['terminalHandle','paneKey','orcaSessionId','processIncarnation','worktreeId','workerRuntimeEpoch']
      .every(k=>value[k]===null || typeof value[k]==='string' && value[k].length>0)
}
function boundContext(value: NativeOriginalReadContext): NativeOriginalReadContext | null {
  // An explicit own data property is required. Passing a lazy runtime/DB
  // accessor instead must fail without invoking it.
  if (!value || typeof value !== 'object') return null
  const runtime=Object.getOwnPropertyDescriptor(value,'runtimeId')
  const connection=Object.getOwnPropertyDescriptor(value,'db')
  if (!runtime || !('value' in runtime) || !identifier(runtime.value) ||
      !connection || !('value' in connection) || !connection.value ||
      typeof connection.value!=='object') return null
  return Object.freeze({runtimeId:runtime.value,db:connection.value as ReadConnection})
}

function grantOf(
  db: ReadConnection,
  context: NativeOriginalReadContext,
  key: OriginalKey,
  source?: VerifiedOriginalNativeReadSource
): VerifiedOriginalNativeReadGrant | null {
  const input = source?.current(key)
  if (!input) return null
  const body = canonicalRunV2(input), grant = JSON.parse(body) as VerifiedOriginalNativeReadGrant
  if (
    canonicalRunV2(grant.key)!==canonicalRunV2(key) || context.runtimeId!==key.runtimeId ||
    !Number.isSafeInteger(grant.epoch) || grant.epoch<=0 ||
    !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt<=Date.now() ||
    !hex(grant.ownerProofSHA256) || !hex(grant.callerFingerprint) ||
    !supported.has(grant.method) || !identifier(grant.requestId) ||
    !(grant.method==='terminal.send'
      ? /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(grant.payloadHash)
      : hex(grant.payloadHash)) ||
    !(grant.dispatch===null || originalDispatch(grant.dispatch))
  ) return null
  const row = db.prepare(
    'SELECT epoch,expires_at,revoked,body FROM super_agent_native_original_read_grants WHERE identity=?'
  ).get(canonicalRunV2(key)) as ReadGrantRow | undefined
  // No getOrCreateLocalMutationCallerFingerprint: the persisted local caller
  // must already exist and match this authenticated original registration.
  const local = db.prepare(
    'SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?'
  ).get('local_authenticated_transport') as {caller_fingerprint?:unknown}|undefined
  if (!row || row.epoch!==grant.epoch || row.expires_at!==grant.expiresAt || row.revoked!==0 ||
      row.body!==body || local?.caller_fingerprint!==grant.callerFingerprint) return null
  return grant
}
function receiptMatches(row: MutationReceiptRow, grant: VerifiedOriginalNativeReadGrant): boolean {
  return row.caller_fingerprint===grant.callerFingerprint && row.request_id===grant.requestId &&
    row.method===grant.method && row.payload_hash===grant.payloadHash
}
function receiptData(row: MutationReceiptRow, grant: VerifiedOriginalNativeReadGrant): boolean {
  // Native pending may hold an acceptance checkpoint rather than a final
  // receipt. Only accept it as a matching diagnostic; still UNKNOWN.
  if (row.receipt===null) return row.state==='pending'
  if (typeof row.receipt!=='string' || row.receipt.length>2*1024*1024) return false
  let parsed: unknown
  try { parsed=JSON.parse(row.receipt) } catch { return false }
  if (!object(parsed)) return false
  if (row.state==='completed') {
    if (!object(parsed.mutation) || parsed.mutation.requestId!==grant.requestId) return false
    if (grant.dispatch && (grant.method==='orchestration.workerStart'||grant.method==='orchestration.workerStop'||grant.method==='orchestration.workerRelease') &&
        parsed.dispatchId!==grant.dispatch.dispatchId) return false
  } else if (row.state==='pending' && parsed.accepted!==undefined) {
    if (!object(parsed.accepted)) return false
    if (grant.dispatch && (parsed.accepted.dispatchId!==grant.dispatch.dispatchId || parsed.accepted.taskId!==grant.dispatch.taskId)) return false
  } else if (row.state!=='pending') return false
  return true
}
type DispatchRow = Pick<DispatchContextRow,
  'id'|'run_id'|'task_id'|'contract_version'|'consumer_generation'|'assignee_handle'|
  'assignee_pane_key'|'assignee_orca_session_id'|'process_incarnation'|'creator_dispatch_id'|'status'>
type WorkerRow = Pick<WorkerDispatchRow,
  'dispatch_id'|'runtime_epoch'|'state'|'stage'|'worktree_id'|'agent_terminal_handle'|'last_error'>
type ResourceRow = Pick<WorkerTerminalResourceRow,
  'owner_dispatch_id'|'terminal_handle'|'pane_key'|'process_incarnation'|'worktree_id'|
  'ownership_state'|'release_state'|'release_error'>

function readDispatchRow(db: ReadConnection, id: string): DispatchRow | undefined {
  return db.prepare('SELECT id,run_id,task_id,contract_version,consumer_generation,'+
    'assignee_handle,assignee_pane_key,assignee_orca_session_id,process_incarnation,creator_dispatch_id,status '+
    'FROM dispatch_contexts WHERE id=?').get(id) as DispatchRow|undefined
}
function readWorkerRow(db: ReadConnection, id: string): WorkerRow | undefined {
  return db.prepare('SELECT dispatch_id,runtime_epoch,state,stage,worktree_id,'+
    'agent_terminal_handle,last_error FROM worker_dispatches WHERE dispatch_id=?').get(id) as WorkerRow|undefined
}
function isFederated(db: ReadConnection,id: string): boolean {
  return !!db.prepare('SELECT 1 FROM federated_dispatches WHERE dispatch_id=?').get(id)
}

function readDispatch(
  db: ReadConnection,
  pinned: OriginalDispatch
): DispatchSummary | undefined {
  const dispatch=readDispatchRow(db,pinned.dispatchId)
  const worker=readWorkerRow(db,pinned.dispatchId)
  if (!dispatch || !worker || isFederated(db,pinned.dispatchId) ||
      dispatch.id!==pinned.dispatchId || dispatch.run_id!==pinned.runId || dispatch.task_id!==pinned.taskId ||
      dispatch.contract_version!==pinned.contractVersion || dispatch.consumer_generation!==pinned.consumerGeneration ||
      dispatch.assignee_handle!==pinned.terminalHandle || dispatch.assignee_pane_key!==pinned.paneKey ||
      dispatch.assignee_orca_session_id!==pinned.orcaSessionId || dispatch.process_incarnation!==pinned.processIncarnation ||
      worker.dispatch_id!==pinned.dispatchId || worker.runtime_epoch!==pinned.workerRuntimeEpoch ||
      worker.worktree_id!==pinned.worktreeId || worker.agent_terminal_handle!==pinned.terminalHandle) return undefined

  const resource=db.prepare('SELECT owner_dispatch_id,terminal_handle,pane_key,process_incarnation,'+
    'worktree_id,ownership_state,release_state,release_error FROM worker_terminal_resources '+
    'WHERE owner_dispatch_id=?').get(dispatch.id) as ResourceRow|undefined
  if (resource && (
    resource.owner_dispatch_id!==dispatch.id || resource.terminal_handle!==pinned.terminalHandle ||
    resource.pane_key!==pinned.paneKey || resource.process_incarnation!==pinned.processIncarnation ||
    resource.worktree_id!==pinned.worktreeId
  )) return undefined

  // These are exact persisted identities only. Runtime live getters may mint
  // a PTY handle or trigger mail delivery. No live lookup is attempted, and
  // neither a persisted match nor a missing resource proves process state.
  const helpers: HelperSummary[]=[]
  const seen=new Set([dispatch.id])
  let helperListingComplete=true, visited=0
  const visit=(parent:string,depth:number)=>{
    if (depth>16 || visited>=256) { helperListingComplete=false;return }
    const rows=db.prepare('SELECT id FROM dispatch_contexts WHERE creator_dispatch_id=? '+
      'ORDER BY rowid LIMIT ?').all(parent,257-visited) as {id:unknown}[]
    for (const {id} of rows) {
      if (!identifier(id) || visited>=256 || seen.has(id)) { helperListingComplete=false;return }
      visited++
      seen.add(id)
      const child=readDispatchRow(db,id), own=readWorkerRow(db,id)
      if (!child || child.creator_dispatch_id!==parent || isFederated(db,id)) {
        helperListingComplete=false
        continue
      }
      helpers.push(Object.freeze({
        id,creatorDispatchId:parent,dispatchState:child.status,workerState:own?.state??null,
        workerStage:own?.stage??null,workerError:!!own?.last_error,consumerGeneration:child.consumer_generation
      }))
      if (!own || own.dispatch_id!==id) helperListingComplete=false
      visit(id,depth+1)
      if (visited>=256) { helperListingComplete=false;return }
    }
  }
  visit(dispatch.id,1)
  return Object.freeze({
    id:dispatch.id,runId:dispatch.run_id,taskId:dispatch.task_id,consumerGeneration:dispatch.consumer_generation,
    dispatchState:dispatch.status,workerState:worker.state,workerStage:worker.stage,workerError:!!worker.last_error,
    persistedOriginalIdentity:'matched',liveProcess:'not-observed',terminalResource:resource?Object.freeze({
      ownershipState:resource.ownership_state,releaseState:resource.release_state,releaseError:!!resource.release_error
    }):null,helpers:Object.freeze(helpers),persistedHelperListingComplete:helperListingComplete
  })
}

/** Internal, read-only and unregistered. All answers retain state UNKNOWN. */
export function readOriginalNativeMutation(
  context: NativeOriginalReadContext,
  input: unknown,
  source?: VerifiedOriginalNativeReadSource
): Diagnostic {
  let db: ReadConnection | undefined
  let inTransaction=false
  try {
    const key=keyOf(input)
    const bound=boundContext(context)
    if (!key || !source || !bound || bound.runtimeId!==key.runtimeId) return unknown('denied-or-unavailable')
    db=bound.db
    db.exec('BEGIN')
    inTransaction=true
    const grant=grantOf(db,bound,key,source)
    if (!grant) { db.exec('ROLLBACK');inTransaction=false;return unknown('denied-or-unavailable') }
    const minimalWorker=['orchestration.workerStart','orchestration.workerStop','orchestration.workerRelease'].includes(grant.method) && !grant.dispatch
    // No pin means no worker receipt payload is even selected from SQLite.
    const receiptColumn=minimalWorker?'NULL AS receipt':'receipt'
    const row=db.prepare('SELECT caller_fingerprint,request_id,method,payload_hash,state,'+receiptColumn+','+
      'created_at,updated_at FROM mutation_receipts WHERE caller_fingerprint=? AND request_id=?')
      .get(grant.callerFingerprint,grant.requestId) as MutationReceiptRow|undefined
    let answer: Diagnostic
    if (!row) answer=unknown('native-absent')
    else if (!receiptMatches(row,grant)) answer=unknown('native-mismatch')
    else if (minimalWorker) {
      // A native request can be pending before a Dispatch is pinned. Return
      // only minimal UNKNOWN, not a receipt digest or worker data.
      answer=unknown(row.state==='pending'?'native-pending':'native-completed-not-v2-proof')
    }
    else if (!receiptData(row,grant)) answer=unknown('native-mismatch')
    else {
      const diagnostic={
        requestId:grant.requestId,method:grant.method,payloadHash:grant.payloadHash,nativeState:row.state,
        receiptSHA256:row.receipt===null?null:sha(row.receipt)
      } as const
      const dispatch=grant.dispatch?readDispatch(db,grant.dispatch):undefined
      if (grant.dispatch&&!dispatch) answer=unknown('native-mismatch')
      else {
        const entry=grant.dispatch&&dispatch?readNativeWorkerEntry(db,grant,key.runtimeId,grant.dispatch):undefined
        answer=Object.freeze({
          state:'unknown',reason:row.state==='pending'?'native-pending':'native-completed-not-v2-proof',
          native:Object.freeze(diagnostic),...(dispatch?{dispatch}:{}),...(entry?{nativeEntry:entry}:{})
        })
      }
    }
    // Authorize again against this exact read snapshot before completing it.
    // This is a diagnostic snapshot, not a production response authorization
    // lease; a formal host transport must fence its response against revocation.
    const snapshotGrant=grantOf(db,bound,key,source)
    if (!snapshotGrant || canonicalRunV2(snapshotGrant)!==canonicalRunV2(grant)) {
      db.exec('ROLLBACK')
      inTransaction=false
      return unknown('denied-or-unavailable')
    }
    db.exec('COMMIT')
    inTransaction=false
    // Recheck current authorization after ending the read snapshot. A revoked
    // or changed registration must not expose a prior diagnostic.
    db.exec('BEGIN')
    inTransaction=true
    const current=grantOf(db,bound,key,source)
    db.exec('COMMIT')
    inTransaction=false
    if (!current || canonicalRunV2(current)!==canonicalRunV2(grant)) return unknown('denied-or-unavailable')
    return answer
  } catch {
    if (inTransaction) { try { db?.exec('ROLLBACK') } catch { /* No write is attempted. */ } }
    return unknown('denied-or-unavailable')
  }
}