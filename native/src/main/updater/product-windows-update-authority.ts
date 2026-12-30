import { createHash } from 'node:crypto'
import { win32 } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { getVersionChannel, type ReleaseChannel } from '../../shared/updater/release-channel'
import {
  isProductReleaseDownloadUrl,
  PRODUCT_RELEASE_REPO,
  PRODUCT_RELEASE_DOWNLOAD_ROOT,
  resolveProductReleaseAssetUrl
} from '../../shared/updater/product-update-source'

// An approved release is a precise, immutable tuple, never a setting or a GitHub claim.
// Product owner manifest authorization and Windows trusted signer registration are distinct.
export type WindowsProductUpdateAuthority = Readonly<{
  repository: typeof PRODUCT_RELEASE_REPO
  channel: 'stable' | 'rc'
  currentVersion: string
  targetVersion: string
  tag: string
  manifestSHA256: string
  installerSHA256: string
  signerCertificateSHA256: string
  publisher: string
  asset: string
}>

const HEX = /^[a-f0-9]{64}$/
const ASSET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.exe$/

export function parseWindowsProductUpdateAuthority(
  value: unknown,
  currentVersion: string
): WindowsProductUpdateAuthority | null {
  if (!value || typeof value !== 'object') return null
  const a = value as Partial<WindowsProductUpdateAuthority>
  if (
    a.repository !== PRODUCT_RELEASE_REPO ||
    (a.channel !== 'stable' && a.channel !== 'rc') ||
    a.currentVersion !== currentVersion ||
    typeof a.targetVersion !== 'string' ||
    !isValidAppVersion(currentVersion) ||
    !isValidAppVersion(a.targetVersion) ||
    getVersionChannel(currentVersion) !== a.channel ||
    getVersionChannel(a.targetVersion) !== a.channel ||
    compareAppVersions(a.targetVersion, currentVersion) <= 0 ||
    a.tag !== 'v' + a.targetVersion ||
    typeof a.manifestSHA256 !== 'string' ||
    !HEX.test(a.manifestSHA256) ||
    typeof a.installerSHA256 !== 'string' ||
    !HEX.test(a.installerSHA256) ||
    typeof a.signerCertificateSHA256 !== 'string' ||
    !HEX.test(a.signerCertificateSHA256) ||
    typeof a.publisher !== 'string' ||
    !a.publisher.trim() ||
    a.publisher.length > 512 ||
    typeof a.asset !== 'string' ||
    !ASSET.test(a.asset)
  )
    return null
  return Object.freeze({
    repository: a.repository,
    channel: a.channel,
    currentVersion,
    targetVersion: a.targetVersion,
    tag: a.tag,
    manifestSHA256: a.manifestSHA256,
    installerSHA256: a.installerSHA256,
    signerCertificateSHA256: a.signerCertificateSHA256,
    publisher: a.publisher,
    asset: a.asset
  })
}

export function allowsWindowsProductFeed(
  authority: WindowsProductUpdateAuthority,
  url: string,
  channel: ReleaseChannel,
  version: string
): boolean {
  return (
    authority.repository === PRODUCT_RELEASE_REPO &&
    authority.channel === channel &&
    authority.targetVersion === version &&
    isProductReleaseDownloadUrl(url, authority.tag)
  )
}

export function verifiesWindowsProductManifest(
  authority: WindowsProductUpdateAuthority,
  manifestBytes: Uint8Array,
  asset: string,
  version: string
): boolean {
  return (
    asset === authority.asset &&
    version === authority.targetVersion &&
    createHash('sha256').update(manifestBytes).digest('hex') === authority.manifestSHA256
  )
}

export type WindowsInstallerVerification = Readonly<{
  signerCertificateSHA256: string
  publisher: string
  installerSHA256: string
  authenticodeValid: boolean
  asset: string
  targetVersion: string
}>
export function verifiesWindowsProductInstaller(
  authority: WindowsProductUpdateAuthority,
  proof: WindowsInstallerVerification
): boolean {
  return (
    proof.authenticodeValid === true &&
    proof.signerCertificateSHA256 === authority.signerCertificateSHA256 &&
    proof.publisher === authority.publisher &&
    proof.installerSHA256 === authority.installerSHA256 &&
    proof.asset === authority.asset &&
    proof.targetVersion === authority.targetVersion
  )
}

// A product-owned registrar supplies a native, independently verified installer lease.
// The lease is not a renderer/team claim or a cached publisher string: it must bind
// the actual file the native updater will execute, with a live identity check.
export type ProductInstallerLaunchOptions = Readonly<{ silent: boolean; runAfter: boolean }>
export interface VerifiedWindowsProductInstaller {
  readonly path: string
  readonly proof: WindowsInstallerVerification
  readonly stillCurrent: () => boolean
  // Only an independently verified native executor may provide this bound closure.
  // It must retain the actual non-replaceable verified file/handle through OS
  // image open, submit at most once, and never retry via shell/elevate/path fallback.
  // 'started' means only OS launch acceptance, never successful installation.
  readonly launchOnce: (options: ProductInstallerLaunchOptions) => 'started' | 'unknown'
}
export interface WindowsProductUpdateRegistration {
  readonly authority: unknown
  readonly current: () => boolean
  readonly verifyInstaller: (
    path: string,
    authority: WindowsProductUpdateAuthority
  ) => Promise<VerifiedWindowsProductInstaller | null>
}

export class WindowsProductUpdateGate {
  private retired = false
  private authority: WindowsProductUpdateAuthority | null = null
  private verifiedManifest = false
  private precheckedManifest = false
  private manifestAssetSHA512: string | null = null
  private verifiedOffer = false
  private installer: VerifiedWindowsProductInstaller | null = null
  private readonly originalAuthority: unknown
  private readonly originalCurrent: WindowsProductUpdateRegistration['current'] | undefined
  private readonly originalVerifier: WindowsProductUpdateRegistration['verifyInstaller'] | undefined

  constructor(private readonly registration: WindowsProductUpdateRegistration | null) {
    this.originalAuthority = registration?.authority
    this.originalCurrent = registration?.current
    this.originalVerifier = registration?.verifyInstaller
  }

  private read(currentVersion: string): WindowsProductUpdateAuthority | null {
    const r = this.registration
    if (this.retired || !r) return null
    try {
      if (
        r.authority !== this.originalAuthority ||
        r.current !== this.originalCurrent ||
        r.verifyInstaller !== this.originalVerifier ||
        r.current() !== true
      ) {
        this.retired = true
        return null
      }
      const parsed = parseWindowsProductUpdateAuthority(r.authority, currentVersion)
      if (
        !parsed ||
        (this.authority && JSON.stringify(parsed) !== JSON.stringify(this.authority))
      ) {
        this.retired = true
        return null
      }
      this.authority ??= parsed
      return this.authority
    } catch {
      this.retired = true
      return null
    }
  }

  retire(): void {
    this.retired = true
    this.installer = null
    this.verifiedManifest = false
    this.precheckedManifest = false
    this.verifiedOffer = false
    this.manifestAssetSHA512 = null
  }

  canCheck(currentVersion: string): boolean {
    return !!this.read(currentVersion)
  }
  feed(currentVersion: string): string | null {
    const a = this.read(currentVersion)
    return a ? `${PRODUCT_RELEASE_DOWNLOAD_ROOT}/${encodeURIComponent(a.tag)}` : null
  }
  allowsFeed(currentVersion: string, url: string): boolean {
    const a = this.read(currentVersion)
    return !!a && allowsWindowsProductFeed(a, url, a.channel, a.targetVersion)
  }
  private manifestGeneration = 0
  private manifestCheckPending = false
  private inspectionGeneration = 0
  beginManifestCheck(currentVersion: string, tag: string, url: string): number | null {
    const a = this.read(currentVersion)
    if (!a || tag !== a.tag || !this.allowsFeed(currentVersion, url)) return null
    this.verifiedManifest = false
    this.precheckedManifest = false
    this.manifestAssetSHA512 = null
    this.verifiedOffer = false
    this.installer = null
    this.inspectionGeneration++
    this.manifestCheckPending = true
    return ++this.manifestGeneration
  }
  acceptManifest(
    generation: number,
    currentVersion: string,
    tag: string,
    url: string,
    bytes: Uint8Array,
    asset: string,
    version: string,
    assetSHA512: string
  ): boolean {
    if (generation !== this.manifestGeneration || !this.manifestCheckPending) return false
    this.manifestCheckPending = false
    const a = this.read(currentVersion)
    this.precheckedManifest =
      !!a &&
      tag === a.tag &&
      this.allowsFeed(currentVersion, url) &&
      /^[A-Za-z0-9+/]{86}==$/.test(assetSHA512) &&
      verifiesWindowsProductManifest(a, bytes, asset, version)
    this.manifestAssetSHA512 = this.precheckedManifest ? assetSHA512 : null
    return this.precheckedManifest
  }
  // HEAD is authorized only after exact original manifest/asset authentication,
  // and requires the same live generation at the actual request boundary.
  canProbeManifest(generation: number, currentVersion: string): boolean {
    return (
      generation === this.manifestGeneration &&
      this.precheckedManifest &&
      !!this.read(currentVersion)
    )
  }
  confirmManifestReady(generation: number, currentVersion: string): boolean {
    if (!this.canProbeManifest(generation, currentVersion)) return false
    this.precheckedManifest = false
    this.verifiedManifest = true
    return true
  }
  acceptOffer(currentVersion: string, version: string, assets: readonly unknown[]): boolean {
    this.verifiedOffer = false
    this.installer = null
    this.inspectionGeneration++
    const a = this.read(currentVersion)
    if (!a || !this.verifiedManifest || version !== a.targetVersion || !assets.length) return false
    const expected = resolveProductReleaseAssetUrl(a.tag, a.asset)
    this.verifiedOffer =
      !!expected &&
      !!this.manifestAssetSHA512 &&
      assets.every((asset) => {
        if (!asset || typeof asset !== 'object') return false
        const entry = asset as { url?: unknown; sha512?: unknown }
        return (
          typeof entry.url === 'string' &&
          resolveProductReleaseAssetUrl(a.tag, entry.url) === expected &&
          entry.sha512 === this.manifestAssetSHA512
        )
      })
    return this.verifiedOffer
  }
  canDownload(currentVersion: string, version: string | null): boolean {
    const a = this.read(currentVersion)
    return !!a && this.verifiedManifest && this.verifiedOffer && version === a.targetVersion
  }
  async recordInstaller(currentVersion: string, version: string, path: string): Promise<boolean> {
    this.installer = null
    const manifestGeneration = this.manifestGeneration
    const inspectionGeneration = ++this.inspectionGeneration
    const a = this.read(currentVersion)
    if (
      !a ||
      !this.registration ||
      !this.canDownload(currentVersion, version) ||
      !win32.isAbsolute(path)
    )
      return false
    try {
      const verified = await this.registration.verifyInstaller(path, a)
      if (
        !verified ||
        manifestGeneration !== this.manifestGeneration ||
        inspectionGeneration !== this.inspectionGeneration ||
        !this.canDownload(currentVersion, version) ||
        this.read(currentVersion) !== a ||
        verified.path !== path ||
        !verifiesWindowsProductInstaller(a, verified.proof) ||
        typeof verified.launchOnce !== 'function' ||
        verified.stillCurrent() !== true
      )
        return false
      const check = verified.stillCurrent
      const launch = verified.launchOnce
      this.installer = Object.freeze({
        path,
        proof: Object.freeze({ ...verified.proof }),
        stillCurrent: () =>
          verified.stillCurrent === check &&
          verified.launchOnce === launch &&
          check.call(verified) === true,
        launchOnce: (options: ProductInstallerLaunchOptions) => launch.call(verified, options)
      })
      return true
    } catch {
      return false
    }
  }
  canInstall(currentVersion: string, version: string | null, path: unknown): boolean {
    const a = this.read(currentVersion)
    const verified = this.installer
    if (
      !a ||
      !verified ||
      !this.canDownload(currentVersion, version) ||
      path !== verified.path ||
      !verifiesWindowsProductInstaller(a, verified.proof)
    )
      return false
    try {
      if (verified.stillCurrent() === true) return true
    } catch {
      /* no substitute evidence */
    }
    this.installer = null
    return false
  }
  consumeInstall(currentVersion: string, version: string | null, path: unknown): boolean {
    if (!this.canInstall(currentVersion, version, path)) return false
    this.retire()
    this.inspectionGeneration++
    return true
  }
  launchInstall(
    currentVersion: string,
    version: string | null,
    path: unknown,
    options: ProductInstallerLaunchOptions
  ): boolean {
    const lease = this.installer
    if (!lease || !this.consumeInstall(currentVersion, version, path)) return false
    // Keep the exact verified native lease reachable across the one synchronous
    // launch boundary. Unknown/throw/false cannot restart this retired authority.
    try {
      return lease.launchOnce(Object.freeze({ ...options })) === 'started'
    } catch {
      return false
    }
  }
}

// The stock product has no independently enrolled Windows release registrar.
// Never populate it from a renderer, profile, env, team policy, GitHub metadata,
// or an unsigned file. Real production registration must supply the qualified
// verifier/lease above through the trusted desktop composition. No public setter.
let productWindowsUpdateGate = new WindowsProductUpdateGate(null)
let originalProductUpdateRegistration: WindowsProductUpdateRegistration | null = null
let attemptedProductUpdateEnrollment = false
// Main-only product composition entry. No RPC/IPC/settings surface calls this.
// An explicit independently enrolled registrar is required and cannot be replaced
// within this process. A changed registration retires the gate, not the old proof.
export function bindProductWindowsUpdateRegistration(
  registration: WindowsProductUpdateRegistration,
  currentVersion: string
): boolean {
  if (attemptedProductUpdateEnrollment) {
    if (registration !== originalProductUpdateRegistration) {
      productWindowsUpdateGate.retire()
      return false
    }
    return productWindowsUpdateGate.canCheck(currentVersion)
  }
  attemptedProductUpdateEnrollment = true
  originalProductUpdateRegistration = registration
  const candidate = new WindowsProductUpdateGate(registration)
  if (!candidate.canCheck(currentVersion)) return false
  productWindowsUpdateGate = candidate
  return true
}
export const windowsProductUpdateAuthorized = (currentVersion: string): boolean =>
  productWindowsUpdateGate.canCheck(currentVersion)
export const registeredWindowsProductFeed = (currentVersion: string): string | null =>
  productWindowsUpdateGate.feed(currentVersion)
export const windowsProductFeedAuthorized = (currentVersion: string, url: string): boolean =>
  productWindowsUpdateGate.allowsFeed(currentVersion, url)
export const beginRegisteredWindowsProductManifestCheck = (
  currentVersion: string,
  tag: string,
  url: string
): number | null => productWindowsUpdateGate.beginManifestCheck(currentVersion, tag, url)
export function acceptRegisteredWindowsProductManifest(
  generation: number,
  currentVersion: string,
  tag: string,
  url: string,
  bytes: Uint8Array,
  asset: string,
  version: string,
  assetSHA512: string
): boolean {
  return productWindowsUpdateGate.acceptManifest(
    generation,
    currentVersion,
    tag,
    url,
    bytes,
    asset,
    version,
    assetSHA512
  )
}
export const registeredWindowsProductHeadAuthorized = (
  generation: number,
  currentVersion: string
): boolean => productWindowsUpdateGate.canProbeManifest(generation, currentVersion)
export const confirmRegisteredWindowsProductManifestReady = (
  generation: number,
  currentVersion: string
): boolean => productWindowsUpdateGate.confirmManifestReady(generation, currentVersion)
export const acceptRegisteredWindowsProductOffer = (
  currentVersion: string,
  version: string,
  assets: readonly unknown[]
): boolean => productWindowsUpdateGate.acceptOffer(currentVersion, version, assets)
export const windowsProductDownloadAuthorized = (
  currentVersion: string,
  version: string | null
): boolean => productWindowsUpdateGate.canDownload(currentVersion, version)
export const verifyRegisteredWindowsProductInstaller = (
  currentVersion: string,
  version: string,
  path: string
): Promise<boolean> => productWindowsUpdateGate.recordInstaller(currentVersion, version, path)
export const launchWindowsProductInstall = (
  currentVersion: string,
  version: string | null,
  path: unknown,
  options: ProductInstallerLaunchOptions
): boolean => productWindowsUpdateGate.launchInstall(currentVersion, version, path, options)
export const windowsProductInstallAuthorized = (
  currentVersion: string,
  version: string | null,
  path: unknown
): boolean => productWindowsUpdateGate.canInstall(currentVersion, version, path)

export const WINDOWS_PRODUCT_UPDATE_BLOCKED =
  'Product update publisher and release verification are not registered. Install only an independently verified release from this product.'
