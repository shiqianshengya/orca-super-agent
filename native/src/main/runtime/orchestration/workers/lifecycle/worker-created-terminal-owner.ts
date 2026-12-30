import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationCompatibilityEvidence } from '../../../../../shared/orchestration/orchestration-compatibility-evidence'
import type { RpcCallerIdentity } from '../../../rpc/callers/rpc-caller-identity'
import {
  isEquivalentPaneKey,
  paneKeyMatchSuffix,
  WORKER_TERMINAL_PANE_KEY_MATCH_SUFFIX_SQL
} from '../../db/pane-key-match'
import { bindWorkerTerminal } from '../../db/worker-terminal/worker-bound-terminals'
import { resolveStructuredWorkerIdentityForSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { assertNativeCallerEvidenceScopeOpen,assertNativeWorkerResourceScopeOpen, recordNativeWorkerScopeEffect,
  recordUnattributedWorkerTerminalAdmission } from '../../db/worker-dispatch/native-worker-resource-scope'

/** `orca terminal create` run by a worker's own agent binds the new terminal to that worker, so it closes
 *  with it. People's windows and phones send no caller, and any other agent's terminal or chat names no
 *  worker, so their terminals get no owner; nor does one created with --keep-open. */
type CallingWorkerRuntime = Pick<OrcaRuntimeService,
  'getExistingOrchestrationDb' | 'getTerminalPaneKey' | 'getTerminalHandleForPaneKey'> &
  Partial<Pick<OrcaRuntimeService,'getTerminalProcessIncarnation'>>
type CallingWorker = {
  caller?: RpcCallerIdentity
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
}
type TerminalWorkerAdmission = Readonly<{
  resourceId: string; ownerDispatchId: string; originDispatchId: string; processIncarnation: string | null
}>

function callingWorkerDb(runtime:CallingWorkerRuntime,caller:CallingWorker,keepOpen:boolean):OrchestrationDb|null {
  return !keepOpen && caller.caller?.kind==='local-cli' && caller.orchestrationCompatibilityEvidence
    ? runtime.getExistingOrchestrationDb() : null
}
function callingWorkerResourceCandidate(db:OrchestrationDb,evidence:OrchestrationCompatibilityEvidence):{
  resource:WorkerTerminalResourceRow|undefined;workerHandle:string|undefined} {
  const workerHandle = evidence.agentSessionId
    ? resolveStructuredWorkerIdentityForSession(evidence.agentSessionId, db)?.handle
    : evidence.terminalHandle
  // A shell that outlived an Orca restart keeps its old handle; its pane still names the worker.
  const resource =
    (workerHandle ? db.getWorkerTerminalResourceByHandle(workerHandle) : undefined) ??
    (evidence.agentSessionId || !evidence.paneKey
      ? undefined
      : workerResourceForPane(db, evidence.paneKey))
  return {resource,workerHandle:workerHandle??undefined}
}
function findCallingWorkerResource(runtime:CallingWorkerRuntime,db:OrchestrationDb,evidence:OrchestrationCompatibilityEvidence):
  WorkerTerminalResourceRow | undefined {
  const {resource,workerHandle}=callingWorkerResourceCandidate(db,evidence)
  if (
    resource?.ownership_state !== 'owned' ||
    resource.release_state === 'released' ||
    !resource.pane_key
  ) {
    return
  }
  // The worker's pane must be live: a stale handle must not bind to whatever now has its pane.
  const callerPane =
    (workerHandle ? runtime.getTerminalPaneKey(workerHandle) : null) ??
    (runtime.getTerminalHandleForPaneKey(resource.pane_key) ? resource.pane_key : null)
  const liveHandle=workerHandle??runtime.getTerminalHandleForPaneKey(resource.pane_key)
  const incarnation=liveHandle?runtime.getTerminalProcessIncarnation?.(liveHandle):undefined
  if(incarnation&&resource.process_incarnation&&incarnation!==resource.process_incarnation)return undefined
  return callerPane && isEquivalentPaneKey(callerPane,resource.pane_key) ? resource : undefined
}

/** Claim an additional worker-owned terminal BEFORE the first await in real create/split RPC.
 * The durable admission persists even if the provider throws, the reply disappears or binding
 * later cannot resolve. Unrelated UI terminals and explicit keep-open keep their own lifecycle. */
export function admitTerminalFromCallingWorker(runtime:CallingWorkerRuntime,caller:CallingWorker,
  keepOpen:boolean,kind:'terminal-create'|'terminal-split'|'agent-team-split'):TerminalWorkerAdmission|null {
  const db=callingWorkerDb(runtime,caller,keepOpen),evidence=caller.orchestrationCompatibilityEvidence
  if(!db||!evidence)return null
  db.db.exec('BEGIN IMMEDIATE')
  try{
    // An exact stored owner whose pane cannot currently be resolved is *not* evidence
    // that its request has no worker scope. Record that uncertainty before starting anything.
    const {resource,workerHandle}=callingWorkerResourceCandidate(db,evidence)
    const resolvedHandle=workerHandle??(evidence.paneKey?runtime.getTerminalHandleForPaneKey(evidence.paneKey):null)
    const incarnation=resolvedHandle?runtime.getTerminalProcessIncarnation?.(resolvedHandle)??null:null
    const identity={terminalHandle:resolvedHandle??evidence.terminalHandle,paneKey:evidence.paneKey,
      agentSessionId:evidence.agentSessionId}
    assertNativeCallerEvidenceScopeOpen(db,identity,incarnation)
    let admission:TerminalWorkerAdmission|null=null
    if(resource?.ownership_state==='owned'&&resource.release_state!=='released'&&
      !(incarnation&&resource.process_incarnation&&incarnation!==resource.process_incarnation)){
      assertNativeWorkerResourceScopeOpen(db,resource.owner_dispatch_id)
      if(resource.origin_dispatch_id!==resource.owner_dispatch_id)
        assertNativeWorkerResourceScopeOpen(db,resource.origin_dispatch_id)
      recordNativeWorkerScopeEffect(db,resource.owner_dispatch_id,kind,resource.id)
      if(resource.origin_dispatch_id!==resource.owner_dispatch_id)
        recordNativeWorkerScopeEffect(db,resource.origin_dispatch_id,kind,resource.id)
      admission=Object.freeze({resourceId:resource.id,ownerDispatchId:resource.owner_dispatch_id,
        originDispatchId:resource.origin_dispatch_id,processIncarnation:resource.process_incarnation})
    }else{
      // Preserve independent/legacy terminal creation, including late legitimate binding.
      // The admission remains unattributed history until ownership is actually known.
      recordUnattributedWorkerTerminalAdmission(db,kind,identity)
    }
    db.db.exec('COMMIT')
    return admission
  }catch(error){db.db.exec('ROLLBACK');throw error}
}

export function bindTerminalToCallingWorker(runtime:CallingWorkerRuntime,caller:CallingWorker,
  terminalHandle:string,keepOpen:boolean,admission?:TerminalWorkerAdmission|null):void {
  const db=callingWorkerDb(runtime,caller,keepOpen),evidence=caller.orchestrationCompatibilityEvidence
  if(!db||!evidence)return
  const resource=findCallingWorkerResource(runtime,db,evidence)
  if(!resource||(admission&&(admission.resourceId!==resource.id||admission.ownerDispatchId!==resource.owner_dispatch_id||
    admission.originDispatchId!==resource.origin_dispatch_id||admission.processIncarnation!==resource.process_incarnation)))return
  const paneKey=runtime.getTerminalPaneKey(terminalHandle)
  if(!paneKey)return
  bindWorkerTerminal(db, {
    dispatchId: resource.origin_dispatch_id,
    terminalHandle,
    paneKey,
    role: 'created'
  })
}

function workerResourceForPane(
  db: OrchestrationDb,
  paneKey: string
): WorkerTerminalResourceRow | undefined {
  // A reminted tab id still names the same leaf, as worker resources match elsewhere.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the table the row type mirrors.
  const candidates = db.db
    .prepare(
      `SELECT * FROM worker_terminal_resources
        WHERE pane_key = ? OR (pane_key IS NOT NULL AND ${WORKER_TERMINAL_PANE_KEY_MATCH_SUFFIX_SQL} = ?)
        ORDER BY updated_at DESC`
    )
    .all(paneKey, paneKeyMatchSuffix(paneKey)) as WorkerTerminalResourceRow[]
  return candidates.find(
    (row) => row.pane_key !== null && isEquivalentPaneKey(row.pane_key, paneKey)
  )
}
