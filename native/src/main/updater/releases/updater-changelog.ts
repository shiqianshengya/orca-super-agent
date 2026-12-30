import { net } from 'electron'
import type { ChangelogData } from '../../../shared/updater/update-status-types'
import { PRODUCT_RELEASE_REPO } from '../../../shared/updater/product-update-source'

const VERSION_TAG =
  /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const MAX_DESCRIPTION_LENGTH = 640

// Product display only. This is never an update admission, installer receipt, or signature check.
// The updater's independently enrolled product authority remains responsible for all install decisions.
function productReleaseTag(version: string): string | null {
  if (typeof version !== 'string' || version.trim() !== version || !VERSION_TAG.test(version)) {
    return null
  }
  return version.startsWith('v') ? version : 'v' + version
}

// Request only an exact published release from this project's real GitHub repo.
// Upstream Orca rich-media/rollout services are not the Super-Agent product changelog.
export async function fetchChangelog(
  incomingVersion: string,
  _localVersion: string
): Promise<ChangelogData | null> {
  const tag = productReleaseTag(incomingVersion)
  if (!tag) {
    return null
  }
  const url = 'https://api.github.com/repos/' + PRODUCT_RELEASE_REPO + '/releases/tags/' + tag
  const releaseNotesUrl = 'https://github.com/' + PRODUCT_RELEASE_REPO + '/releases/tag/' + tag
  try {
    const res = await net.fetch(url, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!res.ok || res.redirected || res.url !== url) {
      return null
    }
    const raw: unknown = await res.json()
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null
    }
    const entry = raw as Record<string, unknown>
    if (
      entry.tag_name !== tag ||
      entry.draft !== false ||
      entry.html_url !== releaseNotesUrl ||
      typeof entry.body !== 'string' ||
      !entry.body.trim()
    ) {
      return null
    }
    const title = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : tag
    // Use text from this release only, not arbitrary media or a guessed count of other releases.
    return {
      release: {
        title,
        description: entry.body.trim().slice(0, MAX_DESCRIPTION_LENGTH),
        releaseNotesUrl
      },
      releasesBehind: null
    }
  } catch {
    // Missing or unavailable own notes do not block the authorized update; use its existing simple card.
    return null
  }
}
