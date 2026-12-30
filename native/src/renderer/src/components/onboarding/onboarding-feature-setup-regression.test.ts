import { describe, expect, it, vi } from 'vitest'
import { BROWSER_USE_ENABLED_STORAGE_KEY } from '@/lib/browser/browser-use-setup-state'
import {
  ORCHESTRATION_ENABLED_STORAGE_KEY,
  ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY
} from '@/components/orchestration/setup/orchestration-setup-state'
import {
  onboardingFeatureSetupSkillNames,
  runOnboardingFeatureSetup,
  type OnboardingFeatureSetupDeps,
  type OnboardingFeatureSetupSelection
} from './onboarding-feature-setup'

function fixture(initial: Record<string, string> = {}) {
  const storage = new Map(Object.entries(initial))
  const deps = {
    getComputerUsePermissionStatus: vi.fn(async () => ({
      platform: 'win32' as const,
      helperAppPath: null,
      helperUnavailableReason: 'Windows helper unavailable',
      permissions: []
    })),
    openComputerUsePermissionSetup: vi.fn(async () => ({
      platform: 'win32' as const,
      helperAppPath: null,
      openedSettings: false,
      launchedHelper: false
    })),
    setStorageItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    removeStorageItem: vi.fn((key: string) => storage.delete(key)),
    notifyOrchestrationStateChanged: vi.fn()
  } satisfies OnboardingFeatureSetupDeps
  return { storage, deps }
}

const keys = [BROWSER_USE_ENABLED_STORAGE_KEY, ORCHESTRATION_ENABLED_STORAGE_KEY] as const
const ids = ['browserUse', 'computerUse', 'orchestration', 'linearTickets'] as const
const allSelections = Array.from(
  { length: 16 },
  (_, mask) =>
    Object.fromEntries(
      ids.map((id, bit) => [id, Boolean(mask & (1 << bit))])
    ) as OnboardingFeatureSetupSelection
)

describe('onboarding supplement installation does not disable unselected features', () => {
  it('preserves the installed orchestration setup when adding only browser skill', async () => {
    const { storage, deps } = fixture({ [keys[1]]: '1' })
    const selection = {
      browserUse: true,
      orchestration: false,
      computerUse: false,
      linearTickets: false
    }
    const result = await runOnboardingFeatureSetup(selection, deps)
    expect(result.skillNames).toEqual(['orca-cli'])
    expect(storage.get(keys[1])).toBe('1')
    expect(deps.setStorageItem.mock.calls).not.toContainEqual([keys[1], '0'])
    expect(deps.getComputerUsePermissionStatus).not.toHaveBeenCalled()
  })

  it('preserves the installed browser setup when adding orchestration', async () => {
    const { storage, deps } = fixture({ [keys[0]]: '1' })
    await runOnboardingFeatureSetup(
      { browserUse: false, orchestration: true, computerUse: false, linearTickets: false },
      deps
    )
    expect(storage.get(keys[0])).toBe('1')
  })

  it.each(allSelections)(
    'never turns unselected installations into permission changes (%o)',
    async (selection) => {
      for (const browser of [undefined, '0', '1']) {
        for (const orchestration of [undefined, '0', '1']) {
          const initial = {
            ...(browser === undefined ? {} : { [keys[0]]: browser }),
            ...(orchestration === undefined ? {} : { [keys[1]]: orchestration }),
            [ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY]: '1'
          }
          const { storage, deps } = fixture(initial)
          const result = await runOnboardingFeatureSetup(selection, deps)
          expect(result.skillNames).toEqual(onboardingFeatureSetupSkillNames(selection))
          expect(storage.get(keys[0])).toBe(selection.browserUse ? '1' : browser)
          expect(storage.get(keys[1])).toBe(selection.orchestration ? '1' : orchestration)
          expect(storage.get(ORCHESTRATION_SETUP_DISMISSED_STORAGE_KEY)).toBe(
            selection.orchestration ? undefined : '1'
          )
          expect(deps.getComputerUsePermissionStatus).toHaveBeenCalledTimes(
            selection.computerUse ? 1 : 0
          )
          expect(deps.openComputerUsePermissionSetup).not.toHaveBeenCalled()
          expect(result.computerUsePermissionsOpened).toBe(false)
          if (selection.computerUse) {
            expect(result.warnings).toEqual([
              { featureId: 'computerUse', message: 'Windows helper unavailable' }
            ])
          }
        }
      }
    }
  )
})
