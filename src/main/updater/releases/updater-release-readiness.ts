import { app, net } from 'electron'
import {
  beginRegisteredWindowsProductManifestCheck,
  acceptRegisteredWindowsProductManifest,
  registeredWindowsProductHeadAuthorized,
  confirmRegisteredWindowsProductManifestReady
} from '../product-windows-update-authority'
import {
  PRODUCT_RELEASE_DOWNLOAD_ROOT,
  resolveProductReleaseAssetUrl
} from '../../../shared/updater/product-update-source'
import { parse } from 'yaml'
import {
  getUpdateManifestNamesForPlatform,
  WINDOWS_ARM64_UPDATE_CHANNEL
} from '../../../shared/updater/release-channel'
import type { RemoteServerUpdateInstallMode } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { readManifestDaemonProtocolVersion } from '../../../shared/updater/daemon-protocol-downgrade'
import { isWindowsArm64 } from '../../windows-arm64'
import { raceWithAbort } from './updater-release-delay'

const inFlightAssetHeads = new Map<string, Promise<ReleaseReadiness>>()

const RELEASES_DOWNLOAD_BASE = PRODUCT_RELEASE_DOWNLOAD_ROOT
export const FETCH_TIMEOUT_MS = 5000

export function getReleaseDownloadUrl(tag: string): string {
  return `${RELEASES_DOWNLOAD_BASE}/${encodeURIComponent(tag)}`
}

function getPlatformManifestName(): string {
  if (process.platform === 'darwin') {
    return 'latest-mac.yml'
  }
  if (process.platform === 'linux') {
    // Match electron-updater getChannelFilePrefix(): non-x64 Linux appends -${arch}.
    return process.arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${process.arch}.yml`
  }
  if (isWindowsArm64()) {
    return `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`
  }
  return 'latest.yml'
}

function getReleaseManifestUrl(tag: string): string {
  return `${getReleaseDownloadUrl(tag)}/${getPlatformManifestName()}`
}

type ManifestAssetEntry = {
  sha512?: unknown
  url?: unknown
  path?: unknown
}

function getManifestAssetNames(
  parsed: {
    files?: ManifestAssetEntry[]
    path?: unknown
    version?: unknown
    sha512?: unknown
  } | null
): string[] {
  const names = new Set<string>()
  for (const file of Array.isArray(parsed?.files) ? parsed.files : []) {
    const value = typeof file.url === 'string' ? file.url : file.path
    if (typeof value === 'string' && value.trim()) {
      names.add(value.trim())
    }
  }
  if (typeof parsed?.path === 'string' && parsed.path.trim()) {
    names.add(parsed.path.trim())
  }
  return [...names]
}

type ReleaseReadiness = 'ready' | 'not-ready' | 'unavailable'

export type PlatformManifestStatus = {
  readiness: ReleaseReadiness
  daemonProtocolVersion: number | null
}

type ReleaseHeadResponse = { statusCode: number; redirectUrl?: string }

export function requestReleaseHead(
  assetUrl: string,
  redirect: 'manual' | 'follow' = 'manual',
  signal?: AbortSignal
): Promise<ReleaseHeadResponse | null> {
  if (signal?.aborted) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const request = net.request({ method: 'HEAD', url: assetUrl, redirect })
    let settled = false
    const onAbort = (): void => {
      try {
        request.abort()
      } catch {
        // The request may already have been cancelled by Electron.
      }
      settle(null)
    }
    const settle = (response: ReleaseHeadResponse | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
      resolve(response)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(onAbort, FETCH_TIMEOUT_MS)

    if (redirect === 'manual') {
      request.on('redirect', (statusCode, _method, redirectUrl) => {
        // GitHub's redirect proves existence without fetching the signed storage URL.
        settle({ statusCode, redirectUrl })
      })
    }
    request.on('response', (response) => {
      settle({ statusCode: response.statusCode })
      // Release the unread response: a later loader error (e.g. a proxy 407's tunnel failure) would be unhandled on it.
      request.abort()
    })
    request.on('error', () => settle(null))
    try {
      request.end()
    } catch {
      settle(null)
    }
  })
}

async function getReleaseAssetReadiness(
  tag: string,
  assetName: string,
  forceManualRedirect = false,
  signal?: AbortSignal,
  authorizeHead?: () => boolean
): Promise<ReleaseReadiness> {
  if (authorizeHead && !authorizeHead()) return 'not-ready'
  if (signal?.aborted) {
    return 'unavailable'
  }
  const key = `${tag}\0${assetName}\0${forceManualRedirect ? 1 : 0}`
  const existing = inFlightAssetHeads.get(key)
  if (existing) {
    return (await raceWithAbort(existing, signal)) ?? 'unavailable'
  }
  const assetUrl = resolveProductReleaseAssetUrl(tag, assetName)
  if (!assetUrl) return 'not-ready'
  const isGitHubReleaseAsset = forceManualRedirect || process.platform === 'win32'
  const load = (async (): Promise<ReleaseReadiness> => {
    if (authorizeHead && !authorizeHead()) return 'not-ready'
    // Why: net.fetch HEAD leaves its response without an error listener, so a proxy 407 would crash main.
    const response = await requestReleaseHead(assetUrl, isGitHubReleaseAsset ? 'manual' : 'follow')
    if (!response) {
      return 'unavailable'
    }
    const ready =
      response.redirectUrl !== undefined
        ? response.statusCode >= 300 && response.statusCode < 400
        : response.statusCode >= 200 && response.statusCode < 300
    return response.statusCode === 404 ? 'not-ready' : ready ? 'ready' : 'unavailable'
  })()
  inFlightAssetHeads.set(key, load)
  void load.finally(() => {
    if (inFlightAssetHeads.get(key) === load) {
      inFlightAssetHeads.delete(key)
    }
  })
  return (await raceWithAbort(load, signal)) ?? 'unavailable'
}

export const ORCA_SERVER_SHA256SUMS_ASSET = 'orca-server-sha256sums.txt'

export function isLinuxHeadlessServerTarget(target: {
  hostPlatform?: NodeJS.Platform
  installMode?: RemoteServerUpdateInstallMode
}): boolean {
  return target.hostPlatform === 'linux' && target.installMode === 'supervised-headless-serve'
}

export async function probeRemoteServerTagReadiness(
  tag: string,
  target: { hostPlatform?: NodeJS.Platform; installMode?: RemoteServerUpdateInstallMode },
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const assetNames = isLinuxHeadlessServerTarget(target)
    ? [ORCA_SERVER_SHA256SUMS_ASSET]
    : target.hostPlatform === 'win32'
      ? ['latest.yml', `${WINDOWS_ARM64_UPDATE_CHANNEL}.yml`]
      : target.hostPlatform
        ? getUpdateManifestNamesForPlatform(target.hostPlatform)
        : []
  if (assetNames.length === 0) {
    return { readiness: 'ready', daemonProtocolVersion: null }
  }
  const results = await Promise.all(
    assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, true, signal))
  )
  const readiness: ReleaseReadiness = results.includes('ready')
    ? 'ready'
    : results.includes('unavailable')
      ? 'unavailable'
      : 'not-ready'
  return { readiness, daemonProtocolVersion: null }
}

export async function getPlatformManifestStatus(
  tag: string,
  signal?: AbortSignal
): Promise<PlatformManifestStatus> {
  const status = (readiness: ReleaseReadiness, daemonProtocolVersion: number | null = null) => ({
    readiness,
    daemonProtocolVersion
  })
  if (signal?.aborted) {
    return status('unavailable')
  }
  try {
    // Feed entries may precede manifests or installer assets; do not offer downloads that would 404.
    const manifestUrl = getReleaseManifestUrl(tag)
    const isWindows = process.platform === 'win32'
    const currentVersion = isWindows ? app.getVersion() : ''
    const feed = getReleaseDownloadUrl(tag)
    const authorizationGeneration = isWindows
      ? beginRegisteredWindowsProductManifestCheck(currentVersion, tag, feed)
      : null
    if (isWindows && authorizationGeneration === null) return status('not-ready')
    const fetchSignal = signal
      ? AbortSignal.any([AbortSignal.timeout(FETCH_TIMEOUT_MS), signal])
      : AbortSignal.timeout(FETCH_TIMEOUT_MS)
    let res = await net.fetch(manifestUrl, {
      signal: fetchSignal,
      ...(isWindows ? { redirect: 'manual' as const } : {})
    })
    if (isWindows && res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      res.body?.cancel().catch(() => {})
      if (!location) return status('not-ready')
      const target = new URL(location, manifestUrl)
      if (
        target.protocol !== 'https:' ||
        target.username ||
        target.password ||
        target.port ||
        target.hash ||
        !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(
          target.hostname
        )
      )
        return status('not-ready')
      res = await net.fetch(target.href, { signal: fetchSignal, redirect: 'error' })
    }
    if (res.status === 404) {
      return status('not-ready')
    }
    if (!res.ok) {
      return status('unavailable')
    }
    const manifestBytes = isWindows ? new Uint8Array(await res.arrayBuffer()) : null
    const manifestText = manifestBytes
      ? new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)
      : await res.text()
    let manifest: Parameters<typeof getManifestAssetNames>[0]
    let assetNames: string[]
    try {
      manifest = parse(manifestText)
      assetNames = getManifestAssetNames(manifest)
    } catch {
      return status('not-ready')
    }
    if (assetNames.length === 0) {
      return status('not-ready')
    }
    const daemonProtocolVersion = readManifestDaemonProtocolVersion(manifest)
    let assetResults: ReleaseReadiness[]
    if (isWindows) {
      const assetUrls = new Set(
        assetNames.map((asset) => resolveProductReleaseAssetUrl(tag, asset))
      )
      const soleAsset = assetUrls.size === 1 ? [...assetUrls][0] : null
      const asset = soleAsset
        ? decodeURIComponent(new URL(soleAsset).pathname.split('/').at(-1) ?? '')
        : ''
      const hashes = new Set([
        ...(Array.isArray(manifest?.files) ? manifest.files.map((file) => file.sha512) : []),
        ...(typeof manifest?.path === 'string' ? [manifest.sha512] : [])
      ])
      const assetSHA512 =
        hashes.size === 1 && typeof [...hashes][0] === 'string' ? String([...hashes][0]) : ''
      if (
        authorizationGeneration === null ||
        !manifestBytes ||
        typeof manifest?.version !== 'string' ||
        !acceptRegisteredWindowsProductManifest(
          authorizationGeneration,
          currentVersion,
          tag,
          feed,
          manifestBytes,
          asset,
          manifest.version,
          assetSHA512
        )
      ) {
        return status('not-ready', daemonProtocolVersion)
      }
      // Never make a request before authenticating original manifest bytes and its one
      // authorized asset. The closure rechecks the same still-live registrar at HEAD.
      if (!soleAsset || authorizationGeneration === null)
        return status('not-ready', daemonProtocolVersion)
      const generation = authorizationGeneration
      const authorizeHead = () => registeredWindowsProductHeadAuthorized(generation, currentVersion)
      if (!authorizeHead()) return status('not-ready', daemonProtocolVersion)
      assetResults = [await getReleaseAssetReadiness(tag, soleAsset, false, signal, authorizeHead)]
      if (
        assetResults[0] === 'ready' &&
        !confirmRegisteredWindowsProductManifestReady(generation, currentVersion)
      ) {
        return status('not-ready', daemonProtocolVersion)
      }
    } else {
      assetResults = await Promise.all(
        assetNames.map((assetName) => getReleaseAssetReadiness(tag, assetName, false, signal))
      )
    }
    return assetResults.includes('not-ready')
      ? status('not-ready', daemonProtocolVersion)
      : assetResults.includes('unavailable')
        ? status('unavailable', daemonProtocolVersion)
        : status('ready', daemonProtocolVersion)
  } catch {
    return status('unavailable')
  }
}
