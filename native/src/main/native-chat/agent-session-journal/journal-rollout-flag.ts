import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  resolveProductRolloutFlag,
  type RolloutConfig,
  type RolloutFlagName
} from '../../updater/rollout/rollout-flags'

/** Before a writer starts, so the saved kill switches apply from the launch's first write. */
export function loadJournalRolloutConfig(): Promise<void> {
  return hasAppEnvironment() ? loadCachedRolloutConfig() : Promise.resolve()
}

/**
 * Product admission for this launch: no unverified campaign may enable a writer. Only
 * a registered independent product authority may lift a restriction; full-write fallback remains.
 */
export function journalRolloutFlagForLaunch(
  flag: RolloutFlagName,
  config = latestRolloutConfig()
): boolean {
  if (!hasAppEnvironment()) {
    return false
  }
  return resolveProductRolloutFlag(flag, {
    config,
    appVersion: getAppEnvironment().getVersion(),
    installId: null
  })
}

/** A block received while running moves a running writer too; reads work either way. */
export function watchJournalRolloutFlag(
  flag: RolloutFlagName,
  initial: boolean,
  apply: (enabled: boolean) => void
): () => void {
  let current = initial
  return onRolloutConfigReceived((config: RolloutConfig) => {
    const next = journalRolloutFlagForLaunch(flag, config)
    if (next !== current) {
      current = next
      apply(next)
    }
  })
}
