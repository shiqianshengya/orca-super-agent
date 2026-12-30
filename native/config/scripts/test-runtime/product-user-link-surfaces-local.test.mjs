import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
const root = new URL('../../../', import.meta.url)
const read = (file) => readFileSync(new URL(file, root), 'utf8')
test('product support and downloads use only closed product routes; upstream community is labelled', () => {
  const help = read('src/renderer/src/components/sidebar/chrome/HelpMenuItems.tsx')
  for (const key of ['docs', 'changelog', 'repository', 'releases'])
    assert(help.includes("productPublicLink('" + key + "')"))
  assert(help.includes('product.publicLinks.upstreamDocs'))
  assert(help.includes('product.publicLinks.upstreamDiscord'))
  assert(help.includes('product.publicLinks.upstreamX'))
  assert(!help.includes('https://github.com/stablyai/orca'))
  assert(
    read('src/renderer/src/components/github-project/view/ProjectViewStates.tsx').includes(
      "productPublicLink('newIssue')"
    )
  )
  assert(
    read('src/renderer/src/components/terminal-pane/errors/TerminalErrorToast.tsx').includes(
      "productPublicLink('issues')"
    )
  )
  assert(
    read('src/main/link-preview/link-preview-page-fetch.ts').includes(
      "productPublicLink('repository')"
    )
  )
})
test('feedback defaults to own public issues without any draft/identity attached; upstream transmission requires explicit opt-in', () => {
  const dialog = read(
    'src/renderer/src/components/sidebar/sidebar-feedback/SidebarFeedbackDialog.tsx'
  )
  assert(dialog.includes("const GITHUB_ISSUES_URL = productPublicLink('issues')"))
  assert(dialog.includes('onClick={(event) => openHelpLink(GITHUB_ISSUES_URL, { event })}'))
  assert(dialog.includes('const [upstreamConsent, setUpstreamConsent] = useState(false)'))
  assert(dialog.includes('if (!upstreamConsent || isSubmitting || hasPendingImageReads())'))
  assert(
    dialog.indexOf('if (!upstreamConsent || isSubmitting || hasPendingImageReads())') <
      dialog.indexOf('window.api.feedback.submit(')
  )
  assert(dialog.includes('setUpstreamConsent(false)'))
  assert(dialog.includes('product.publicLinks.upstreamFeedbackNotice'))
  assert(dialog.includes('product.publicLinks.upstreamFeedbackConsent'))
  assert(dialog.includes('product.publicLinks.sendUpstreamFeedback'))
  const language = read('src/renderer/src/components/languages/LanguageRequestForm.tsx')
  assert(language.includes("openAppHttpLink(productPublicLink('newIssue'))"))
  assert(language.includes('const [upstreamConsent, setUpstreamConsent] = useState(false)'))
  assert(
    language.indexOf('if (!upstreamConsent)') < language.indexOf('window.api.feedback.submit(')
  )
  assert(language.includes('product.publicLinks.upstreamLanguageConsent'))
  assert(language.includes('product.publicLinks.upstreamLanguageRecorded'))
  // The legacy third-party backend is not faked or silently repointed.
  assert(
    read('src/main/ipc/feedback/feedback-request.ts').includes(
      "FEEDBACK_API_URL = 'https://orca.dev/v1/feedback'"
    )
  )
})
test('own mobile docs distinct from upstream install and QR flow; no invented own APK', () => {
  const settings = read('src/renderer/src/components/settings/mobile/MobileSettingsPane.tsx')
  assert(settings.includes("productPublicLink('mobileDocs')"))
  assert(settings.includes('product.publicLinks.upstreamMobileInstallIntro'))
  assert(settings.includes('product.publicLinks.upstreamMobileInstallOutro'))
  const hero = read('src/renderer/src/components/mobile/MobileHero.tsx')
  assert(hero.includes("productPublicLink('mobileDocs')"))
  assert(hero.includes('product.publicLinks.upstreamMobileQr'))
  const platform = read('src/renderer/src/components/mobile/mobile-platform-copy.ts')
  assert(platform.includes('product.publicLinks.upstreamMobileAppStore'))
  assert(platform.includes('product.publicLinks.upstreamMobileAndroid'))
  assert(platform.includes('https://orca.dev/download/android'))
  assert(platform.includes('https://apps.apple.com/app/orca-ide/id6766130217'))
})
test('real en/zh/zh-Hant display copy names the actual owner brand and explicitly discloses upstream links', () => {
  for (const lang of ['en', 'zh', 'zh-Hant']) {
    const copy = JSON.parse(read('src/renderer/src/i18n/locales/' + lang + '.json')).product
      .publicLinks
    assert(copy.ratingBody.includes('Orca Super-Agent'))
    assert(copy.upstreamFeedbackNotice.includes('orca.dev'))
    assert(copy.upstreamLanguageConsent.includes('orca.dev'))
    assert(copy.upstreamMobileInstallOutro.includes(lang === 'en' ? 'upstream' : '上游'))
    for (const key of [
      'upstreamDiscord',
      'upstreamX',
      'upstreamMobileAppStore',
      'upstreamMobileAndroid'
    ])
      assert(copy[key].includes(lang === 'en' ? 'Upstream' : '上游'), key)
  }
})
