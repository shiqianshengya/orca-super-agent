import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { types } from 'node:util'
import type SyncDatabase from '../../../sqlite/sync-database'
import { canonicalRunV2, exact } from '../db/runs/native-run-v2-canonical-wire'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

/** One explicitly approved existing Worker turn, not automatic monetary budgeting.
 * Only a separately enrolled owner and actual live provider authority may sign. */
export const SINGLE_MODEL_APPROVAL_DOMAIN = 'orca.native-single-model-turn-owner/v1'
export const SINGLE_MODEL_PROVIDER_DOMAIN = 'orca.native-single-model-turn-provider/v1'
export const SINGLE_MODEL_BUDGET = 'one-owner-approved-subscription-turn-no-currency-cap'
const approvalTable = 'native_single_model_approvals',
  entryTable = 'native_single_model_entries',
  replyTable = 'native_single_model_replies'
const MAX = 4096
const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex')
const hex = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
const id = (x: unknown): x is string =>
  typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/.test(x)
const safe = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const positive = (x: unknown): x is number => safe(x) && x > 0
type SignerDomain = typeof SINGLE_MODEL_APPROVAL_DOMAIN | typeof SINGLE_MODEL_PROVIDER_DOMAIN
type Signer = Readonly<{
  domain: SignerDomain
  runtimeId: string
  callerFingerprint: string
  pin: string
  epoch: number
  publicKeyDer: Uint8Array
  notBefore: number
  notAfter: number
}>
type Key = Readonly<{
  domain: SignerDomain
  pin: string
  epoch: number
  from: number
  to: number
  key: KeyObject
}>
type Grant = Readonly<{
  domain: typeof SINGLE_MODEL_APPROVAL_DOMAIN
  budget: typeof SINGLE_MODEL_BUDGET
  runtimeId: string
  callerFingerprint: string
  pin: string
  epoch: number
  issuedAt: number
  expiresAt: number
  approvalId: string
  runId: string
  runGeneration: number
  taskId: string
  dispatchId: string
  dispatchGeneration: number
  sessionId: string
  requestId: string
  payloadHash: string
  model: string
  effort: string
  catalogFingerprint: string
  loginSubjectSHA256: string
  endpointSHA256: string
  inputSHA256: string
  observationSHA256: string | null
  maximumInvocations: 1
}>
type ProviderBinding = Readonly<{
  sessionId: string
  threadId: string
  clientMessageId: string
  connection: object
  pid: number
  catalogFingerprint: string
  model: string
  effort: string
  serviceTier: 'default'
  inputSHA256: string
  approvalSHA256: string
}>
export interface NativeSingleModelTurnSource {
  currentOwnerSigner(): Signer | null
  currentProviderSigner(): Signer | null
  currentApprovalWire(approvalId: string): string | null
  /** An independently enrolled, live provider registration. This callback sees the
   * original connection capability, not just its PID or account-home path hash.
   * It MUST be local and synchronous; never ordinary RPC or a provider request. */
  currentActualProviderWire(binding: ProviderBinding): string | null
}
type Db = Readonly<{
  db: SyncDatabase
  getRun(id: string): { consumer_generation: number } | null | undefined
  getDispatchContextById(
    id: string
  ):
    | {
        run_id: string
        task_id: string
        assignee_orca_session_id: string | null
        consumer_generation: number
        capability_revoked_at: string | null
        status: string
      }
    | null
    | undefined
  getWorkerDispatch(
    id: string
  ): { runtime_epoch: string | null; state: string; start_options: string } | null | undefined
  getMutationReceipt(
    caller: string,
    request: string
  ): { method: string; payload_hash: string; receipt: string | null } | null | undefined
}>
type Bound = Readonly<{
  db: Db
  runtimeId: string
  callerFingerprint: string
  source: NativeSingleModelTurnSource
  current: () => boolean
  otherPins: () => readonly string[]
}>
export type NativeSingleModelTurnSelection = Readonly<{
  model: string
  effort: string
  serviceTier: 'default'
  /** Commits exactly one provider attempt before the actual write. Failure never releases the slot. */
  claim(input: Omit<ProviderBinding, 'approvalSHA256'>): boolean
  /** The actual app-server reply names its admitted turn, not cost or physical completion. */
  observeReply(turnId: string): void
}>
type Installed = Readonly<{
  register(wire: string): boolean
  selection(sessionId: string, body: AgentJournalMessageItem): NativeSingleModelTurnSelection | null
  close(): void
}>
const installed = new WeakMap<Db, Installed>()
const schema = [
  'CREATE TABLE IF NOT EXISTS ' +
    approvalTable +
    '(approval_id TEXT PRIMARY KEY, caller TEXT NOT NULL, request_id TEXT NOT NULL, runtime_id TEXT NOT NULL, dispatch_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL UNIQUE, wire_sha TEXT NOT NULL, owner_pin TEXT NOT NULL, provider_pin TEXT NOT NULL, UNIQUE(caller,request_id));',
  'CREATE TABLE IF NOT EXISTS ' +
    entryTable +
    '(approval_id TEXT PRIMARY KEY, client_message_id TEXT NOT NULL UNIQUE, provider_wire_sha TEXT NOT NULL, thread_id TEXT NOT NULL, entered_at INTEGER NOT NULL);',
  'CREATE TABLE IF NOT EXISTS ' +
    replyTable +
    '(approval_id TEXT PRIMARY KEY, client_message_id TEXT NOT NULL UNIQUE, turn_id TEXT NOT NULL, observed_at INTEGER NOT NULL);',
  ...[approvalTable, entryTable, replyTable].flatMap((t) => [
    'CREATE TRIGGER IF NOT EXISTS ' +
      t +
      '_no_update BEFORE UPDATE ON ' +
      t +
      " BEGIN SELECT RAISE(ABORT,'single model original immutable'); END;",
    'CREATE TRIGGER IF NOT EXISTS ' +
      t +
      '_no_delete BEFORE DELETE ON ' +
      t +
      " BEGIN SELECT RAISE(ABORT,'single model original immutable'); END;"
  ]),
  'CREATE TRIGGER IF NOT EXISTS single_model_approve_no_replace BEFORE INSERT ON ' +
    approvalTable +
    ' WHEN EXISTS(SELECT 1 FROM ' +
    approvalTable +
    " WHERE approval_id=NEW.approval_id OR dispatch_id=NEW.dispatch_id OR session_id=NEW.session_id OR (caller=NEW.caller AND request_id=NEW.request_id)) BEGIN SELECT RAISE(ABORT,'single model original consumed'); END;",
  ...[entryTable, replyTable].map(
    (t) =>
      'CREATE TRIGGER IF NOT EXISTS ' +
      t +
      '_no_replace BEFORE INSERT ON ' +
      t +
      ' WHEN EXISTS(SELECT 1 FROM ' +
      t +
      " WHERE approval_id=NEW.approval_id OR client_message_id=NEW.client_message_id) BEGIN SELECT RAISE(ABORT,'single model original consumed'); END;"
  )
].join('\n')
function write(db: Db, action: () => boolean): boolean {
  let locked = false,
    raised = false,
    done = false,
    sync = 0
  try {
    if (
      db.db.isTransaction ||
      !db.db
        .prepare('PRAGMA database_list')
        .all()
        .some((r) => r.name === 'main' && typeof r.file === 'string' && r.file.length > 0) ||
      !['wal', 'delete', 'persist', 'truncate'].includes(
        String(db.db.prepare('PRAGMA journal_mode').get()?.journal_mode)
      )
    )
      return false
    const n = db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 3) return false
    sync = n
    if (n < 2) {
      db.db.exec('PRAGMA synchronous=FULL')
      raised = true
    }
    const level = db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 2 || level > 3)
      return false
    db.db.exec('BEGIN IMMEDIATE')
    locked = true
    if (!action()) return false
    db.db.exec('COMMIT')
    locked = false
    done = true
  } catch {
    done = false
  } finally {
    if (locked) {
      try {
        db.db.exec('ROLLBACK')
      } catch {
        done = false
      }
    }
    if (raised) {
      try {
        db.db.exec('PRAGMA synchronous=' + sync)
      } catch {
        done = false
      }
    }
  }
  return done
}
function table(db: Db): boolean {
  return !!db.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(approvalTable)
}
function original(b: Bound, g: Grant): boolean {
  const run = b.db.getRun(g.runId),
    d = b.db.getDispatchContextById(g.dispatchId),
    w = b.db.getWorkerDispatch(g.dispatchId)
  const receipt = b.db.getMutationReceipt(g.callerFingerprint, g.requestId)
  if (
    !run ||
    run.consumer_generation !== g.runGeneration ||
    !d ||
    d.run_id !== g.runId ||
    d.task_id !== g.taskId ||
    d.assignee_orca_session_id !== g.sessionId ||
    d.consumer_generation !== g.dispatchGeneration ||
    d.capability_revoked_at !== null ||
    !w ||
    w.runtime_epoch !== b.runtimeId ||
    !['starting', 'ready'].includes(w.state) ||
    !receipt ||
    receipt.method !== 'orchestration.workerStart' ||
    receipt.payload_hash !== g.payloadHash ||
    typeof receipt.receipt !== 'string'
  )
    return false
  // The user-approved specified model must match the original accepted Worker launch. If
  // this Worker already has a verified shadow recommendation, its exact observation and
  // route identity must be carried through; a hold is not upgraded into a budget proof.
  const o = JSON.parse(w.start_options)
  const chosen = o.launch?.effective
  if (!chosen || chosen.agent !== 'codex' || chosen.model !== g.model || chosen.effort !== g.effort)
    return false
  const r = o.modelRoutingShadow
  if (r?.state === 'recommend') {
    const route = sha(
      canonicalRunV2({
        launcher: 'codex',
        provider: 'openai-chatgpt',
        model: g.model,
        accountFingerprint: g.catalogFingerprint,
        endpointFingerprint: g.endpointSHA256
      })
    )
    if (
      r.recommendation?.model !== g.model ||
      r.recommendation?.observationSha256 !== g.observationSHA256 ||
      r.recommendation?.routeFingerprint !== route ||
      !hex(g.observationSHA256)
    )
      return false
  } else if (g.observationSHA256 !== null) return false
  const accepted: unknown = JSON.parse(receipt.receipt)
  // The original native acceptance may have settled with more fields, but it must retain
  // the exact original accepted identity, not derive it from a current target guess.
  return (
    !!accepted &&
    typeof accepted === 'object' &&
    'accepted' in accepted &&
    exact(accepted.accepted, ['taskId', 'dispatchId']) &&
    accepted.accepted.taskId === g.taskId &&
    accepted.accepted.dispatchId === g.dispatchId
  )
}
function readKey(b: Bound, callback: () => Signer | null, domain: SignerDomain): Key | null {
  const s = callback(),
    now = Date.now()
  if (
    !s ||
    s.domain !== domain ||
    s.runtimeId !== b.runtimeId ||
    s.callerFingerprint !== b.callerFingerprint ||
    !hex(s.pin) ||
    !positive(s.epoch) ||
    !positive(s.notBefore) ||
    !positive(s.notAfter) ||
    s.notBefore > now ||
    s.notAfter <= now ||
    !(s.publicKeyDer instanceof Uint8Array) ||
    s.publicKeyDer.length > 128
  )
    return null
  const der = Buffer.from(s.publicKeyDer),
    pin = s.pin,
    epoch = s.epoch,
    from = s.notBefore,
    to = s.notAfter
  if (sha(der) !== pin) return null
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  return key.asymmetricKeyType === 'ed25519' &&
    key.export({ format: 'der', type: 'spki' }).equals(der)
    ? { domain, pin, epoch, from, to, key }
    : null
}
const sameKey = (a: Key, b: Key | null) =>
  !!b && a.pin === b.pin && a.epoch === b.epoch && a.from === b.from && a.to === b.to
function payload(wire: string, k: Key): Record<string, unknown> | null {
  if (typeof wire !== 'string' || Buffer.byteLength(wire) > 16384) return null
  const v: unknown = JSON.parse(wire)
  if (
    !exact(v, ['payload', 'signature']) ||
    canonicalRunV2(v) !== wire ||
    typeof v.signature !== 'string'
  )
    return null
  const p = v.payload,
    now = Date.now()
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const body = p as Record<string, unknown>
  if (
    body.domain !== k.domain ||
    body.pin !== k.pin ||
    body.epoch !== k.epoch ||
    !positive(body.issuedAt) ||
    !positive(body.expiresAt) ||
    body.issuedAt < k.from ||
    body.issuedAt > now ||
    body.expiresAt <= now ||
    body.expiresAt > k.to ||
    body.expiresAt - body.issuedAt > 300000
  )
    return null
  const sig = Buffer.from(v.signature, 'base64')
  return sig.length === 64 &&
    sig.toString('base64') === v.signature &&
    verify(null, Buffer.from(k.domain + '\0' + canonicalRunV2(body)), k.key, sig)
    ? body
    : null
}
function grant(b: Bound, k: Key, wire: string): Grant | null {
  const p = payload(wire, k)
  if (
    !exact(p, [
      'domain',
      'budget',
      'runtimeId',
      'callerFingerprint',
      'pin',
      'epoch',
      'issuedAt',
      'expiresAt',
      'approvalId',
      'runId',
      'runGeneration',
      'taskId',
      'dispatchId',
      'dispatchGeneration',
      'sessionId',
      'requestId',
      'payloadHash',
      'model',
      'effort',
      'catalogFingerprint',
      'loginSubjectSHA256',
      'endpointSHA256',
      'inputSHA256',
      'observationSHA256',
      'maximumInvocations'
    ]) ||
    p.budget !== SINGLE_MODEL_BUDGET ||
    p.runtimeId !== b.runtimeId ||
    p.callerFingerprint !== b.callerFingerprint ||
    p.maximumInvocations !== 1 ||
    ![
      'approvalId',
      'runId',
      'taskId',
      'dispatchId',
      'sessionId',
      'requestId',
      'model',
      'effort'
    ].every((f) => id(p[f])) ||
    ![
      'payloadHash',
      'catalogFingerprint',
      'loginSubjectSHA256',
      'endpointSHA256',
      'inputSHA256'
    ].every((f) => hex(p[f])) ||
    !safe(p.runGeneration) ||
    !safe(p.dispatchGeneration) ||
    !(p.observationSHA256 === null || hex(p.observationSHA256))
  )
    return null
  const g = p as unknown as Grant
  return original(b, g) ? g : null
}
function sourceMatchesBody(g: Grant, body: AgentJournalMessageItem): boolean {
  const o = body.from?.orchestration
  return (
    o?.message === 'task' &&
    o.dispatchId === g.dispatchId &&
    o.taskId === g.taskId &&
    o.runId === g.runId &&
    body.blocks.length === 1 &&
    body.blocks[0].type === 'text' &&
    typeof body.blocks[0].text === 'string' &&
    !body.skills?.length &&
    sha(canonicalRunV2([{ type: 'text', text: body.blocks[0].text }])) === g.inputSHA256
  )
}
export function installNativeSingleModelTurn(b: Bound): Installed | null {
  if (installed.has(b.db) || !b.source || !hex(b.callerFingerprint)) return null
  const methods = [
    'currentOwnerSigner',
    'currentProviderSigner',
    'currentApprovalWire',
    'currentActualProviderWire'
  ] as const
  if (methods.some((k) => typeof b.source[k] !== 'function' || types.isAsyncFunction(b.source[k])))
    return null
  const callbacks = Object.fromEntries(methods.map((k) => [k, b.source[k]]))
  const ownerSigner = b.source.currentOwnerSigner.bind(b.source),
    providerSigner = b.source.currentProviderSigner.bind(b.source)
  const approvalRead = b.source.currentApprovalWire.bind(b.source),
    providerRead = b.source.currentActualProviderWire.bind(b.source)
  let closed = false,
    busy = false
  const same = () =>
    !closed && b.current() === true && methods.every((k) => b.source[k] === callbacks[k])
  try {
    if (!same()) return null
    const owner = readKey(b, ownerSigner, SINGLE_MODEL_APPROVAL_DOMAIN),
      provider = readKey(b, providerSigner, SINGLE_MODEL_PROVIDER_DOMAIN)
    if (
      !owner ||
      !provider ||
      owner.pin === provider.pin ||
      b.otherPins().some((pin) => pin === owner.pin || pin === provider.pin)
    )
      return null
    const current = (): boolean => {
      try {
        const ok =
          same() &&
          sameKey(owner, readKey(b, ownerSigner, SINGLE_MODEL_APPROVAL_DOMAIN)) &&
          sameKey(provider, readKey(b, providerSigner, SINGLE_MODEL_PROVIDER_DOMAIN)) &&
          !b.otherPins().some((pin) => pin === owner.pin || pin === provider.pin) &&
          same() &&
          b.db.db
            .prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?')
            .get('local_authenticated_transport')?.caller_fingerprint === b.callerFingerprint
        if (!ok) closed = true
        return ok
      } catch {
        closed = true
        return false
      }
    }
    const rowFor = (sessionId: string, dispatchId?: string) =>
      table(b.db)
        ? b.db.db
            .prepare('SELECT * FROM ' + approvalTable + ' WHERE session_id=? OR dispatch_id=?')
            .get(sessionId, dispatchId ?? '')
        : undefined
    const get = (row: NonNullable<ReturnType<typeof rowFor>>) => {
      if (!current() || typeof row.approval_id !== 'string') return null
      const wire = approvalRead(row.approval_id)
      if (
        typeof wire !== 'string' ||
        sha(wire) !== row.wire_sha ||
        row.owner_pin !== owner.pin ||
        row.provider_pin !== provider.pin ||
        !current()
      )
        return null
      const g = grant(b, owner, wire)
      return g &&
        row.approval_id === g.approvalId &&
        row.caller === g.callerFingerprint &&
        row.request_id === g.requestId &&
        row.runtime_id === g.runtimeId &&
        row.dispatch_id === g.dispatchId &&
        row.session_id === g.sessionId &&
        current()
        ? { g, digest: sha(wire) }
        : null
    }
    const api: Installed = {
      register(wire) {
        if (busy) return false
        busy = true
        try {
          if (!current()) return false
          const g = grant(b, owner, wire)
          if (!g || approvalRead(g.approvalId) !== wire || !current()) return false
          return write(b.db, () => {
            if (!current() || !grant(b, owner, wire)) return false
            b.db.db.exec(schema)
            if (
              Number(b.db.db.prepare('SELECT COUNT(*) AS n FROM ' + approvalTable).get()?.n) >= MAX
            )
              return false
            b.db.db
              .prepare(
                'INSERT INTO ' +
                  approvalTable +
                  '(approval_id,caller,request_id,runtime_id,dispatch_id,session_id,wire_sha,owner_pin,provider_pin) VALUES(?,?,?,?,?,?,?,?,?)'
              )
              .run(
                g.approvalId,
                g.callerFingerprint,
                g.requestId,
                g.runtimeId,
                g.dispatchId,
                g.sessionId,
                sha(wire),
                owner.pin,
                provider.pin
              )
            return approvalRead(g.approvalId) === wire && current() && !!grant(b, owner, wire)
          })
        } catch {
          return false
        } finally {
          busy = false
        }
      },
      selection(sessionId, body) {
        const dispatchId =
          body.from?.orchestration?.message === 'task'
            ? body.from.orchestration.dispatchId
            : undefined
        const row = rowFor(sessionId, dispatchId)
        if (!row || row.session_id !== sessionId) return null
        const proof = get(row)
        if (
          !proof ||
          !sourceMatchesBody(proof.g, body) ||
          b.db.db
            .prepare('SELECT 1 FROM ' + entryTable + ' WHERE approval_id=?')
            .get(proof.g.approvalId)
        )
          return null
        const { g, digest } = proof
        let claimId: string | null = null,
          thread: string | null = null
        return {
          model: g.model,
          effort: g.effort,
          serviceTier: 'default',
          claim(input) {
            if (busy || claimId !== null) return false
            busy = true
            try {
              if (
                input.sessionId !== g.sessionId ||
                input.model !== g.model ||
                input.effort !== g.effort ||
                input.serviceTier !== 'default' ||
                input.catalogFingerprint !== g.catalogFingerprint ||
                input.inputSHA256 !== g.inputSHA256 ||
                !positive(input.pid) ||
                !id(input.threadId) ||
                !id(input.clientMessageId) ||
                !current()
              )
                return false
              const binding: ProviderBinding = Object.freeze({ ...input, approvalSHA256: digest })
              const wire = providerRead(binding)
              if (typeof wire !== 'string' || !current()) return false
              const p = payload(wire, provider)
              if (
                !exact(p, [
                  'domain',
                  'pin',
                  'epoch',
                  'issuedAt',
                  'expiresAt',
                  'budget',
                  'approvalSHA256',
                  'sessionId',
                  'threadId',
                  'clientMessageId',
                  'connectionPid',
                  'catalogFingerprint',
                  'model',
                  'effort',
                  'serviceTier',
                  'inputSHA256',
                  'loginSubjectSHA256',
                  'endpointSHA256'
                ]) ||
                p.budget !== SINGLE_MODEL_BUDGET ||
                p.approvalSHA256 !== digest ||
                p.sessionId !== input.sessionId ||
                p.threadId !== input.threadId ||
                p.clientMessageId !== input.clientMessageId ||
                p.connectionPid !== input.pid ||
                p.catalogFingerprint !== input.catalogFingerprint ||
                p.model !== input.model ||
                p.effort !== input.effort ||
                p.serviceTier !== input.serviceTier ||
                p.inputSHA256 !== input.inputSHA256 ||
                p.loginSubjectSHA256 !== g.loginSubjectSHA256 ||
                p.endpointSHA256 !== g.endpointSHA256
              )
                return false
              const entered = write(b.db, () => {
                if (
                  !current() ||
                  !original(b, g) ||
                  approvalRead(g.approvalId) === null ||
                  !get(row) ||
                  providerRead(binding) !== wire ||
                  !current() ||
                  !payload(wire, provider)
                )
                  return false
                b.db.db
                  .prepare(
                    'INSERT INTO ' +
                      entryTable +
                      '(approval_id,client_message_id,provider_wire_sha,thread_id,entered_at) VALUES(?,?,?,?,?)'
                  )
                  .run(g.approvalId, input.clientMessageId, sha(wire), input.threadId, Date.now())
                return (
                  current() &&
                  original(b, g) &&
                  providerRead(binding) === wire &&
                  current() &&
                  !!payload(wire, provider)
                )
              })
              if (!entered) return false
              claimId = input.clientMessageId
              thread = input.threadId
              return (
                current() &&
                providerRead(binding) === wire &&
                current() &&
                !!payload(wire, provider)
              )
            } catch {
              return false
            } finally {
              busy = false
            }
          },
          observeReply(turnId) {
            if (!id(turnId) || claimId === null || thread === null) return
            const claim = claimId
            // A late real reply may be evidence even if approval was subsequently withdrawn.
            // It cannot create another execution claim, refund payment or authorize a resend.
            write(b.db, () => {
              const entry = b.db.db
                .prepare(
                  'SELECT client_message_id,thread_id FROM ' + entryTable + ' WHERE approval_id=?'
                )
                .get(g.approvalId)
              if (entry?.client_message_id !== claim || entry.thread_id !== thread) return false
              b.db.db
                .prepare(
                  'INSERT INTO ' +
                    replyTable +
                    '(approval_id,client_message_id,turn_id,observed_at) VALUES(?,?,?,?)'
                )
                .run(g.approvalId, claim, turnId, Date.now())
              return true
            })
          }
        }
      },
      close() {
        closed = true
        if (installed.get(b.db) === api) installed.delete(b.db)
      }
    }
    installed.set(b.db, api)
    return api
  } catch {
    return null
  }
}
/** Called by the actual Codex provider dispatch. Ordinary sessions without an
 * approval row retain the original behavior. Protected rows cannot fall back. */
export const fingerprintNativeSingleModelInput = (value: unknown): string =>
  sha(canonicalRunV2(value))
export function resolveNativeSingleModelTurn(
  db: Db | null,
  sessionId: string,
  body: AgentJournalMessageItem
):
  | { state: 'ordinary' }
  | { state: 'denied' }
  | { state: 'approved'; selection: NativeSingleModelTurnSelection } {
  try {
    const dispatchId =
      body.from?.orchestration?.message === 'task' ? body.from.orchestration.dispatchId : undefined
    const row =
      db && table(db)
        ? db.db
            .prepare(
              'SELECT session_id FROM ' + approvalTable + ' WHERE session_id=? OR dispatch_id=?'
            )
            .get(sessionId, dispatchId ?? '')
        : null
    if (!row) return { state: 'ordinary' }
    if (row.session_id !== sessionId || !db) return { state: 'denied' }
    const selection = installed.get(db)?.selection(sessionId, body)
    return selection ? { state: 'approved', selection } : { state: 'denied' }
  } catch {
    return { state: 'denied' }
  }
}
