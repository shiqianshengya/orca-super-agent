import { describe, expect, it, vi } from 'vitest'
import {
  getDefaultAgentCapabilitySetupSelection,
  hasCurrentSkillObservation,
  isAgentCapabilityReadinessComplete,
  type AgentCapabilityReadiness
} from './agent-capability-setup-status'

// The pure state transforms are used by the real setup hook. Do not read actual
// installed skills/configuration from a unit test.
vi.mock('@/hooks/skills/discovery/useInstalledAgentSkills', () => ({
  GLOBAL_AGENT_SKILL_SOURCE_KINDS: [],
  useInstalledAgentSkill: vi.fn()
}))
vi.mock('@/hooks/skills/runtime/use-onboarding-skill-runtime', () => ({
  useOnboardingSkillRuntime: vi.fn()
}))

const readiness: AgentCapabilityReadiness = {
  browserUseSkillInstalled: true,
  browserUseSkillLoading: false,
  browserUseSkillUnknown: false,
  computerUseSkillInstalled: true,
  computerUseSkillLoading: false,
  computerUseSkillUnknown: false,
  computerUseReady: true,
  computerUseChecking: false,
  computerUseUnavailable: false,
  orchestrationSkillInstalled: true,
  orchestrationSkillLoading: false,
  orchestrationSkillUnknown: false
}
describe('current installed skill evidence and supplement defaults', () => {
  it('does not treat an incomplete, failed or unreadable scan as current evidence', () => {
    for (const settled of [true, false]) {
      for (const loading of [true, false]) {
        for (const installedUnverifiable of [true, false]) {
          for (const error of [null, 'failed']) {
            for (const installed of [true, false]) {
              expect(
                hasCurrentSkillObservation({
                  settled,
                  loading,
                  installedUnverifiable,
                  error,
                  installed
                })
              ).toBe(settled && !loading && !installedUnverifiable && error === null)
            }
          }
        }
      }
    }
  })
  it('selects only known missing, permitted skills; installed and unknown are not selected', () => {
    expect(getDefaultAgentCapabilitySetupSelection(readiness)).toEqual({
      browserUse: false,
      computerUse: false,
      orchestration: false,
      linearTickets: false
    })
    expect(
      getDefaultAgentCapabilitySetupSelection({
        ...readiness,
        browserUseSkillInstalled: false,
        orchestrationSkillInstalled: false,
        orchestrationSkillUnknown: true
      })
    ).toEqual({ browserUse: true, computerUse: false, orchestration: false, linearTickets: false })
    expect(
      isAgentCapabilityReadinessComplete({ ...readiness, orchestrationSkillUnknown: true })
    ).toBe(false)
    expect(
      getDefaultAgentCapabilitySetupSelection({
        ...readiness,
        browserUseBlocked: true,
        computerUseBlocked: true,
        browserUseSkillInstalled: false,
        computerUseSkillInstalled: false
      })
    ).toEqual({ browserUse: false, computerUse: false, orchestration: false, linearTickets: false })
  })
})
