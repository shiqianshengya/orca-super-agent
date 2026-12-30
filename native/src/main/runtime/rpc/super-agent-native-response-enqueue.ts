import { createHash } from 'node:crypto'
import { types } from 'node:util'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { canonicalRunV2, parseNativeRunCreateIntent } from '../orchestration/db/runs/super-agent-native-run-create'
import type { VerifiedNativeRunOwnerGrant, VerifiedNativeRunOwnerGrantSource } from '../orchestration/db/runs/super-agent-native-run-owner'
import { parseNativeOriginalReadKey, type VerifiedOriginalNativeReadGrant, type VerifiedOriginalNativeReadSource } from '../orchestration/db/runs/super-agent-original-native-read'
import { isSuperAgentHostOnlyMethod, type SuperAgentHostMethod } from './super-agent-host-only-methods'
import type { NativeHostResponseLease } from './super-agent-native-host-rpc'

/** Internal native SQLite half of the response authorization fence. Not a transport,
 * signer, registration writer, bearer-token upgrade, or evidence of network delivery.
 * An actual authenticated peer must supply the exact request binding, current signed
 * source, and synchronous channel-owned enqueue fence. No stock host supplies them.
 */
export type NativeResponseBinding = Readonly<{
  callerFingerprint: string; grantEpoch: number; requestSHA256: string; method: SuperAgentHostMethod
}>
export type NativeResponseEnqueueBinding = NativeResponseBinding & Readonly<{
  responseSHA256: string; notAfter: number; monotonicNotAfterNanos: bigint
}>
export interface AuthenticatedNativeResponseSink {
  /** True only while this exact authenticated connection/identity/request remains current. */
  isChannelCurrent(binding: NativeResponseBinding): boolean
  /** Atomically recheck that connection and enqueue exact bytes synchronously.
   * It MUST NOT touch the native grant DB, yield, re-enter the dispatcher, or
   * select another connection. Recheck the original UTC notAfter and supplementary
   * same-process monotonicNotAfterNanos at the actual enqueue point. Neither local
   * clock nor local enqueue can substitute for independent signed authorization.
   * True means enqueued locally, never delivered.
   * No actual product sink is implemented in the current candidate. */
  enqueueIfChannelCurrent(binding: NativeResponseEnqueueBinding, bytes: Uint8Array): boolean
}
export type NativeResponseEnqueueComposition = Readonly<{
  db: OrchestrationDb
  runtimeId: string
  authenticatedBinding: NativeResponseBinding
  requestWire: string
  sink: AuthenticatedNativeResponseSink
  /** Same verified, already-bound grant source as owner/read admission. No default. */
  runSource?: VerifiedNativeRunOwnerGrantSource
  readSource?: VerifiedOriginalNativeReadSource
}>
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
function exact(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return object(value) && Reflect.ownKeys(value).length === names.length && names.every(name => {
    const d = Object.getOwnPropertyDescriptor(value, name)
    return !!d?.enumerable && 'value' in d
  })
}
type GrantRow = { epoch: number; expires_at: number; revoked: number; body: string }
type CurrentGrant = Readonly<{ body: string; expiresAt: number }>
const MAX_WIRE_BYTES = 1024 * 1024
// Prevent same-connection re-entry into this primitive even through another lease.
const activeResponseConnections = new WeakSet<object>()

/** Build a one-shot response lease over the exact original SQLite connection.
 * The final current-grant read and channel enqueue share BEGIN IMMEDIATE, the
 * same SQLite writer serialization used by native owner admission and revocation.
 * A false result or exception means unknown enqueue/delivery, NEVER retry permission.
 * One-shot is per lease object, not a durable request registry. The future trusted
 * request lifecycle must not rebuild a lease to resend after an uncertain enqueue.
 * Formal grant writers must advance epoch on replacement/revocation, never ABA-restore
 * identical grant data. Source/sink must be synchronous trusted code, not wire callbacks.
 * Bytes are the trusted private dispatcher canonical response, copied and hash-bound here.
 */
export function createNativeResponseEnqueueLease(input?: NativeResponseEnqueueComposition): NativeHostResponseLease | null {
  if (!input || !(input.db instanceof OrchestrationDb) || !input.runtimeId ||
      typeof input.requestWire !== 'string' || Buffer.byteLength(input.requestWire) > MAX_WIRE_BYTES || !input.sink) return null
  const db = input.db.db, runtimeId = input.runtimeId, sink = input.sink
  if (typeof sink.isChannelCurrent !== 'function' || typeof sink.enqueueIfChannelCurrent !== 'function' ||
      types.isAsyncFunction(sink.isChannelCurrent) || types.isAsyncFunction(sink.enqueueIfChannelCurrent)) return null
  if (!input.authenticatedBinding) return null
  const {callerFingerprint,grantEpoch,requestSHA256,method} = input.authenticatedBinding
  if (!hex(callerFingerprint) || !hex(requestSHA256) || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0 ||
      !isSuperAgentHostOnlyMethod(method) || hash(input.requestWire) !== requestSHA256) return null
  const binding = Object.freeze({callerFingerprint,grantEpoch,requestSHA256,method})
  let raw: unknown
  try { raw = JSON.parse(input.requestWire); if (canonicalRunV2(raw) !== input.requestWire) return null } catch { return null }
  if (!exact(raw, ['id','method','params']) || typeof raw.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(raw.id) || raw.method !== method) return null
  const id = raw.id
  const key = method === 'superAgentV2.originalNativeRead' ? parseNativeOriginalReadKey(raw.params) : null
  const packet = method === 'superAgentV2.runCreateAdmit' && exact(raw.params,['intent','argv','contentBase64','target']) ? raw.params : null
  if (method === 'superAgentV2.runCreateAdmit' && !packet) return null
  const intent = method !== 'superAgentV2.originalNativeRead' ? parseNativeRunCreateIntent(packet?.intent ?? raw.params) : null
  if (packet && intent) {
    if (!Array.isArray(packet.argv) || !packet.argv.every(arg => typeof arg === 'string') ||
        typeof packet.contentBase64 !== 'string' || packet.contentBase64.length > 512 * 1024) return null
    const content = Buffer.from(packet.contentBase64,'base64')
    if (content.toString('base64') !== packet.contentBase64 || hash(content) !== intent.contentSHA256 ||
        hash(JSON.stringify(packet.argv)) !== intent.argumentsSHA256 || hash(canonicalRunV2(packet.target)) !== intent.targetSHA256) return null
  }
  const readSource = input.readSource, runSource = input.runSource
  if (readSource && types.isAsyncFunction(readSource.current) || runSource && types.isAsyncFunction(runSource.current)) return null
  if (method === 'superAgentV2.originalNativeRead'
    ? !key || key.runtimeId !== runtimeId || !readSource
    : !intent || intent.runtimeId !== runtimeId || !runSource) return null
  // Sample before the first authority callback and retain the most conservative
  // observed bound for this original response request. This does not establish a
  // cross-process or pre-admission signed clock, and never changes UTC notAfter.
  const observeClock = () => {
    const mono = process.hrtime.bigint(), wall = Date.now()
    return Number.isSafeInteger(wall) && wall >= 0 ? {mono,wall} : null
  }
  const entryClock = observeClock()
  if (!entryClock) return null
  const enteredAt = entryClock
  let expired = false, monotonicDeadline: bigint | null = null
  function deadlineCurrent(expiresAt: number): boolean {
    const now = observeClock()
    if (expired || !now || !Number.isSafeInteger(expiresAt) || expiresAt <= now.wall || expiresAt <= enteredAt.wall) {
      expired = true
      return false
    }
    const entryBound = enteredAt.mono + BigInt(expiresAt - enteredAt.wall) * 1000000n
    const observedBound = now.mono + BigInt(expiresAt - now.wall) * 1000000n
    const candidate = entryBound < observedBound ? entryBound : observedBound
    if (monotonicDeadline === null || candidate < monotonicDeadline) monotonicDeadline = candidate
    if (now.mono >= monotonicDeadline) { expired = true; return false }
    return true
  }
  let used = false
  function currentGrant(): CurrentGrant | null {
    // Source authorization is mandatory; a row in SQLite alone proves no signer.
    let row: GrantRow | undefined, body: string, expiresAt: number
    if (key && readSource) {
      const candidate = readSource.current(key)
      if (!candidate) return null
      body = canonicalRunV2(candidate)
      const grant = JSON.parse(body) as VerifiedOriginalNativeReadGrant
      if (grant.callerFingerprint !== callerFingerprint || grant.epoch !== grantEpoch ||
          canonicalRunV2(grant.key) !== canonicalRunV2(key) || !hex(grant.ownerProofSHA256)) return null
      expiresAt = grant.expiresAt
      row = db.prepare('SELECT epoch,expires_at,revoked,body FROM super_agent_native_original_read_grants WHERE identity=?')
        .get(canonicalRunV2(key)) as GrantRow | undefined
    } else if (intent && runSource) {
      const candidate = runSource.current(intent)
      if (!candidate) return null
      body = canonicalRunV2(candidate)
      const grant = JSON.parse(body) as VerifiedNativeRunOwnerGrant
      const principal = {receiverId:intent.receiverId,queueScope:intent.queueScope,runtimeId:intent.runtimeId}
      if (grant.callerFingerprint !== callerFingerprint || grant.epoch !== grantEpoch ||
          canonicalRunV2(grant.principal) !== canonicalRunV2(principal) || grant.grantSHA256 !== intent.grantSHA256 ||
          hash(canonicalRunV2(grant.target)) !== intent.targetSHA256 || !hex(grant.ownerProofSHA256)) return null
      expiresAt = grant.expiresAt
      row = db.prepare('SELECT epoch,expires_at,revoked,body FROM super_agent_run_v2_owner_grants WHERE principal=?')
        .get(canonicalRunV2(principal)) as GrantRow | undefined
    } else return null
    if (!Number.isSafeInteger(expiresAt) || !row || row.revoked !== 0 ||
        row.epoch !== grantEpoch || row.expires_at !== expiresAt || row.body !== body) return null
    const caller = db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?')
      .get('local_authenticated_transport') as {caller_fingerprint?:unknown} | undefined
    return caller?.caller_fingerprint === callerFingerprint && deadlineCurrent(expiresAt) ? {body,expiresAt} : null
  }
  // Pin the original canonical grant body, not just caller/epoch. A same-epoch
  // source+row replacement must not authorize this already-accepted request.
  if (activeResponseConnections.has(db)) return null
  activeResponseConnections.add(db)
  let original: CurrentGrant | null
  try {
    if (sink.isChannelCurrent(binding) !== true) return null
    original = currentGrant()
    if (!original || sink.isChannelCurrent(binding) !== true || !deadlineCurrent(original.expiresAt)) return null
  } catch { return null }
  finally { activeResponseConnections.delete(db) }
  const pinned = Object.freeze({ body:original.body, expiresAt:original.expiresAt })
  const matchesOriginal = (grant: CurrentGrant | null): grant is CurrentGrant =>
    !!grant && grant.body === pinned.body && grant.expiresAt === pinned.expiresAt && deadlineCurrent(pinned.expiresAt)
  function isCurrent(): boolean {
    if (used || expired || activeResponseConnections.has(db)) return false
    activeResponseConnections.add(db)
    try { return sink.isChannelCurrent(binding) === true && matchesOriginal(currentGrant()) && sink.isChannelCurrent(binding) === true && deadlineCurrent(pinned.expiresAt) }
    catch { return false }
    finally { activeResponseConnections.delete(db) }
  }
  return Object.freeze({callerFingerprint,grantEpoch,requestSHA256,isCurrent,
    commitIfCurrent(bytes: Uint8Array): boolean {
      if (used) return false
      used = true // Every attempted enqueue consumes this lease, including failures/ambiguity.
      if (activeResponseConnections.has(db)) return false
      activeResponseConnections.add(db)
      let locked = false
      try {
        if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_WIRE_BYTES) return false
        const responseBytes = Buffer.from(bytes), response = new TextDecoder('utf-8', {fatal:true}).decode(responseBytes)
        const parsed: unknown = JSON.parse(response)
        if (!exact(parsed,['id','result']) || parsed.id !== id || canonicalRunV2(parsed) !== response) return false
        db.exec('BEGIN IMMEDIATE')
        locked = true
        if (sink.isChannelCurrent(binding) !== true) return false
        const first = currentGrant()
        if (!matchesOriginal(first) || sink.isChannelCurrent(binding) !== true) return false
        const final = currentGrant()
        if (!matchesOriginal(final)) return false
        // The real sink must itself fence the exact current channel at the enqueue
        // linearization point. The SQLite write lock blocks concurrent native revoke.
        const responseSHA256 = hash(responseBytes)
        if (!deadlineCurrent(final.expiresAt) || monotonicDeadline === null) return false
        const outcome: unknown = sink.enqueueIfChannelCurrent(Object.freeze({...binding,responseSHA256,notAfter:final.expiresAt,monotonicNotAfterNanos:monotonicDeadline}), responseBytes)
        // A non-async function may nevertheless return a Promise. Never await or
        // count it as accepted; handle rejection only to avoid process-level noise.
        if (types.isPromise(outcome)) { void outcome.catch(() => {}); return false }
        const enqueued = outcome === true && deadlineCurrent(final.expiresAt)
        if (!enqueued) return false
        db.exec('COMMIT')
        locked = false
        return deadlineCurrent(final.expiresAt)
      } catch { return false }
      finally {
        if (locked) { try { db.exec('ROLLBACK') } catch { /* Unknown enqueue; never retry. */ } }
        activeResponseConnections.delete(db)
      }
    }
  })
}
