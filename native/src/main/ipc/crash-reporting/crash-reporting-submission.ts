import os from 'node:os'
import { app, type IpcMainInvokeEvent } from 'electron'
import type { CrashReportDiagnosticBundle } from '../../../shared/crash-reporting/crash-reporting-diagnostic-bundle'
import { sanitizeCrashReportString } from '../../../shared/crash-reporting/crash-report-redaction'
import {
  type CrashReportRecord,
  type CrashReportSubmitArgs,
  type CrashReportSubmitResult,
  MAX_USER_NOTES_LENGTH,
  formatCrashReportText,
  formatUncapturedCrashReportText
} from '../../../shared/crash-reporting/crash-reporting'
import type { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import {
  type CrashDiagnosticBundleAttachment,
  prepareCrashDiagnosticBundle,
  resolveSubmittedDiagnosticBundle
} from '../../crash-reporting/reports/crash-feedback-diagnostic-bundle'
import {
  getRequestedCrashReport,
  inFlightSubmissions,
  rememberSubmittedReportId,
  submittedReportIds
} from './crash-reporting-sendable-reports'
import {
  buildUpstreamFeedbackBody,
  submitAuthorizedUpstreamFeedback,
  upstreamContentIdentity,
  validUpstreamSubmissionId
} from '../feedback/feedback'
import { upstreamFeedbackIdentity } from '../feedback/upstream-feedback-ledger'

export function buildUncapturedCrashReportText(
  notes: string | undefined,
  diagnosticBundle?: CrashReportDiagnosticBundle
): string {
  return formatUncapturedCrashReportText(
    {
      createdAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      platform: os.platform(),
      osRelease: os.release(),
      arch: os.arch(),
      electronVersion: process.versions.electron ?? 'unknown',
      chromeVersion: process.versions.chrome ?? 'unknown'
    },
    notes,
    diagnosticBundle
  )
}

function snapshotCrashArgs(value: unknown): CrashReportSubmitArgs | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const args = value as Record<string, unknown>
  if (
    args.upstreamConsent !== true ||
    (args.reportId !== undefined &&
      (typeof args.reportId !== 'string' || !args.reportId || args.reportId.length > 128)) ||
    (args.submissionId !== undefined && !validUpstreamSubmissionId(args.submissionId)) ||
    (args.notes !== undefined &&
      (typeof args.notes !== 'string' || args.notes.length > MAX_USER_NOTES_LENGTH * 2)) ||
    (args.includeDiagnosticLogs !== undefined && typeof args.includeDiagnosticLogs !== 'boolean') ||
    (args.submitAnonymously !== undefined && typeof args.submitAnonymously !== 'boolean') ||
    (args.githubLogin !== null &&
      (typeof args.githubLogin !== 'string' || args.githubLogin.length > 256)) ||
    (args.githubEmail !== null &&
      (typeof args.githubEmail !== 'string' || args.githubEmail.length > 512))
  ) {
    return null
  }
  return {
    upstreamConsent: true,
    reportId: args.reportId as string | undefined,
    submissionId: args.submissionId as string | undefined,
    notes: args.notes as string | undefined,
    includeDiagnosticLogs: args.includeDiagnosticLogs as boolean | undefined,
    submitAnonymously: args.submitAnonymously as boolean | undefined,
    githubLogin: args.githubLogin,
    githubEmail: args.githubEmail
  }
}

export async function submitCrashReport(
  store: CrashReportStore,
  event: IpcMainInvokeEvent,
  value: unknown
): Promise<CrashReportSubmitResult> {
  const local: {
    report: CrashReportRecord | null
    upload?: CrashDiagnosticBundleAttachment
    heldId?: string
  } = { report: null }
  try {
    const result = await submitAuthorizedUpstreamFeedback(event, async () => {
      const args = snapshotCrashArgs(value)
      if (!args) {
        return null
      }
      local.report = await getRequestedCrashReport(store, args)
      const report = local.report
      // An unknown explicit ID is not an authorization to send an uncaptured report.
      if (args.reportId && !report) {
        return null
      }
      const localAlreadyAccepted = Boolean(
        report && (report.status === 'sent' || submittedReportIds.has(report.id))
      )
      if (report) {
        if (
          (!localAlreadyAccepted && report.status !== 'pending' && report.status !== 'dismissed') ||
          inFlightSubmissions.has(report.id)
        ) {
          return null
        }
        inFlightSubmissions.add(report.id)
        local.heldId = report.id
      }
      const textWithoutAttachment = report
        ? formatCrashReportText(report, args.notes)
        : buildUncapturedCrashReportText(args.notes)
      // Original captured ID or renderer draft is a strong identity. A note/body match
      // alone is only a conservative replay fence, never acknowledgement of another payload.
      const primary = report
        ? upstreamFeedbackIdentity('captured-crash', report.id)
        : args.submissionId
          ? upstreamFeedbackIdentity('draft', args.submissionId.toLowerCase())
          : null
      const aliases = [upstreamContentIdentity(textWithoutAttachment)]
      if (!report) {
        aliases.push(
          upstreamFeedbackIdentity(
            'uncaptured-crash',
            sanitizeCrashReportString(args.notes ?? '', MAX_USER_NOTES_LENGTH * 2).trim()
          )
        )
      }
      const bodyFor = (
        record: CrashReportRecord | null,
        attachment: CrashDiagnosticBundleAttachment
      ) =>
        buildUpstreamFeedbackBody({
          feedback: record
            ? formatCrashReportText(record, args.notes, attachment.diagnosticBundle)
            : buildUncapturedCrashReportText(args.notes, attachment.diagnosticBundle),
          submissionType: 'crash',
          submitAnonymously: args.submitAnonymously,
          githubLogin: args.githubLogin,
          githubEmail: args.githubEmail,
          ...(attachment.feedbackDiagnosticBundle
            ? { diagnosticBundle: attachment.feedbackDiagnosticBundle }
            : {})
        })
      return {
        identity: { primary, aliases },
        ...(localAlreadyAccepted ? { localAlreadyAccepted: true as const } : {}),
        // Reconstruct only deterministic no-log captured bodies. A later local "sent"
        // state can compare with the two legal original lifecycle statuses, but the stored
        // full original body digest must match one exactly. Never recollect old logs.
        ...(report && args.includeDiagnosticLogs !== true
          ? {
              async confirmationBodies() {
                const attachment = await prepareCrashDiagnosticBundle(false)
                const statuses =
                  report.status === 'sent' ? (['pending', 'dismissed'] as const) : [report.status]
                return statuses.map((status) => bodyFor({ ...report, status }, attachment))
              }
            }
          : {}),
        async buildBody() {
          local.upload = await prepareCrashDiagnosticBundle(
            args.includeDiagnosticLogs === true,
            report?.reason === 'main-thread-hang' && typeof report.details.captureId === 'string'
              ? report.details.captureId
              : undefined
          )
          return bodyFor(report, local.upload)
        }
      }
    })
    const report = local.report
    const diagnosticBundle = local.upload
      ? resolveSubmittedDiagnosticBundle(local.upload, result)
      : undefined
    if (!result.ok) {
      return {
        ok: false,
        status: result.status,
        error: result.error,
        deliveryState: result.deliveryState,
        report,
        ...(diagnosticBundle ? { diagnosticBundle } : {})
      }
    }
    if (!report) {
      return {
        ok: true,
        report: null,
        ...(result.alreadySubmitted ? { alreadySubmitted: true } : {}),
        ...(diagnosticBundle ? { diagnosticBundle } : {})
      }
    }
    // A confirmed durable submission must remain a no-op even if this secondary
    // crash-report UI state cannot be persisted.
    rememberSubmittedReportId(report.id)
    try {
      const sent =
        report.status === 'sent'
          ? report
          : report.status === 'dismissed'
            ? await store.markDismissedSent(report.id)
            : await store.markSent(report.id)
      return {
        ok: true,
        report: sent ?? { ...report, status: 'sent' },
        ...(result.alreadySubmitted ? { alreadySubmitted: true } : {}),
        ...(diagnosticBundle ? { diagnosticBundle } : {})
      }
    } catch (error) {
      console.error('[crash-reporting] Failed to mark confirmed crash report sent:', error)
      return {
        ok: true,
        report: { ...report, status: 'sent' },
        ...(result.alreadySubmitted ? { alreadySubmitted: true } : {}),
        ...(diagnosticBundle ? { diagnosticBundle } : {})
      }
    }
  } finally {
    if (local.heldId) {
      inFlightSubmissions.delete(local.heldId)
    }
  }
}
