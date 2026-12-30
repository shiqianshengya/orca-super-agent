import type { OrchestrationDb } from '../orchestration-db'
import type { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'
import { resolveDeclaredCallerParty } from '../../addressing/orchestration-party'
import { currentDispatchAssigneeRun } from '../../../rpc/methods/orchestration/messaging/dispatch-assignee-run'
import type { DispatchContextRow } from '../orchestration-records'
import {
  canonicalRunV2,
  nativeRunCreateV2,
  type Binding,
  type Intent,
  type NativeRunCreateAuthority,
  type RunResult,
  type TrustedRunCreateGrant
} from './super-agent-native-run-create'

/**
 * The authenticated owner must supply a verified current registration. A row in
 * the orchestration DB by itself is NOT such authority. No configuration loader,
 * RPC, user-provided signer, registration writer, or production grant source is
 * installed by this module. The absent source always denies.
 *
 * Registration and revocation must update the same owner_grants row in this
 * native database. source.current is a synchronous read of a verified host
 * identity/authorization, never a task-controlled adapter or a mutation.
 */
export type VerifiedNativeRunOwnerGrant = TrustedRunCreateGrant & {
  callerFingerprint: string
  epoch: number
  expiresAt: number
  ownerProofSHA256: string
  processIncarnation: string
  workspaceId: string
}
export interface VerifiedNativeRunOwnerGrantSource {
  current(intent: Readonly<Intent>): VerifiedNativeRunOwnerGrant | null
}
/** Exact synchronous command surface used by the real OrcaRuntimeService. */
export interface OwnerRuntime {
  getOrchestrationDb(): OrchestrationDb
  getRuntimeId(): string
  getLiveTerminalPaneKey(handle: string): string | null
  getTerminalProcessIncarnation(handle: string): string | null
  getTerminalWorktreeIdForHandle(handle: string): string | null
  captureMessageWaiterCancellation: RuntimeMessageWaiters['captureCancellation']
}
type GrantRow = { epoch: number; expires_at: number; revoked: number; body: string }
type ReceiptRow = { intent: string; binding: string; reply: string; ready: number; reconciliation: string }
type Snapshot = {
  intent: string
  registration: string
  dispatchIdentity: string | null
  cancelTerminal: () => number
  cancelDispatch: (() => number) | undefined
}

function principalKey(i: Readonly<Intent>): string {
  return canonicalRunV2({ receiverId: i.receiverId, queueScope: i.queueScope, runtimeId: i.runtimeId })
}
function dispatchIdentity(dispatch: DispatchContextRow | undefined): string | null {
  if (!dispatch) return null
  return canonicalRunV2({
    id: dispatch.id,
    runId: dispatch.run_id,
    contractVersion: dispatch.contract_version,
    handle: dispatch.assignee_handle,
    pane: dispatch.assignee_pane_key,
    session: dispatch.assignee_orca_session_id,
    incarnation: dispatch.process_incarnation,
    consumerGeneration: dispatch.consumer_generation,
    revokedAt: dispatch.capability_revoked_at
  })
}

/** Internal composition only. Not an RPC. No grant source is wired today. */
export function nativeRuntimeRunCreateV2(
  runtime: OwnerRuntime,
  source?: VerifiedNativeRunOwnerGrantSource,
  caller?: Readonly<{callerFingerprint: string; epoch: number}>
) {
  const db = runtime.getOrchestrationDb()
  const authenticatedFingerprint = caller?.callerFingerprint, authenticatedEpoch = caller?.epoch
  const captured = new Map<string, Snapshot>()
  const keyFor = (intent: Readonly<Intent>) =>
    canonicalRunV2([principalKey(intent), intent.dispatchKey])

  function verified(intent: Readonly<Intent>): VerifiedNativeRunOwnerGrant | null {
    // Clone data from a trusted source before reading the durable current grant
    // and live native binding. A supplied/forged DB row cannot replace the source.
    if (typeof authenticatedFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(authenticatedFingerprint) ||
        typeof authenticatedEpoch !== 'number' || !Number.isSafeInteger(authenticatedEpoch) || authenticatedEpoch <= 0) return null
    const input = source?.current(intent)
    if (!input) return null
    const body = canonicalRunV2(input)
    const grant = JSON.parse(body) as VerifiedNativeRunOwnerGrant
    if (
      grant.callerFingerprint !== authenticatedFingerprint || grant.epoch !== authenticatedEpoch ||
      grant.principal.receiverId !== intent.receiverId ||
      grant.principal.queueScope !== intent.queueScope ||
      grant.principal.runtimeId !== intent.runtimeId ||
      runtime.getRuntimeId() !== intent.runtimeId ||
      grant.grantSHA256 !== intent.grantSHA256 ||
      !/^[a-f0-9]{64}$/.test(grant.ownerProofSHA256) ||
      !Number.isSafeInteger(grant.epoch) ||
      grant.epoch <= 0 ||
      !Number.isSafeInteger(grant.expiresAt) ||
      grant.expiresAt <= Date.now() ||
      typeof grant.processIncarnation !== 'string' ||
      !grant.processIncarnation ||
      typeof grant.workspaceId !== 'string' ||
      !grant.workspaceId
    ) return null

    const row = db.db.prepare(
      'SELECT epoch,expires_at,revoked,body FROM super_agent_run_v2_owner_grants WHERE principal=?'
    ).get(principalKey(intent)) as GrantRow | undefined
    if (!row || row.revoked !== 0 || row.epoch !== grant.epoch || row.expires_at !== grant.expiresAt || row.body !== body) return null
    // Read existing local mutation identity only. Never mint a caller during admission.
    const local = db.db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?')
      .get('local_authenticated_transport') as {caller_fingerprint?:unknown}|undefined
    if (local?.caller_fingerprint !== authenticatedFingerprint) return null

    const handle = grant.coordinator.terminalHandle
    const caller = resolveDeclaredCallerParty(handle, db)
    if (
      caller.terminalHandle !== handle ||
      caller.address !== handle ||
      caller.orcaSessionId !== grant.coordinator.orcaSessionId ||
      runtime.getLiveTerminalPaneKey(handle) !== grant.coordinator.paneKey ||
      runtime.getTerminalProcessIncarnation(handle) !== grant.processIncarnation ||
      runtime.getTerminalWorktreeIdForHandle(handle) !== grant.workspaceId
    ) return null
    return grant
  }

  function matchingReceipt(intent: Readonly<Intent>, result: Readonly<RunResult>, binding: Readonly<Binding>): boolean {
    const row = db.db.prepare(
      'SELECT intent,binding,reply,ready,reconciliation FROM super_agent_run_v2_receipts WHERE principal=? AND dispatch_key=?'
    ).get(principalKey(intent), intent.dispatchKey) as ReceiptRow | undefined
    if (!row || row.ready !== 0 || row.reconciliation !== 'entered' ||
        row.intent !== canonicalRunV2(intent) || row.binding !== canonicalRunV2(binding)) return false
    const reply: unknown = JSON.parse(row.reply)
    if (!reply || typeof reply !== 'object' || !('result' in reply) ||
        canonicalRunV2(reply.result) !== canonicalRunV2(result)) return false

    const run = db.getRun(result.runId)
    return !!run &&
      run.legacy === 0 &&
      run.id === result.runId &&
      run.objective === result.objective &&
      run.coordinator_handle === binding.terminalHandle &&
      run.coordinator_pane_key === binding.paneKey &&
      run.coordinator_orca_session_id === binding.orcaSessionId &&
      run.consumer_generation === binding.consumerGeneration &&
      run.coordinator_orca_session_id_generation === binding.sessionGeneration &&
      db.getCurrentRunForCoordinator(binding)?.id === run.id
  }

  const authority: NativeRunCreateAuthority = {
    currentGrant: verified,
    canReadOriginal: (intent) => verified(intent) !== null,
    prepareCreated(intent, initial) {
      // The port invokes this immediately before its native insert, inside the
      // same BEGIN IMMEDIATE. Snapshot only old waiters, not any future waits.
      const grant = verified(intent)
      if (!grant || canonicalRunV2(initial) !== canonicalRunV2(grant)) throw Error('native owner grant changed')
      const handle = grant.coordinator.terminalHandle
      const dispatch = db.getActiveDispatchForIdentity(handle, grant.coordinator.paneKey)
      const key = keyFor(intent)
      if (captured.has(key)) throw Error('native waiter snapshot already exists')
      const snapshot: Snapshot = {
        intent: canonicalRunV2(intent),
        registration: canonicalRunV2(grant),
        dispatchIdentity: dispatchIdentity(dispatch),
        cancelTerminal: runtime.captureMessageWaiterCancellation(handle),
        cancelDispatch: dispatch && runtime.captureMessageWaiterCancellation('dispatch:' + dispatch.id)
      }
      captured.set(key, snapshot)
      // Native Run + receipt rollback does not leave a live snapshot.
      return () => { if (captured.get(key) === snapshot) captured.delete(key) }
    },
    reconcileCreated(intent, result, binding) {
      const key = keyFor(intent)
      const snapshot = captured.get(key)
      if (!snapshot || snapshot.intent !== canonicalRunV2(intent)) return 'unknown'
      // Never re-enter a captured cancellation, including a synchronous throw.
      captured.delete(key)
      let inTransaction = false
      try {
        db.db.exec('BEGIN IMMEDIATE')
        inTransaction = true
        // All SQLite rebind/revoke writers must serialize with this lock.
        // The same main-process JS turn owns live terminal/waiter state.
        // Nothing awaits or calls a task/provider callback after this point.
        const grant = verified(intent)
        if (
          !grant ||
          canonicalRunV2(grant) !== snapshot.registration ||
          binding.terminalHandle !== grant.coordinator.terminalHandle ||
          binding.paneKey !== grant.coordinator.paneKey ||
          binding.orcaSessionId !== grant.coordinator.orcaSessionId ||
          !matchingReceipt(intent, result, binding) ||
          db.db.prepare(
            'SELECT 1 FROM super_agent_run_v2_waiter_lifecycle WHERE principal=? AND dispatch_key=?'
          ).get(principalKey(intent), intent.dispatchKey)
        ) {
          db.db.exec('ROLLBACK')
          inTransaction = false
          return 'unknown'
        }

        const dispatch = db.getActiveDispatchForIdentity(binding.terminalHandle, binding.paneKey)
        if (dispatchIdentity(dispatch) !== snapshot.dispatchIdentity) {
          db.db.exec('ROLLBACK')
          inTransaction = false
          return 'unknown'
        }
        // Same routing predicate as createBoundRun's cancelBoundDispatchWaiters.
        const cancelDispatch = dispatch &&
          currentDispatchAssigneeRun(runtime, db, dispatch)?.id === result.runId
        const terminalCount = snapshot.cancelTerminal()
        const dispatchCount = cancelDispatch ? snapshot.cancelDispatch?.() ?? 0 : 0
        // The durable entry records an actually performed local lifecycle
        // effect. A crash before this commit leaves the outer receipt entered,
        // not a retry authorization. No guessed completion from absence.
        db.db.prepare(
          'INSERT INTO super_agent_run_v2_waiter_lifecycle(principal,dispatch_key,intent,binding,result,grant_epoch,owner_proof_sha256,cancelled_terminal,cancelled_dispatch) VALUES(?,?,?,?,?,?,?,?,?)'
        ).run(
          principalKey(intent), intent.dispatchKey, canonicalRunV2(intent), canonicalRunV2(binding),
          canonicalRunV2(result), grant.epoch, grant.ownerProofSHA256, terminalCount, dispatchCount
        )
        db.db.exec('COMMIT')
        inTransaction = false
        return 'completed'
      } catch {
        if (inTransaction) {
          try { db.db.exec('ROLLBACK') } catch { /* Original entered fence stays unknown. */ }
        }
        return 'unknown'
      }
    }
  }
  return nativeRunCreateV2(db, authority)
}