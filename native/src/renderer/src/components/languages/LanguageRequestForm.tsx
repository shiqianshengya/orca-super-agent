import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { productPublicLink } from '../../../../shared/github/repositories/product-public-links'
import { useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { track } from '@/diagnostics/telemetry/telemetry'
import { onboardingLanguageMetadata } from '../onboarding/onboarding-language-telemetry'

/** The picker's footer row; flat like the other dialogs' footers. Shared with the request form. */
export const LANGUAGE_PICKER_FOOTER_CLASS =
  '@container flex items-center justify-between gap-2 px-5 pt-3 pb-5'

/** Replaces the picker's list and footer, so the form's own actions are the only action row. */
export function LanguageRequestForm({
  onBack,
  onDone,
  onboarding,
  initialDraft = ''
}: {
  onBack: () => void
  onDone: () => void
  onboarding: boolean
  initialDraft?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(initialDraft)
  const [upstreamConsent, setUpstreamConsent] = useState(false)
  const [status, setStatus] = useState<'idle' | 'pending' | 'error' | 'unknown' | 'success'>('idle')
  const pending = useRef(false)
  const submissionIdRef = useRef<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const submit = async (): Promise<void> => {
    if (!upstreamConsent) {
      return
    }
    const request = draft.trim()
    if (!request) {
      // Why: the submit button stays enabled; an empty submit points at the field instead.
      input.current?.focus()
      return
    }
    if (pending.current) {
      return
    }
    pending.current = true
    setStatus('pending')
    try {
      if (submissionIdRef.current == null) {
        submissionIdRef.current = crypto.randomUUID()
      }
      const result = await window.api.feedback.submit({
        feedback: `Language request: ${request}`,
        upstreamConsent: true,
        submissionId: submissionIdRef.current,
        submitAnonymously: true,
        githubLogin: null,
        githubEmail: null
      })
      setStatus(result.ok ? 'success' : result.deliveryState === 'unknown' ? 'unknown' : 'error')
      if (result.ok && onboarding) {
        track('onboarding_language_requested', onboardingLanguageMetadata())
      }
    } catch {
      setStatus('unknown')
    }
    pending.current = false
  }
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex flex-col gap-2 px-5 pb-5">
        <p className="text-xs text-muted-foreground">
          {t(
            'product.publicLinks.languageProductIntro',
            'Request language support for Orca Super-Agent using our GitHub Issues. Your typed request is not included automatically.'
          )}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void openAppHttpLink(productPublicLink('newIssue'))}
        >
          {t('product.publicLinks.productIssues', 'Orca Super-Agent Issues')}
        </Button>
        <Label htmlFor="language-request">
          {t(
            'product.publicLinks.upstreamLanguagePrompt',
            'Optional: which language would you like upstream Orca to support?'
          )}
        </Label>
        <Input
          ref={input}
          id="language-request"
          autoFocus
          maxLength={80}
          value={draft}
          placeholder={t('languages.requestPlaceholder', 'e.g. Polski, Tiếng Việt')}
          disabled={status === 'pending' || status === 'unknown' || status === 'success'}
          onChange={(event) => {
            setDraft(event.target.value)
            setStatus('idle')
          }}
        />
        <label className="flex items-start gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={upstreamConsent}
            disabled={status === 'pending' || status === 'unknown' || status === 'success'}
            onChange={(event) => setUpstreamConsent(event.target.checked)}
            className="mt-0.5 size-3.5 accent-foreground"
          />
          {t(
            'product.publicLinks.upstreamLanguageConsent',
            'I choose to send my request and device information to the upstream Orca service at orca.dev.'
          )}
        </label>
        {status === 'success' && (
          <p role="status" className="text-xs text-muted-foreground">
            {t(
              'product.publicLinks.upstreamLanguageRecorded',
              'Upstream Orca acknowledged your language request.'
            )}
          </p>
        )}
        {status === 'unknown' && (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'product.feedbackNative.deliveryUnknown',
              'Delivery could not be confirmed. Do not resend the original request; use the local copy instead.'
            )}
          </p>
        )}
        {status === 'error' && (
          <p role="alert" className="text-xs text-destructive">
            {t('onboarding.language.requestError', 'Could not record your request. Try again.')}
          </p>
        )}
      </div>
      <div className={LANGUAGE_PICKER_FOOTER_CLASS}>
        <Button type="button" size="sm" variant="ghost" className="-ml-2.5" onClick={onBack}>
          <ArrowLeft />
          {t('onboarding.language.back', 'Languages')}
        </Button>
        {status === 'success' ? (
          <Button type="button" size="sm" variant="outline" onClick={onDone}>
            {t('languages.done', 'Done')}
          </Button>
        ) : (
          <Button
            type="submit"
            size="sm"
            disabled={!upstreamConsent || status === 'pending' || status === 'unknown'}
          >
            {t('product.publicLinks.sendUpstreamLanguage', 'Request from upstream Orca')}
          </Button>
        )}
      </div>
    </form>
  )
}
