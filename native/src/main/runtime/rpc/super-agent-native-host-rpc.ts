import { createHash } from 'node:crypto'
import {hasWorkerPreparationSigner,nativeWorkerPreparation,type BoundNativeWorkerPreparation} from '../orchestration/db/worker-dispatch/native-worker-preparation'
import { canonicalRunV2 } from '../orchestration/db/runs/super-agent-native-run-create'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import {
  nativeRuntimeRunCreateV2,
  type OwnerRuntime,
  type VerifiedNativeRunOwnerGrantSource
} from '../orchestration/db/runs/super-agent-native-run-owner'
import {
  readOriginalNativeMutation,
  type NativeOriginalReadContext,
  type VerifiedOriginalNativeReadSource
} from '../orchestration/db/runs/super-agent-original-native-read'
import { isSuperAgentHostOnlyMethod, type SuperAgentHostMethod } from './super-agent-host-only-methods'

/** This registration is internal code, never a CLI/config/plugin or network registry.
 * A verified product host must supply an authenticated channel and current signed grant
 * sources. The public RpcDispatcher permanently rejects these names because its
 * reply path has no matching revocation/response fence. No production channel exists yet.
 */
type RequestBinding = Readonly<{ method: SuperAgentHostMethod; requestSHA256: string }>
export interface NativeHostResponseLease {
  /** Transport-verified binding; never derived from request params. */
  readonly callerFingerprint: string
  readonly grantEpoch: number
  readonly requestSHA256: string
  /** Same verified caller, channel, request, source epoch and lifetime are still current. */
  isCurrent(): boolean
  /** Atomically revalidate and commit these exact bytes to the authenticated response
   * channel while revocation is serialized. This is NOT an ordinary WebSocket send.
   * False/exception means unknown delivery, never authorize retry. */
  commitIfCurrent(bytes: Uint8Array): boolean
}
export interface AuthenticatedNativeHostChannel {
  /** Fingerprint from authenticated transport, never request data. */
  readonly callerFingerprint: string
  /** Synchronize with the host's authoritative channel registration and response gate.
   * Invoke callback synchronously at most once and only while authorized for binding. */
  withCurrentLease(binding: RequestBinding, callback: (lease: NativeHostResponseLease) => void): void
}
export interface NativeHostRpcComposition {
  readonly channel: AuthenticatedNativeHostChannel
  readonly readContext: NativeOriginalReadContext
  readonly readSource: VerifiedOriginalNativeReadSource
  /** Must originate in the verified product host's trusted composition code.
   * A generic runtime object is not accepted. No stock runtime supplies this today. */
  readonly runOwner?: BoundNativeRunOwner
  readonly workerPreparation?: BoundNativeWorkerPreparation
}
/** This is an identity binding, not a physical liveness/death verdict. The provider
 * must read only an existing exact native handle/pane/incarnation/worktree mapping;
 * no fallback, mint, adoption, wake, mail delivery, DB initialization or mutation. */
export type PinnedTerminalIdentity = Readonly<{
  runtimeId: string; handle: string; paneKey: string; processIncarnation: string; workspaceId: string
}>
export interface BoundNativeRunOwner {
  readonly callerFingerprint: string
  readonly runtimeId: string
  readonly db: OrchestrationDb
  readonly readPinnedTerminalIdentity: (handle: string) => PinnedTerminalIdentity | null
  readonly captureMessageWaiterCancellation: OwnerRuntime['captureMessageWaiterCancellation']
  readonly source: VerifiedNativeRunOwnerGrantSource
}
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
function exact(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Reflect.ownKeys(value).length === names.length && names.every(name => {
    const d = Object.getOwnPropertyDescriptor(value, name)
    return !!d?.enumerable && 'value' in d
  })
}
const denied = Object.freeze({ state: 'unknown', reason: 'denied-or-unavailable' })
const boundFields = ['callerFingerprint','runtimeId','db','readPinnedTerminalIdentity','captureMessageWaiterCancellation','source'] as const
function ownValue(object: object, key: PropertyKey): unknown {
  const d = Object.getOwnPropertyDescriptor(object, key)
  return d && 'value' in d ? d.value as unknown : undefined
}
function bindRunOwner(composition: NativeHostRpcComposition, readContext: NativeOriginalReadContext, callerFingerprint: string): BoundNativeRunOwner | undefined {
  // Never invoke a getter on a candidate; the registered owner is a concrete
  // host-provided binding. Lazy runtime/API-shaped objects cannot register.
  const candidate = ownValue(composition, 'runOwner')
  if (!exact(candidate, boundFields)) return undefined
  const { db, runtimeId, readPinnedTerminalIdentity, captureMessageWaiterCancellation, source } = candidate
  if (candidate.callerFingerprint !== callerFingerprint || typeof runtimeId !== 'string' || !runtimeId ||
      !(db instanceof OrchestrationDb) || typeof readPinnedTerminalIdentity !== 'function' ||
      typeof captureMessageWaiterCancellation !== 'function' || !source || typeof source !== 'object' ||
      readContext.runtimeId !== runtimeId || readContext.db !== db.db) return undefined
  // Only this compile-time trusted registration API supplies those function capabilities.
  // Wire requests cannot select/install them. Check the current source's exact grant
  // inside the native owner transaction; this shape check alone proves no signature.
  const current = ownValue(source, 'current')
  if (typeof current !== 'function') return undefined
  const owner = composition.runOwner
  if (!owner || !Object.is(owner, candidate)) return undefined
  return Object.freeze({ callerFingerprint, runtimeId, db,
    readPinnedTerminalIdentity: owner.readPinnedTerminalIdentity,
    captureMessageWaiterCancellation: owner.captureMessageWaiterCancellation,
    source: Object.freeze({current: owner.source.current.bind(owner.source)}) })
}
function pinnedIdentity(value: unknown, runtimeId: string, handle: string): PinnedTerminalIdentity | null {
  if (!exact(value, ['runtimeId','handle','paneKey','processIncarnation','workspaceId']) ||
      value.runtimeId !== runtimeId || value.handle !== handle ||
      typeof value.paneKey !== 'string' || !value.paneKey ||
      typeof value.processIncarnation !== 'string' || !value.processIncarnation ||
      typeof value.workspaceId !== 'string' || !value.workspaceId) return null
  return Object.freeze({runtimeId,handle,paneKey:value.paneKey,processIncarnation:value.processIncarnation,workspaceId:value.workspaceId})
}

/** Register actual native owner/read handlers onto an independently authenticated private
 * host channel. Return no diagnostic or receipt directly to the dispatcher/transport.
 * Missing composition means no registration. A failed/ambiguous response is not a
 * negative receipt, including when a real owner committed before response revocation.
 */
export function registerNativeHostRpc(composition?: NativeHostRpcComposition) {
  if (!composition || !hex(composition.channel.callerFingerprint)) return null
  const { channel, readSource } = composition
  const callerFingerprint = channel.callerFingerprint
  // Snapshot an explicit already-open connection; never evaluate a lazy DB getter.
  const context = ownValue(composition, 'readContext')
  if (!context || typeof context !== 'object') return null
  const readRuntimeId = ownValue(context, 'runtimeId'), rawDb = ownValue(context, 'db')
  if (typeof readRuntimeId !== 'string' || !readRuntimeId || !rawDb || typeof rawDb !== 'object') return null
  const suppliedContext = composition.readContext
  const readContext: NativeOriginalReadContext = Object.freeze({runtimeId:readRuntimeId,db:suppliedContext.db})
  if (rawDb !== readContext.db) return null
  // If an actual owner DB is supplied, its connection must be this exact object.
  // Equal runtimeIds/paths or two separately-opened connections do not prove origin.
  const ownerCandidate = ownValue(composition, 'runOwner')
  if (ownerCandidate && typeof ownerCandidate === 'object') {
    const ownerDb = ownValue(ownerCandidate, 'db')
    if (ownerDb instanceof OrchestrationDb && ownerDb.db !== readContext.db) return null
  }
  const runOwner = bindRunOwner(composition, readContext, callerFingerprint)
  let worker: BoundNativeWorkerPreparation | null = null
  const candidate = ownValue(composition,'workerPreparation')
  if (exact(candidate,['callerFingerprint','runtimeId','db','authority']) &&
      candidate.callerFingerprint===callerFingerprint && candidate.runtimeId===readRuntimeId &&
      candidate.db instanceof OrchestrationDb && candidate.db.db===rawDb &&
      exact(candidate.authority,['currentSigner','currentGrantWire']) &&
      typeof candidate.authority.currentSigner==='function' && typeof candidate.authority.currentGrantWire==='function') {
    const source=composition.workerPreparation
    if(source && (source as unknown)===candidate){
      const binding=Object.freeze({callerFingerprint,runtimeId:readRuntimeId,db:source.db,authority:Object.freeze({
        currentSigner:source.authority.currentSigner.bind(source.authority),
        currentGrantWire:source.authority.currentGrantWire.bind(source.authority)})})
      if(hasWorkerPreparationSigner(binding))worker=binding
    }
  }
  let closed = false, dispatching = false
  const registered: SuperAgentHostMethod[] = runOwner
    ? ['superAgentV2.runCreateCapability', 'superAgentV2.runCreateAdmit', 'superAgentV2.runCreateStatus', 'superAgentV2.originalNativeRead']
    : ['superAgentV2.originalNativeRead']
  if(worker)registered.push('superAgentV2.workerIntentPrepare','superAgentV2.workerIntentStatus')
  const methods: readonly SuperAgentHostMethod[] = Object.freeze(registered)
  // The original native caller must be the exact authenticated host caller.
  // The underlying reader repeats durable grant checks in two read snapshots.
  const callerBoundRead = (epoch: number): VerifiedOriginalNativeReadSource => ({ current(key) {
    const g = readSource.current(key)
    return g?.callerFingerprint === callerFingerprint && g.epoch === epoch ? g : null
  } })
  function underLease<T>(lease: NativeHostResponseLease, read: () => T | null): T | null {
    if (closed || channel.callerFingerprint !== callerFingerprint || !lease.isCurrent()) return null
    const result = read()
    return !closed && channel.callerFingerprint === callerFingerprint && lease.isCurrent() ? result : null
  }
  function invoke(method: SuperAgentHostMethod, params: unknown, lease: NativeHostResponseLease, epoch: number): unknown {
    if (method === 'superAgentV2.originalNativeRead') {
      return readOriginalNativeMutation(readContext, params, {current: key => underLease(lease, () => callerBoundRead(epoch).current(key))})
    }
    if(method==='superAgentV2.workerIntentPrepare'||method==='superAgentV2.workerIntentStatus'){
      return worker?nativeWorkerPreparation(worker,params,epoch,method==='superAgentV2.workerIntentPrepare',
        ()=>!closed && channel.callerFingerprint===callerFingerprint && lease.isCurrent()):denied
    }
    if (!runOwner) return denied
    // Construct the owner only under the request-specific authenticated lease, never as a
    // consequence of method discovery, a rejected connection or a read diagnostic.
    const identity = (handle: string) => underLease(lease, () => pinnedIdentity(
      runOwner.readPinnedTerminalIdentity(handle), runOwner.runtimeId, handle))
    // Adapter exposes only the captured database and the explicit no-mint binding.
    // The existing native owner cannot invoke OrcaRuntimeService lazy/PTY getters.
    let observed: PinnedTerminalIdentity | null = null
    const currentIdentity = (handle: string) => underLease(lease, () => observed?.handle === handle ? observed : null)
    const runtime: OwnerRuntime = {
      getOrchestrationDb: () => runOwner.db,
      getRuntimeId: () => runOwner.runtimeId,
      // The existing owner checks pane -> process -> workspace synchronously.
      // Use a single exact tuple, not three potentially torn observations.
      // Dispatch assignee checks pane -> process and begin with a new snapshot.
      getLiveTerminalPaneKey: handle => { observed = identity(handle); return observed?.paneKey ?? null },
      getTerminalProcessIncarnation: handle => currentIdentity(handle)?.processIncarnation ?? null,
      getTerminalWorktreeIdForHandle: handle => {
        const workspace = currentIdentity(handle)?.workspaceId ?? null
        observed = null
        return workspace
      },
      captureMessageWaiterCancellation: handle => {
        if (closed || channel.callerFingerprint !== callerFingerprint || !lease.isCurrent()) throw Error('native host lease lost before waiter capture')
        const cancel = runOwner.captureMessageWaiterCancellation(handle)
        return () => {
          if (closed || channel.callerFingerprint !== callerFingerprint || !lease.isCurrent()) throw Error('native host lease lost before waiter cancellation')
          return cancel()
        }
      }
    }
    const createOwner = () => nativeRuntimeRunCreateV2(runtime, {current: intent => underLease(lease, () => runOwner.source.current(intent))}, {callerFingerprint,epoch})
    if (method === 'superAgentV2.runCreateAdmit') {
      if (!exact(params, ['intent', 'argv', 'contentBase64', 'target']) ||
          typeof params.contentBase64 !== 'string' || params.contentBase64.length > 512 * 1024) return denied
      const content = Buffer.from(params.contentBase64, 'base64')
      if (content.toString('base64') !== params.contentBase64) return denied
      const owner = createOwner()
      return owner.admit(params.intent, undefined, {argv: params.argv, content, target: params.target})
    }
    const owner = createOwner()
    return method === 'superAgentV2.runCreateCapability' ? owner.capability(params) : owner.status(params)
  }
  return Object.freeze({ registeredMethods: methods, close() { closed = true },
    /** Host transport may submit the exact wire bytes only after its own identity handshake.
     * No caller identity, credential, grants or callback may come from parsed input. */
    dispatch(wire: string): boolean {
      if (closed || dispatching || typeof wire !== 'string' || Buffer.byteLength(wire) > 1024 * 1024) return false
      let raw: unknown
      try { raw = JSON.parse(wire) } catch { return false }
      if (!exact(raw, ['id', 'method', 'params']) || typeof raw.id !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(raw.id) || typeof raw.method !== 'string' ||
          !isSuperAgentHostOnlyMethod(raw.method) || !methods.includes(raw.method)) return false
      const id = raw.id, method = raw.method, params = raw.params
      // Reject noncanonical/duplicate-field JSON prior to accessing the authority.
      try { if (wire !== canonicalRunV2(raw)) return false } catch { return false }
      let entered = false, inCall = true, committed = false
      const binding = Object.freeze({method, requestSHA256:sha(wire)})
      dispatching = true
      try {
        channel.withCurrentLease(binding, lease => {
          if (!inCall || entered || closed || channel.callerFingerprint !== callerFingerprint) return
          entered = true
          const epoch = lease.grantEpoch
          if (lease.callerFingerprint !== callerFingerprint || lease.requestSHA256 !== binding.requestSHA256 ||
              !Number.isSafeInteger(epoch) || epoch <= 0 || !lease.isCurrent()) return
          // Capture the verified request identity/epoch once, and require the lease
          // to remain that exact authority at every owner/source/response boundary.
          const scoped: NativeHostResponseLease = Object.freeze({callerFingerprint,grantEpoch:epoch,requestSHA256:binding.requestSHA256,
            isCurrent: () => lease.callerFingerprint === callerFingerprint && lease.grantEpoch === epoch &&
              lease.requestSHA256 === binding.requestSHA256 && lease.isCurrent(),
            commitIfCurrent: (bytes: Uint8Array) => lease.callerFingerprint === callerFingerprint &&
              lease.grantEpoch === epoch && lease.requestSHA256 === binding.requestSHA256 && lease.commitIfCurrent(bytes)})
          let result: unknown
          try { result = invoke(method, params, scoped, epoch) } catch { result = denied }
          if (closed || channel.callerFingerprint !== callerFingerprint || !scoped.isCurrent()) return
          // Do not return proof on native pending/absence or invent delivery receipts.
          const response = canonicalRunV2({id, result: result ?? denied})
          committed = scoped.commitIfCurrent(Buffer.from(response)) === true
        })
      } catch { committed = false }
      finally { inCall = false; dispatching = false }
      return committed
    }
  })
}
