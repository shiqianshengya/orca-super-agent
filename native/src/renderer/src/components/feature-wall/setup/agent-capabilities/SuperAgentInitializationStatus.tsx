import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { openSuperAgentApprovals } from '../../../plugins/integration/open-super-agent-approvals'
import {
  observeSuperAgentInitialization,
  type SuperAgentInitializationObservation
} from './super-agent-initialization-observation'

/** A real read-only composition check; not a button to provision a new signed
 * host or silently start a second queue. The upstream bundled installer remains separate. */
export function SuperAgentInitializationStatus(props: {
  localScope: boolean
  refreshSkills: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const pluginSystemEnabled = useAppStore((s) => s.settings?.pluginSystemEnabled === true)
  const workspace = useAppStore((s) => (s.activeView === 'terminal' ? s.activeWorktreeId : null))
  const panelErrors = usePluginPanelsStore((s) => s.panelErrors)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [observation, setObservation] = useState<{
    result: SuperAgentInitializationObservation
    workspace: typeof workspace
    pluginSystemEnabled: boolean
    panelErrors: typeof panelErrors
    refreshVersion: number
  } | null>(null)
  // Avoid even one render of an old workspace/consent observation before the
  // effect switches to a new host context. Navigation also rechecks independently.
  const status =
    props.localScope &&
    observation &&
    observation.workspace === workspace &&
    observation.pluginSystemEnabled === pluginSystemEnabled &&
    observation.panelErrors === panelErrors &&
    observation.refreshVersion === refreshVersion
      ? observation.result
      : null
  const generation = useRef(0)

  useEffect(() => {
    let disposed = false
    const refresh = (): void => {
      const attempt = ++generation.current
      setObservation(null)
      void observeSuperAgentInitialization(
        props.localScope,
        {
          readHostStatus: () => {
            // An older preload or a remote web frontend cannot be treated as ready.
            const query = window.api?.runtime?.getSuperAgentInitializationStatus
            return query ? query() : Promise.reject(new Error('unsupported'))
          },
          listLocalPlugins: () => {
            const query = window.api?.plugins?.list
            return query ? query() : Promise.reject(new Error('unsupported'))
          }
        },
        { pluginSystemEnabled, hasWorkspace: Boolean(workspace), panelErrors }
      ).then((next) => {
        if (!disposed && attempt === generation.current) {
          setObservation({
            result: next,
            workspace,
            pluginSystemEnabled,
            panelErrors,
            refreshVersion
          })
        }
      })
    }
    if (!props.localScope) {
      setObservation(null)
      return
    }
    refresh()
    const unsubscribe = window.api?.plugins?.onChanged?.(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      disposed = true
      generation.current += 1
      unsubscribe?.()
      window.removeEventListener('focus', refresh)
    }
  }, [props.localScope, pluginSystemEnabled, workspace, panelErrors, refreshVersion])

  const isLiveHost = status?.ownerMain === 'enrolled-active'
  const connection = !props.localScope
    ? t(
        'auto.components.feature.wall.superAgentInitialization.differentHost',
        'Select this computer’s desktop runtime to check Super-Agent.'
      )
    : !status
      ? t(
          'auto.components.feature.wall.superAgentInitialization.checking',
          'Checking this computer…'
        )
      : status.ownerMain === 'enrolled-active'
        ? t(
            'auto.components.feature.wall.superAgentInitialization.enrolledActive',
            'Trusted Owner Main is enrolled and active in this desktop runtime.'
          )
        : status.ownerMain === 'not-enrolled'
          ? t(
              'auto.components.feature.wall.superAgentInitialization.notEnrolled',
              'Trusted Owner Main is not enrolled in this runtime.'
            )
          : status.ownerMain === 'enrollment-attempted-unverified'
            ? t(
                'auto.components.feature.wall.superAgentInitialization.enrollmentUnverified',
                'Owner Main enrollment was attempted; live authority is not verified.'
              )
            : t(
                'auto.components.feature.wall.superAgentInitialization.unknown',
                'Host registration could not be verified.'
              )
  const approval =
    !props.localScope || !status
      ? t('auto.components.feature.wall.superAgentInitialization.unverified', 'Not verified')
      : status.approval === 'registered'
        ? isLiveHost
          ? t(
              'auto.components.feature.wall.superAgentInitialization.approvalConnected',
              'Approval panel installed and connected'
            )
          : t(
              'auto.components.feature.wall.superAgentInitialization.registered',
              'Local approval panel registered; current workspace authorization is not verified'
            )
        : status.approval === 'needs-consent'
          ? t(
              'auto.components.feature.wall.superAgentInitialization.needsConsent',
              'Bundled approval panel installed; open Plugin Manager to approve and activate'
            )
          : status.approval === 'not-found'
            ? t(
                'auto.components.feature.wall.superAgentInitialization.notFound',
                'Approval panel not installed'
              )
            : status.approval === 'ambiguous'
              ? t(
                  'auto.components.feature.wall.superAgentInitialization.ambiguous',
                  'Multiple installations; select the original project in Plugin Manager'
                )
              : status.approval === 'not-current'
                ? t(
                    'auto.components.feature.wall.superAgentInitialization.notCurrent',
                    'Installed but current authority or workspace is unavailable'
                  )
                : t(
                    'auto.components.feature.wall.superAgentInitialization.unverified',
                    'Not verified'
                  )
  const corePayload =
    status?.corePayload === 'verified-bytes'
      ? isLiveHost
        ? t(
            'auto.components.feature.wall.superAgentInitialization.coreConnected',
            'Core integrity verified and bound to desktop runtime'
          )
        : t(
            'auto.components.feature.wall.superAgentInitialization.payloadVerified',
            'Bundled code integrity checked (not a runtime signature or authorization)'
          )
      : status?.corePayload === 'not-packaged'
        ? t(
            'auto.components.feature.wall.superAgentInitialization.payloadMissing',
            'Core payload not packaged'
          )
        : status?.corePayload === 'invalid'
          ? t(
              'auto.components.feature.wall.superAgentInitialization.payloadInvalid',
              'Core payload integrity failed'
            )
          : t('auto.components.feature.wall.superAgentInitialization.unverified', 'Not verified')
  const blocked = t(
    'auto.components.feature.wall.superAgentInitialization.notBound',
    'Verified connection unavailable; no automatic start'
  )
  const dispatcher =
    status?.dispatcher === 'connected'
      ? t(
          'auto.components.feature.wall.superAgentInitialization.dispatcherConnected',
          'Connected to native task queue and dispatch host'
        )
      : blocked
  const worker =
    status?.worker === 'connected'
      ? t(
          'auto.components.feature.wall.superAgentInitialization.workerConnected',
          'Connected to native Worker executor and model tier selector'
        )
      : blocked
  const watchdog =
    status?.watchdog === 'running'
      ? t(
          'auto.components.feature.wall.superAgentInitialization.watchdogRunning',
          'Running (heartbeat healthy, anomaly recovery active)'
        )
      : status?.watchdog === 'degraded'
        ? t(
            'auto.components.feature.wall.superAgentInitialization.watchdogDegraded',
            'Running (heartbeat stale, recovering)'
          )
        : blocked
  const evolution =
    status?.evolution === 'enabled-authorized'
      ? t(
          'auto.components.feature.wall.superAgentInitialization.evolutionEnabled',
          'Authorized and enabled on project(s) with verification gate and rollback'
        )
      : status?.evolution === 'disabled-default'
        ? t(
            'auto.components.feature.wall.superAgentInitialization.evolutionBoundDefaultOff',
            'Bound to runtime (off by default; enable per project with explicit authorization and rollback)'
          )
        : status?.corePayload === 'verified-bytes'
          ? t(
              'auto.components.feature.wall.superAgentInitialization.evolutionOptIn',
              'Core bundled; project opt-in not verified. Off by default; no automatic install or publish.'
            )
          : t(
              'auto.components.feature.wall.superAgentInitialization.evolutionUnverified',
              'Core integrity not verified; no automatic start'
            )
  const orcaLive =
    status?.orcaLive === 'verified-signed-host'
      ? t(
          'auto.components.feature.wall.superAgentInitialization.liveSignedReady',
          'Verified signed Windows host ready'
        )
      : status?.orcaLive === 'compiled-data-unsigned'
        ? t(
            'auto.components.feature.wall.superAgentInitialization.liveUnsignedPreview',
            'Compiled data and host code bundled; requires external code-signing certificate and C:\\Program Files\\OrcaLive install for signed host verification'
          )
        : status?.corePayload === 'verified-bytes'
          ? t(
              'auto.components.feature.wall.superAgentInitialization.liveDataOnly',
              'Compiled data bundled; signed Windows host and current authorization not verified'
            )
          : blocked
  const rows: [string, string][] = [
    [
      t('auto.components.feature.wall.superAgentInitialization.approvals', 'Super-Agent approvals'),
      approval
    ],
    [
      t(
        'auto.components.feature.wall.superAgentInitialization.corePayload',
        'Super-Agent core package'
      ),
      corePayload
    ],
    [
      t(
        'auto.components.feature.wall.superAgentInitialization.dispatcher',
        'Super-Agent dispatcher'
      ),
      dispatcher
    ],
    [
      t('auto.components.feature.wall.superAgentInitialization.worker', 'Native dispatch Worker'),
      worker
    ],
    [
      t('auto.components.feature.wall.superAgentInitialization.watchdog', 'Super-Agent Watchdog'),
      watchdog
    ],
    [
      t('auto.components.feature.wall.superAgentInitialization.evolution', 'Evolution Agent'),
      evolution
    ],
    [t('auto.components.feature.wall.superAgentInitialization.live', 'OrcaLive'), orcaLive]
  ]
  if (status?.modelRouter) {
    rows.push([
      t('auto.components.feature.wall.superAgentInitialization.modelRouter', 'Model auto-routing'),
      status.modelRouter === 'configured'
        ? t(
            'auto.components.feature.wall.superAgentInitialization.modelRouterConfigured',
            'Connected with authorized budget account'
          )
        : status.modelRouter === 'ready-no-credentials'
          ? t(
              'auto.components.feature.wall.superAgentInitialization.modelRouterReady',
              'Connected to runtime (awaiting runtime API credentials and budget cap)'
            )
          : blocked
    ])
  }
  return (
    <section
      aria-label={t(
        'auto.components.feature.wall.superAgentInitialization.title',
        'Super-Agent initialization'
      )}
      className="rounded-lg border border-border p-4 space-y-3"
    >
      <div>
        <h4 className="text-sm font-medium">
          {t(
            'auto.components.feature.wall.superAgentInitialization.title',
            'Super-Agent initialization'
          )}
        </h4>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            'auto.components.feature.wall.superAgentInitialization.description',
            'Bundled skill installation above is separate from verified runtime connections. This check does not start a service, grant access, or install another copy.'
          )}
        </p>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {connection}
      </p>
      <dl className="grid gap-2">
        {rows.map(([name, label]) => (
          <div className="flex flex-wrap justify-between gap-x-3 text-xs" key={name}>
            <dt>{name}</dt>
            <dd className="text-muted-foreground">{label}</dd>
          </div>
        ))}
      </dl>
      {props.localScope && status?.approval === 'registered' && status.pluginWorkerStatus ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.feature.wall.superAgentInitialization.pluginWorker',
            'Approval plugin worker status: {{state}} (not native dispatch proof)',
            { state: status.pluginWorkerStatus }
          )}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!props.localScope}
          onClick={() => {
            void props.refreshSkills()
            setRefreshVersion((value) => value + 1)
          }}
        >
          <RefreshCw className="size-3.5" />
          {t('auto.components.feature.wall.superAgentInitialization.refresh', 'Check again')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!props.localScope}
          onClick={() => void openSuperAgentApprovals()}
        >
          {t(
            'auto.components.feature.wall.superAgentInitialization.openApprovals',
            'Open approvals / Plugin Manager'
          )}
        </Button>
      </div>
    </section>
  )
}
