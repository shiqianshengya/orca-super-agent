import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdaterSetup } from './updater-setup'

const mock = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return {
    load: vi.fn<() => unknown>(() => {
      throw new Error('unregistered updater must not load')
    }),
    nativeUpdater: new EventEmitter(),
    fetch: vi.fn(),
    request: vi.fn()
  }
})
vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.291' }),
  autoUpdater: mock.nativeUpdater,
  powerMonitor: new EventEmitter(),
  net: { fetch: mock.fetch, request: mock.request }
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: mock.load }))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({ configureMacShipItScheduling: vi.fn() }))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root',
  getLinuxRootPackageType: () => null,
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../nudges/nudge-campaign', () => ({ fetchNudge: async () => null }))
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

describe('unregistered packaged Windows product updater entry points', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.clearAllMocks()
  })
  afterEach(() => vi.restoreAllMocks())
  it('does not load updater, check network, offer builds, download or install from any direct user/shared automated route', async () => {
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, { getAutomaticUpdateMode: () => 'auto' })
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', retryable: false })
    updater.checkForUpdates()
    updater.checkForUpdatesFromMenu()
    updater.checkForUpdatesFromMenu({ targetTag: 'v1.4.292', channel: 'stable' })
    updater.checkForUpdatesFromMenu({
      targetTag: 'v1.4.292-hourly.202612291100',
      channel: 'hourly'
    })
    await expect(updater.listAvailableReleaseBuilds('stable')).resolves.toEqual([])
    await expect(updater.listAvailableReleaseBuilds('hourly')).resolves.toEqual([])
    updater.downloadUpdate()
    updater.downloadUpdate(true)
    updater.quitAndInstall('manual')
    updater.quitAndInstall('automatic')
    updater.applyAutomaticUpdatesSetting()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', retryable: false })
    expect(mock.load).not.toHaveBeenCalled()
    expect(mock.fetch).not.toHaveBeenCalled()
    expect(mock.request).not.toHaveBeenCalled()
  })

  it('uses only the precisely enrolled product feed when a trusted test composition registers; no install without manifest/installer proof', async () => {
    const fakeUpdater = Object.assign(new EventEmitter(), {
      setFeedURL: vi.fn(),
      checkForUpdates: vi.fn(async () => null),
      downloadUpdate: vi.fn(async () => []),
      quitAndInstall: vi.fn()
    })
    mock.load.mockImplementationOnce(() => fakeUpdater)
    const registration = {
      authority: {
        repository: 'shiqianshengya/orca-super-agent',
        channel: 'stable',
        currentVersion: '1.4.291',
        targetVersion: '1.4.292',
        tag: 'v1.4.292',
        manifestSHA256: 'a'.repeat(64),
        installerSHA256: 'b'.repeat(64),
        signerCertificateSHA256: 'c'.repeat(64),
        publisher: 'CN=Synthetic test registration, not a product signer',
        asset: 'orca-windows-setup.exe'
      },
      current: () => true,
      verifyInstaller: async () => null
    }
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => 'off',
      windowsProductUpdateRegistration: registration
    })
    expect(mock.load).toHaveBeenCalledTimes(1)
    expect(fakeUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'https://github.com/shiqianshengya/orca-super-agent/releases/download/v1.4.292',
      useMultipleRangeRequest: false
    })
    updater.downloadUpdate()
    updater.quitAndInstall('manual')
    expect(fakeUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(fakeUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(mock.fetch).not.toHaveBeenCalled()
    // No in-process authority replacement. The synthetic registration is retired.
    updater.setupAutoUpdater(null, {
      getAutomaticUpdateMode: () => 'auto',
      windowsProductUpdateRegistration: { ...registration }
    })
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', retryable: false })
    updater.checkForUpdates()
    expect(fakeUpdater.checkForUpdates).not.toHaveBeenCalled()
  })
})
