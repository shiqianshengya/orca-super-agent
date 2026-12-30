import { describe, expect, it, vi } from 'vitest'
import {
  ROLLOUT_FLAG_NAMES, resolveProductRolloutFlag, type RolloutConfig
} from './rollout-flags'
import { productRolloutCommandEnabled } from './product-rollout-authority'
import { launchMacMenuBarHost } from '../../tray/mac-menu-bar-host'
import { initializeSharedCodexServerRollout, sharedCodexServersEnabled } from '../../codex/app-server/shared-servers/codex-shared-server-rollout'

vi.mock('electron', () => ({ app: { getVersion: () => '1.4.291-rc.1' } }))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => process.cwd()
}))

describe('release-local product rollout admission', () => {
  it('rejects every unregistered on, off, default, and absent campaign state across all governed flags', () => {
    const releases = ['1.4.291', '1.4.291-rc.1', 'unknown']
    const states = ['on', 'off', 'default'] as const
    const ranges = [
      {}, { minVersion: '1.4.290' }, { maxVersion: '1.4.290' },
      { minVersion: '0.0.0', maxVersion: '99.0.0' }
    ]
    let checks = 0
    for (const flag of ROLLOUT_FLAG_NAMES) {
      for (const appVersion of releases) {
        for (const installId of [null, 'known-install']) {
          expect(resolveProductRolloutFlag(flag, { config: null, appVersion, installId })).toBe(false)
          checks++
          for (const state of states) {
            for (const range of ranges) {
              for (const percent of [0, 20, 100]) {
                const config: RolloutConfig = { [flag]: { state, percent, ...range } }
                expect(resolveProductRolloutFlag(flag, { config, appVersion, installId })).toBe(false)
                checks++
              }
            }
          }
        }
      }
    }
    expect(checks).toBe(5 * 3 * 2 * (1 + 3 * 4 * 3))
  })

  it('rejects old, absent and malformed writer admission requests without reopening the gate', () => {
    for (const value of [undefined, null, true, false, 0, 1, 'true', 'on', {}, { enabled: true }, []]) {
      expect(productRolloutCommandEnabled(value)).toBe(false)
    }
  })

  it('keeps the in-process menu fallback and preserves explicit Codex user preference', async () => {
    // This is a module-level decision test on Windows, not a live macOS menu event.
    expect(launchMacMenuBarHost('isolated-test')).toBe('in-process')
    await initializeSharedCodexServerRollout('1.4.291-rc.1', 'isolated-test')
    expect(sharedCodexServersEnabled({})).toBe(false)
    expect(sharedCodexServersEnabled({ experimentalSharedCodexServers: true, experimentalSharedCodexServersUserSet: true })).toBe(true)
    expect(sharedCodexServersEnabled({ experimentalSharedCodexServers: false, experimentalSharedCodexServersUserSet: true })).toBe(false)
  })
})
