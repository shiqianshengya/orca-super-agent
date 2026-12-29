import { afterAll, describe, expect, it, vi } from 'vitest'
import { RustPtyHandle } from './rust-pty-handle'
import { resolveRustPtyHostBinary } from './rust-pty-binary-path'
import { getSharedRustPtyHostClient, shutdownSharedRustPtyHostClient } from './pty-backend'
import {
  KIND_EVT_DATA,
  KIND_EVT_JSON,
  RustPtyFrameDecoder,
  encodeJsonCommandFrame
} from './rust-pty-wire'

describe('RustPtyFrameDecoder', () => {
  it('reassembles arbitrarily split frames and preserves binary payloads', () => {
    const decoder = new RustPtyFrameDecoder()
    const jsonPayload = Buffer.from(JSON.stringify({ id: 1, ok: true }), 'utf8')
    const jsonHeader = Buffer.alloc(5)
    jsonHeader.writeUInt32BE(jsonPayload.length, 0)
    jsonHeader.writeUInt8(KIND_EVT_JSON, 4)

    const dataBytes = Buffer.from('hello 🐳 world', 'utf8')
    const dataPayload = Buffer.alloc(8 + dataBytes.length)
    dataPayload.writeUInt32BE(9, 0)
    dataPayload.writeInt32BE(4242, 4)
    dataBytes.copy(dataPayload, 8)
    const dataHeader = Buffer.alloc(5)
    dataHeader.writeUInt32BE(dataPayload.length, 0)
    dataHeader.writeUInt8(KIND_EVT_DATA, 4)

    const combined = Buffer.concat([jsonHeader, jsonPayload, dataHeader, dataPayload])
    const decoded: ReturnType<RustPtyFrameDecoder['push']> = []
    for (let i = 0; i < combined.length; i += 3) {
      decoded.push(...decoder.push(combined.subarray(i, i + 3)))
    }

    expect(decoded).toHaveLength(2)
    expect(decoded[0]).toEqual({ kind: 'json', value: { id: 1, ok: true } })
    expect(decoded[1]).toEqual({
      kind: 'data',
      ptyId: 9,
      fgPgid: 4242,
      data: dataBytes
    })
    expect(encodeJsonCommandFrame({ op: 'ping' }).readUInt8(4)).toBe(0x01)
  })
})

describe.skipIf(process.platform === 'win32')('RustPtyHostClient live bridge', () => {
  const prevRustPtyHostEnv = process.env.ORCA_USE_RUST_PTY_HOST

  afterAll(async () => {
    await shutdownSharedRustPtyHostClient()
    if (prevRustPtyHostEnv === undefined) {
      delete process.env.ORCA_USE_RUST_PTY_HOST
    } else {
      process.env.ORCA_USE_RUST_PTY_HOST = prevRustPtyHostEnv
    }
  })

  it('stays disabled by default until ORCA_USE_RUST_PTY_HOST=1 is set', async () => {
    delete process.env.ORCA_USE_RUST_PTY_HOST
    expect(await resolveRustPtyHostBinary()).toBeNull()
  })

  it('spawns fast-exit and interactive PTYs with exact output, UTF-8, resize, and exit codes', async () => {
    process.env.ORCA_USE_RUST_PTY_HOST = '1'
    const bin = await resolveRustPtyHostBinary()
    if (!bin) {
      // Native Rust binary is built and tested by rust-native.yml; JS-only CI shards skip the live bridge check.
      return
    }
    const client = await getSharedRustPtyHostClient()
    expect(client).toBeTruthy()
    if (!client) {
      return
    }

    // Fast-exit command verifies early-event buffering never drops immediate exit frames.
    const fast = await client.spawnPty('/bin/sh', ['-c', 'printf "FAST_UTF8_🐳"; exit 3'], {
      cols: 80,
      rows: 24
    })
    let fastOut = ''
    fast.onData((chunk) => {
      fastOut += chunk
    })
    const fastExit = await new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      fast.onExit(resolve)
    })
    expect(fastOut).toContain('FAST_UTF8_🐳')
    expect(fastExit.exitCode).toBe(3)

    // Interactive PTY verifies ptsName, live fgPgid, fencedWrite, resize, and clean exit.
    const sh = await client.spawnPty('/bin/sh', ['-i'], {
      cols: 88,
      rows: 26,
      env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', PS1: 'SH> ' }
    })
    expect(sh.pid).toBeGreaterThan(0)
    expect(sh.ptsName?.startsWith('/dev/')).toBe(true)

    let out = ''
    sh.onData((chunk) => {
      out += chunk
    })
    const waitFor = async (needle: string): Promise<void> => {
      await vi.waitFor(
        () => {
          expect(out).toContain(needle)
        },
        { timeout: 5_000 }
      )
    }

    await waitFor('SH>')
    const liveFg = await sh.getForegroundProcessGroupAsync()
    expect(liveFg).toBeGreaterThan(0)
    expect(sh.getForegroundProcessGroup()).toBeUndefined()

    sh.resize(120, 35)
    sh.write('stty size\n')
    await vi.waitFor(
      () => {
        const sizeIdx = out.indexOf('35 120')
        expect(sizeIdx).toBeGreaterThanOrEqual(0)
        // Wait for /bin/sh to reclaim foreground PGID from stty before calling fencedWrite.
        expect(out.slice(sizeIdx + '35 120'.length)).toContain('SH>')
      },
      { timeout: 5_000 }
    )

    sh.fencedWrite((liveFg ?? 1) + 999_999, 'echo FENCE_BLOCKED\n')
    sh.fencedWrite(liveFg ?? 1, 'echo FENCE_PASSED\n')
    await waitFor('FENCE_PASSED')
    expect(out).not.toContain('FENCE_BLOCKED')

    const exitPromise = new Promise<{ exitCode: number; signal?: number }>((resolve) => {
      sh.onExit(resolve)
    })
    sh.write('exit 0\n')
    const exitInfo = await exitPromise
    expect(exitInfo.exitCode).toBe(0)
  })
})

describe('exact original Rust stop transport (isolated no-process fixtures)', () => {
  const requestSHA256 = 'a'.repeat(64)
  const originalSendSHA256 = 'b'.repeat(64)
  const target = { ptyId: 71, rootPid: 9001, rootCreationTimeTicks: '133765000000000000' }
  function auth(mode: 'send' | 'read', current = () => true, pin = target) {
    // Transport-only fixture, not a qualified signature. Rust must deny this untrusted fixture.
    const signed = {
      scope: 'one-owned-windows-job-no-helpers/v1',
      originalSendSha256: mode === 'send' ? null : originalSendSHA256,
      target: { pin, requestSha256: requestSHA256 }
    }
    return {
      current,
      requestSHA256,
      target,
      grant: {
        signedHex: Buffer.from(JSON.stringify(signed), 'utf8').toString('hex'),
        signatureHex: 'c'.repeat(128)
      }
    }
  }
  function fixture() {
    const transport = {
      isClosed: vi.fn(() => false),
      isCurrentOriginalHandle: vi.fn(() => true),
      ownsHistoricalOriginalHandle: vi.fn(() => true),
      writePty: vi.fn(),
      fencedWritePty: vi.fn(),
      sendControl: vi.fn(),
      callControl: vi.fn(async (_command: Record<string, unknown>): Promise<unknown> => ({})),
      unregisterHandle: vi.fn()
    }
    const handle = new RustPtyHandle({
      handleId: target.ptyId, pid: target.rootPid, cols: 80, rows: 24, shellPath: 'fixture',
      hasJob: true, rootCreationTimeTicks: target.rootCreationTimeTicks, transport
    })
    return { handle, transport }
  }

  it('consumes its one local physical call even if the native ACK is lost, with no legacy fallback', async () => {
    const { handle, transport } = fixture()
    transport.callControl.mockRejectedValueOnce(new Error('ACK lost'))
    const unknown = { state: 'unknown', physicalOutcome: 'unknown' }
    const send = auth('send')
    expect(await handle.issueOriginalWorkerStop(send)).toEqual(unknown)
    expect(await handle.issueOriginalWorkerStop(send)).toEqual(unknown)
    if (process.platform === 'win32') {
      expect(transport.callControl).toHaveBeenCalledExactlyOnceWith({
        op: 'originalWorkerStopEffectV1', grant: send.grant
      })
    } else {
      expect(transport.callControl).not.toHaveBeenCalled()
    }
    expect(transport.sendControl).not.toHaveBeenCalled()
  })

  it('requires live exact instance, root identity, and independent current authorization before send', async () => {
    const { handle, transport } = fixture()
    await handle.issueOriginalWorkerStop(auth('send', () => false))
    await handle.issueOriginalWorkerStop(auth('send', () => true, { ...target, rootPid: target.rootPid + 1 }))
    await handle.issueOriginalWorkerStop(auth('read'))
    transport.isCurrentOriginalHandle.mockReturnValueOnce(false)
    await handle.issueOriginalWorkerStop(auth('send'))
    transport.isClosed.mockReturnValueOnce(true)
    await handle.issueOriginalWorkerStop(auth('send'))
    handle.handleInputClosed('input closed')
    await handle.issueOriginalWorkerStop(auth('send'))
    expect(transport.callControl).not.toHaveBeenCalled()
    expect(transport.sendControl).not.toHaveBeenCalled()
  })

  it('allows only exact separately authorized read facts after normal exit, not permission to replay', async () => {
    const { handle, transport } = fixture()
    const read = auth('read')
    handle.handleExit(0)
    expect(await handle.issueOriginalWorkerStop(auth('send'))).toEqual({
      state: 'unknown', physicalOutcome: 'unknown'
    })
    await handle.readOriginalWorkerStop(auth('send'))
    transport.callControl.mockResolvedValueOnce({ state: 'applied', canRetry: true })
    expect(await handle.readOriginalWorkerStop(read)).toBeNull()
    if (process.platform === 'win32') {
      const exact = {
        state: 'unknown', physicalOutcome: 'owned-job-empty-observed',
        requestSha256: requestSHA256, originalSendSha256: originalSendSHA256,
        jobObservation: { identity: { rootPid: target.rootPid, rootCreationTimeTicks: target.rootCreationTimeTicks },
          rootExitCode:0x4f524341,before:{totalProcesses:2,activeProcesses:2,totalTerminatedProcesses:0},
          after:{totalProcesses:2,activeProcesses:0,totalTerminatedProcesses:0} }
      }
      transport.callControl.mockResolvedValueOnce({ ...exact, requestSha256: 'd'.repeat(64) })
      expect(await handle.readOriginalWorkerStop(read)).toBeNull()
      transport.callControl.mockResolvedValueOnce({...exact,jobObservation:{identity:exact.jobObservation.identity,after:{activeProcesses:0}}})
      expect(await handle.readOriginalWorkerStop(read)).toBeNull()
      transport.callControl.mockResolvedValueOnce({...exact,jobObservation:{...exact.jobObservation,rootExitCode:1}})
      expect(await handle.readOriginalWorkerStop(read)).toBeNull()
      transport.callControl.mockResolvedValueOnce(exact)
      expect(await handle.readOriginalWorkerStop(read)).toEqual(exact)
      expect(transport.callControl.mock.calls.map(([x]) => x.op)).toEqual(Array(5).fill('originalWorkerStopReadV1'))
    } else {
      expect(transport.callControl).not.toHaveBeenCalled()
    }
    expect(transport.sendControl).not.toHaveBeenCalled()
  })

  it('host loss, retired instance, disposal, and missing creation ticks deny both modes', async () => {
    const { handle, transport } = fixture()
    transport.ownsHistoricalOriginalHandle.mockReturnValueOnce(false)
    expect(await handle.readOriginalWorkerStop(auth('read'))).toBeNull()
    handle.handleHostLost()
    expect(await handle.readOriginalWorkerStop(auth('read'))).toBeNull()
    await handle.issueOriginalWorkerStop(auth('send'))
    const missing = new RustPtyHandle({
      handleId: target.ptyId, pid: target.rootPid, cols: 80, rows: 24, shellPath: 'fixture',
      hasJob: true, transport
    })
    await missing.issueOriginalWorkerStop(auth('send'))
    expect(await missing.readOriginalWorkerStop(auth('read'))).toBeNull()
    expect(transport.callControl).not.toHaveBeenCalled()
    expect(transport.sendControl).not.toHaveBeenCalled()
  })
})
