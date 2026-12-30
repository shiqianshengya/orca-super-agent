import type { ProductSuperAgentPayloadObservation } from '../../../../../../shared/orchestration/product-super-agent-core-integrity.cjs'
import type {
  PluginHostListEntry,
  PluginHostStatus
} from '../../../../../../shared/plugins/plugin-list-entry'
import {
  isSuperAgentInitializationHostStatus,
  type SuperAgentDispatcherStatus,
  type SuperAgentEvolutionStatus,
  type SuperAgentInitializationHostStatus,
  type SuperAgentModelRouterStatus,
  type SuperAgentOrcaLiveStatus,
  type SuperAgentWatchdogStatus,
  type SuperAgentWorkerStatus
} from '../../../../../../shared/orchestration/super-agent-initialization-status'
import {
  BUNDLED_SUPER_AGENT_APPROVAL_KEY,
  chooseSuperAgentApprovalTab,
  findBundledSuperAgentApprovalPlugin,
  findLocalSuperAgentApprovalPlugins
} from '../../../plugins/integration/super-agent-approval-target'

export type SuperAgentInitializationObservation = Readonly<{
  ownerMain: SuperAgentInitializationHostStatus['ownerMain'] | 'unknown'
  corePayload?: ProductSuperAgentPayloadObservation
  dispatcher?: SuperAgentDispatcherStatus
  worker?: SuperAgentWorkerStatus
  watchdog?: SuperAgentWatchdogStatus
  evolution?: SuperAgentEvolutionStatus
  modelRouter?: SuperAgentModelRouterStatus
  orcaLive?: SuperAgentOrcaLiveStatus
  approval: 'not-found' | 'ambiguous' | 'needs-consent' | 'not-current' | 'registered' | 'unknown'
  // This is a plugin's own lifecycle status, not a native dispatch Worker receipt.
  pluginWorkerStatus: PluginHostStatus | null
}>

export type SuperAgentInitializationPorts = Readonly<{
  readHostStatus: () => Promise<unknown>
  listLocalPlugins: () => Promise<readonly PluginHostListEntry[]>
}>

const CONSENT_FINGERPRINT_PATTERN = /^sha256-[A-Za-z0-9+/]{43}=$/
const BUNDLED_APPROVAL_TAB =
  `plugin:${BUNDLED_SUPER_AGENT_APPROVAL_KEY}/superagent-approvals` as const

export function classifySuperAgentInitialization(
  host: unknown,
  plugins: readonly PluginHostListEntry[] | null,
  options: {
    pluginSystemEnabled: boolean
    hasWorkspace: boolean
    panelErrors: Readonly<Record<string, true>>
  }
): SuperAgentInitializationObservation {
  const observedHost = isSuperAgentInitializationHostStatus(host) ? host : null
  const ownerMain = observedHost?.ownerMain ?? 'unknown'
  const runtimeFields =
    observedHost?.protocol === 'orca-superagent-initialization/3'
      ? {
          corePayload: observedHost.corePayload,
          dispatcher: observedHost.dispatcher,
          worker: observedHost.worker,
          watchdog: observedHost.watchdog,
          evolution: observedHost.evolution,
          modelRouter: observedHost.modelRouter,
          orcaLive: observedHost.orcaLive
        }
      : observedHost?.protocol === 'orca-superagent-initialization/2'
        ? { corePayload: observedHost.corePayload }
        : {}
  if (!Array.isArray(plugins)) {
    return { ownerMain, ...runtimeFields, approval: 'unknown', pluginWorkerStatus: null }
  }
  try {
    const localMatches = findLocalSuperAgentApprovalPlugins(plugins)
    const bundledMatch = findBundledSuperAgentApprovalPlugin(plugins)
    const matches = bundledMatch ? [...localMatches, bundledMatch] : localMatches
    if (matches.length !== 1) {
      return {
        ownerMain,
        ...runtimeFields,
        approval: matches.length === 0 ? 'not-found' : 'ambiguous',
        pluginWorkerStatus: null
      }
    }
    const sole = matches[0]!
    const choice = chooseSuperAgentApprovalTab(plugins, { ...options, fresh: true })
    if (choice.state === 'open') {
      return {
        ownerMain,
        ...runtimeFields,
        approval: 'registered',
        pluginWorkerStatus: sole.status
      }
    }
    if (sole.pluginKey === BUNDLED_SUPER_AGENT_APPROVAL_KEY && sole.bundled === true) {
      const hasValidConsent =
        !sole.needsReconsent &&
        typeof sole.consentFingerprint === 'string' &&
        CONSENT_FINGERPRINT_PATTERN.test(sole.consentFingerprint)
      const hasPanel = sole.panels.some(
        (panel) => panel.id === 'superagent-approvals' && panel.tabKey === BUNDLED_APPROVAL_TAB
      )
      if (
        options.pluginSystemEnabled &&
        !sole.isDev &&
        !sole.blockedByKillList &&
        sole.execution === 'trusted-worker' &&
        sole.hasWorker &&
        hasPanel &&
        !options.panelErrors[BUNDLED_APPROVAL_TAB]
      ) {
        if (hasValidConsent && ['running', 'idle', 'restarting'].includes(sole.status)) {
          return {
            ownerMain,
            ...runtimeFields,
            approval: 'registered',
            pluginWorkerStatus: sole.status
          }
        }
        if (sole.status === 'pending' || !hasValidConsent) {
          return {
            ownerMain,
            ...runtimeFields,
            approval: 'needs-consent',
            pluginWorkerStatus: null
          }
        }
      }
    }
    return { ownerMain, ...runtimeFields, approval: 'not-current', pluginWorkerStatus: null }
  } catch {
    return { ownerMain, ...runtimeFields, approval: 'unknown', pluginWorkerStatus: null }
  }
}

/** Never consult the local host for a remote/WSL/web setup; no installation or
 * authorization comes from diagnostics, even if an approval panel is registered. */
export async function observeSuperAgentInitialization(
  localScope: boolean,
  ports: SuperAgentInitializationPorts,
  options: {
    pluginSystemEnabled: boolean
    hasWorkspace: boolean
    panelErrors: Readonly<Record<string, true>>
  }
): Promise<SuperAgentInitializationObservation> {
  if (!localScope) {
    return classifySuperAgentInitialization(null, null, options)
  }
  const [host, plugins] = await Promise.allSettled([
    Promise.resolve().then(() => ports.readHostStatus()),
    Promise.resolve().then(() => ports.listLocalPlugins())
  ])
  return classifySuperAgentInitialization(
    host.status === 'fulfilled' ? host.value : null,
    plugins.status === 'fulfilled' ? plugins.value : null,
    options
  )
}
