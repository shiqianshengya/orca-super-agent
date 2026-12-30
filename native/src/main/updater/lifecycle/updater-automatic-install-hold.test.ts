import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import { UpdaterSetup } from './updater-setup'
import {
  beginRegisteredWindowsProductManifestCheck,
  acceptRegisteredWindowsProductManifest,
  confirmRegisteredWindowsProductManifestReady
} from '../product-windows-update-authority'
const asset = 'orca-windows-setup.exe'
const installerPath = 'D:\\isolated\\orca-windows-setup.exe'
const assetSHA512 = createHash('sha512').update('synthetic hold installer').digest('base64')
const manifest = Buffer.from('synthetic exact hold manifest')
const feed = 'https://github.com/shiqianshengya/orca-super-agent/releases/download/v1.1.0'
const fixtureAuthority = {
  repository: 'shiqianshengya/orca-super-agent',
  channel: 'stable',
  currentVersion: '1.0.0',
  targetVersion: '1.1.0',
  tag: 'v1.1.0',
  manifestSHA256: createHash('sha256').update(manifest).digest('hex'),
  installerSHA256: 'a'.repeat(64),
  signerCertificateSHA256: 'b'.repeat(64),
  publisher: 'CN=Synthetic native hold fixture',
  asset
}

const { autoUpdater, nativeUpdater, hasAutomaticInstallBlockingWork, launchBoundInstaller } =
  await vi.hoisted(async () => {
    const { EventEmitter } = await import('node:events')
    return {
      autoUpdater: Object.assign(new EventEmitter(), {
        setFeedURL: vi.fn(),
        checkForUpdates: vi.fn<() => Promise<unknown>>(),
        downloadUpdate: vi.fn(async () => []),
        installerPath: 'D:\\isolated\\orca-windows-setup.exe',
        quitAndInstall: vi.fn()
      }),
      nativeUpdater: new EventEmitter(),
      launchBoundInstaller: vi.fn(() => 'started' as const),
      hasAutomaticInstallBlockingWork: vi.fn<() => boolean>()
    }
  })

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), {
    isPackaged: true,
    getVersion: () => '1.0.0',
    quit: vi.fn()
  }),
  autoUpdater: nativeUpdater,
  powerMonitor: new EventEmitter()
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => autoUpdater }))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({ configureMacShipItScheduling: vi.fn() }))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root',
  getLinuxRootPackageType: () => null,
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../nudges/nudge-campaign', () => ({ fetchNudge: async () => null }))
vi.mock('../releases/updater-prerelease-feed', async (original) => ({
  ...(await original<typeof PrereleaseFeed>()),
  // Local mock returns a ready tag only after exercising the actual enrolled
  // manifest gate with the exact synthetic approved bytes, not granting it by string.
  fetchNewerReleaseTagsWithReadiness: async () => {
    const generation = beginRegisteredWindowsProductManifestCheck('1.0.0', 'v1.1.0', feed)
    if (
      generation === null ||
      !acceptRegisteredWindowsProductManifest(
        generation,
        '1.0.0',
        'v1.1.0',
        feed,
        manifest,
        asset,
        '1.1.0',
        assetSHA512
      ) ||
      !confirmRegisteredWindowsProductManifestReady(generation, '1.0.0')
    )
      throw new Error('hold fixture manifest authority missing')
    return { state: 'ready', tags: ['v1.1.0'] }
  }
}))
vi.mock('./automatic-install-blocking-work', () => ({ hasAutomaticInstallBlockingWork }))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../../window/renderer-relays/native-unload-coordinator', () => ({
  prepareRendererForUpdate: async () => () => {}
}))
vi.mock('./serve-supervisor-install-park', () => ({
  commitServeSupervisorPark: async () => {},
  releaseServeSupervisorPark: async () => {}
}))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: vi.fn() }))
vi.mock('../../cli/appimage/appimage-copy-pre-extraction', () => ({
  preExtractDownloadedAppImageUpdate: async () => false
}))

describe('automatic install held for live sessions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // The reported platform; macOS adds a Squirrel staging step this harness does not emulate.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    autoUpdater.removeAllListeners()
    nativeUpdater.removeAllListeners()
    autoUpdater.quitAndInstall.mockClear()
    launchBoundInstaller.mockClear()
    hasAutomaticInstallBlockingWork.mockReset().mockReturnValue(true)
    autoUpdater.checkForUpdates.mockImplementation(async () => {
      autoUpdater.emit('checking-for-update')
      autoUpdater.emit('update-available', {
        version: '1.1.0',
        files: [{ url: asset, sha512: assetSHA512 }],
        path: asset,
        sha512: assetSHA512
      })
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('keeps a held update ready, then installs it on a later check once sessions end', async () => {
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => 'auto',
      getLastUpdateCheckAt: Date.now,
      windowsProductUpdateRegistration: {
        authority: fixtureAuthority,
        current: () => true,
        verifyInstaller: async (path) => ({
          path,
          proof: {
            authenticodeValid: true,
            signerCertificateSHA256: fixtureAuthority.signerCertificateSHA256,
            publisher: fixtureAuthority.publisher,
            installerSHA256: fixtureAuthority.installerSHA256,
            asset,
            targetVersion: '1.1.0'
          },
          stillCurrent: () => true,
          launchOnce: launchBoundInstaller
        })
      }
    })

    await downloadAutomatically(updater)
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(launchBoundInstaller).not.toHaveBeenCalled()
    const held = updater.getUpdateStatus()
    expect(held).toMatchObject({
      state: 'downloaded',
      version: '1.1.0',
      automaticInstallHeld: true
    })
    expect(held).not.toHaveProperty('installing')

    hasAutomaticInstallBlockingWork.mockReturnValue(false)
    await downloadAutomatically(updater)
    // Same original one-install outcome; only the independently bound launcher
    // may execute, never Electron's asynchronous NSIS fallback path.
    expect(launchBoundInstaller).toHaveBeenCalledTimes(1)
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })
})

async function downloadAutomatically(updater: UpdaterSetup): Promise<void> {
  updater.checkForUpdates()
  await vi.advanceTimersByTimeAsync(0)
  autoUpdater.emit('update-downloaded', {
    version: '1.1.0',
    files: [{ url: asset, sha512: assetSHA512 }],
    downloadedFile: installerPath
  })
  await vi.advanceTimersByTimeAsync(1000)
}
