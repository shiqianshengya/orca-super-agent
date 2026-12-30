import type { RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { LEGACY_CONTRACT_VERSION } from '../contract-constants'
import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import type { RunBindEffectSink } from './run-bind-effect-sink'
import { createHash } from 'node:crypto'
import { canonicalRunV2 } from './super-agent-native-run-create'
import { noteQuestionEdge, type QuestionEdge } from '../messages/question-edges'
import { resetRunMailboxAudienceCache } from '../messages/run-mailbox-audience-cache'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { findCallerWorkerDispatches, workerRunBindingRefusal } from './worker-run-binding'
import { repointUnreadRunMail } from './run-coordinator-handover'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey
} from '../../addressing/orchestration-caller-identity'

type BindRunParams = {
  runId: string
  coordinatorHandle: string | null
  coordinatorPaneKey: string | null
  /** The coordinator's bare Orca session id when it is a structured session; see orca-session-address. */
  coordinatorOrcaSessionId?: OrcaSessionId | null
  takeoverLegacy?: boolean
  legacyCoordinatorAuthority?: {
    runId: string
    principalId: string | null
    terminalHandle: string
    paneKey: string
    consumerGeneration: number
  }
}

type BindRunTransition = {
  coordinator: ReturnType<typeof runCoordinatorKey>
  changed: Set<string>
  movedLegacyMail: boolean
  coordinatorBound: boolean
  runMailbox: string
  effects?: RunBindEffectSink
}

/** Shared body of the original bind transaction. It does queue question-edge
 * invalidations and reset caches; it is not an effects-free rollback proof.
 * Kept private until an authorized caller can isolate those boundaries. */
function applyBindRunTransition(
  this: OrchestrationDb,
  params: BindRunParams,
  state: BindRunTransition
): boolean {
  const { coordinator, changed, runMailbox, effects } = state
  const run = this.getRunRaw(params.runId)
  if (!run || run.legacy === 1) {
    return false
  }
  const sameBinding = runBoundToCoordinator(run, coordinator)
  const peerRun = this.getPeerRun(params.runId)
  if (peerRun && !sameBinding) {
    // A paired Orca's Run has that Orca as its only consumer; it never binds anything here.
    throw new OrchestrationError(
      'consumer_fenced',
      `Run ${params.runId} is coordinated from ${peerRun.home_label}, which stays its only coordinator. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const explicitTakeover = params.takeoverLegacy === true
  // Why: before the legacy gate, so a worker never sees its --takeover-legacy recovery command.
  const workerRefusal = sameBinding
    ? null
    : workerRunBindingRefusal(this, coordinator, params.runId, {
        takeover: explicitTakeover,
        bind: true
      })
  if (workerRefusal) {
    throw workerRefusal
  }
  const adoption = this.getLegacyAdoption()
  const adoptedRun = adoption?.adopted_run_id === params.runId
  const legacyAuthority = params.legacyCoordinatorAuthority
  const legacyPrincipalId = legacyAuthority?.principalId
  const legacyPrincipal = legacyPrincipalId
    ? this.getLegacyCompatibilityPrincipal(legacyPrincipalId)
    : undefined
  const provenLegacyBinding = Boolean(
    adoptedRun &&
    legacyAuthority &&
    legacyAuthority.principalId !== null &&
    legacyAuthority.runId === params.runId &&
    legacyAuthority.consumerGeneration === run.consumer_generation &&
    legacyPrincipal?.run_id === params.runId &&
    legacyPrincipal.role === 'coordinator' &&
    legacyPrincipal.status === 'committed' &&
    legacyPrincipal.terminal_handle === legacyAuthority.terminalHandle &&
    isEquivalentPaneKey(legacyPrincipal.pane_key, legacyAuthority.paneKey) &&
    params.coordinatorHandle === legacyAuthority.terminalHandle &&
    params.coordinatorPaneKey !== null &&
    isEquivalentPaneKey(params.coordinatorPaneKey, legacyAuthority.paneKey)
  )
  if (legacyAuthority && !provenLegacyBinding) {
    throw new OrchestrationError(
      'legacy_read_only',
      'This retained legacy coordinator no longer has lifecycle authority. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const activeLegacyAssignment =
    adoptedRun &&
    Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts
           WHERE run_id = ? AND contract_version = ?
             AND status IN ('pending', 'dispatched')
           LIMIT 1`
        )
        .get(params.runId, LEGACY_CONTRACT_VERSION)
    )
  const coordinatorPrincipal = adoptedRun
    ? this.getLegacyCoordinatorPrincipal(params.runId)
    : undefined
  const retainedCoordinatorHandle =
    coordinatorPrincipal?.terminal_handle ??
    run.coordinator_handle ??
    this.getUniqueLegacyCoordinatorHandle(params.runId)
  const takeoverAlreadyApplied = Boolean(
    params.takeoverLegacy &&
    sameBinding &&
    run.coordinator_handle === params.coordinatorHandle &&
    coordinatorPrincipal?.status !== 'committed'
  )
  const replacesLegacyCoordinator = Boolean(
    adoptedRun &&
    !provenLegacyBinding &&
    retainedCoordinatorHandle &&
    (params.takeoverLegacy ||
      retainedCoordinatorHandle !== params.coordinatorHandle ||
      !sameBinding)
  )
  if (params.takeoverLegacy && !adoptedRun) {
    throw new OrchestrationError(
      'invalid_argument',
      'Legacy takeover is only available for the automatically adopted Run.'
    )
  }
  // Only live legacy work requires takeover attestation; settled work has no competing authority.
  if (activeLegacyAssignment && !sameBinding && !provenLegacyBinding && !params.takeoverLegacy) {
    if (findCallerWorkerDispatches(this, coordinator).length > 0) {
      throw new OrchestrationError(
        'consumer_fenced',
        `Run ${params.runId} still has active legacy work and this caller cannot bind it. Nothing changed.`,
        { effectsApplied: false }
      )
    }
    throw new OrchestrationError(
      'consumer_fenced',
      'This adopted Run still has live legacy work. Its attested coordinator may rebind it, or a current coordinator may explicitly use run-use --takeover-legacy.',
      {
        effectsApplied: false,
        recoveryCommand: `orca orchestration run-use --id ${params.runId} --takeover-legacy`
      }
    )
  }
  for (const address of effects ? this.unbindOtherRunsForCoordinator(coordinator, params.runId, effects) : this.unbindOtherRunsForCoordinator(coordinator, params.runId)) {
    changed.add(address)
  }
  for (const address of new Set([
    mailboxAddressOf(runCoordinatorKey(run)),
    mailboxAddressOf(coordinator)
  ])) {
    if (address === null) {
      continue
    }
    const remembered = this.rememberRunCoordinatorHandle(params.runId, address)
    if ((effects ? this.routeAllUnreadDirectMessagesToRunMailbox(params.runId, address, effects) : this.routeAllUnreadDirectMessagesToRunMailbox(params.runId, address)) > 0 || remembered) {
      changed.add(runMailbox).add(address)
    }
  }
  if (
    (params.takeoverLegacy && !takeoverAlreadyApplied) ||
    !sameBinding ||
    run.coordinator_handle !== params.coordinatorHandle
  ) {
    if (adoptedRun && (params.takeoverLegacy || !activeLegacyAssignment)) {
      if (
        coordinatorPrincipal?.status === 'committed' &&
        (params.takeoverLegacy ||
          coordinatorPrincipal.terminal_handle !== params.coordinatorHandle ||
          params.coordinatorPaneKey === null ||
          !isEquivalentPaneKey(coordinatorPrincipal.pane_key, params.coordinatorPaneKey))
      ) {
        this.setLegacyCompatibilityPrincipalStatus(coordinatorPrincipal.id, 'revoked')
      }
    }
    this.db
      .prepare(
        `UPDATE runs
         SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?,
             coordinator_orca_session_id_generation = consumer_generation + 1,
             consumer_generation = consumer_generation + 1,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        coordinator.terminalHandle,
        coordinator.paneKey,
        coordinator.orcaSessionId,
        params.runId
      )
    changed.add(runMailbox)
    state.coordinatorBound =
      coordinator.terminalHandle !== null ||
      coordinator.paneKey !== null ||
      coordinator.orcaSessionId !== null
    if (effects) this.fenceUnacknowledgedMailboxDeliveries(`run:${params.runId}`, effects)
    else this.fenceUnacknowledgedMailboxDeliveries(`run:${params.runId}`)
    const previous = runCoordinatorKey(run)
    if (
      previous.orcaSessionId !== coordinator.orcaSessionId ||
      previous.terminalHandle !== coordinator.terminalHandle
    ) {
      // A pointer the old coordinator was handed points the new one at nothing.
      repointUnreadRunMail(this, params.runId)
    }
    if (params.takeoverLegacy || replacesLegacyCoordinator) {
      this.promoteLegacyCoordinatorMailForTakeover(params.runId, retainedCoordinatorHandle)
      state.movedLegacyMail = true
    }
  } else if (runCoordinatorKey(run).orcaSessionId !== coordinator.orcaSessionId) {
    // Same consumer: backfill the session id omitted by an older writer.
    changed.add(runMailbox)
    state.coordinatorBound = coordinator.orcaSessionId !== null
    this.db
      .prepare(
        `UPDATE runs SET coordinator_orca_session_id = ?,
           coordinator_orca_session_id_generation = consumer_generation
         WHERE id = ?`
      )
      .run(coordinator.orcaSessionId, params.runId)
  }
  return true
}

export function bindRun(
  this: OrchestrationDb,
  params: BindRunParams
): RunRow | undefined {
  const coordinator = {
    terminalHandle: params.coordinatorHandle,
    paneKey: params.coordinatorPaneKey,
    orcaSessionId: params.coordinatorOrcaSessionId ?? null
  }
  // Why: the mailboxes this call actually changed; a call that changed none notifies no one.
  const changed = new Set<string>()
  const runMailbox = 'run:' + params.runId
  const state: BindRunTransition = {
    coordinator, changed, movedLegacyMail: false, coordinatorBound: false, runMailbox
  }
  this.db.exec('BEGIN IMMEDIATE')
  try {
    if (!applyBindRunTransition.call(this, params, state)) {
      this.db.exec('ROLLBACK')
      return undefined
    }
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
  const { movedLegacyMail, coordinatorBound } = state
  if (movedLegacyMail) {
    // Legacy takeover moves mail between handles this call does not enumerate.
    this.crewChanges.notify(new Set(['topology']))
  } else if (changed.size > 0) {
    this.crewChanges.notify(
      Object.assign(new Set(['topology'] as const), { trafficAddresses: changed })
    )
  }
  if (coordinatorBound) {
    this.runCoordinatorBoundListener?.(params.runId)
  }
  return this.getRun(params.runId)
}

type ScopedBindingParams = Pick<BindRunParams,'runId'|'coordinatorHandle'|'coordinatorPaneKey'> & {
  coordinatorOrcaSessionId: OrcaSessionId | null
}
type BindingSnapshot = Readonly<{
  id: string
  terminalHandle: string | null
  paneKey: string | null
  orcaSessionId: OrcaSessionId | null
  consumerGeneration: number
  sessionGeneration: number | null
}>
type BindingScope = Readonly<{
  params: ScopedBindingParams
  runs: readonly BindingSnapshot[]
  mailboxes: readonly string[]
}>
type ScopedBindingOwner = Readonly<{
  runtimeId: string; callerFingerprint: string; grantEpoch: number
  requestSHA256: string; scopeSHA256: string
  signerPin: string; signerEpoch: number; ownerProofSHA256: string; grantSHA256: string
}>
export interface ScopedBindingEffectsAuthority {
  currentDb(): OrchestrationDb | null
  isCurrent(owner: ScopedBindingOwner): boolean
  canEmitQuestionEdge(owner: ScopedBindingOwner, edge: Readonly<QuestionEdge>): boolean
}
type ScopedBindingEffectsResult = Readonly<{ state: 'unknown' }> |
  Readonly<{ state: 'db-commit-confirmed'; flush(): boolean }>
const unknownScoped: ScopedBindingEffectsResult = Object.freeze({state:'unknown'})
const pendingScoped = new WeakSet<OrchestrationDb>()
const blockedScoped = new WeakSet<OrchestrationDb>()
const consumedScoped = new WeakMap<OrchestrationDb,Set<string>>() // additional process-local collector fence
const scopedBindLedger = 'super_agent_native_scoped_bind_admissions'
const scopedBindLedgerSchema = `
CREATE TABLE IF NOT EXISTS ${scopedBindLedger} (
  request_sha256 TEXT PRIMARY KEY,
  runtime_id TEXT NOT NULL, caller_fingerprint TEXT NOT NULL, grant_epoch INTEGER NOT NULL,
  signer_pin TEXT NOT NULL, signer_epoch INTEGER NOT NULL, owner_proof_sha256 TEXT NOT NULL,
  grant_sha256 TEXT NOT NULL, scope_sha256 TEXT NOT NULL,
  owner TEXT NOT NULL, scope TEXT NOT NULL,
  after_rows TEXT NOT NULL, after_bound TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state='lifecycle-unverified')
);
-- No original identity replacement, deletion, or state upgrade by a local
-- collector. A true full native lifecycle contract must be defined separately.
CREATE TRIGGER IF NOT EXISTS native_scoped_bind_no_replace BEFORE INSERT ON ${scopedBindLedger}
WHEN EXISTS(SELECT 1 FROM ${scopedBindLedger})
BEGIN SELECT RAISE(ABORT,'native scoped bind original retained'); END;
CREATE TRIGGER IF NOT EXISTS native_scoped_bind_no_update BEFORE UPDATE ON ${scopedBindLedger}
BEGIN SELECT RAISE(ABORT,'native scoped bind original immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_scoped_bind_no_delete BEFORE DELETE ON ${scopedBindLedger}
BEGIN SELECT RAISE(ABORT,'native scoped bind original retained'); END;`

const digestScope = (value: unknown) => createHash('sha256').update(canonicalRunV2(value)).digest('hex')
const scopeHex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
function scopeRunSnapshot(run: RunRow): BindingSnapshot {
  return {id:run.id,terminalHandle:run.coordinator_handle,paneKey:run.coordinator_pane_key,
    orcaSessionId:run.coordinator_orca_session_id,consumerGeneration:run.consumer_generation,
    sessionGeneration:run.coordinator_orca_session_id_generation}
}
function inspectScope(db: OrchestrationDb, params: ScopedBindingParams): BindingScope | null {
  const target = db.getRunRaw(params.runId)
  if (!target || !params.coordinatorHandle || !params.coordinatorPaneKey) return null
  const coordinator = {terminalHandle:params.coordinatorHandle,paneKey:params.coordinatorPaneKey,
    orcaSessionId:params.coordinatorOrcaSessionId}
  const runs = [...new Map([target,...db.runsBoundToCoordinator(coordinator)].map(run=>[run.id,run])).values()]
    .sort((a,b)=>a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  if (runs.some(run=>run.legacy!==0 || db.getPeerRun(run.id) || db.getLegacyAdoption()?.adopted_run_id===run.id)) return null
  const mailboxes = new Set<string>(runs.map(run=>'run:'+run.id))
  for (const key of [coordinator,...runs.map(runCoordinatorKey)]) {
    const address = mailboxAddressOf(key); if (address!==null) mailboxes.add(address)
  }
  return {params,runs:runs.map(scopeRunSnapshot),mailboxes:[...mailboxes].sort()}
}

/** Internal preparation only: no registration, admission proof, capability, RPC,
 * or formal signed binding source. The caller must be trusted composition; the
 * temporary test authority is not a production authorization. The same actual
 * SQLite transaction now retains an immutable original-scope diagnostic before
 * COMMIT; NO subsequent scoped mutation, even another request or restart, may
 * pass until separately implemented complete native lifecycle reconciliation.
 * Real owner DB/cache quarantine on unknown commit/denied flush and independently
 * verified run-bind grant/response source remain required before registration.
 * This path never emits V2 applied/not-started or delivery proof and does not
 * perform original wrapper notifications, waiter cancellation or stale cards. */
export function prepareScopedBindEffects(
  db: OrchestrationDb,
  supplied: BindingScope,
  authInput?: ScopedBindingOwner,
  authority?: ScopedBindingEffectsAuthority
): ScopedBindingEffectsResult {
  if (!authority || !authInput || pendingScoped.has(db) || blockedScoped.has(db)) return unknownScoped
  let transaction = false, commitEntered = false, committed = false, handedOff = false
  let originalSync:number|null=null, syncRaised=false, restoreAttempted=false
  const restoreSync=()=>{
    if(!syncRaised)return true
    if(restoreAttempted)return false
    restoreAttempted=true
    try{
      if(db.db.isTransaction||originalSync===null)return false
      db.db.exec('PRAGMA synchronous='+originalSync)
      if(db.db.prepare('PRAGMA synchronous').get()?.synchronous!==originalSync)return false
      syncRaised=false
      return true
    }catch{return false}
  }
  const caches = new Set<string>(), edges: QuestionEdge[] = []
  pendingScoped.add(db) // reserve before consulting any external authority callback
  try {
    if (db.db.isTransaction) return unknownScoped
    // Pin the actual entrusted callbacks, not merely the mutable outer object.
    // Changes within a callback's own live policy are allowed; replacing the
    // authorization source during this original scope permanently closes it.
    const currentDb=authority.currentDb, currentOwner=authority.isCurrent
    const edgeAuthority=authority.canEmitQuestionEdge
    if(typeof currentDb!=='function'||typeof currentOwner!=='function'||typeof edgeAuthority!=='function')return unknownScoped
    let sourceRetired=false
    const sameSource=()=>{
      if(authority.currentDb!==currentDb||authority.isCurrent!==currentOwner||
         authority.canEmitQuestionEdge!==edgeAuthority)sourceRetired=true
      return !sourceRetired
    }
    // FULL is not sufficient with OFF / MEMORY journaling on a physical file.
    // In-memory SQLite remains solely the existing, explicitly isolated fixture.
    const dbFile=()=>db.db.prepare('PRAGMA database_list').all().find(row=>row.name==='main')?.file
    const journal=()=>db.db.prepare('PRAGMA journal_mode').get()?.journal_mode
    const file=dbFile(), mode=journal()
    if(typeof file!=='string'||typeof mode!=='string'||
       (file===''?mode!=='memory':!['wal','delete','persist','truncate'].includes(mode)))return unknownScoped
    const stableStorage=()=>dbFile()===file&&journal()===mode
    const input = JSON.parse(canonicalRunV2(supplied)) as BindingScope
    const owner = Object.freeze(JSON.parse(canonicalRunV2(authInput)) as ScopedBindingOwner)
    if (Object.keys(input.params).sort().join(',')!=='coordinatorHandle,coordinatorOrcaSessionId,coordinatorPaneKey,runId' ||
        typeof input.params.runId!=='string' || !input.params.runId || typeof input.params.coordinatorHandle!=='string' || !input.params.coordinatorHandle ||
        typeof input.params.coordinatorPaneKey!=='string' || !input.params.coordinatorPaneKey ||
        (input.params.coordinatorOrcaSessionId!==null && typeof input.params.coordinatorOrcaSessionId!=='string') ||
        Object.keys(owner).sort().join(',')!=='callerFingerprint,grantEpoch,grantSHA256,ownerProofSHA256,requestSHA256,runtimeId,scopeSHA256,signerEpoch,signerPin' ||
        typeof owner.runtimeId!=='string' || !owner.runtimeId || !scopeHex(owner.callerFingerprint) ||
        !Number.isSafeInteger(owner.grantEpoch) || owner.grantEpoch<=0 || !scopeHex(owner.requestSHA256) ||
        !Number.isSafeInteger(owner.signerEpoch) || owner.signerEpoch<=0 || !scopeHex(owner.signerPin) ||
        !scopeHex(owner.ownerProofSHA256) || !scopeHex(owner.grantSHA256) ||
        !scopeHex(owner.scopeSHA256) || owner.scopeSHA256!==digestScope(input)) return unknownScoped
    // These synchronous, trusted-composition callbacks must preserve the locally
    // observed transaction and snapshot boundaries. A Boolean transaction check
    // cannot prove identity against a callback that commits/reopens a transaction
    // or mutates/restores state within one call; production owner fencing remains
    // required. Never claim or roll back an unowned transaction.
    const transactionMatches = (expected: boolean) => {
      if (db.db.isTransaction===expected) return true
      blockedScoped.add(db)
      return false
    }
    const checked = (expected: boolean, matches: () => boolean, call: () => boolean) => {
      if (!sameSource() || !transactionMatches(expected) || !stableStorage() || !matches()) return false
      let granted: boolean
      let unchangedTransaction: boolean
      try { granted = call() }
      finally {
        // Evaluate transaction state even if the callback throws.
        unchangedTransaction = transactionMatches(expected)
      }
      return unchangedTransaction && sameSource() && stableStorage() && matches() && granted
    }
    const callerMatches=()=>db.db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?')
      .get('local_authenticated_transport')?.caller_fingerprint===owner.callerFingerprint
    const authorized = (expected: boolean, matches = () => true) => {
      const exact=()=>callerMatches()&&matches()
      return checked(expected,exact,()=>currentDb.call(authority)===db) &&
        checked(expected,exact,()=>currentOwner.call(authority,owner)===true)
    }
    if (!authorized(false)) return unknownScoped
    const consumed = consumedScoped.get(db) ?? new Set<string>()
    if (consumed.size>=8192 || consumed.has(owner.requestSHA256)) return unknownScoped
    consumedScoped.set(db,consumed)
    // Serialize original bind DB state and diagnostic with one local FULL
    // transaction. Memory fixtures remain explicitly non-production. Restore
    // ordinary connection mode before any postcommit callback/collector flush.
    const sync=db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if(typeof sync!=='number'||!Number.isInteger(sync)||sync<0||sync>3)return unknownScoped
    originalSync=sync
    if(sync<2){db.db.exec('PRAGMA synchronous=FULL');syncRaised=true}
    const durable=db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if(typeof durable!=='number'||!Number.isInteger(durable)||durable<2||durable>3)return unknownScoped
    db.db.exec('BEGIN IMMEDIATE')
    transaction = true
    const beforeBody = canonicalRunV2(input)
    const beforeMatches = () => {
      const observed = inspectScope(db,input.params)
      return observed!==null && canonicalRunV2(observed)===beforeBody
    }
    if (!authorized(true,beforeMatches)) return unknownScoped
    db.db.exec(scopedBindLedgerSchema)
    // This stage cannot prove the complete ordinary lifecycle even after a
    // successful local collector flush. Any durable original row conservatively
    // fences further scoped mutations across process restart (including a
    // different request or changed grant). Ordinary bindRun remains untouched.
    if(db.db.prepare('SELECT 1 FROM '+scopedBindLedger+' LIMIT 1').get())return unknownScoped
    const allowed = new Set(input.mailboxes)
    const allowedRuns = new Set(input.runs.map(run=>'run:'+run.id))
    const collector: RunBindEffectSink = Object.freeze({
      resetAudienceCache(connection: OrchestrationDb, mailbox: string) {
        if (connection!==db || !allowedRuns.has(mailbox)) throw Error('foreign bind cache')
        caches.add(mailbox)
      },
      noteEdge(edge: QuestionEdge) {
        if (!(edge.kind==='mailbox' && allowedRuns.has(edge.mailbox)) &&
            !(edge.kind==='take' && edge.taker==='dropped:no-reader')) throw Error('foreign bind question edge')
        edges.push(Object.freeze({...edge}))
      }
    })
    const coordinator = {terminalHandle:input.params.coordinatorHandle,paneKey:input.params.coordinatorPaneKey,
      orcaSessionId:input.params.coordinatorOrcaSessionId}
    const state: BindRunTransition = {coordinator,changed:new Set(),coordinatorBound:false,
      movedLegacyMail:false,runMailbox:'run:'+input.params.runId,effects:collector}
    if (!transactionMatches(true) || !beforeMatches()) return unknownScoped
    if (!applyBindRunTransition.call(db,input.params,state) || state.movedLegacyMail ||
        [...state.changed].some(address=>!allowed.has(address)) || !transactionMatches(true)) return unknownScoped
    // Capture the actual result and bound set BEFORE consulting final authority.
    // A callback cannot make a changed snapshot the new expected after-state.
    const captureAfter = () => input.runs.map(({id})=>db.getRunRaw(id)).map(run=>run?scopeRunSnapshot(run):null)
    const captureBound = () => db.runsBoundToCoordinator(coordinator).map(run=>run.id).sort()
    const after = captureAfter()
    if (after.some(run=>run===null)) return unknownScoped
    const target = db.getRunRaw(input.params.runId)
    const boundAfter = captureBound()
    if (!target || !runBoundToCoordinator(target,coordinator) ||
        boundAfter.length!==1 || boundAfter[0]!==input.params.runId) return unknownScoped
    const afterBody = canonicalRunV2(after)
    const boundBody = canonicalRunV2(boundAfter)
    const stillMatches = () => canonicalRunV2(captureAfter())===afterBody &&
      canonicalRunV2(captureBound())===boundBody
    if (!authorized(true,stillMatches) || !transactionMatches(true) || !stillMatches()) return unknownScoped
    // Same actual bind transaction: both the rows and this original immutable
    // diagnostic commit, or neither. No externally visible receipt is invented.
    const recorded=db.db.prepare('INSERT INTO '+scopedBindLedger+
      '(request_sha256,runtime_id,caller_fingerprint,grant_epoch,signer_pin,signer_epoch,owner_proof_sha256,grant_sha256,scope_sha256,owner,scope,after_rows,after_bound,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(owner.requestSHA256,owner.runtimeId,owner.callerFingerprint,owner.grantEpoch,owner.signerPin,owner.signerEpoch,
        owner.ownerProofSHA256,owner.grantSHA256,owner.scopeSHA256,canonicalRunV2(owner),beforeBody,afterBody,boundBody,'lifecycle-unverified')
    if(Number(recorded.changes)!==1||!sameSource()||!transactionMatches(true)||!stableStorage()||!callerMatches()||!stillMatches())return unknownScoped
    consumed.add(owner.requestSHA256)
    commitEntered = true
    db.db.exec('COMMIT')
    transaction = false; committed = true
    if (!restoreSync() || !authorized(false,stillMatches) || !transactionMatches(false) || !stillMatches()) {
      blockedScoped.add(db);return unknownScoped
    }
    let used = false
    handedOff = true
    return Object.freeze({state:'db-commit-confirmed' as const,flush(): boolean {
      if (used) return false
      used = true
      let flushed = false
      try {
        if (!authorized(false,stillMatches)) return false
        // All notice edges, especially globally reconciled dropped-taker
        // edges, require their own actual current notification authority.
        // Recheck each callback individually, not just the entire edge batch.
        for (const edge of edges) {
          if (!checked(false,()=>callerMatches()&&stillMatches(),()=>edgeAuthority.call(authority,owner,edge)===true))return false
        }
        if (!authorized(false,stillMatches) || !transactionMatches(false) || !stillMatches()) return false
        for (const mailbox of caches) resetRunMailboxAudienceCache(db,mailbox)
        for (const edge of edges) noteQuestionEdge(edge)
        flushed = true
        return true
      } catch { return false }
      finally {
        caches.clear();edges.length=0;pendingScoped.delete(db)
        if (!flushed) blockedScoped.add(db)
      }
    }})
  } catch {
    if (commitEntered) blockedScoped.add(db)
    return unknownScoped
  } finally {
    if (transaction) {
      try { if (db.db.isTransaction) db.db.exec('ROLLBACK') } catch { blockedScoped.add(db) }
    }
    if(!restoreSync())blockedScoped.add(db)
    if (!handedOff) {
      caches.clear();edges.length=0;pendingScoped.delete(db)
      if (commitEntered || committed) blockedScoped.add(db)
    }
  }
}

export type RunBindingMethods = {
  bindRun: typeof bindRun
}

export function attachRunBinding(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    bindRun
  })
}
