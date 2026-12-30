import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  allowsWindowsProductFeed,
  parseWindowsProductUpdateAuthority,
  verifiesWindowsProductInstaller,
  verifiesWindowsProductManifest,
  windowsProductUpdateAuthorized,
  WindowsProductUpdateGate,
  type WindowsInstallerVerification
} from './product-windows-update-authority'
import {
  PRODUCT_RELEASE_REPO,
  PRODUCT_RELEASE_DOWNLOAD_ROOT,
  resolveProductReleaseAssetUrl
} from '../../shared/updater/product-update-source'

const manifest = Buffer.from('synthetic local test manifest bytes; no signed release')
const tuple = {
  repository: PRODUCT_RELEASE_REPO,
  channel: 'stable',
  currentVersion: '1.4.291',
  targetVersion: '1.4.292',
  tag: 'v1.4.292',
  manifestSHA256: createHash('sha256').update(manifest).digest('hex'),
  installerSHA256: 'a'.repeat(64),
  signerCertificateSHA256: 'b'.repeat(64),
  publisher: 'CN=Test Fixture Only',
  asset: 'orca-windows-setup.exe'
}
const feed = PRODUCT_RELEASE_DOWNLOAD_ROOT + '/' + tuple.tag
const proof: WindowsInstallerVerification = {
  authenticodeValid: true,
  signerCertificateSHA256: tuple.signerCertificateSHA256,
  publisher: tuple.publisher,
  installerSHA256: tuple.installerSHA256,
  asset: tuple.asset,
  targetVersion: tuple.targetVersion
}

// Contract-only fixtures exercise a fully scoped authorization tuple. They are
// never installed as product signer registrations and do not prove an installer.
describe('Windows product update authority', () => {
  it('stock product remains unregistered regardless of version', () => {
    expect(windowsProductUpdateAuthorized(tuple.currentVersion)).toBe(false)
    expect(windowsProductUpdateAuthorized(tuple.targetVersion)).toBe(false)
  })
  it('only exact authorized owner origin, channel, newer version, manifest and installer evidence satisfy the local contract', () => {
    const a = parseWindowsProductUpdateAuthority(tuple, tuple.currentVersion)!
    expect(a).not.toBeNull()
    expect(Object.isFrozen(a)).toBe(true)
    expect(allowsWindowsProductFeed(a, feed, 'stable', tuple.targetVersion)).toBe(true)
    expect(verifiesWindowsProductManifest(a, manifest, tuple.asset, tuple.targetVersion)).toBe(true)
    expect(verifiesWindowsProductInstaller(a, proof)).toBe(true)
    // The fixture never activates the actual installed updater.
    expect(windowsProductUpdateAuthorized(tuple.currentVersion)).toBe(false)
  })
  it.each([
    { repository: 'stablyai/orca' },
    { repository: 'shiqianshengya/orca-super-agent-hourly' },
    { channel: 'hourly' },
    { channel: 'rc' },
    { currentVersion: '1.4.290' },
    { targetVersion: '1.4.290', tag: 'v1.4.290' },
    { targetVersion: '1.4.291', tag: 'v1.4.291' },
    { targetVersion: '1.4.292-rc.1', tag: 'v1.4.292-rc.1' },
    { tag: 'v1.4.293' },
    { manifestSHA256: '' },
    { installerSHA256: '' },
    { signerCertificateSHA256: '' },
    { publisher: '' },
    { asset: '../orca-windows-setup.exe' },
    { asset: 'https://elsewhere.example/a.exe' }
  ])('refuses unregistered/mismatched release tuple %o', (overrides) => {
    expect(
      parseWindowsProductUpdateAuthority({ ...tuple, ...overrides }, tuple.currentVersion)
    ).toBeNull()
  })
  it.each([
    'https://github.com/stablyai/orca/releases/download/v1.4.292',
    feed + '?anything=1',
    feed + '/another',
    feed.replace('https:', 'http:'),
    feed.replace('v1.4.292', 'v1.4.293'),
    feed.replace('github.com', 'github.com.evil.example')
  ])('refuses wrong source URL %s', (url) => {
    expect(
      allowsWindowsProductFeed(
        parseWindowsProductUpdateAuthority(tuple, tuple.currentVersion)!,
        url,
        'stable',
        tuple.targetVersion
      )
    ).toBe(false)
  })
  it('refuses channel crossover and wrong version even at the right origin', () => {
    const a = parseWindowsProductUpdateAuthority(tuple, tuple.currentVersion)!
    expect(allowsWindowsProductFeed(a, feed, 'rc', tuple.targetVersion)).toBe(false)
    expect(allowsWindowsProductFeed(a, feed, 'stable', '1.4.293')).toBe(false)
  })
  it('refuses altered raw manifest bytes and wrong asset/version', () => {
    const a = parseWindowsProductUpdateAuthority(tuple, tuple.currentVersion)!
    expect(
      verifiesWindowsProductManifest(
        a,
        Buffer.concat([manifest, Buffer.from('!')]),
        tuple.asset,
        tuple.targetVersion
      )
    ).toBe(false)
    expect(verifiesWindowsProductManifest(a, manifest, 'other.exe', tuple.targetVersion)).toBe(
      false
    )
    expect(verifiesWindowsProductManifest(a, manifest, tuple.asset, '1.4.293')).toBe(false)
  })
  it.each([
    { authenticodeValid: false },
    { signerCertificateSHA256: 'c'.repeat(64) },
    { publisher: 'Another signer' },
    { installerSHA256: 'd'.repeat(64) },
    { asset: 'other.exe' },
    { targetVersion: '1.4.293' }
  ])('refuses wrong actual independent installer evidence %o', (override) => {
    expect(
      verifiesWindowsProductInstaller(
        parseWindowsProductUpdateAuthority(tuple, tuple.currentVersion)!,
        { ...proof, ...override }
      )
    ).toBe(false)
  })
  it('constructs a precise product release asset URL', () => {
    expect(resolveProductReleaseAssetUrl(tuple.tag, tuple.asset)).toBe(feed + '/' + tuple.asset)
    expect(resolveProductReleaseAssetUrl(tuple.tag, feed + '/' + tuple.asset)).toBe(
      feed + '/' + tuple.asset
    )
    expect(resolveProductReleaseAssetUrl(tuple.tag, 'Orca Setup.exe')).toBe(
      feed + '/Orca%20Setup.exe'
    )
  })
  it.each([
    '../other.exe',
    'nested/other.exe',
    '%2E%2E%2Fother.exe',
    'https://github.com/stablyai/orca/releases/download/v1.4.292/a.exe',
    'https://example.com/a.exe',
    feed.replace('v1.4.292', 'v1.4.293') + '/a.exe',
    feed + '/a.exe?x=1',
    feed + '/a.exe#x',
    feed + '/a/../b.exe',
    feed + '/a%2Fb.exe',
    feed.replace('github.com', 'name@github.com') + '/a.exe'
  ])('refuses unsafe readiness asset URL %s', (asset) => {
    expect(resolveProductReleaseAssetUrl(tuple.tag, asset)).toBeNull()
  })
})

// The exact same state machine used by production, with an explicitly synthetic
// registered adapter here: tests do not claim any real Authenticode or service.
describe('registered product update stages and original proof lifetime', () => {
  const assetSHA512 = createHash('sha512').update('synthetic test installer').digest('base64')
  const offerAsset = (url: string, hash = assetSHA512) => ({ url, sha512: hash })
  const installerPath = 'D:\\isolated\\orca-windows-setup.exe'
  function enrolled(result: 'started' | 'unknown' = 'started') {
    const launch = vi.fn(() => result)
    let current = true
    let lease = true
    const registration = {
      authority: tuple,
      current: () => current,
      verifyInstaller: async (path: string) => ({
        path,
        proof: { ...proof },
        stillCurrent: () => lease,
        launchOnce: launch
      })
    }
    const gate = new WindowsProductUpdateGate(registration)
    function prepare() {
      const generation = gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)!
      expect(generation).not.toBeNull()
      expect(
        gate.acceptManifest(
          generation,
          tuple.currentVersion,
          tuple.tag,
          feed,
          manifest,
          tuple.asset,
          tuple.targetVersion,
          assetSHA512
        )
      ).toBe(true)
      expect(gate.canDownload(tuple.currentVersion, tuple.targetVersion)).toBe(false)
      expect(gate.confirmManifestReady(generation, tuple.currentVersion)).toBe(true)
      expect(
        gate.acceptOffer(tuple.currentVersion, tuple.targetVersion, [
          offerAsset(tuple.asset),
          offerAsset(feed + '/' + tuple.asset)
        ])
      ).toBe(true)
    }
    return {
      gate,
      registration,
      launch,
      prepare,
      retire: () => {
        current = false
      },
      restore: () => {
        current = true
      },
      revokeLease: () => {
        lease = false
      }
    }
  }
  it('accepts a fully authorized same-product path only after manifest, actual offer, independent exact installer proof and live lease', async () => {
    const { gate, prepare } = enrolled()
    expect(gate.canCheck(tuple.currentVersion)).toBe(true)
    expect(gate.feed(tuple.currentVersion)).toBe(feed)
    expect(gate.canDownload(tuple.currentVersion, tuple.targetVersion)).toBe(false)
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(false)
    prepare()
    expect(gate.canDownload(tuple.currentVersion, tuple.targetVersion)).toBe(true)
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(false)
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(true)
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(true)
    expect(
      gate.canInstall(
        tuple.currentVersion,
        tuple.targetVersion,
        'D:\\elsewhere\\orca-windows-setup.exe'
      )
    ).toBe(false)
    expect(gate.consumeInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(true)
    expect(gate.consumeInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(
      false
    )
  })
  it('a newer manifest check invalidates older results; each manifest generation is single-use', () => {
    const { gate } = enrolled()
    const old = gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)!
    const newer = gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)!
    expect(
      gate.acceptManifest(
        old,
        tuple.currentVersion,
        tuple.tag,
        feed,
        manifest,
        tuple.asset,
        tuple.targetVersion,
        assetSHA512
      )
    ).toBe(false)
    expect(
      gate.acceptManifest(
        newer,
        tuple.currentVersion,
        tuple.tag,
        feed,
        manifest,
        tuple.asset,
        tuple.targetVersion,
        assetSHA512
      )
    ).toBe(true)
    expect(
      gate.acceptManifest(
        newer,
        tuple.currentVersion,
        tuple.tag,
        feed,
        manifest,
        tuple.asset,
        tuple.targetVersion,
        assetSHA512
      )
    ).toBe(false)
    expect(gate.canDownload(tuple.currentVersion, tuple.targetVersion)).toBe(false)
    expect(
      gate.acceptOffer(tuple.currentVersion, tuple.targetVersion, [
        offerAsset('https://example.com/a.exe')
      ])
    ).toBe(false)
    expect(gate.canDownload(tuple.currentVersion, tuple.targetVersion)).toBe(false)
  })
  it('never accepts a poisoned actual offer, unchecked installer or wrong path', async () => {
    const { gate, prepare } = enrolled()
    prepare()
    expect(gate.acceptOffer(tuple.currentVersion, '1.4.293', [offerAsset(tuple.asset)])).toBe(false)
    expect(
      gate.acceptOffer(tuple.currentVersion, tuple.targetVersion, [
        offerAsset(tuple.asset, 'different-hash')
      ])
    ).toBe(false)
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(false)
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(false)
  })
  it('an observed revoked registration is permanently retired, even if callback says current again', async () => {
    const { gate, prepare, retire, restore } = enrolled()
    prepare()
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(true)
    retire()
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(false)
    restore()
    expect(gate.canCheck(tuple.currentVersion)).toBe(false)
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(false)
  })
  it('installer verification lease revocation blocks the final native path', async () => {
    const { gate, prepare, revokeLease } = enrolled()
    prepare()
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(true)
    revokeLease()
    expect(gate.consumeInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(
      false
    )
  })
  it('late installer proof cannot reauthorize a newer check', async () => {
    let finish!: () => void
    const wait = new Promise<void>((resolve) => {
      finish = resolve
    })
    const gate = new WindowsProductUpdateGate({
      authority: tuple,
      current: () => true,
      verifyInstaller: async (path) => {
        await wait
        return {
          path,
          proof: { ...proof },
          stillCurrent: () => true,
          launchOnce: () => 'started' as const
        }
      }
    })
    const old = gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)!
    expect(
      gate.acceptManifest(
        old,
        tuple.currentVersion,
        tuple.tag,
        feed,
        manifest,
        tuple.asset,
        tuple.targetVersion,
        assetSHA512
      )
    ).toBe(true)
    expect(gate.confirmManifestReady(old, tuple.currentVersion)).toBe(true)
    expect(
      gate.acceptOffer(tuple.currentVersion, tuple.targetVersion, [offerAsset(tuple.asset)])
    ).toBe(true)
    const pending = gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)
    finish()
    expect(await pending).toBe(false)
    expect(gate.canInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(false)
  })

  it('retires an original installation authorization permanently after native invocation, even if the effect is unknown', async () => {
    const { gate, prepare } = enrolled()
    prepare()
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(true)
    expect(gate.consumeInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(true)
    expect(gate.canCheck(tuple.currentVersion)).toBe(false)
    expect(gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)).toBeNull()
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(false)
    expect(gate.consumeInstall(tuple.currentVersion, tuple.targetVersion, installerPath)).toBe(
      false
    )
  })

  it('native bound launch closure is consumed exactly once; unknown launch never retries or reauths', async () => {
    const { gate, prepare, launch } = enrolled('unknown')
    prepare()
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(true)
    expect(
      gate.launchInstall(tuple.currentVersion, tuple.targetVersion, installerPath, {
        silent: true,
        runAfter: false
      })
    ).toBe(false)
    expect(launch).toHaveBeenCalledExactlyOnceWith({ silent: true, runAfter: false })
    expect(gate.canCheck(tuple.currentVersion)).toBe(false)
    expect(
      gate.launchInstall(tuple.currentVersion, tuple.targetVersion, installerPath, {
        silent: true,
        runAfter: false
      })
    ).toBe(false)
    expect(launch).toHaveBeenCalledTimes(1)
  })
  it('synthetic native launch acknowledgement is exactly one call only for the live signed installer lease', async () => {
    const { gate, prepare, launch } = enrolled('started')
    prepare()
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(true)
    expect(
      gate.launchInstall(tuple.currentVersion, tuple.targetVersion, installerPath, {
        silent: false,
        runAfter: true
      })
    ).toBe(true)
    expect(launch).toHaveBeenCalledExactlyOnceWith({ silent: false, runAfter: true })
    expect(
      gate.launchInstall(tuple.currentVersion, tuple.targetVersion, installerPath, {
        silent: false,
        runAfter: true
      })
    ).toBe(false)
  })
  it('rejects an otherwise exact signed-file proof without an independently bound native launcher', async () => {
    const gate = new WindowsProductUpdateGate({
      authority: tuple,
      current: () => true,
      verifyInstaller: async (path) =>
        ({
          path,
          proof: { ...proof },
          stillCurrent: () => true
        }) as unknown as import('./product-windows-update-authority').VerifiedWindowsProductInstaller
    })
    const generation = gate.beginManifestCheck(tuple.currentVersion, tuple.tag, feed)!
    expect(
      gate.acceptManifest(
        generation,
        tuple.currentVersion,
        tuple.tag,
        feed,
        manifest,
        tuple.asset,
        tuple.targetVersion,
        assetSHA512
      )
    ).toBe(true)
    expect(gate.confirmManifestReady(generation, tuple.currentVersion)).toBe(true)
    expect(
      gate.acceptOffer(tuple.currentVersion, tuple.targetVersion, [offerAsset(tuple.asset)])
    ).toBe(true)
    expect(
      await gate.recordInstaller(tuple.currentVersion, tuple.targetVersion, installerPath)
    ).toBe(false)
    expect(
      gate.launchInstall(tuple.currentVersion, tuple.targetVersion, installerPath, {
        silent: true,
        runAfter: false
      })
    ).toBe(false)
  })
})
