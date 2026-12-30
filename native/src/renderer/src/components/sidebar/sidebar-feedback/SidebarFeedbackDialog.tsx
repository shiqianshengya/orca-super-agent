import { productPublicLink } from '../../../../../shared/github/repositories/product-public-links'
import React, { useRef, useState } from 'react'
import { ExternalLink, Github } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import type { GitHubViewer } from '../../../../../shared/github/pull-requests/pull-request-types'
import { useTranslate } from '@/i18n/use-translate'
import {
  extractImageFilesFromDataTransfer,
  hasAttachableFeedbackImage
} from '@/components/sidebar/sidebar-feedback/feedback-image-attachments'
import { stripClientEnvironmentFooter } from '../../../../../shared/feedback/client-environment-info'
import { FEEDBACK_PAYLOAD_TOO_LARGE_STATUS } from '../../../../../shared/feedback/feedback-image-limits'
import { SidebarFeedbackImageAttachments } from './SidebarFeedbackImageAttachments'
import { useSidebarFeedbackEnvironmentPrefill } from './use-sidebar-feedback-environment-prefill'
import { useSidebarFeedbackImages } from './use-sidebar-feedback-images'
import { openHelpLink } from '../chrome/help-link-open'
import { runWithFinally } from '@/lib/run-with-finally'

const GITHUB_ISSUES_URL = productPublicLink('issues')
const DISCORD_URL = 'https://discord.gg/fzjDKHxv8Q'
const X_URL = 'https://x.com/orca_build'

type SubmitIdentity = {
  githubLogin: string | null
  githubEmail: string | null
}

type SidebarFeedbackDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

function getSubmitIdentity(viewer: GitHubViewer | null, anonymous: boolean): SubmitIdentity {
  if (anonymous || !viewer) {
    return {
      githubLogin: null,
      githubEmail: null
    }
  }

  return {
    githubLogin: viewer.login,
    githubEmail: viewer.email
  }
}

export function SidebarFeedbackDialog({
  open,
  onOpenChange
}: SidebarFeedbackDialogProps): React.JSX.Element {
  const t = useTranslate()
  // Store drafts survive sidebar collapse, which unmounts this dialog.
  const feedback = useAppStore((s) => s.feedbackDraft.feedback)
  const submitAnonymously = useAppStore((s) => s.feedbackDraft.submitAnonymously)
  const setFeedbackDraft = useAppStore((s) => s.setFeedbackDraft)
  const clearFeedbackDraft = useAppStore((s) => s.clearFeedbackDraft)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submissionIdRef = useRef<string | null>(null)
  const [upstreamConsent, setUpstreamConsent] = useState(false)
  const [viewer, setViewer] = useState<GitHubViewer | null>(null)
  const [isViewerLoading, setIsViewerLoading] = useState(false)
  const mountedRef = useMountedRef()
  const feedbackTextareaRef = useRef<HTMLTextAreaElement>(null)
  const {
    images,
    pendingImageReadCount,
    isDragActive,
    contentRef,
    dragHandlers,
    handleAddFiles,
    handleRemoveImage,
    clearImages,
    hasPendingImageReads,
    getReservedImageCapacity
  } = useSidebarFeedbackImages({ open, isSubmitting, mountedRef })

  // Read committed text at call time so late prefill cannot overwrite typing.
  const setFeedback = React.useCallback(
    (updater: (current: string) => string) => {
      setFeedbackDraft({ feedback: updater(useAppStore.getState().feedbackDraft.feedback) })
    },
    [setFeedbackDraft]
  )

  useSidebarFeedbackEnvironmentPrefill({
    open,
    feedback,
    setFeedback,
    textareaRef: feedbackTextareaRef,
    mountedRef
  })

  React.useEffect(() => {
    if (!open) {
      setUpstreamConsent(false)
      return
    }

    let cancelled = false
    setIsViewerLoading(true)
    void window.api.gh
      .viewer()
      .then((nextViewer) => {
        if (!cancelled) {
          setViewer(nextViewer)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setViewer(null)
          console.error('Failed to load GitHub viewer:', err)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsViewerLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [open])

  const handleSubmit = async (): Promise<void> => {
    if (!upstreamConsent || isSubmitting || hasPendingImageReads()) {
      return
    }
    const trimmed = feedback.trim()
    const userText = stripClientEnvironmentFooter(feedback).trim()
    if (!trimmed || !userText) {
      toast.warning(
        t(
          'auto.components.sidebar.SidebarFeedbackDialog.a2fd890d9e',
          'Please enter feedback before submitting.'
        )
      )
      return
    }

    setIsSubmitting(true)
    const reportSubmitError = (err: unknown, deliveryUnknown = false): void => {
      if (mountedRef.current) {
        if (deliveryUnknown) {
          setUpstreamConsent(false)
          toast.error(
            t(
              'product.feedbackNative.deliveryUnknown',
              'Delivery could not be confirmed. Do not resend the original request; use the local copy instead.'
            )
          )
        } else {
          toast.error(
            t(
              'auto.components.sidebar.SidebarFeedbackDialog.60b721e857',
              'Failed to submit feedback. Please try again.'
            )
          )
        }
      }
      console.error('Failed to submit feedback:', err)
    }
    await runWithFinally(
      async () => {
        try {
          const identity = getSubmitIdentity(viewer, submitAnonymously)
          // Main-process IPC avoids packaged file-renderer CORS restrictions during submission.
          if (submissionIdRef.current == null) {
            submissionIdRef.current = crypto.randomUUID()
          }
          const result = await window.api.feedback.submit({
            feedback: trimmed,
            upstreamConsent: true,
            submissionId: submissionIdRef.current,
            submitAnonymously,
            githubLogin: identity.githubLogin,
            githubEmail: identity.githubEmail,
            images: images.map((image) => ({ contentType: image.contentType, data: image.data }))
          })
          if (!result.ok) {
            reportSubmitError(
              new Error(`Feedback request failed: ${result.error}`),
              result.deliveryState === 'unknown'
            )
            return
          }
          submissionIdRef.current = null
          // Clear delivered text even after unmount, but preserve newer drafts; strip regenerated environment footers before comparing.
          if (
            stripClientEnvironmentFooter(useAppStore.getState().feedbackDraft.feedback).trim() ===
            userText
          ) {
            clearFeedbackDraft()
          }
          if (mountedRef.current) {
            // The dialog closes after delivery; report lost screenshots without implying they remain recoverable here.
            if (result.alreadySubmitted) {
              toast.success(
                t(
                  'product.feedbackNative.alreadySubmitted',
                  'The original submission was acknowledged; no duplicate was sent.'
                )
              )
            } else if (result.imagesFailure) {
              toast.warning(
                // Only 413 proves the size limit; other attachment refusals need different explanations.
                result.imagesFailure.status === FEEDBACK_PAYLOAD_TOO_LARGE_STATUS
                  ? t(
                      'auto.components.sidebar.SidebarFeedbackDialog.imagesRejected',
                      'Feedback sent. Your screenshots were too large to upload and were not included.'
                    )
                  : t(
                      'auto.components.sidebar.SidebarFeedbackDialog.imagesNotIncluded',
                      'Feedback sent. Your screenshots could not be uploaded and were not included.'
                    )
              )
            } else if (result.imagesDelivered === false) {
              toast.warning(
                t(
                  'auto.components.sidebar.SidebarFeedbackDialog.imagesNotDelivered',
                  'Feedback sent, but image delivery could not be confirmed.'
                )
              )
            } else {
              toast.success(
                t(
                  'auto.components.sidebar.SidebarFeedbackDialog.7a46c228b8',
                  'Thanks for the feedback.'
                )
              )
            }
            clearImages()
            onOpenChange(false)
          }
        } catch (err) {
          reportSubmitError(err, true)
        }
      },
      () => {
        if (mountedRef.current) {
          setIsSubmitting(false)
        }
      }
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        className="max-h-[calc(100vh-3rem)] overflow-y-auto scrollbar-sleek sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          feedbackTextareaRef.current?.focus()
        }}
        // Handle image paste across the dialog even without a textarea caret.
        onPaste={(event) => {
          const pasted = extractImageFilesFromDataTransfer(event.clipboardData)
          if (pasted.length === 0) {
            return
          }
          // Consume only attachable image pastes; rejection toasts must not cost co-pasted text.
          const reserved = getReservedImageCapacity()
          // An optimistic shrink may fail; let co-pasted text insert now rather than restore it later.
          if (
            hasAttachableFeedbackImage(pasted, reserved.count, reserved.bytes, {
              allowShrinking: event.clipboardData.getData('text/plain').length === 0
            })
          ) {
            event.preventDefault()
          }
          handleAddFiles(pasted)
        }}
        // Nested drag events need depth tracking so highlights persist until the pointer leaves the dialog.
        {...dragHandlers}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('auto.components.sidebar.SidebarFeedbackDialog.0eb643f07f', 'Send Feedback')}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t(
              'product.publicLinks.feedbackIntro',
              'For Orca Super-Agent feedback, open our GitHub Issues. Your draft is not automatically sent there.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-md border border-border/70 bg-muted/30 p-3">
          <div className="text-xs font-medium text-foreground">
            {t('product.publicLinks.feedbackWays', 'Product support and upstream community')}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={(event) => openHelpLink(GITHUB_ISSUES_URL, { event })}
            >
              <Github className="size-3.5" />
              {t('product.publicLinks.productIssues', 'Orca Super-Agent Issues')}
              <ExternalLink className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={(event) => openHelpLink(DISCORD_URL, { event })}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="size-3.5 fill-current">
                <path d="M20.317 4.369A19.791 19.791 0 0 0 15.885 3c-.191.328-.403.77-.553 1.116a18.27 18.27 0 0 0-5.098 0A12.64 12.64 0 0 0 9.68 3a19.736 19.736 0 0 0-4.433 1.369C2.444 8.479 1.69 12.488 2.067 16.44a19.912 19.912 0 0 0 5.427 2.744c.438-.598.828-1.23 1.164-1.89a12.95 12.95 0 0 1-1.833-.877c.154-.113.305-.231.45-.352a14.294 14.294 0 0 0 12.45 0c.146.12.296.239.45.352-.585.34-1.2.634-1.835.878.337.659.727 1.29 1.165 1.888a19.84 19.84 0 0 0 5.43-2.744c.442-4.579-.755-8.551-3.932-12.07ZM9.955 14.005c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.418 2.157-2.418 1.211 0 2.176 1.095 2.157 2.418 0 1.334-.955 2.419-2.157 2.419Zm4.09 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.418 2.157-2.418 1.211 0 2.176 1.095 2.157 2.418 0 1.334-.946 2.419-2.157 2.419Z" />
              </svg>
              {t('product.publicLinks.upstreamDiscord', 'Upstream Orca Discord')}
              <ExternalLink className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={(event) => openHelpLink(X_URL, { event })}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="size-3.5 fill-current">
                <path d="M18.901 1.153h3.68l-8.041 9.19L24 22.847h-7.406l-5.8-7.584-6.64 7.584H.474l8.6-9.83L0 1.153h7.594l5.243 6.932 6.064-6.932Zm-1.29 19.493h2.04L6.486 3.24H4.298l13.313 17.406Z" />
              </svg>
              {t('product.publicLinks.upstreamX', 'Upstream Orca X')}
              <ExternalLink className="size-3.5" />
            </Button>
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          {t(
            'product.publicLinks.upstreamFeedbackNotice',
            'The optional form below sends text, device information, and any selected identity or screenshots to the upstream Orca service at orca.dev. It is not the Orca Super-Agent issue tracker.'
          )}
        </p>
        <textarea
          ref={feedbackTextareaRef}
          value={feedback}
          onChange={(event) => setFeedbackDraft({ feedback: event.target.value })}
          placeholder={t(
            'auto.components.sidebar.SidebarFeedbackDialog.d46ddd66fc',
            'What could we improve?'
          )}
          rows={7}
          className="min-h-32 w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        />

        <SidebarFeedbackImageAttachments
          images={images}
          pendingCount={pendingImageReadCount}
          disabled={isSubmitting}
          isDragActive={isDragActive}
          onAddFiles={handleAddFiles}
          onRemove={handleRemoveImage}
        />

        <div className="min-h-9 rounded-md border border-border/70 bg-muted/30 px-3 py-2">
          {viewer ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                {t('auto.components.sidebar.SidebarFeedbackDialog.c9e5ea0791', 'GitHub:')}{' '}
                <span className="font-mono text-foreground">
                  {viewer.login}
                  {viewer.email ? ` (${viewer.email})` : ''}
                </span>
              </span>
              <label className="flex cursor-pointer items-center gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={submitAnonymously}
                  onChange={(event) =>
                    setFeedbackDraft({ submitAnonymously: event.target.checked })
                  }
                  className={cn(
                    'size-3.5 rounded border border-border bg-background align-middle',
                    'accent-foreground'
                  )}
                />
                {t(
                  'auto.components.sidebar.SidebarFeedbackDialog.5b120b9634',
                  'Submit anonymously'
                )}
              </label>
            </div>
          ) : isViewerLoading ? (
            <div className="text-xs text-muted-foreground">
              {t(
                'auto.components.sidebar.SidebarFeedbackDialog.d20439c560',
                'Checking GitHub identity…'
              )}
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              {t(
                'auto.components.sidebar.SidebarFeedbackDialog.8de03e23c5',
                'Submit with your typed feedback only, or connect `gh` to include GitHub identity.'
              )}
            </div>
          )}
        </div>
        <label className="flex cursor-pointer items-start gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            checked={upstreamConsent}
            disabled={isSubmitting}
            onChange={(event) => setUpstreamConsent(event.target.checked)}
            className="mt-0.5 size-3.5 accent-foreground"
          />
          {t(
            'product.publicLinks.upstreamFeedbackConsent',
            'I choose to send this feedback to the upstream Orca service.'
          )}
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            {t('auto.components.sidebar.SidebarFeedbackDialog.8bf619e4cf', 'Cancel')}
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            disabled={
              !upstreamConsent ||
              isSubmitting ||
              pendingImageReadCount > 0 ||
              stripClientEnvironmentFooter(feedback).trim() === ''
            }
          >
            {isSubmitting
              ? t('auto.components.sidebar.SidebarFeedbackDialog.69969ba364', 'Sending…')
              : t('product.publicLinks.sendUpstreamFeedback', 'Send to upstream Orca')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
