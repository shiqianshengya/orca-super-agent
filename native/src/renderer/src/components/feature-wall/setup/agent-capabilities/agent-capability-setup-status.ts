import { useCallback, useMemo } from 'react'
import type {
  OnboardingFeatureSetupId,
  OnboardingFeatureSetupSelection
} from '../../../onboarding/onboarding-feature-setup'
import {
  COMPUTER_USE_SKILL_NAME,
  ORCA_CLI_SKILL_NAME,
  ORCHESTRATION_SKILL_NAME
} from '@/lib/skills/installation/agent-feature-skill-names'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkill,
  type InstalledAgentSkillState
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useOnboardingSkillRuntime } from '@/hooks/skills/runtime/use-onboarding-skill-runtime'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isAgentCapabilitiesDone } from '../feature-wall-setup-progress'
import { useComputerUsePermissionStatus } from './use-computer-use-permission-status'

export type AgentCapabilityInstallStatusTone =
  | 'ready'
  | 'pending'
  | 'checking'
  | 'error'
  | 'unavailable'

export type AgentCapabilityInstallStatus = {
  label: string
  tone: AgentCapabilityInstallStatusTone
  installed?: boolean
}

export type AgentCapabilityReadiness = {
  browserUseBlocked?: boolean
  browserUseSkillInstalled: boolean
  browserUseSkillLoading: boolean
  browserUseSkillUnknown: boolean
  computerUseBlocked?: boolean
  computerUseSkillInstalled: boolean
  computerUseSkillLoading: boolean
  computerUseSkillUnknown: boolean
  computerUseReady: boolean
  computerUseChecking: boolean
  computerUseUnavailable: boolean
  orchestrationSkillInstalled: boolean
  orchestrationSkillLoading: boolean
  orchestrationSkillUnknown: boolean
}

export type AgentCapabilitySetupStatus = {
  readiness: AgentCapabilityReadiness
  installStatus: Record<OnboardingFeatureSetupId, AgentCapabilityInstallStatus>
  refresh: () => Promise<void>
}

type SkillEvidence = Pick<
  InstalledAgentSkillState,
  'settled' | 'installed' | 'installedUnverifiable' | 'error' | 'loading'
>

// Absent is different from an unresolved, unreadable, stale or failed scan.
export function hasCurrentSkillObservation(skill: SkillEvidence): boolean {
  return skill.settled && !skill.loading && !skill.installedUnverifiable && skill.error === null
}

export function useAgentCapabilitySetupStatus(
  computerUseBlocked: boolean,
  browserUseBlocked = false
): AgentCapabilitySetupStatus {
  const activeSkillRuntime = useOnboardingSkillRuntime()
  const skillOptions = {
    enabled: activeSkillRuntime.enabled,
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    runtimeTarget: activeSkillRuntime.discoveryRuntimeTarget,
    agent: activeSkillRuntime.agent,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  }
  const browserUseSkill = useInstalledAgentSkill(ORCA_CLI_SKILL_NAME, {
    ...skillOptions,
    enabled: skillOptions.enabled && !browserUseBlocked
  })
  const computerUseSkill = useInstalledAgentSkill(COMPUTER_USE_SKILL_NAME, {
    ...skillOptions,
    enabled: skillOptions.enabled && !computerUseBlocked
  })
  const orchestrationSkill = useInstalledAgentSkill(ORCHESTRATION_SKILL_NAME, skillOptions)
  const computerUsePermissionStatus = useComputerUsePermissionStatus(
    !computerUseBlocked && computerUseSkill.installed
  )
  const readiness: AgentCapabilityReadiness = useMemo(
    () => ({
      browserUseBlocked,
      browserUseSkillInstalled:
        hasCurrentSkillObservation(browserUseSkill) && browserUseSkill.installed,
      browserUseSkillLoading: browserUseSkill.loading,
      browserUseSkillUnknown: !hasCurrentSkillObservation(browserUseSkill),
      computerUseBlocked,
      computerUseSkillInstalled:
        hasCurrentSkillObservation(computerUseSkill) && computerUseSkill.installed,
      computerUseSkillLoading: computerUseSkill.loading,
      computerUseSkillUnknown: !hasCurrentSkillObservation(computerUseSkill),
      computerUseReady: computerUsePermissionStatus.ready,
      computerUseChecking: computerUsePermissionStatus.checking,
      computerUseUnavailable: computerUsePermissionStatus.unavailableReason !== null,
      orchestrationSkillInstalled:
        hasCurrentSkillObservation(orchestrationSkill) && orchestrationSkill.installed,
      orchestrationSkillLoading: orchestrationSkill.loading,
      orchestrationSkillUnknown: !hasCurrentSkillObservation(orchestrationSkill)
    }),
    [
      browserUseBlocked,
      browserUseSkill,
      computerUseBlocked,
      computerUsePermissionStatus.checking,
      computerUsePermissionStatus.ready,
      computerUsePermissionStatus.unavailableReason,
      computerUseSkill,
      orchestrationSkill
    ]
  )

  const installStatus = useMemo(
    () => ({
      browserUse: getSkillInstallStatus(browserUseSkill),
      computerUse: getComputerUseInstallStatus(computerUseSkill, computerUsePermissionStatus),
      orchestration: getSkillInstallStatus(orchestrationSkill),
      // Retain the selection field without offering Linear installation in the generic feature wall.
      linearTickets: getFeatureWallExcludedLinearTicketsStatus()
    }),
    [browserUseSkill, computerUsePermissionStatus, computerUseSkill, orchestrationSkill]
  )

  const refreshBrowser = browserUseSkill.refresh
  const refreshComputer = computerUseSkill.refresh
  const refreshOrchestration = orchestrationSkill.refresh
  const refresh = useCallback(async () => {
    await Promise.allSettled([refreshBrowser(), refreshComputer(), refreshOrchestration()])
  }, [refreshBrowser, refreshComputer, refreshOrchestration])
  return { readiness, installStatus, refresh }
}

export function getDefaultAgentCapabilitySetupSelection(
  readiness: AgentCapabilityReadiness
): OnboardingFeatureSetupSelection {
  return {
    browserUse:
      !readiness.browserUseBlocked &&
      !readiness.browserUseSkillUnknown &&
      !readiness.browserUseSkillInstalled,
    // Keep Computer Use selected when OS permission still needs action, even if its skill is installed.
    computerUse:
      !readiness.computerUseBlocked &&
      !readiness.computerUseSkillUnknown &&
      (!readiness.computerUseSkillInstalled ||
        (!readiness.computerUseReady && !readiness.computerUseUnavailable)),
    orchestration: !readiness.orchestrationSkillUnknown && !readiness.orchestrationSkillInstalled,
    linearTickets: false
  }
}

export function isAgentCapabilityReadinessChecking(readiness: AgentCapabilityReadiness): boolean {
  return (
    (!readiness.browserUseBlocked && readiness.browserUseSkillLoading) ||
    (!readiness.computerUseBlocked &&
      (readiness.computerUseSkillLoading ||
        (readiness.computerUseSkillInstalled && readiness.computerUseChecking))) ||
    readiness.orchestrationSkillLoading
  )
}

export function isAgentCapabilityReadinessComplete(readiness: AgentCapabilityReadiness): boolean {
  return (
    !isAgentCapabilityReadinessChecking(readiness) &&
    (readiness.browserUseBlocked || !readiness.browserUseSkillUnknown) &&
    (readiness.computerUseBlocked || !readiness.computerUseSkillUnknown) &&
    !readiness.orchestrationSkillUnknown &&
    isAgentCapabilitiesDone(readiness)
  )
}

export function getAgentCapabilityStatusClassName(tone: AgentCapabilityInstallStatusTone): string {
  switch (tone) {
    case 'error':
      return 'text-destructive'
    case 'ready':
    case 'checking':
    case 'pending':
    case 'unavailable':
      return 'text-muted-foreground'
  }
}

function getSkillInstallStatus(
  skill: SkillEvidence,
  t: Translate = translate
): AgentCapabilityInstallStatus {
  if (skill.loading) {
    return {
      label: t(
        'auto.components.feature.wall.agent.capability.setup.status.9b33e7fb13',
        'Checking install'
      ),
      tone: 'checking'
    }
  }
  if (!hasCurrentSkillObservation(skill)) {
    return {
      label: t(
        'auto.components.feature.wall.agent.capability.setup.status.aa8e143a2f',
        'Could not check install'
      ),
      tone: 'error'
    }
  }
  if (skill.installed) {
    return {
      label: t(
        'auto.components.feature.wall.agent.capability.setup.status.8eccfcb314',
        'Installed'
      ),
      tone: 'ready',
      installed: true
    }
  }
  return {
    label: t(
      'auto.components.feature.wall.agent.capability.setup.status.notInstalled',
      'Not installed'
    ),
    tone: 'pending'
  }
}

function getFeatureWallExcludedLinearTicketsStatus(): AgentCapabilityInstallStatus {
  return {
    label: '',
    tone: 'pending'
  }
}

function getComputerUseInstallStatus(
  skill: SkillEvidence,
  permissions: {
    ready: boolean
    checking: boolean
    unavailableReason: string | null
  },
  t: Translate = translate
): AgentCapabilityInstallStatus {
  const skillStatus = getSkillInstallStatus(skill, t)
  if (skillStatus.tone !== 'ready') {
    return skillStatus
  }
  if (permissions.checking) {
    return {
      label: t(
        'auto.components.feature.wall.agent.capability.setup.status.5c9293e51a',
        'checking app access'
      ),
      tone: 'checking',
      installed: true
    }
  }
  if (permissions.unavailableReason) {
    return {
      label:
        permissions.unavailableReason === 'web_client'
          ? t(
              'auto.components.feature.wall.agent.capability.setup.status.requiresOrcaDesktop',
              'Requires Orca Desktop'
            )
          : t(
              'auto.components.feature.wall.agent.capability.setup.status.6d2b0a84e1',
              'Unavailable in this build'
            ),
      tone: 'unavailable',
      installed: true
    }
  }
  if (!permissions.ready) {
    return {
      label: t(
        'auto.components.feature.wall.agent.capability.setup.status.needsMacAccess',
        'Needs macOS access'
      ),
      tone: 'pending',
      installed: true
    }
  }
  return {
    label: t('auto.components.feature.wall.agent.capability.setup.status.8eccfcb314', 'Installed'),
    tone: 'ready',
    installed: true
  }
}
