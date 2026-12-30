import os from 'node:os'
import { createHash } from 'node:crypto'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { isTrustedUIRenderer } from '../ui'
import { translateMain } from '../../i18n/main-i18n'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readFeedbackImagesDelivered, validateFeedbackImages } from './feedback-image-attachments'
import type {
  FeedbackSubmitArgs,
  FeedbackSubmitResult
} from '../../../shared/feedback/feedback-submit-contract'
import {
  FEEDBACK_API_URL,
  postFeedback,
  type FeedbackDiagnosticBundleAttachment,
  type FeedbackSubmissionType,
  type FeedbackSubmitBody
} from './feedback-request'
import {
  admitUpstreamFeedback,
  confirmUpstreamFeedback,
  peekUpstreamAdmission,
  upstreamFeedbackIdentity,
  type UpstreamAdmission,
  type ExistingUpstreamAdmission,
  type UpstreamSubmissionIdentity
} from './upstream-feedback-ledger'

const FEEDBACK_ATTACHMENT_REQUEST_TIMEOUT_MS = 60_000
const MAX_UPSTREAM_TEXT_LENGTH = 64_000
const pendingUpstreamFeedback = new Set<number>()

type InternalFeedbackSubmitArgs = FeedbackSubmitArgs & {
  submissionType: FeedbackSubmissionType
  diagnosticBundle?: FeedbackDiagnosticBundleAttachment
}

export type UpstreamFeedbackIntent = {
  readonly identity: UpstreamSubmissionIdentity
  readonly localAlreadyAccepted?: true
  // Only deterministic, local reconstruction of exact already-sent bytes. Do not
  // recollect diagnostics, make network calls, or create a new request here.
  readonly confirmationBodies?: () =>
    | readonly FeedbackSubmitBody[]
    | Promise<readonly FeedbackSubmitBody[]>
  readonly buildBody: () => FeedbackSubmitBody | Promise<FeedbackSubmitBody>
}

export function upstreamContentIdentity(text: string): string {
  return upstreamFeedbackIdentity('content', text.replace(/\r\n?/g, '\n').trim())
}

export function validUpstreamSubmissionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
}

// Identity and build/OS information are assembled only by main.
export function buildUpstreamFeedbackBody(args: InternalFeedbackSubmitArgs): FeedbackSubmitBody {
  const identity = args.submitAnonymously
    ? { githubLogin: null, githubEmail: null }
    : { githubLogin: args.githubLogin, githubEmail: args.githubEmail }
  return {
    feedback: args.feedback,
    submissionType: args.submissionType,
    ...identity,
    appVersion: app.getVersion(),
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    ...(args.submissionType === 'crash' && args.diagnosticBundle
      ? { diagnosticBundle: args.diagnosticBundle }
      : {}),
    ...(args.submissionType !== 'crash' && args.images?.length ? { images: args.images } : {})
  }
}

function feedbackDenied(): FeedbackSubmitResult {
  return {
    ok: false,
    status: null,
    error: 'Upstream feedback was not authorized.',
    deliveryState: 'not-sent'
  }
}

function deliveryUnknown(status: number | null = null): FeedbackSubmitResult {
  return {
    ok: false,
    status,
    error: 'Upstream delivery is unknown. The original submission is locked; do not resend.',
    deliveryState: 'unknown'
  }
}

function ambiguousOriginal(): FeedbackSubmitResult {
  return {
    ok: false,
    status: null,
    error:
      'A prior submission matches this draft, but the exact original payload is not acknowledged. This draft was not sent; retain it and do not resend the original.',
    deliveryState: 'unknown'
  }
}

function existingResult(state: ExistingUpstreamAdmission): FeedbackSubmitResult {
  if (state === 'confirmed') {
    return { ok: true, alreadySubmitted: true }
  }
  return state === 'ambiguous' ? ambiguousOriginal() : deliveryUnknown()
}

function snapshotUpstreamFeedback(value: unknown): FeedbackSubmitArgs | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const args = value as Record<string, unknown>
  if (
    args.upstreamConsent !== true ||
    typeof args.feedback !== 'string' ||
    !args.feedback.trim() ||
    args.feedback.length > MAX_UPSTREAM_TEXT_LENGTH ||
    (args.submissionId !== undefined && !validUpstreamSubmissionId(args.submissionId)) ||
    (args.submitAnonymously !== undefined && typeof args.submitAnonymously !== 'boolean') ||
    (args.githubLogin !== null &&
      (typeof args.githubLogin !== 'string' || args.githubLogin.length > 256)) ||
    (args.githubEmail !== null &&
      (typeof args.githubEmail !== 'string' || args.githubEmail.length > 512)) ||
    (args.images !== undefined && validateFeedbackImages(args.images) !== null)
  ) {
    return null
  }
  const images = args.images as FeedbackSubmitArgs['images']
  return {
    feedback: args.feedback,
    submissionId: args.submissionId as string | undefined,
    submitAnonymously: args.submitAnonymously,
    githubLogin: args.githubLogin,
    githubEmail: args.githubEmail,
    ...(images
      ? {
          images: images.map((image) => ({
            contentType: image.contentType,
            data: new Uint8Array(image.data)
          }))
        }
      : {})
  }
}

function fingerprint(body: FeedbackSubmitBody): string {
  const { diagnosticBundle, images, ...text } = body
  const hash = createHash('sha256')
    .update(FEEDBACK_API_URL)
    .update('\0')
    .update(JSON.stringify(text))
  if (diagnosticBundle) {
    const { content, ...metadata } = diagnosticBundle
    hash.update('\0diagnostic\0').update(JSON.stringify(metadata)).update('\0').update(content)
  }
  for (const image of images ?? []) {
    hash
      .update('\0image\0')
      .update(JSON.stringify([image.contentType, image.data.byteLength]))
      .update('\0')
      .update(image.data)
  }
  return hash.digest('hex')
}

function confirmationDetails(body: FeedbackSubmitBody): string {
  const count = body.images?.length ?? 0
  const imageBytes = body.images?.reduce((sum, image) => sum + image.data.byteLength, 0) ?? 0
  const preview = JSON.stringify(body.feedback.slice(0, 2000))
  const identity =
    body.githubLogin === null && body.githubEmail === null
      ? translateMain(
          'product.feedbackNative.anonymous',
          'Anonymous: GitHub login and email are not sent.'
        )
      : JSON.stringify({ githubLogin: body.githubLogin, githubEmail: body.githubEmail })
  return [
    FEEDBACK_API_URL,
    translateMain(
      'product.feedbackNative.device',
      'App version, operating system details and architecture will be sent.'
    ),
    translateMain('product.feedbackNative.text', 'Text characters:') + ' ' + body.feedback.length,
    translateMain('product.feedbackNative.images', 'Attached images / total bytes:') +
      ' ' +
      count +
      ' / ' +
      imageBytes,
    ...(body.diagnosticBundle
      ? [
          translateMain(
            'product.crashNative.diagnostics',
            'The complete redacted diagnostic log bundle (not fully displayed) will also be sent. Bytes / spans:'
          ) +
            ' ' +
            body.diagnosticBundle.bytes +
            ' / ' +
            body.diagnosticBundle.spanCount
        ]
      : []),
    identity,
    ...(body.feedback.length > 2000
      ? [
          translateMain(
            'product.feedbackNative.previewNotice',
            'Long text: only the first 2000 UTF-16 code units are shown here. Entire original text will be sent if you approve.'
          )
        ]
      : []),
    preview
  ].join('\n')
}

/** Only this shared main-frame consent and durable one-shot path may send upstream feedback. */
export async function submitAuthorizedUpstreamFeedback(
  event: IpcMainInvokeEvent,
  prepare: () => UpstreamFeedbackIntent | null | Promise<UpstreamFeedbackIntent | null>
): Promise<FeedbackSubmitResult> {
  let admitted = false
  try {
    const sender = event.sender
    const frame = event.senderFrame
    const owner = BrowserWindow.fromWebContents(sender)
    if (
      !frame ||
      !owner ||
      owner.isDestroyed() ||
      !owner.isVisible() ||
      owner.webContents !== sender ||
      !isTrustedUIRenderer(sender) ||
      frame !== sender.mainFrame ||
      pendingUpstreamFeedback.has(sender.id)
    ) {
      return feedbackDenied()
    }
    const originalUrl = sender.getURL()
    const senderId = sender.id
    let revoked = false
    const revoke = (): void => {
      revoked = true
    }
    const current = (): boolean =>
      !revoked &&
      !sender.isDestroyed() &&
      !owner.isDestroyed() &&
      owner.isVisible() &&
      BrowserWindow.fromWebContents(sender) === owner &&
      owner.webContents === sender &&
      sender.id === senderId &&
      sender.getURL() === originalUrl &&
      sender.mainFrame === frame &&
      event.senderFrame === frame &&
      isTrustedUIRenderer(sender)

    pendingUpstreamFeedback.add(senderId)
    sender.once('did-start-navigation', revoke)
    sender.once('render-process-gone', revoke)
    sender.once('destroyed', revoke)
    try {
      const intent = await prepare()
      if (!intent || !current()) {
        return feedbackDenied()
      }
      // A repeat must not recollect attachments or open a fresh consent prompt.
      const userDataPath = getCanonicalUserDataPath()
      const original = { primary: intent.identity.primary, aliases: [...intent.identity.aliases] }
      let previous: ReturnType<typeof peekUpstreamAdmission>
      try {
        previous = peekUpstreamAdmission(userDataPath, original)
      } catch {
        return deliveryUnknown()
      }
      if (previous === 'verify-confirmed') {
        if (!intent.confirmationBodies) {
          return ambiguousOriginal()
        }
        const candidates = await intent.confirmationBodies()
        if (!current() || getCanonicalUserDataPath() !== userDataPath || candidates.length > 2) {
          return ambiguousOriginal()
        }
        for (const candidate of candidates) {
          const exact = {
            primary: original.primary,
            aliases: [...original.aliases, upstreamContentIdentity(candidate.feedback)]
          }
          try {
            const state = peekUpstreamAdmission(userDataPath, exact, fingerprint(candidate))
            if (state === 'confirmed') {
              return existingResult(state)
            }
            if (state === 'unknown') {
              return deliveryUnknown()
            }
          } catch {
            return deliveryUnknown()
          }
        }
        return ambiguousOriginal()
      }
      if (previous) {
        return existingResult(previous)
      }
      if (intent.localAlreadyAccepted) {
        // A pre-ledger crash status is not proof of these selected notes or attachments.
        return ambiguousOriginal()
      }
      const body = await intent.buildBody()
      if (!current() || getCanonicalUserDataPath() !== userDataPath) {
        return feedbackDenied()
      }
      const digest = fingerprint(body)
      const identity = {
        primary: original.primary,
        aliases: [...original.aliases, upstreamContentIdentity(body.feedback)]
      }
      const decision = await dialog.showMessageBox(owner, {
        type: 'warning',
        title: translateMain('product.feedbackNative.title', 'Third-party feedback confirmation'),
        message:
          body.submissionType === 'crash'
            ? translateMain(
                'product.crashNative.message',
                'Send this crash report to upstream Orca (orca.dev), not to Orca Super-Agent?'
              )
            : translateMain(
                'product.feedbackNative.message',
                'Send feedback to upstream Orca (orca.dev), not to Orca Super-Agent?'
              ),
        detail: confirmationDetails(body),
        buttons: [
          translateMain('product.feedbackNative.cancel', 'Cancel'),
          translateMain('product.feedbackNative.send', 'Send to upstream Orca')
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      if (
        decision.response !== 1 ||
        !current() ||
        getCanonicalUserDataPath() !== userDataPath ||
        fingerprint(body) !== digest
      ) {
        return feedbackDenied()
      }
      let admission: UpstreamAdmission
      try {
        // Cross-process durable admission precedes the only transport call. Losing its result
        // or receiving an HTTP error never proves absence of the remote effect.
        admission = admitUpstreamFeedback(userDataPath, identity, digest)
      } catch {
        return deliveryUnknown()
      }
      if (admission.state !== 'admitted') {
        return existingResult(admission.state)
      }
      admitted = true
      if (!current() || getCanonicalUserDataPath() !== userDataPath) {
        return deliveryUnknown()
      }
      let imagesDelivered = true
      const response = await postFeedback(
        body,
        body.images?.length || body.diagnosticBundle
          ? FEEDBACK_ATTACHMENT_REQUEST_TIMEOUT_MS
          : undefined,
        body.images?.length
          ? async (nextResponse) => {
              imagesDelivered = nextResponse.ok && (await readFeedbackImagesDelivered(nextResponse))
            }
          : undefined
      )
      if (!response.ok) {
        return deliveryUnknown(response.status)
      }
      // A 2xx is the service's acceptance, not proof of downstream human delivery.
      confirmUpstreamFeedback(userDataPath, admission)
      return { ok: true, ...(body.images?.length ? { imagesDelivered } : {}) }
    } finally {
      pendingUpstreamFeedback.delete(senderId)
      sender.removeListener('did-start-navigation', revoke)
      sender.removeListener('render-process-gone', revoke)
      sender.removeListener('destroyed', revoke)
    }
  } catch {
    return admitted ? deliveryUnknown() : feedbackDenied()
  }
}

export function registerFeedbackHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('feedback:submit')
  }
  ipc.handle('feedback:submit', (event, value: unknown): Promise<FeedbackSubmitResult> =>
    submitAuthorizedUpstreamFeedback(event, () => {
      const args = snapshotUpstreamFeedback(value)
      if (!args) {
        return null
      }
      const buildBody = () => buildUpstreamFeedbackBody({ ...args, submissionType: 'feedback' })
      return {
        identity: {
          primary: args.submissionId
            ? upstreamFeedbackIdentity('draft', args.submissionId.toLowerCase())
            : null,
          aliases: [upstreamContentIdentity(args.feedback)]
        },
        buildBody,
        confirmationBodies: () => [buildBody()]
      }
    })
  )
}
