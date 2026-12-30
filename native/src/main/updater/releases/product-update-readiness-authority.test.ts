import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRODUCT_RELEASE_REPO,
  PRODUCT_RELEASE_DOWNLOAD_ROOT
} from '../../../shared/updater/product-update-source'

const mock = vi.hoisted(() => ({ fetch: vi.fn(), request: vi.fn() }))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.4.291' },
  net: { fetch: mock.fetch, request: mock.request }
}))
const tag = 'v1.4.292'
const asset = 'orca-windows-setup.exe'
const sha512 = createHash('sha512').update('synthetic local fixture').digest('base64')
const body = [
  'version: 1.4.292',
  'files:',
  '  - url: ' + asset,
  '    sha512: ' + sha512,
  'path: ' + asset,
  'sha512: ' + sha512,
  'vendor:',
  '  daemonProtocolVersion: 64'
].join('\n')

async function fixture(authorizedBody: string, wireBody: string, revokeOnRead = false) {
  const { bindProductWindowsUpdateRegistration } =
    await import('../product-windows-update-authority')
  let live = true
  const authority = {
    repository: PRODUCT_RELEASE_REPO,
    channel: 'stable',
    currentVersion: '1.4.291',
    targetVersion: '1.4.292',
    tag,
    manifestSHA256: createHash('sha256').update(authorizedBody).digest('hex'),
    installerSHA256: 'a'.repeat(64),
    signerCertificateSHA256: 'b'.repeat(64),
    publisher: 'CN=Test only, never a product signer',
    asset
  }
  expect(
    bindProductWindowsUpdateRegistration(
      { authority, current: () => live, verifyInstaller: async () => null },
      '1.4.291'
    )
  ).toBe(true)
  mock.fetch.mockImplementation(async () => {
    const response = new Response(wireBody, { status: 200 })
    if (revokeOnRead) {
      const read = response.arrayBuffer.bind(response)
      response.arrayBuffer = async () => {
        const bytes = await read()
        live = false
        return bytes
      }
    }
    return response
  })
  mock.request.mockImplementation(({ url }: { url: string }) => {
    expect(url).toBe(PRODUCT_RELEASE_DOWNLOAD_ROOT + '/' + tag + '/' + asset)
    const req = Object.assign(new EventEmitter(), {
      abort: () => {},
      end: () =>
        queueMicrotask(() =>
          req.emit('redirect', 302, 'HEAD', 'https://release-assets.githubusercontent.com/test')
        )
    })
    return req
  })
  const { getPlatformManifestStatus } = await import('./updater-release-readiness')
  return getPlatformManifestStatus(tag)
}
describe('actual Windows product readiness authorizes the precise manifest and asset before HEAD', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.spyOn(process, 'arch', 'get').mockReturnValue('x64')
  })
  afterEach(() => vi.restoreAllMocks())
  it('rejects changed original manifest bytes before any asset HEAD', async () => {
    await expect(fixture(body, body + '\n# unexpected byte')).resolves.toMatchObject({
      readiness: 'not-ready'
    })
    expect(mock.request).not.toHaveBeenCalled()
  })
  it('rejects a manifest with a second unapproved same-product asset before any HEAD', async () => {
    const bad = body.replace(
      'path: ' + asset,
      '  - url: second-unapproved.exe\n    sha512: ' + sha512 + '\npath: ' + asset
    )
    await expect(fixture(bad, bad)).resolves.toMatchObject({ readiness: 'not-ready' })
    expect(mock.request).not.toHaveBeenCalled()
  })
  it('revalidates live trusted registration after original bytes are read and before HEAD', async () => {
    await expect(fixture(body, body, true)).resolves.toMatchObject({ readiness: 'not-ready' })
    expect(mock.request).not.toHaveBeenCalled()
  })
  it('probes only the authorized asset after the precise valid local registry fixture', async () => {
    await expect(fixture(body, body)).resolves.toEqual({
      readiness: 'ready',
      daemonProtocolVersion: 64
    })
    expect(mock.request).toHaveBeenCalledTimes(1)
    expect(mock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: PRODUCT_RELEASE_DOWNLOAD_ROOT + '/' + tag + '/' + asset,
        method: 'HEAD'
      })
    )
  })
})
