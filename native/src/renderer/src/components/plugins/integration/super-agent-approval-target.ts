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

export type ApprovalAccessState =
  | { state: 'open'; tabKey: PluginHostPanel['tabKey']; pluginKey: string }
  | { state: 'needs-consent'; pluginKey: string }
  | { state: 'not-installed' }
  | { state: 'manage' }

// These are the actual IDs emitted by the bundled or standalone Super-agent installer.
// This is navigation only. The host still verifies the installed plugin/content and every request.
// Never synthesize a panel, auto-approve a plugin, or pick one of several installed approval cards on the user's behalf.
const localApprovalKey =
  /^local\.(?:superagent-approvals|superagent-queue-approvals|superagent-queue-[a-f0-9]{12})$/
export const BUNDLED_SUPER_AGENT_APPROVAL_KEY = 'stablyai.superagent-approvals'
const panelId = 'superagent-approvals'
const currentConsent = /^sha256-[A-Za-z0-9+/]{43}=$/

export function findLocalSuperAgentApprovalPlugins<T extends ApprovalPlugin>(
  plugins: readonly T[]
): T[] {
  return plugins.filter(
    (p) =>
      p.publisher === 'local' && localApprovalKey.test(p.pluginKey) && !p.official && !p.bundled
  )
}

export function findBundledSuperAgentApprovalPlugin<T extends ApprovalPlugin>(
  plugins: readonly T[]
): T | null {
  const matches = plugins.filter(
    (p) => p.pluginKey === BUNDLED_SUPER_AGENT_APPROVAL_KEY && p.bundled === true
  )
  return matches.length === 1 ? matches[0]! : null
}

function isConsentedActiveWorker(plugin: ApprovalPlugin, allowBundled: boolean): boolean {
  const validSource =
    (allowBundled && plugin.bundled === true) || plugin.source?.kind === 'local-path'
  return (
    !plugin.isDev &&
    validSource &&
    !plugin.blockedByKillList &&
    plugin.execution === 'trusted-worker' &&
    plugin.hasWorker &&
    !plugin.needsReconsent &&
    typeof plugin.consentFingerprint === 'string' &&
    currentConsent.test(plugin.consentFingerprint) &&
    ['running', 'idle', 'restarting'].includes(plugin.status)
  )
}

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
  const localMatches = findLocalSuperAgentApprovalPlugins(plugins)
  const bundledMatch = findBundledSuperAgentApprovalPlugin(plugins)
  const matches = bundledMatch ? [...localMatches, bundledMatch] : localMatches
  if (matches.length !== 1) {
    return { state: 'manage' }
  }
  const plugin = matches[0]!
  if (!isConsentedActiveWorker(plugin, plugin.pluginKey === BUNDLED_SUPER_AGENT_APPROVAL_KEY)) {
    return { state: 'manage' }
  }
  const tabKey = `plugin:${plugin.pluginKey}/${panelId}` as const
  const panels = plugin.panels.filter((panel) => panel.id === panelId && panel.tabKey === tabKey)
  return panels.length === 1 && !options.panelErrors[tabKey]
    ? { state: 'open', tabKey, pluginKey: plugin.pluginKey }
    : { state: 'manage' }
}

export function inspectSuperAgentApprovalAccess(
  plugins: readonly ApprovalPlugin[],
  options: {
    pluginSystemEnabled: boolean
    fresh: boolean
    hasWorkspace: boolean
    panelErrors: Readonly<Record<string, true>>
  }
): ApprovalAccessState {
  const chosen = chooseSuperAgentApprovalTab(plugins, options)
  if (chosen.state === 'open') {
    return chosen
  }
  if (!options.pluginSystemEnabled || !options.fresh || !options.hasWorkspace) {
    return { state: 'manage' }
  }
  const localMatches = findLocalSuperAgentApprovalPlugins(plugins)
  const bundledMatch = findBundledSuperAgentApprovalPlugin(plugins)
  const matches = bundledMatch ? [...localMatches, bundledMatch] : localMatches
  if (matches.length === 0) {
    return { state: 'not-installed' }
  }
  if (matches.length === 1) {
    const plugin = matches[0]!
    if (
      !plugin.blockedByKillList &&
      plugin.execution === 'trusted-worker' &&
      plugin.hasWorker &&
      (plugin.needsReconsent ||
        typeof plugin.consentFingerprint !== 'string' ||
        !currentConsent.test(plugin.consentFingerprint))
    ) {
      return { state: 'needs-consent', pluginKey: plugin.pluginKey }
    }
  }
  return { state: 'manage' }
}
