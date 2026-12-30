import {
  useBundledSkillInstallAction,
  type BundledSkillInstallActionState
} from '@/hooks/skills/installation/use-bundled-skill-install-action'
import { bundledSkillSetupActionLabel } from '../../../skills/setup/bundled-skill-setup-copy'
import { useOnboardingSkillRuntime } from '@/hooks/skills/runtime/use-onboarding-skill-runtime'
import { FeatureSetupInlineTerminal } from '../../../onboarding/FeatureSetupInlineTerminal'
import { buildAgentFeatureSkillInstallCommand } from '@/lib/skills/installation/agent-feature-install-commands'
import { buildSkillCommandForRuntime } from '../../../../lib/skills/runtime/skill-runtime-command'
import type { OnboardingFeatureSetupRuntimeContext } from '../../../onboarding/onboarding-feature-setup-runtime'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  bundledSkillInstallNeedsAttention,
  useBundledSkillInstall,
  type BundledSkillInstall
} from '@/hooks/skills/installation/use-bundled-skill-install'
import { BundledSkillInstallStatus } from '../../../skills/setup/BundledSkillInstallStatus'
import { BundledSkillReplaceHint } from '../../../skills/setup/BundledSkillReplaceHint'
import {
  hasSelectedOnboardingFeatureSetup,
  onboardingFeatureSetupRunTelemetry,
  onboardingFeatureSetupSkillNames,
  runOnboardingFeatureSetup,
  type OnboardingFeatureSetupId,
  type OnboardingFeatureSetupSelection
} from '../../../onboarding/onboarding-feature-setup'
import {
  getDefaultAgentCapabilitySetupSelection,
  isAgentCapabilityReadinessChecking,
  isAgentCapabilityReadinessComplete,
  useAgentCapabilitySetupStatus,
  type AgentCapabilityInstallStatus
} from './agent-capability-setup-status'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { capabilitiesSetupBusyLabel } from './agent-capability-setup-copy'
import { AgentCapabilitySetupChecklist } from './AgentCapabilitySetupChecklist'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useSettledInstallButtonAction } from './use-settled-install-button-action'
import { SuperAgentInitializationStatus } from './SuperAgentInitializationStatus'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

type AgentCapabilitiesSetupActionProps = {
  onOrchestrationSkillInstalledChange: (installed: boolean) => void
  onBrowserUseSkillInstalledChange: (installed: boolean) => void
}

export function AgentCapabilitiesSetupAction(
  props: AgentCapabilitiesSetupActionProps
): React.JSX.Element {
  const runtime = useOnboardingSkillRuntime()
  return <AgentCapabilitiesSetupForRuntime key={runtime.setupKey} {...props} runtime={runtime} />
}

function AgentCapabilitiesSetupForRuntime(
  props: AgentCapabilitiesSetupActionProps & {
    runtime: ReturnType<typeof useOnboardingSkillRuntime>
  }
): React.JSX.Element {
  const { onBrowserUseSkillInstalledChange, onOrchestrationSkillInstalledChange } = props
  const computerUseBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.computerUse)
  const browserUseBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserUse)
  const { readiness, installStatus, refresh } = useAgentCapabilitySetupStatus(
    computerUseBlocked,
    browserUseBlocked
  )
  const featureSetupDefaultsAppliedRef = useRef(false)
  const featureSetupChangedByUserRef = useRef(false)
  const [requestedSetup, setFeatureSetup] = useState<OnboardingFeatureSetupSelection>({
    browserUse: false,
    computerUse: false,
    orchestration: false,
    linearTickets: false
  })
  const featureSetup = useMemo(
    () => ({
      ...requestedSetup,
      ...(computerUseBlocked ? { computerUse: false } : {}),
      ...(browserUseBlocked ? { browserUse: false } : {})
    }),
    [browserUseBlocked, computerUseBlocked, requestedSetup]
  )
  const [setupBusyLabel, setSetupBusyLabel] = useState<string | null>(null)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const activeRuntime = props.runtime
  const [wslSetup, setWslSetup] = useState<{
    command: string
    runtime: OnboardingFeatureSetupRuntimeContext
    selection: OnboardingFeatureSetupSelection
  } | null>(null)
  const legacyWsl = activeRuntime.agentRuntime?.runtime === 'wsl'
  const skillInstall = useBundledSkillInstall({ target: activeRuntime.bundledSkillTarget })
  const installSkills = skillInstall.install
  const installAction = useBundledSkillInstallAction(
    onboardingFeatureSetupSkillNames(featureSetup),
    {
      enabled: !legacyWsl && hasSelectedOnboardingFeatureSetup(featureSetup),
      target: activeRuntime.bundledSkillTarget,
      refreshKey: skillInstall.state.kind
    }
  )
  useEffect(() => {
    onBrowserUseSkillInstalledChange(readiness.browserUseSkillInstalled)
  }, [onBrowserUseSkillInstalledChange, readiness.browserUseSkillInstalled])
  useEffect(() => {
    onOrchestrationSkillInstalledChange(readiness.orchestrationSkillInstalled)
  }, [onOrchestrationSkillInstalledChange, readiness.orchestrationSkillInstalled])
  useEffect(() => {
    if (featureSetupDefaultsAppliedRef.current || featureSetupChangedByUserRef.current) {
      return
    }
    if (isAgentCapabilityReadinessChecking(readiness)) {
      return
    }
    featureSetupDefaultsAppliedRef.current = true
    setFeatureSetup(getDefaultAgentCapabilitySetupSelection(readiness))
  }, [readiness])
  const handleFeatureSetupChange = useCallback(
    (value: OnboardingFeatureSetupSelection): void => {
      featureSetupChangedByUserRef.current = true
      setFeatureSetup((previous) => ({
        ...value,
        ...(computerUseBlocked ? { computerUse: previous.computerUse } : {}),
        ...(browserUseBlocked ? { browserUse: previous.browserUse } : {})
      }))
    },
    [browserUseBlocked, computerUseBlocked]
  )
  const handleStartFeatureSetup = useCallback(async (): Promise<void> => {
    if (setupBusyLabel !== null) {
      return
    }
    setSetupBusyLabel(capabilitiesSetupBusyLabel())
    try {
      const result = await runOnboardingFeatureSetup(featureSetup)
      if (featureSetup.browserUse) {
        recordFeatureInteraction('agent-browser-setup')
      }
      if (featureSetup.computerUse) {
        recordFeatureInteraction('computer-use-setup')
      }
      if (featureSetup.orchestration) {
        recordFeatureInteraction('agent-orchestration-setup')
      }
      const firstWarning = result.warnings[0]
      if (firstWarning) {
        toast.warning(
          translate(
            'auto.components.feature.wall.AgentCapabilitiesSetupAction.1aa657d8f4',
            'Some capability setup needs attention'
          ),
          {
            description: firstWarning.message
          }
        )
      }
      // COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
      if (legacyWsl) {
        const command = buildAgentFeatureSkillInstallCommand(result.skillNames)
        await window.api.ui.writeClipboardText(
          buildSkillCommandForRuntime(command, activeRuntime.agentRuntime)
        )
        setWslSetup({ command, runtime: activeRuntime, selection: featureSetup })
        return
      }
      const installState = await installSkills(
        result.skillNames,
        installAction.kind === 'replace' ? installAction.paths : undefined
      )
      const telemetry =
        installState && onboardingFeatureSetupRunTelemetry(featureSetup, result, installState)
      if (telemetry) {
        track('onboarding_feature_setup_run', telemetry)
      }
      if (installState?.kind === 'done' && installState.summary.ok) {
        toast.success(
          translate(
            'auto.components.feature.wall.AgentCapabilitiesSetupAction.skillInstallFinished',
            'Selected skill installation finished'
          )
        )
      }
      if (result.computerUsePermissionsOpened) {
        toast.message(
          translate(
            'auto.components.feature.wall.AgentCapabilitiesSetupAction.e9eb197e12',
            'Opened Computer Use permissions'
          )
        )
      }
    } finally {
      setSetupBusyLabel(null)
    }
  }, [
    activeRuntime,
    featureSetup,
    installSkills,
    installAction,
    legacyWsl,
    recordFeatureInteraction,
    setupBusyLabel
  ])

  return (
    <div className="space-y-5">
      {/* COMPAT(wsl-bridge): removed when WSL runs as an orcad host. */}
      {wslSetup ? (
        <FeatureSetupInlineTerminal
          command={wslSetup.command}
          runtimeContext={wslSetup.runtime}
          selection={wslSetup.selection}
        />
      ) : (
        <AgentCapabilitySetupControls
          featureSetup={featureSetup}
          onFeatureSetupChange={handleFeatureSetupChange}
          installAction={legacyWsl ? undefined : installAction}
          skillInstall={
            legacyWsl
              ? { ...skillInstall, ready: !activeRuntime.installDisabledReason }
              : skillInstall
          }
          setupBusyLabel={setupBusyLabel}
          onStartFeatureSetup={() => void handleStartFeatureSetup()}
          allReady={isAgentCapabilityReadinessComplete(readiness)}
          installStatus={installStatus}
          computerUseBlocked={computerUseBlocked}
          browserUseBlocked={browserUseBlocked}
        />
      )}
      <SuperAgentInitializationStatus
        localScope={
          !legacyWsl &&
          !isWebClientLocation() &&
          activeRuntime.bundledSkillTarget?.kind === 'local' &&
          activeRuntime.discoveryRuntimeTarget?.kind === 'local'
        }
        refreshSkills={refresh}
      />
    </div>
  )
}

function AgentCapabilitySetupControls(props: {
  featureSetup: OnboardingFeatureSetupSelection
  onFeatureSetupChange: (value: OnboardingFeatureSetupSelection) => void
  skillInstall: BundledSkillInstall
  installAction?: BundledSkillInstallActionState
  setupBusyLabel: string | null
  onStartFeatureSetup: () => void
  allReady: boolean
  installStatus: Record<OnboardingFeatureSetupId, AgentCapabilityInstallStatus>
  computerUseBlocked: boolean
  browserUseBlocked: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hasSelectedFeatures = hasSelectedOnboardingFeatureSetup(props.featureSetup)
  const installState = props.skillInstall.state
  // Why: with nothing selected the planner is off and reports loading forever; that isn't a re-plan.
  const buttonAction = useSettledInstallButtonAction(
    hasSelectedFeatures ? props.installAction : undefined
  )
  const showSetupAction =
    installState.kind !== 'unsupported' &&
    props.installAction?.kind !== 'unsupported' &&
    !bundledSkillInstallNeedsAttention(installState) &&
    props.installAction?.kind !== 'attention'
  // Why: a disabled install button is noise once everything is set up.
  const showAllReady =
    (props.installAction?.kind === 'none' || (props.allReady && !hasSelectedFeatures)) &&
    !props.setupBusyLabel

  return (
    <>
      <AgentCapabilitySetupChecklist
        value={props.featureSetup}
        onChange={props.onFeatureSetupChange}
        installStatus={props.installStatus}
        computerUseBlocked={props.computerUseBlocked}
        browserUseBlocked={props.browserUseBlocked}
      />
      {showSetupAction && showAllReady ? (
        <p className="mt-6 flex items-center gap-1.5 text-sm text-muted-foreground">
          <Check className="size-4" />
          {t(
            'auto.components.feature.wall.AgentCapabilitiesSetupAction.skillsInstalled',
            'Selected skill files installed'
          )}
        </p>
      ) : showSetupAction ? (
        <div className="mt-6 flex items-center">
          <BundledSkillReplaceHint
            action={buttonAction}
            replacing={!props.setupBusyLabel && buttonAction?.kind === 'replace'}
          >
            <Button
              type="button"
              variant="default"
              className="shrink-0"
              disabled={
                !hasSelectedFeatures ||
                Boolean(props.setupBusyLabel) ||
                !props.skillInstall.ready ||
                props.installAction?.kind === 'loading'
              }
              onClick={props.onStartFeatureSetup}
            >
              {props.setupBusyLabel ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              {props.setupBusyLabel ??
                (buttonAction?.kind === 'replace'
                  ? t(
                      'auto.components.settings.AgentSkillSetupPanel.replaceWithOrcaCopy',
                      'Replace with Orca’s'
                    )
                  : buttonAction?.kind === 'run' && buttonAction.changes
                    ? bundledSkillSetupActionLabel(buttonAction.changes, t)
                    : t(
                        'auto.components.feature.wall.AgentCapabilitiesSetupAction.installSkills',
                        'Install skills'
                      ))}
            </Button>
          </BundledSkillReplaceHint>
        </div>
      ) : null}
      <BundledSkillInstallStatus
        install={props.skillInstall}
        unsupported={
          props.installAction?.kind === 'unsupported' ? props.installAction.reason : undefined
        }
        attention={
          props.installAction?.kind === 'attention'
            ? { retry: props.onStartFeatureSetup, message: props.installAction.attentionMessage }
            : undefined
        }
        className="mt-4"
      />
    </>
  )
}
