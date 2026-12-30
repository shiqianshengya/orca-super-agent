import type { ProductSuperAgentPayloadObservation } from '../../../../../../shared/orchestration/product-super-agent-core-integrity.cjs'
import type {
  PluginHostListEntry,
  PluginHostStatus
} from '../../../../../../shared/plugins/plugin-list-entry'
import {
  isSuperAgentInitializationHostStatus,
  type SuperAgentInitializationHostStatus
} from '../../../../../../shared/orchestration/super-agent-initialization-status'
import {
  chooseSuperAgentApprovalTab,
  findLocalSuperAgentApprovalPlugins
} from '../../../plugins/integration/super-agent-approval-target'

export type SuperAgentInitializationObservation = Readonly<{
  ownerMain: SuperAgentInitializationHostStatus['ownerMain'] | 'unknown'
  corePayload?: ProductSuperAgentPayloadObservation
  approval: 'not-found' | 'ambiguous' | 'not-current' | 'registered' | 'unknown'
  // This is a plugin's own lifecycle status, not a native dispatch Worker receipt.
  pluginWorkerStatus: PluginHostStatus | null
}>

export type SuperAgentInitializationPorts = Readonly<{
  readHostStatus: () => Promise<unknown>
  listLocalPlugins: () => Promise<readonly PluginHostListEntry[]>
}>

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
  const payload =
    observedHost?.protocol === 'orca-superagent-initialization/2'
      ? { corePayload: observedHost.corePayload }
      : {}
  if (!Array.isArray(plugins)) {
    return { ownerMain, ...payload, approval: 'unknown', pluginWorkerStatus: null }
  }
  try {
    const matches = findLocalSuperAgentApprovalPlugins(plugins)
    if (matches.length !== 1) {
      return {
        ownerMain,
        ...payload,
        approval: matches.length === 0 ? 'not-found' : 'ambiguous',
        pluginWorkerStatus: null
      }
    }
    const choice = chooseSuperAgentApprovalTab(plugins, { ...options, fresh: true })
    if (choice.state === 'open') {
      return {
        ownerMain,
        ...payload,
        approval: 'registered',
        pluginWorkerStatus: matches[0]!.status
      }
    }
    return { ownerMain, ...payload, approval: 'not-current', pluginWorkerStatus: null }
  } catch {
    return { ownerMain, ...payload, approval: 'unknown', pluginWorkerStatus: null }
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
