import { PRODUCT_RELEASE_REPO } from '../../updater/product-update-source'

// One project-owned origin for product public navigation and explicit user-approved starring.
// This is a closed set of destinations, not an arbitrary URL resolver or updater authority.
export const PRODUCT_PUBLIC_REPOSITORY = PRODUCT_RELEASE_REPO
export const PRODUCT_GITHUB_HOST = 'github.com'
export const PRODUCT_STAR_GH_ENDPOINT = 'user/starred/' + PRODUCT_PUBLIC_REPOSITORY
const repository = 'https://' + PRODUCT_GITHUB_HOST + '/' + PRODUCT_PUBLIC_REPOSITORY

const PRODUCT_PUBLIC_LINKS = Object.freeze({
  repository,
  docs: repository + '/blob/main/README.md',
  changelog: repository + '/blob/main/CHANGELOG.md',
  issues: repository + '/issues',
  newIssue: repository + '/issues/new',
  releases: repository + '/releases',
  mobileDocs: repository + '/blob/main/mobile/README.md',
  privacy: repository + '/blob/main/PRIVACY.md'
})

export type ProductPublicLinkName = keyof typeof PRODUCT_PUBLIC_LINKS

export function productPublicLink(name: ProductPublicLinkName): string {
  if (typeof name !== 'string' || !Object.hasOwn(PRODUCT_PUBLIC_LINKS, name)) {
    throw new TypeError('Unknown product public link')
  }
  return PRODUCT_PUBLIC_LINKS[name]
}
