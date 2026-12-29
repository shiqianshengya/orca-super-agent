import type {
  PluginHostListEntry,
  PluginHostPanel
} from '../../../../../shared/plugins/plugin-list-entry'

type ApprovalPlugin = Pick<
  PluginHostListEntry,
  | 'pluginKey'
  | 'publisher'
  | 'official'
  | 'bundled'
  | 'isDev'
  | 'execution'
  | 'hasWorker'
  | 'consentFingerprint'
  | 'needsReconsent'
  | 'status'
  | 'panels'
  | 'source'
  | 'blockedByKillList'
>
export type ApprovalTabSelection =
  | { state: 'open'; tabKey: PluginHostPanel['tabKey']; pluginKey: string }
  | { state: 'manage' }

// These are the actual local IDs emitted by the standalone Super-agent installer.
// This is navigation only. The host still verifies the installed plugin/content and every request.
// Never synthesize a panel, approve a plugin, install a worker, guess a project binding, or
// pick one of several installed approval cards on the user's behalf.
const localApprovalKey =
  /^local\.(?:superagent-approvals|superagent-queue-approvals|superagent-queue-[a-f0-9]{12})$/
const panelId = 'superagent-approvals'
const currentConsent = /^sha256-[A-Za-z0-9+/]{43}=$/

export function chooseSuperAgentApprovalTab(
  plugins: readonly ApprovalPlugin[],
  options: {
    pluginSystemEnabled: boolean
    fresh: boolean
    hasWorkspace: boolean
    panelErrors: Readonly<Record<string, true>>
  }
): ApprovalTabSelection {
  if (!options.pluginSystemEnabled || !options.fresh || !options.hasWorkspace) {
    return { state: 'manage' }
  }
  // Multiple relevant local installations are intentionally ambiguous, even if
  // one is disabled: the panel binding belongs to its original installed project.
  const matches = plugins.filter(
    (p) =>
      p.publisher === 'local' && localApprovalKey.test(p.pluginKey) && !p.official && !p.bundled
  )
  if (matches.length !== 1) {
    return { state: 'manage' }
  }
  const plugin = matches[0]!
  if (
    plugin.isDev ||
    plugin.source?.kind !== 'local-path' ||
    !!plugin.blockedByKillList ||
    plugin.execution !== 'trusted-worker' ||
    !plugin.hasWorker ||
    plugin.needsReconsent ||
    typeof plugin.consentFingerprint !== 'string' ||
    !currentConsent.test(plugin.consentFingerprint) ||
    !['running', 'idle', 'restarting'].includes(plugin.status)
  ) {
    return { state: 'manage' }
  }
  const tabKey = `plugin:${plugin.pluginKey}/${panelId}` as const
  const panels = plugin.panels.filter((panel) => panel.id === panelId && panel.tabKey === tabKey)
  return panels.length === 1 && !options.panelErrors[tabKey]
    ? { state: 'open', tabKey, pluginKey: plugin.pluginKey }
    : { state: 'manage' }
}
