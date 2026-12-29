import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DaemonClient } from '../../transport/client/daemon-client'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { DaemonServer } from '../daemon-server'
import { EFFECT_SEND, EFFECT_READ } from '../daemon-original-stop-effect-contract'

it('ordinary authenticated local daemon pair cannot send or observe a private original stop without product enrollment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-original-stop-unenrolled-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  const launchNonce = randomUUID()
  const spawnSubprocess = vi.fn((): never => { throw new Error('No subprocess is allowed') })
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    launchNonce,
    spawnSubprocess,
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  const client = new DaemonClient({ socketPath, tokenPath })
  const kill = vi.spyOn(server.host, 'kill').mockImplementation(() => {
    throw new Error('No kill is allowed')
  })
  const receive = vi.spyOn(server.host, 'receiveOriginalWorkerStop').mockImplementation(() => {
    throw new Error('No original slot is allowed')
  })
  try {
    await server.start()
    await client.ensureConnected()
    // A real paired hello on this isolated endpoint must succeed: mere inability to connect
    // would not establish that a valid ordinary local connection is insufficient.
    expect(client.isConnected()).toBe(true)
    expect(client.getDaemonIdentity()?.launchNonce).toBe(launchNonce)
    const generation = client.getAuthenticatedConnectionGeneration()
    expect(generation).not.toBeNull()
    expect(generation!).toBeGreaterThan(0)
    const attempted = {
      clientId: client.clientId,
      connectionGeneration: generation,
      launchNonce,
      sessionId: 'intentionally-uncreated-session',
      operationId: 'unenrolled-original'
    }
    const unknown = { state: 'unknown', physicalOutcome: 'unknown' }
    expect(await client.request(EFFECT_SEND, attempted)).toStrictEqual(unknown)
    expect(await client.request(EFFECT_READ, attempted)).toStrictEqual(unknown)
    expect(await client.request(EFFECT_SEND, attempted)).toStrictEqual(unknown)
    expect(client.getAuthenticatedConnectionGeneration()).toBe(generation)
    expect(spawnSubprocess).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
    expect(receive).not.toHaveBeenCalled()
  } finally {
    client.disconnect()
    kill.mockRestore()
    receive.mockRestore()
    try { await server.shutdown() } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
