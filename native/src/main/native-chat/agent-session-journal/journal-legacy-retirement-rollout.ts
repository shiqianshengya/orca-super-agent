import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  resolveProductRolloutFlag,
  rolloutInstallId
} from '../../updater/rollout/rollout-flags'

const FLAG = 'legacy-journal-delete'

/**
 * Whether this install deletes the old journal once the content proof shows the store holds all of
 * it: off unless an independently enrolled product rollout authority qualifies the
 * operation. Read again before deletion, so a restriction received mid-run still holds. A
 * headless host has no enrolled authority and keeps the file.
 */
export function legacyJournalRetirementDeletes(config = latestRolloutConfig()): boolean {
  const installId = rolloutInstallId()
  // Irreversible: an `on` that names no share admits nobody, rather than everyone.
  if (!hasAppEnvironment() || !installId || config?.[FLAG]?.percent === undefined) {
    return false
  }
  return resolveProductRolloutFlag(FLAG, {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId
  })
}
