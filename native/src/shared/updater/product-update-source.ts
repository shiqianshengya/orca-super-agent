// The only project-owned Windows release origin authorized for this fork.
// Dedicated upstream dev repositories are not part of this product's publication.
export const PRODUCT_RELEASE_REPO = 'shiqianshengya/orca-super-agent'
export const PRODUCT_RELEASE_ROOT = `https://github.com/${PRODUCT_RELEASE_REPO}/releases`
export const PRODUCT_RELEASE_DOWNLOAD_ROOT = `${PRODUCT_RELEASE_ROOT}/download`

export function isProductReleaseDownloadUrl(url: string, tag: string): boolean {
  return url === `${PRODUCT_RELEASE_DOWNLOAD_ROOT}/${encodeURIComponent(tag)}`
}

// Reject arbitrary absolute assets, path traversal, query/fragment injection, and
// cross-tag URLs before any updater readiness request leaves the product origin.
export function resolveProductReleaseAssetUrl(tag: string, asset: string): string | null {
  if (!/^v?\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(tag)) return null
  const base = `${PRODUCT_RELEASE_DOWNLOAD_ROOT}/${encodeURIComponent(tag)}`
  let name: string
  try {
    if (/^https?:\/\//i.test(asset)) {
      const parsed = new URL(asset)
      const expected = new URL(base)
      if (
        parsed.protocol !== 'https:' ||
        parsed.origin !== expected.origin ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        !parsed.pathname.startsWith(expected.pathname + '/')
      )
        return null
      name = decodeURIComponent(parsed.pathname.slice(expected.pathname.length + 1))
      if (asset !== base + '/' + encodeURIComponent(name)) return null
    } else {
      name = decodeURIComponent(asset)
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,250}$/.test(name) || name === '.' || name === '..')
      return null
    return `${base}/${encodeURIComponent(name)}`
  } catch {
    return null
  }
}
