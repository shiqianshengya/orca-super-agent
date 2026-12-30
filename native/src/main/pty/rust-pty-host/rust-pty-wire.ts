export const MAX_FRAME_PAYLOAD_BYTES = 16 * 1024 * 1024
export const MAX_WRITE_CHUNK_BYTES = 64 * 1024

export const KIND_CMD_JSON = 0x01
export const KIND_CMD_WRITE = 0x02
export const KIND_CMD_FENCED_WRITE = 0x03

export const KIND_EVT_JSON = 0x81
export const KIND_EVT_DATA = 0x82

export type RustPtyInspectResult = {
  ptyId: number
  pid?: number
  alive: boolean
  fgPgid?: number | null
  foregroundProcess?: string | null
  hasChildren?: boolean | null
  tty?: string | null
  jobPids?: number[] | null
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function parsePositiveIntArray(value: unknown): number[] | null {
  return Array.isArray(value)
    ? value.filter(
        (item): item is number => typeof item === 'number' && Number.isInteger(item) && item > 0
      )
    : null
}

export function parseInspectResult(ptyId: number, raw: unknown): RustPtyInspectResult | null {
  if (!isRecord(raw)) {
    return null
  }
  return {
    ptyId,
    alive: raw.alive === true,
    ...(typeof raw.pid === 'number' ? { pid: raw.pid } : {}),
    fgPgid: typeof raw.fgPgid === 'number' ? raw.fgPgid : null,
    foregroundProcess: typeof raw.foregroundProcess === 'string' ? raw.foregroundProcess : null,
    hasChildren: typeof raw.hasChildren === 'boolean' ? raw.hasChildren : null,
    tty: typeof raw.tty === 'string' ? raw.tty : null,
    jobPids: parsePositiveIntArray(raw.jobPids)
  }
}

export type DecodedHostFrame =
  | { kind: 'json'; value: unknown }
  | { kind: 'data'; ptyId: number; fgPgid: number; data: Buffer }

function encodeFrame(kind: number, payload: Buffer): Buffer {
  if (payload.length > MAX_FRAME_PAYLOAD_BYTES) {
    throw new RangeError(
      `Rust PTY host command payload ${payload.length} exceeds maximum ${MAX_FRAME_PAYLOAD_BYTES}`
    )
  }
  const header = Buffer.allocUnsafe(5)
  header.writeUInt32BE(payload.length, 0)
  header.writeUInt8(kind, 4)
  return Buffer.concat([header, payload])
}

export function encodeJsonCommandFrame(command: Record<string, unknown>): Buffer {
  const payload = Buffer.from(JSON.stringify(command), 'utf8')
  return encodeFrame(KIND_CMD_JSON, payload)
}

export function encodeWriteCommandFrame(ptyId: number, data: string | Buffer): Buffer {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const payload = Buffer.allocUnsafe(4 + bytes.length)
  payload.writeUInt32BE(ptyId >>> 0, 0)
  bytes.copy(payload, 4)
  return encodeFrame(KIND_CMD_WRITE, payload)
}

export type BufferedPtyEvent =
  | { type: 'data'; fgPgid: number; data: Buffer }
  | { type: 'inputClosed'; reason: string }
  | { type: 'exit'; exitCode: number; signal?: number }

export type RustPtySpawnOptions = {
  cols?: number
  rows?: number
  cwd?: string
  env?: Record<string, string | undefined>
  signal?: AbortSignal
  spawnTimeoutMs?: number
}

export function encodeEnvPairs(
  env: Record<string, string | undefined> | undefined
): [string, string][] | undefined {
  if (!env) {
    return undefined
  }
  return Object.entries(env).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
}

export function encodeFencedWriteCommandFrame(
  ptyId: number,
  expectedFgPgid: number,
  data: string | Buffer
): Buffer {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const payload = Buffer.allocUnsafe(8 + bytes.length)
  payload.writeUInt32BE(ptyId >>> 0, 0)
  payload.writeInt32BE(expectedFgPgid | 0, 4)
  bytes.copy(payload, 8)
  return encodeFrame(KIND_CMD_FENCED_WRITE, payload)
}

export class RustPtyFrameDecoder {
  private chunks: Buffer[] = []
  private bufferedBytes = 0

  push(chunk: Buffer): DecodedHostFrame[] {
    if (chunk.length === 0) {
      return []
    }
    this.chunks.push(chunk)
    this.bufferedBytes += chunk.length

    const frames: DecodedHostFrame[] = []
    while (this.bufferedBytes >= 5) {
      const buf = this.consolidate()
      const payloadLen = buf.readUInt32BE(0)
      if (payloadLen > MAX_FRAME_PAYLOAD_BYTES) {
        this.chunks = []
        this.bufferedBytes = 0
        throw new Error(`Rust PTY host frame payload ${payloadLen} exceeds limit`)
      }
      const totalLen = 5 + payloadLen
      if (buf.length < totalLen) {
        break
      }
      const kind = buf.readUInt8(4)
      const payload = buf.subarray(5, totalLen)
      const remaining = buf.subarray(totalLen)
      this.chunks = remaining.length > 0 ? [remaining] : []
      this.bufferedBytes = remaining.length

      if (kind === KIND_EVT_JSON) {
        const value: unknown = JSON.parse(payload.toString('utf8'))
        frames.push({ kind: 'json', value })
      } else if (kind === KIND_EVT_DATA && payload.length >= 8) {
        const ptyId = payload.readUInt32BE(0)
        const fgPgid = payload.readInt32BE(4)
        // Copy out so the slice does not retain a larger consolidated transport buffer.
        const data = Buffer.from(payload.subarray(8))
        frames.push({ kind: 'data', ptyId, fgPgid, data })
      }
    }
    return frames
  }

  private consolidate(): Buffer {
    if (this.chunks.length === 1) {
      return this.chunks[0]
    }
    const merged = Buffer.concat(this.chunks, this.bufferedBytes)
    this.chunks = [merged]
    return merged
  }
}

export type RustOriginalStopIdentity = Readonly<{
  ptyId: number
  rootPid: number
  rootCreationTimeTicks: string
}>

export type RustOriginalStopGrant = Readonly<{ signedHex: string; signatureHex: string }>

/** A trusted upstream original-action owner must supply the independent current-authority check.
 * This is neither a public RPC registration nor a way to attach signer keys to the Rust host. */
export type RustOriginalStopAuthorization = Readonly<{
  grant: RustOriginalStopGrant
  target: RustOriginalStopIdentity
  requestSHA256: string
  current: () => boolean
}>

export const RUST_ORIGINAL_STOP_UNKNOWN = Object.freeze({
  state: 'unknown' as const,
  physicalOutcome: 'unknown' as const
})

export function parseRootCreationTimeTicks(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value)) return null
  return BigInt(value) <= 18_446_744_073_709_551_615n ? value : null
}

export function sameRustOriginalStopIdentity(
  left: RustOriginalStopIdentity,
  right: RustOriginalStopIdentity
): boolean {
  return left.ptyId === right.ptyId && left.rootPid === right.rootPid &&
    left.rootCreationTimeTicks === right.rootCreationTimeTicks
}

const hex256 = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
export function originalStopWireSnapshot(
  auth: RustOriginalStopAuthorization,
  identity: RustOriginalStopIdentity,
  mode: 'send' | 'read'
): { grant: RustOriginalStopGrant; originalSendSHA256: string | null; requestSHA256: string } | null {
  // This is only a transport-side equality check. Rust's independently enrolled authority
  // must verify the exact canonical signed bytes, domain, signature, immutable target and lease.
  if (!sameRustOriginalStopIdentity(identity, auth.target) || !hex256(auth.requestSHA256)) return null
  const { signedHex, signatureHex } = auth.grant
  if (
    typeof signedHex !== 'string' || signedHex.length === 0 || signedHex.length > 65_536 ||
    signedHex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(signedHex) ||
    typeof signatureHex !== 'string' || !/^[0-9a-f]{128}$/.test(signatureHex)
  ) return null
  const raw: unknown = JSON.parse(Buffer.from(signedHex, 'hex').toString('utf8'))
  if (!isRecord(raw) || raw.scope !== 'one-owned-windows-job-no-helpers/v1' ||
      !isRecord(raw.target) || !isRecord(raw.target.pin)) return null
  const signedPin = raw.target.pin
  if (signedPin.ptyId !== identity.ptyId || signedPin.rootPid !== identity.rootPid ||
      signedPin.rootCreationTimeTicks !== identity.rootCreationTimeTicks ||
      raw.target.requestSha256 !== auth.requestSHA256 ||
      (mode === 'send' ? raw.originalSendSha256 !== null : !hex256(raw.originalSendSha256))) return null
  return Object.freeze({
    grant: Object.freeze({ signedHex, signatureHex }),
    originalSendSHA256: typeof raw.originalSendSha256 === 'string' ? raw.originalSendSha256 : null,
    requestSHA256: auth.requestSHA256
  })
}

/** Only an observed, precisely addressed native Job fact can be handed back to a trusted
 * historical reader. Still not V2 applied/not-started, and no generic ack/refusal is promoted. */
export type RustOriginalStopReadFact = Readonly<{
  state: 'unknown'
  physicalOutcome: 'owned-job-empty-observed'
  requestSha256: string
  originalSendSha256: string
  jobObservation: Readonly<Record<string, unknown>>
}>

const exactObservationKeys=(o:Record<string,unknown>,keys:string)=>Object.keys(o).sort().join(',')===keys
const isU32=(n:unknown):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=0xffffffff
function jobAccounting(o:unknown):o is {totalProcesses:number;activeProcesses:number;totalTerminatedProcesses:number}{
  return isRecord(o)&&exactObservationKeys(o,'activeProcesses,totalProcesses,totalTerminatedProcesses')&&
    isU32(o.activeProcesses)&&isU32(o.totalProcesses)&&isU32(o.totalTerminatedProcesses)&&o.totalProcesses>0&&
    o.activeProcesses<=o.totalProcesses&&o.totalTerminatedProcesses<=o.totalProcesses
}
export function exactOwnedJobObservation(o:unknown,identity:RustOriginalStopIdentity):o is Record<string,unknown>{
  if(!isRecord(o)||!exactObservationKeys(o,'after,before,identity,rootExitCode')||o.rootExitCode!==0x4f524341||
    !isRecord(o.identity)||!exactObservationKeys(o.identity,'rootCreationTimeTicks,rootPid')||
    o.identity.rootPid!==identity.rootPid||o.identity.rootCreationTimeTicks!==identity.rootCreationTimeTicks||
    !jobAccounting(o.before)||!jobAccounting(o.after))return false
  return o.before.activeProcesses>0&&o.after.activeProcesses===0&&o.after.totalProcesses>=o.before.totalProcesses&&
    o.after.totalTerminatedProcesses>=o.before.totalTerminatedProcesses
}
export function parseOriginalStopReadFact(
  raw: unknown, snapshot: NonNullable<ReturnType<typeof originalStopWireSnapshot>>,
  identity: RustOriginalStopIdentity
): RustOriginalStopReadFact | null {
  if (!snapshot.originalSendSHA256 || !isRecord(raw) || Object.keys(raw).sort().join(',') !==
      'jobObservation,originalSendSha256,physicalOutcome,requestSha256,state' ||
      raw.state !== 'unknown' || raw.physicalOutcome !== 'owned-job-empty-observed' ||
      raw.originalSendSha256 !== snapshot.originalSendSHA256 || raw.requestSha256 !== snapshot.requestSHA256 ||
      !exactOwnedJobObservation(raw.jobObservation,identity)) return null
  return Object.freeze({
    state: 'unknown',
    physicalOutcome: 'owned-job-empty-observed',
    requestSha256: snapshot.requestSHA256,
    originalSendSha256: snapshot.originalSendSHA256,
    // Native observation deliberately remains opaque; higher-level proof must interpret it separately.
    jobObservation: raw.jobObservation
  })
}
