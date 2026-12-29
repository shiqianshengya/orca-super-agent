import type * as pty from 'node-pty'
import {verifySignedOwnedJobObservation,signedHistoricalReadStillCurrent,type NativeOwnedJobObservationTrust,type SignedOwnedJobObservation} from './rust-original-stop-signed-observation'
import { basename } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { JobTerminationOutcome } from '../../windows/windows-pty-job'
import {
  isRecord,
  parseInspectResult,
  parsePositiveIntArray,
  parseRootCreationTimeTicks,
  originalStopWireSnapshot,
  parseOriginalStopReadFact,
  RUST_ORIGINAL_STOP_UNKNOWN,
  type RustOriginalStopIdentity,
  type RustOriginalStopAuthorization,
  type RustOriginalStopReadFact,
  type RustPtyInspectResult
} from './rust-pty-wire'

export type { RustPtyInspectResult, RustOriginalStopIdentity, RustOriginalStopAuthorization, RustOriginalStopReadFact }

export type RustPtyBridgeTransport = {
  isClosed: () => boolean
  writePty: (ptyId: number, data: string) => void
  fencedWritePty: (ptyId: number, expectedFgPgid: number, data: string) => void
  sendControl: (command: Record<string, unknown>) => void
  callControl: (command: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>
  unregisterHandle: (ptyId: number) => void
  // Only the real host owning this exact handle instance may authorize original stop transport.
  isCurrentOriginalHandle?: (handle: RustPtyHandle) => boolean
  ownsHistoricalOriginalHandle?: (handle: RustPtyHandle) => boolean
}

function invokeSafely<T>(listeners: Iterable<(arg: T) => void>, arg: T): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(arg)
    } catch (error) {
      console.error('[rust-pty-host] PTY listener threw:', error)
    }
  }
}

export class RustPtyHandle implements pty.IPty {
  readonly isRustPtyHost = true
  readonly processNameIsSpawnFile = true
  readonly usesSystemConpty = process.platform === 'win32'
  readonly handleId: number
  readonly pid: number
  readonly ptsName: string | undefined
  readonly handleFlowControl = false
  cols: number
  rows: number
  _writable = true

  private processName: string
  private readonly hasJob: boolean
  private readonly transport: RustPtyBridgeTransport
  private readonly decoder = new StringDecoder('utf8')
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
  private readonly closeListeners = new Set<() => void>()
  private readonly errorListeners = new Set<(error?: unknown) => void>()
  private exited = false
  private disposed = false
  private hostLost = false
  private readonly originalStopIdentity: RustOriginalStopIdentity | null
  private originalStopSent = false

  constructor(params: {
    handleId: number
    pid: number
    cols: number
    rows: number
    shellPath: string
    ptsName?: string
    hasJob?: boolean
    rootCreationTimeTicks?: string
    transport: RustPtyBridgeTransport
  }) {
    this.handleId = params.handleId
    this.pid = params.pid
    this.cols = params.cols
    this.rows = params.rows
    this.processName = basename(params.shellPath) || params.shellPath
    this.ptsName = params.ptsName
    this.hasJob = params.hasJob === true
    this.transport = params.transport
    const ticks = parseRootCreationTimeTicks(params.rootCreationTimeTicks)
    this.originalStopIdentity = this.hasJob && ticks !== null &&
      Number.isSafeInteger(this.handleId) && this.handleId > 0 && this.handleId <= 0xffffffff &&
      Number.isSafeInteger(this.pid) && this.pid > 0 && this.pid <= 0xffffffff
      ? Object.freeze({ ptyId: this.handleId, rootPid: this.pid, rootCreationTimeTicks: ticks })
      : null
  }

  get process(): string {
    return this.processName
  }

  get wasHostLost(): boolean {
    return this.hostLost
  }

  readonly onData: pty.IEvent<string> = (listener) => {
    this.dataListeners.add(listener)
    return { dispose: () => this.dataListeners.delete(listener) }
  }

  readonly onExit: pty.IEvent<{ exitCode: number; signal?: number }> = (listener) => {
    this.exitListeners.add(listener)
    return { dispose: () => this.exitListeners.delete(listener) }
  }

  on(event: 'close' | 'error', listener: (error?: unknown) => void): void {
    if (event === 'close') {
      this.closeListeners.add(() => listener())
    } else {
      this.errorListeners.add(listener)
    }
  }

  write(data: string): void {
    if (this._writable && !this.exited && !this.disposed && data.length > 0) {
      this.transport.writePty(this.handleId, data)
    }
  }

  fencedWrite(expectedFgPgid: number, data: string): void {
    if (this._writable && !this.exited && !this.disposed && data.length > 0) {
      this.transport.fencedWritePty(this.handleId, expectedFgPgid, data)
    }
  }

  resize(cols: number, rows: number): void {
    if (this.exited || this.disposed) {
      return
    }
    this.cols = Math.max(1, Math.trunc(cols))
    this.rows = Math.max(1, Math.trunc(rows))
    this.transport.sendControl({
      op: 'resize',
      ptyId: this.handleId,
      cols: this.cols,
      rows: this.rows
    })
  }

  pause(): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'pause', ptyId: this.handleId })
    }
  }

  resume(): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'resume', ptyId: this.handleId })
    }
  }

  clear(): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'clear', ptyId: this.handleId })
    }
  }

  kill(signal?: string): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({
        op: 'kill',
        ptyId: this.handleId,
        ...(signal ? { signal } : {})
      })
    }
  }

  signalProcess(signal: string): void {
    if (!this.exited && !this.disposed) {
      this.transport.sendControl({ op: 'signal', ptyId: this.handleId, signal })
    }
  }

  destroy(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this._writable = false
    this.transport.sendControl({ op: 'dispose', ptyId: this.handleId })
    this.transport.unregisterHandle(this.handleId)
    this.clearListeners()
  }

  /**
   * Synchronous foreground-group reads stay undefined so sync callers never act on a stale
   * cached PGID; async callers use `getForegroundProcessGroupAsync()` for live kernel `tcgetpgrp`.
   */
  getForegroundProcessGroup(): number | null | undefined {
    return undefined
  }

  /** Live kernel `tcgetpgrp(master_fd)` query over the stdio bridge for coherent idle checks. */
  async getForegroundProcessGroupAsync(): Promise<number | null> {
    if (process.platform === 'win32' || this.exited || this.disposed) {
      return null
    }
    const info = await this.inspectProcess()
    if (!info || !info.alive) {
      return null
    }
    return typeof info.fgPgid === 'number' && info.fgPgid > 0 ? info.fgPgid : null
  }

  /** A live owned native Windows Job root on this exact Rust host/handle instance. */
  getOriginalStopIdentity(): RustOriginalStopIdentity | null {
    if (process.platform !== 'win32' || this.exited || this.disposed || this.hostLost ||
        !this._writable || this.transport.isClosed() ||
        this.transport.isCurrentOriginalHandle?.(this) !== true) return null
    return this.originalStopIdentity
  }

  /**
   * At most one attempted original physical request per retained handle. The independent
   * upstream owner must already hold the original durable send entitlement; this local latch
   * is additional defense and never substitutes for the Rust durable original ledger.
   * An ordinary ACK, timeout, loss, refusal or provider observation cannot lift it.
   */
  async issueOriginalWorkerStop(auth: RustOriginalStopAuthorization): Promise<typeof RUST_ORIGINAL_STOP_UNKNOWN> {
    try {
      const identity = this.getOriginalStopIdentity()
      if (!identity || this.originalStopSent || !auth.current()) return RUST_ORIGINAL_STOP_UNKNOWN
      const snapshot = originalStopWireSnapshot(auth, identity, 'send')
      if (!snapshot || !auth.current() || this.getOriginalStopIdentity() !== identity ||
          this.originalStopSent) return RUST_ORIGINAL_STOP_UNKNOWN
      const latest = originalStopWireSnapshot(auth, identity, 'send')
      if (!latest || latest.grant.signedHex !== snapshot.grant.signedHex ||
          latest.grant.signatureHex !== snapshot.grant.signatureHex ||
          latest.requestSHA256 !== snapshot.requestSHA256 ||
          !auth.current() || this.getOriginalStopIdentity() !== identity ||
          this.originalStopSent) return RUST_ORIGINAL_STOP_UNKNOWN
      // Set first, before the one transport call. No await before sending, no clear even on throw.
      this.originalStopSent = true
      await this.transport.callControl({
        op: 'originalWorkerStopEffectV1',
        grant: snapshot.grant
      })
      // No effect outcome is consumed here, including a native successful RPC envelope.
    } catch {
      // A lost or revoked grant/connection might already have produced an effect.
    }
    return RUST_ORIGINAL_STOP_UNKNOWN
  }

  /** An independently authorized historical read of the exact originally registered handle.
   * The normal process exit doesn't remove its past identity; disposal, lost/replaced host,
   * or another live handle instance do. This is never a way to re-enter the physical action. */
  async readOriginalWorkerStop(auth: RustOriginalStopAuthorization): Promise<RustOriginalStopReadFact | null> {
    const current = (): boolean => process.platform === 'win32' &&
      !this.hostLost && !this.disposed && !this.transport.isClosed() &&
      this.transport.ownsHistoricalOriginalHandle?.(this) === true
    try {
      const identity = this.originalStopIdentity
      if (!identity || !current() || !auth.current()) return null
      const snapshot = originalStopWireSnapshot(auth, identity, 'read')
      if (!snapshot || !auth.current() || !current()) return null
      const before = originalStopWireSnapshot(auth, identity, 'read')
      if (!before || before.grant.signedHex !== snapshot.grant.signedHex ||
          before.grant.signatureHex !== snapshot.grant.signatureHex || before.requestSHA256 !== snapshot.requestSHA256) return null
      const raw = await this.transport.callControl({
        op: 'originalWorkerStopReadV1',
        grant: snapshot.grant
      })
      if (!auth.current() || !current()) return null
      const after = originalStopWireSnapshot(auth, identity, 'read')
      if (!after || after.grant.signedHex !== snapshot.grant.signedHex ||
          after.grant.signatureHex !== snapshot.grant.signatureHex || after.requestSHA256 !== snapshot.requestSHA256) return null
      return parseOriginalStopReadFact(raw, snapshot, identity)
    } catch {
      return null
    }
  }

  /** Independent historical observation, never an effect. A signed fact remains state unknown. */
  async readSignedOriginalWorkerStop(auth:RustOriginalStopAuthorization,trust:NativeOwnedJobObservationTrust):Promise<SignedOwnedJobObservation|null>{
    const current=()=>process.platform==='win32'&&!this.hostLost&&!this.disposed&&!this.transport.isClosed()&&
      this.transport.ownsHistoricalOriginalHandle?.(this)===true&&auth.current()&&trust.current()
    try{
      const identity=this.originalStopIdentity
      if(!identity||!current())return null
      const first=originalStopWireSnapshot(auth,identity,'read')
      if(!first||!current())return null
      const same=()=>{
        const next=originalStopWireSnapshot(auth,identity,'read')
        return !!next&&next.grant.signedHex===first.grant.signedHex&&next.grant.signatureHex===first.grant.signatureHex&&
          next.requestSHA256===first.requestSHA256
      }
      if(!same()||!current()||!signedHistoricalReadStillCurrent(first))return null
      const raw=await this.transport.callControl({op:'originalWorkerStopSignedObservationReadV1',grant:first.grant})
      if(!same()||!current())return null
      const result=verifySignedOwnedJobObservation(raw,first,identity,trust)
      return result&&same()&&current()&&signedHistoricalReadStillCurrent(first)?result:null
    }catch{return null}
  }

  /** Windows per-PTY Job Object termination hook (`SelfOwnedPty`). */
  terminateOwnedTree(): JobTerminationOutcome {
    if (
      process.platform !== 'win32' ||
      !this.hasJob ||
      this.exited ||
      this.disposed ||
      this.transport.isClosed()
    ) {
      return 'unavailable'
    }
    this.transport.sendControl({ op: 'terminateJob', ptyId: this.handleId })
    return 'terminated'
  }

  /** Never fabricate sync Windows job membership; async callers use `listOwnedProcessIdsAsync()`. */
  listOwnedProcessIds(): readonly number[] | null {
    return null
  }

  /** Live Windows per-PTY Job Object membership query for idle/teardown checks. */
  async listOwnedProcessIdsAsync(): Promise<readonly number[] | null> {
    if (process.platform !== 'win32' || !this.hasJob || this.exited || this.disposed) {
      return null
    }
    try {
      const raw = await this.transport.callControl(
        { op: 'listJobPids', ptyId: this.handleId },
        1_500
      )
      return isRecord(raw) ? parsePositiveIntArray(raw.pids) : null
    } catch {
      return null
    }
  }

  async inspectProcess(): Promise<RustPtyInspectResult | null> {
    if (this.exited || this.disposed) {
      return null
    }
    try {
      const result = parseInspectResult(
        this.handleId,
        await this.transport.callControl({ op: 'inspect', ptyId: this.handleId }, 2_000)
      )
      if (!result) {
        return null
      }
      if (result.foregroundProcess) {
        this.processName = result.foregroundProcess
      }
      return result
    } catch {
      return null
    }
  }

  /** @internal */
  handleData(_fgPgid: number, bytes: Buffer): void {
    if (this.disposed) {
      return
    }
    const text = this.decoder.write(bytes)
    if (text.length > 0) {
      invokeSafely(this.dataListeners, text)
    }
  }

  /** @internal */
  handleInputClosed(reason: string): void {
    if (this.disposed || this.exited) {
      return
    }
    this._writable = false
    invokeSafely(this.errorListeners, new Error(reason))
    invokeSafely(this.closeListeners, undefined)
  }

  /** @internal */
  handleHostLost(): void {
    if (this.exited) {
      return
    }
    this.hostLost = true
    this.handleExit(-1)
  }

  /** @internal */
  handleExit(exitCode: number, signal?: number): void {
    if (this.exited) {
      return
    }
    this.exited = true
    this._writable = false
    const tail = this.decoder.end()
    if (tail.length > 0 && !this.disposed) {
      invokeSafely(this.dataListeners, tail)
    }
    this.transport.unregisterHandle(this.handleId)
    if (!this.disposed) {
      const event = signal !== undefined ? { exitCode, signal } : { exitCode }
      invokeSafely(this.exitListeners, event)
      this.clearListeners()
    }
  }

  private clearListeners(): void {
    this.dataListeners.clear()
    this.exitListeners.clear()
    this.closeListeners.clear()
    this.errorListeners.clear()
  }
}
