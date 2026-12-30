import { types } from 'node:util'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import {
  createNativeRunGrantWriter,
  type NativeRunGrantWriter,
  type NativeRunGrantWriterAuthority,
  type NativeRunGrantWriteResult
} from '../orchestration/db/runs/super-agent-native-run-grant-writer'
import type { VerifiedOriginalNativeReadSource } from '../orchestration/db/runs/super-agent-original-native-read'
import {
  installNativeTerminalMailHost,
  type NativeTerminalMailHost,
  type OriginalKey,
  type VerifiedNativeTerminalMailSource
} from '../orchestration/db/messages/native-terminal-mail-original'
import type { OwnerRuntime } from '../orchestration/db/runs/super-agent-native-run-owner'
import {
  installNativeModelObservation,
  type NativeModelObservationSource
} from '../orchestration/model-routing/native-model-observation-authority'
import {
  installNativeSingleModelTurn,
  type NativeSingleModelTurnSource
} from '../orchestration/model-routing/native-single-model-turn-admission'
import {
  registerNativeHostRpc,
  type NativeHostResponseLease,
  type PinnedTerminalIdentity
} from './super-agent-native-host-rpc'
import {
  createNativeResponseEnqueueLease,
  type AuthenticatedNativeResponseSink,
  type NativeResponseBinding
} from './super-agent-native-response-enqueue'
import {
  createNativeOwnerMainPrivateResponseChannel,
  type NativeOwnerMainPrivateTransport
} from './super-agent-native-private-response-channel'

/** This capability is supplied only by an independently enrolled product host to
 * the desktop composing process. Parsed RPC, renderer, CLI, plugins, env and
 * profile settings cannot install it. The actual stock distribution supplies none.
 * The transport MUST authenticate each binding, use a connection-specific
 * synchronous enqueue sink, and deliver grant wire only on its qualified private
 * registration route. None of the types below are evidence of enrollment. */
export interface NativeOwnerMainEnrollment {
  readonly callerFingerprint: string
  readonly authority: Omit<
    NativeRunGrantWriterAuthority,
    'currentDb' | 'readPinnedTerminalIdentity'
  >
  readonly readSource: VerifiedOriginalNativeReadSource
  /** Distinct independent mail authority; not inferred from a run grant. */
  readonly mailSource?: VerifiedNativeTerminalMailSource
  /** Independent owner and transport enrollment commits both revocations in the native receiver DB. */
  readonly mailCommonEpoch?: true
  /** Dedicated independently authenticated mail role; never reuse the ordinary/run caller. */
  readonly mailCommonEpochCaller?: string
  /** Independently authenticated original private connection. No stock source
   * supplies it. If present, the receiver owns its bounded response channel;
   * the historical caller-supplied sink path is disabled for this enrollment. */
  readonly privateResponseTransport?: NativeOwnerMainPrivateTransport
  /** Separately signed provider observation only; no default registrar or model invocation. */
  readonly modelObservationSource?: NativeModelObservationSource
  /** Separate approval and provider identity sources, no stock registration or monetary claim. */
  readonly singleModelTurnSource?: NativeSingleModelTurnSource
  attach(ingress: NativeOwnerMainIngress): () => void
}
export interface NativeOwnerMainIngress {
  prepareTerminalMailOriginal(key: OriginalKey): boolean
  prepareTerminalMailCommonEpochOriginal(key: OriginalKey): boolean
  retireTerminalMailCommonEpochOriginal(key: OriginalKey, role: 'owner' | 'transport'): boolean
  observeTerminalMailOriginal(key: OriginalKey): unknown
  registerRunGrant(wire: string): NativeRunGrantWriteResult
  registerModelRoutingEvidence(wire: string): boolean
  registerSingleModelTurnApproval(wire: string): boolean
  /** False or throw is an unknown result, not a negative receipt or retry grant. */
  receive(
    wire: string,
    binding: NativeResponseBinding,
    sink: AuthenticatedNativeResponseSink
  ): boolean
  /** Trusted registrar's private route; binding must be independently authenticated
   * by the original transport. True means local one-time handoff, never delivery. */
  receivePrivate(wire: string, binding: NativeResponseBinding): boolean
}
/** Only the actual runtime supplies these narrow closures. Existing objects
 * only: neither enrollment nor receipt queries open a database, adopt a pane or
 * mint a handle. */
export interface NativeOwnerMainRuntime {
  readonly runtimeId: string
  currentDb(): OrchestrationDb | null
  isCurrent(): boolean
  readPinnedTerminalIdentity(handle: string): PinnedTerminalIdentity | null
  captureMessageWaiterCancellation: OwnerRuntime['captureMessageWaiterCancellation']
}

const claimTable = 'super_agent_native_rpc_request_claims'
const schema = `
CREATE TABLE IF NOT EXISTS ${claimTable} (
  caller TEXT NOT NULL, request_id TEXT NOT NULL, request_sha256 TEXT NOT NULL,
  runtime_id TEXT NOT NULL, method TEXT NOT NULL, epoch INTEGER NOT NULL,
  PRIMARY KEY(caller,request_id), UNIQUE(caller,request_sha256)
);
CREATE TRIGGER IF NOT EXISTS native_rpc_request_no_replace BEFORE INSERT ON ${claimTable}
WHEN EXISTS (SELECT 1 FROM ${claimTable} WHERE caller=NEW.caller AND
  (request_id=NEW.request_id OR request_sha256=NEW.request_sha256))
BEGIN SELECT RAISE(ABORT,'native original request already claimed'); END;
CREATE TRIGGER IF NOT EXISTS native_rpc_request_no_update BEFORE UPDATE ON ${claimTable}
BEGIN SELECT RAISE(ABORT,'native original request is immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_rpc_request_no_delete BEFORE DELETE ON ${claimTable}
BEGIN SELECT RAISE(ABORT,'native original request is immutable'); END;
`
const MAX_REQUESTS = 65536 // fail closed at capacity, no automatic deletion or epoch reset

function durableFile(db: OrchestrationDb): boolean {
  return (
    db.db
      .prepare('PRAGMA database_list')
      .all()
      .some((row) => row.name === 'main' && typeof row.file === 'string' && row.file.length > 0) &&
    ['wal', 'delete', 'persist', 'truncate'].includes(
      String(db.db.prepare('PRAGMA journal_mode').get()?.journal_mode)
    )
  )
}

/** Commit the original authenticated wire ID before any owner invocation or
 * response enqueue. A process exit, lost reply or failed enqueue never releases
 * this slot; a distinct status request may observe the original operation. This
 * is a local SQLite transport tombstone, not a receiver operation proof, delivery
 * proof, power-loss/backup anti-rollback scheme or license to resend. */
function claimRequest(
  db: OrchestrationDb,
  id: string,
  binding: NativeResponseBinding,
  runtimeId: string,
  lease: NativeHostResponseLease
): boolean {
  let locked = false,
    raised = false,
    committed = false
  let syncLevel = 0
  try {
    if (!durableFile(db)) return false
    const original = db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if (typeof original !== 'number' || !Number.isInteger(original) || original < 0 || original > 3)
      return false
    syncLevel = original
    // The ordinary runtime WAL uses NORMAL. Only this original-wire admission
    // needs a FULL commit (no system setting or other connection is changed).
    // The original mode is restored on this same synchronous connection.
    if (syncLevel < 2) {
      db.db.exec('PRAGMA synchronous=FULL')
      raised = true
    }
    const durableLevel = db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if (
      typeof durableLevel !== 'number' ||
      !Number.isInteger(durableLevel) ||
      durableLevel < 2 ||
      durableLevel > 3
    )
      return false
    db.db.exec('BEGIN IMMEDIATE')
    locked = true
    if (!lease.isCurrent()) return false
    db.db.exec(schema)
    const n = db.db.prepare('SELECT COUNT(*) AS n FROM ' + claimTable).get() as
      | { n: number }
      | undefined
    if (!n || n.n >= MAX_REQUESTS) return false
    db.db
      .prepare(
        'INSERT INTO ' +
          claimTable +
          '(caller,request_id,request_sha256,runtime_id,method,epoch) VALUES(?,?,?,?,?,?)'
      )
      .run(
        binding.callerFingerprint,
        id,
        binding.requestSHA256,
        runtimeId,
        binding.method,
        binding.grantEpoch
      )
    if (!lease.isCurrent()) return false
    db.db.exec('COMMIT')
    locked = false
    committed = true
  } catch {
    committed = false
  } finally {
    if (locked) {
      try {
        db.db.exec('ROLLBACK')
      } catch {
        committed = false
      }
    }
    if (raised) {
      try {
        db.db.exec('PRAGMA synchronous=' + syncLevel)
      } catch {
        committed = false
      } // keep original tombstone; never invoke with unresolved connection
    }
  }
  return committed
}

type Active = Readonly<{
  wire: string
  binding: NativeResponseBinding
  suppliedBinding: NativeResponseBinding
  sink: AuthenticatedNativeResponseSink
  isChannelCurrent: AuthenticatedNativeResponseSink['isChannelCurrent']
  enqueueIfChannelCurrent: AuthenticatedNativeResponseSink['enqueueIfChannelCurrent']
}>
type Registered = Readonly<{
  db: OrchestrationDb
  writer: NativeRunGrantWriter
  mail: NativeTerminalMailHost | null
  rpc: NonNullable<ReturnType<typeof registerNativeHostRpc>>
}>

/** Actual private desktop host composition: the existing signed writer, owner
 * dispatcher and native SQLite response fence use ONE already-open DB and ONE
 * current independently enrolled connection. Nothing here supplies a signer,
 * network transport, original-read grant authority or product registration. */
export function installNativeOwnerMain(
  runtime: NativeOwnerMainRuntime,
  suppliedEnrollment?: NativeOwnerMainEnrollment
): (() => void) | null {
  if (
    !suppliedEnrollment ||
    !runtime.runtimeId ||
    !/^[a-f0-9]{64}$/.test(suppliedEnrollment.callerFingerprint)
  )
    return null
  const enrollment = suppliedEnrollment
  const runtimeId = runtime.runtimeId,
    callerFingerprint = enrollment.callerFingerprint
  const authority = enrollment.authority,
    read = enrollment.readSource,
    mail = enrollment.mailSource,
    mailCommon = enrollment.mailCommonEpoch,
    mailCaller = enrollment.mailCommonEpochCaller
  const privateTransport = enrollment.privateResponseTransport
  const modelSource = enrollment.modelObservationSource
  const modelSigner = modelSource?.currentSigner,
    modelWire = modelSource?.currentWire
  let modelHost: ReturnType<typeof installNativeModelObservation> = null
  let modelRetired = false
  const singleSource = enrollment.singleModelTurnSource
  const singleCallbacks = singleSource
    ? [
        singleSource.currentOwnerSigner,
        singleSource.currentProviderSigner,
        singleSource.currentApprovalWire,
        singleSource.currentActualProviderWire
      ]
    : null
  let singleHost: ReturnType<typeof installNativeSingleModelTurn> = null,
    singleRetired = false
  if (
    (mailCommon !== undefined &&
      (mailCommon !== true ||
        !mail ||
        typeof mailCaller !== 'string' ||
        !/^[a-f0-9]{64}$/.test(mailCaller) ||
        mailCaller === callerFingerprint)) ||
    (mailCommon === undefined && mailCaller !== undefined) ||
    !authority ||
    !read ||
    typeof enrollment.attach !== 'function' ||
    types.isAsyncFunction(enrollment.attach) ||
    typeof read.current !== 'function' ||
    types.isAsyncFunction(read.current) ||
    (mail !== undefined &&
      (typeof mail.current !== 'function' ||
        types.isAsyncFunction(mail.current) ||
        typeof mail.currentCaller !== 'function' ||
        types.isAsyncFunction(mail.currentCaller))) ||
    (['isHostCurrent', 'currentSigner', 'isRegistrationCurrent', 'isGrantCurrent'] as const).some(
      (k) => typeof authority[k] !== 'function' || types.isAsyncFunction(authority[k])
    )
  )
    return null
  const privateChannel =
    privateTransport === undefined
      ? null
      : createNativeOwnerMainPrivateResponseChannel(callerFingerprint, privateTransport, current)
  if (privateTransport !== undefined && !privateChannel) return null
  const approved = Object.freeze({
    attach: enrollment.attach,
    readCurrent: read.current,
    mailCurrent: mail?.current,
    mailCaller: mail?.currentCaller,
    hostCurrent: authority.isHostCurrent,
    signer: authority.currentSigner,
    registrationCurrent: authority.isRegistrationCurrent,
    grantCurrent: authority.isGrantCurrent
  })
  const sameEnrollment = () =>
    enrollment.privateResponseTransport === privateTransport &&
    enrollment.authority === authority &&
    enrollment.readSource === read &&
    enrollment.mailSource === mail &&
    enrollment.mailCommonEpoch === mailCommon &&
    enrollment.mailCommonEpochCaller === mailCaller &&
    mail?.current === approved.mailCurrent &&
    mail?.currentCaller === approved.mailCaller &&
    enrollment.attach === approved.attach &&
    read.current === approved.readCurrent &&
    authority.isHostCurrent === approved.hostCurrent &&
    authority.currentSigner === approved.signer &&
    authority.isRegistrationCurrent === approved.registrationCurrent &&
    authority.isGrantCurrent === approved.grantCurrent
  let closed = false,
    retired = false,
    busy = false,
    attaching = true,
    active: Active | null = null,
    bound: Registered | null = null
  let detach: (() => void) | null = null,
    removeClose: (() => void) | null = null
  function current(): boolean {
    try {
      if (closed || retired) return false
      const matched =
        runtime.isCurrent() === true &&
        runtime.runtimeId === runtimeId &&
        enrollment.callerFingerprint === callerFingerprint &&
        sameEnrollment() &&
        approved.hostCurrent.call(authority, runtimeId, callerFingerprint) === true &&
        (!bound || runtime.currentDb() === bound.db) &&
        enrollment.callerFingerprint === callerFingerprint &&
        sameEnrollment() &&
        !closed &&
        !retired
      if (!matched) retired = true // observed retirement/replacement cannot revive this registration
      return matched
    } catch {
      retired = true
      return false
    }
  }
  function close(): void {
    if (closed) return
    closed = true
    privateChannel?.close()
    active = null
    removeClose?.()
    removeClose = null
    singleRetired = true
    singleHost?.close()
    singleHost = null
    modelRetired = true
    modelHost?.close()
    modelHost = null
    bound?.rpc.close()
    bound?.mail?.close()
    bound?.writer.close()
    const release = detach
    detach = null
    try {
      release?.()
    } catch {
      /* local authorization is already irrevocably closed */
    }
  }
  if (!current() || (privateChannel && (!privateChannel.isConnectionCurrent() || !current())))
    return null
  function ensureRegistered(): Registered | null {
    if (!current() || (privateChannel && (!privateChannel.isConnectionCurrent() || !current())))
      return null
    if (bound) return bound
    const db = runtime.currentDb()
    if (!(db instanceof OrchestrationDb) || !durableFile(db)) return null
    const exactCurrent = () => current() && runtime.currentDb() === db
    const writer = createNativeRunGrantWriter({
      db,
      runtimeId,
      callerFingerprint,
      authority: {
        currentDb: () => (exactCurrent() ? db : null),
        isHostCurrent: (r, c) => r === runtimeId && c === callerFingerprint && exactCurrent(),
        currentSigner: () => {
          if (!exactCurrent()) return null
          const signer = approved.signer.call(authority)
          return exactCurrent() ? signer : null
        },
        isRegistrationCurrent: (b) =>
          exactCurrent() &&
          approved.registrationCurrent.call(authority, b) === true &&
          exactCurrent(),
        isGrantCurrent: (b) =>
          exactCurrent() && approved.grantCurrent.call(authority, b) === true && exactCurrent(),
        readPinnedTerminalIdentity: (h) =>
          exactCurrent() ? runtime.readPinnedTerminalIdentity(h) : null
      }
    })
    if (!writer) return null
    const readSource: VerifiedOriginalNativeReadSource = {
      current: (key) => {
        if (!exactCurrent()) return null
        const grant = approved.readCurrent.call(read, key)
        return exactCurrent() ? grant : null
      }
    }
    const rpc = registerNativeHostRpc({
      channel: {
        callerFingerprint,
        withCurrentLease(binding, callback) {
          const request = active
          if (
            !request ||
            !exactCurrent() ||
            binding.method !== request.binding.method ||
            binding.requestSHA256 !== request.binding.requestSHA256
          )
            return
          // Worker preparation has no matching response-grant contract. Only the
          // registered owner/read methods get a private request lease here.
          let lostSink = false
          const sameSink = () => {
            if (lostSink) return false
            if (
              !exactCurrent() ||
              active !== request ||
              request.sink.isChannelCurrent !== request.isChannelCurrent ||
              request.sink.enqueueIfChannelCurrent !== request.enqueueIfChannelCurrent ||
              request.suppliedBinding.callerFingerprint !== request.binding.callerFingerprint ||
              request.suppliedBinding.grantEpoch !== request.binding.grantEpoch ||
              request.suppliedBinding.requestSHA256 !== request.binding.requestSHA256 ||
              request.suppliedBinding.method !== request.binding.method
            ) {
              lostSink = true
              return false
            }
            return true
          }
          const sink: AuthenticatedNativeResponseSink = {
            isChannelCurrent: (b) =>
              sameSink() && request.isChannelCurrent.call(request.sink, b) === true && sameSink(),
            enqueueIfChannelCurrent: (b, bytes) => {
              if (!sameSink()) return false
              const result: unknown = request.enqueueIfChannelCurrent.call(request.sink, b, bytes)
              if (types.isPromise(result)) {
                void result.catch(() => {})
                return false
              }
              return result === true && sameSink()
            }
          }
          const lease = createNativeResponseEnqueueLease({
            db,
            runtimeId,
            requestWire: request.wire,
            authenticatedBinding: request.binding,
            sink,
            runSource: writer.source,
            readSource
          })
          if (!lease || !lease.isCurrent()) return
          // The dispatcher and lease both validated canonical JSON and id shape.
          const id: unknown = JSON.parse(request.wire).id
          if (typeof id !== 'string' || !claimRequest(db, id, request.binding, runtimeId, lease))
            return
          if (exactCurrent() && active === request && lease.isCurrent()) callback(lease)
        }
      },
      readContext: { runtimeId, db: db.db },
      readSource,
      runOwner: {
        callerFingerprint,
        runtimeId,
        db,
        readPinnedTerminalIdentity: (h) =>
          exactCurrent() ? runtime.readPinnedTerminalIdentity(h) : null,
        captureMessageWaiterCancellation: (h) => runtime.captureMessageWaiterCancellation(h),
        source: writer.source
      }
    })
    if (!rpc || !exactCurrent()) {
      rpc?.close()
      writer.close()
      return null
    }
    const mailHost = mail
      ? installNativeTerminalMailHost(db, {
          runtimeId,
          callerFingerprint: mailCommon === true ? mailCaller! : callerFingerprint,
          current: exactCurrent,
          source: mail,
          ...(mailCommon === true ? { commonEpochRequired: true } : {}),
          readPinnedTerminalIdentity: (h) => {
            if (!exactCurrent()) return null
            const identity = runtime.readPinnedTerminalIdentity(h)
            return exactCurrent() ? identity : null
          }
        })
      : null
    if (mail && !mailHost) {
      rpc.close()
      writer.close()
      return null
    }
    if (!exactCurrent()) {
      mailHost?.close()
      rpc.close()
      writer.close()
      return null
    }
    bound = Object.freeze({ db, writer, rpc, mail: mailHost })
    removeClose = db.onClose(close)
    return bound
  }
  function dispatchOriginal(
    wire: string,
    binding: NativeResponseBinding,
    sink: AuthenticatedNativeResponseSink
  ): boolean {
    if (
      closed ||
      attaching ||
      !busy ||
      !binding ||
      binding.callerFingerprint !== callerFingerprint ||
      typeof wire !== 'string' ||
      !sink ||
      typeof sink.isChannelCurrent !== 'function' ||
      typeof sink.enqueueIfChannelCurrent !== 'function' ||
      types.isAsyncFunction(sink.isChannelCurrent) ||
      types.isAsyncFunction(sink.enqueueIfChannelCurrent)
    )
      return false
    try {
      const isChannelCurrent = sink.isChannelCurrent,
        enqueueIfChannelCurrent = sink.enqueueIfChannelCurrent
      if (
        typeof isChannelCurrent !== 'function' ||
        types.isAsyncFunction(isChannelCurrent) ||
        typeof enqueueIfChannelCurrent !== 'function' ||
        types.isAsyncFunction(enqueueIfChannelCurrent)
      )
        return false
      // Snapshot authenticated binding AND the exact sink capabilities before
      // any current-authority callback. No field comes from parsed input.
      const originalBinding = Object.freeze({
        callerFingerprint: binding.callerFingerprint,
        grantEpoch: binding.grantEpoch,
        requestSHA256: binding.requestSHA256,
        method: binding.method
      })
      const registered = ensureRegistered()
      if (!registered) return false
      active = Object.freeze({
        wire,
        binding: originalBinding,
        suppliedBinding: binding,
        sink,
        isChannelCurrent,
        enqueueIfChannelCurrent
      })
      return registered.rpc.dispatch(wire)
    } catch {
      return false
    } finally {
      active = null
    }
  }
  const ingress: NativeOwnerMainIngress = Object.freeze({
    prepareTerminalMailOriginal(key: OriginalKey): boolean {
      if (closed || attaching || busy) return false
      busy = true
      try {
        return ensureRegistered()?.mail?.prepare(key) ?? false
      } catch {
        return false
      } finally {
        busy = false
      }
    },
    prepareTerminalMailCommonEpochOriginal(key: OriginalKey): boolean {
      if (closed || attaching || busy || mailCommon !== true) return false
      busy = true
      try {
        return ensureRegistered()?.mail?.prepareCommonEpoch(key) ?? false
      } catch {
        return false
      } finally {
        busy = false
      }
    },
    retireTerminalMailCommonEpochOriginal(key: OriginalKey, role: 'owner' | 'transport'): boolean {
      // Retirement is a one-way operation, even after the original signer or
      // authority denies current(). Use only the bound original enrollment.
      // Reentrant denial marks the epoch locally pending; commit must then
      // be retried independently as a retirement, never as a mail effect.
      try {
        if (
          closed ||
          attaching ||
          mailCommon !== true ||
          !sameEnrollment() ||
          runtime.currentDb() !== bound?.db
        )
          return false
        return bound?.mail?.retireCommonEpoch(key, role) ?? false
      } catch {
        return false
      }
    },
    observeTerminalMailOriginal(key: OriginalKey): unknown {
      if (closed || attaching || busy) return { state: 'unknown' }
      busy = true
      try {
        return ensureRegistered()?.mail?.observe(key) ?? { state: 'unknown' }
      } catch {
        return { state: 'unknown' }
      } finally {
        busy = false
      }
    },
    registerSingleModelTurnApproval(wire: string): boolean {
      if (closed || attaching || busy || singleRetired || !singleSource || !singleCallbacks)
        return false
      busy = true
      try {
        const sameSingle = () => {
          if (singleRetired) return false
          const matched =
            current() &&
            enrollment.singleModelTurnSource === singleSource &&
            singleSource.currentOwnerSigner === singleCallbacks[0] &&
            singleSource.currentProviderSigner === singleCallbacks[1] &&
            singleSource.currentApprovalWire === singleCallbacks[2] &&
            singleSource.currentActualProviderWire === singleCallbacks[3]
          if (!matched) singleRetired = true
          return matched
        }
        if (!sameSingle()) return false
        const registered = ensureRegistered()
        if (!registered || !sameSingle()) return false
        singleHost ??= installNativeSingleModelTurn({
          db: registered.db,
          runtimeId,
          callerFingerprint,
          source: singleSource,
          current: () => sameSingle() && runtime.currentDb() === registered.db,
          otherPins: () => {
            if (!sameSingle()) throw Error('single-model owner retired')
            const run = approved.signer.call(authority)?.signerPin
            if (typeof run !== 'string' || !/^[0-9a-f]{64}$/.test(run))
              throw Error('run signer unavailable')
            const pins = [run]
            if (modelSource) {
              if (
                enrollment.modelObservationSource !== modelSource ||
                modelSource.currentSigner !== modelSigner ||
                modelSource.currentWire !== modelWire
              )
                throw Error('model observation source changed')
              const model = modelSource.currentSigner()?.signerPin
              if (typeof model !== 'string' || !/^[0-9a-f]{64}$/.test(model))
                throw Error('model observation signer unavailable')
              pins.push(model)
            }
            if (!sameSingle()) throw Error('single-model owner retired')
            return pins
          }
        })
        return singleHost?.register(wire) ?? false
      } catch {
        return false
      } finally {
        busy = false
      }
    },
    registerModelRoutingEvidence(wire: string): boolean {
      if (closed || attaching || busy || modelRetired || !modelSource) return false
      busy = true
      try {
        const sameModel = () => {
          if (modelRetired) return false
          const matched =
            current() &&
            enrollment.modelObservationSource === modelSource &&
            modelSource.currentSigner === modelSigner &&
            modelSource.currentWire === modelWire
          if (!matched) modelRetired = true
          return matched
        }
        if (!sameModel()) return false
        const registered = ensureRegistered()
        if (!registered || !sameModel()) return false
        modelHost ??= installNativeModelObservation({
          db: registered.db,
          runtimeId,
          callerFingerprint,
          source: modelSource,
          current: () => sameModel() && runtime.currentDb() === registered.db,
          currentRunSignerPin: () => {
            if (!sameModel()) return null
            const signer = approved.signer.call(authority)
            return sameModel() ? (signer?.signerPin ?? null) : null
          }
        })
        return modelHost?.register(wire) ?? false
      } catch {
        return false
      } finally {
        busy = false
      }
    },
    registerRunGrant(wire: string): NativeRunGrantWriteResult {
      if (closed || attaching || busy) return 'refused'
      busy = true
      try {
        return ensureRegistered()?.writer.register(wire) ?? 'refused'
      } catch {
        return 'unknown'
      } finally {
        busy = false
      }
    },
    receive(
      wire: string,
      binding: NativeResponseBinding,
      sink: AuthenticatedNativeResponseSink
    ): boolean {
      if (
        privateTransport !== undefined ||
        closed ||
        attaching ||
        busy ||
        !binding ||
        binding.callerFingerprint !== callerFingerprint ||
        typeof wire !== 'string' ||
        !sink ||
        typeof sink.isChannelCurrent !== 'function' ||
        typeof sink.enqueueIfChannelCurrent !== 'function' ||
        types.isAsyncFunction(sink.isChannelCurrent) ||
        types.isAsyncFunction(sink.enqueueIfChannelCurrent)
      )
        return false
      busy = true
      try {
        return dispatchOriginal(wire, binding, sink)
      } finally {
        busy = false
      }
    },
    receivePrivate(wire: string, binding: NativeResponseBinding): boolean {
      if (!privateChannel || closed || attaching || busy) return false
      // Reserve the entire original ingress before any external transport
      // observation and keep it through the post-commit one-shot handoff.
      busy = true
      try {
        if (!current()) return false
        return privateChannel.receive(wire, binding, dispatchOriginal)
      } catch {
        return false
      } finally {
        busy = false
      }
    }
  })
  try {
    const release = approved.attach.call(enrollment, ingress)
    if (typeof release !== 'function' || types.isAsyncFunction(release)) {
      close()
      return null
    }
    detach = release
    attaching = false
    if (!current() || (privateChannel && (!privateChannel.isConnectionCurrent() || !current()))) {
      close()
      return null
    }
    return close
  } catch {
    close()
    return null
  }
}
