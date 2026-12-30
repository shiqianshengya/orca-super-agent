import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chooseSuperAgentApprovalTab } from './super-agent-approval-target'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { openSuperAgentApprovals } from './open-super-agent-approvals'

const key = 'local.superagent-queue-approvals'
const tab = `plugin:${key}/superagent-approvals` as const
const consent = 'sha256-' + 'A'.repeat(43) + '='
const opts = { pluginSystemEnabled: true, fresh: true, hasWorkspace: true, panelErrors: {} }
function approved(overrides: Partial<PluginHostListEntry> = {}): PluginHostListEntry {
  return {
    pluginKey: key,
    publisher: 'local',
    official: false,
    bundled: false,
    isDev: false,
    execution: 'trusted-worker',
    hasWorker: true,
    consentFingerprint: consent,
    needsReconsent: false,
    status: 'running',
    source: {
      kind: 'local-path',
      reference: 'isolated-approval-card',
      resolvedCommit: null,
      contentHash: 'a'.repeat(64)
    },
    panels: [{ id: 'superagent-approvals', title: 'Approval', tabKey: tab }],
    ...overrides
  } as PluginHostListEntry
}
describe('Super-Agent navigation never authors consent', () => {
  it('selects the real sole installed approved panel', () => {
    expect(chooseSuperAgentApprovalTab([approved()], opts)).toEqual({
      state: 'open',
      tabKey: tab,
      pluginKey: key
    })
  })
  it.each([
    { needsReconsent: true },
    { consentFingerprint: null },
    { consentFingerprint: 'unverified' },
    { status: 'pending' },
    { status: 'disabled' },
    { status: 'errored' },
    { status: 'invalid' },
    { official: true },
    { bundled: true },
    { isDev: true },
    { hasWorker: false },
    { execution: 'sandboxed-ui' },
    { source: undefined },
    {
      source: {
        kind: 'git',
        reference: 'invalid-source',
        resolvedCommit: null,
        contentHash: 'a'.repeat(64)
      }
    },
    { blockedByKillList: { reason: 'blocked' } },
    { publisher: 'someone' },
    { pluginKey: 'local.lookalike' },
    { pluginKey: 'local.superagent-queue-lookalike' },
    { panels: [] },
    {
      panels: [
        {
          id: 'superagent-approvals',
          title: 'Wrong',
          tabKey: 'plugin:local.other/superagent-approvals'
        }
      ]
    }
  ] as Partial<PluginHostListEntry>[])('does not select an unqualified panel (%o)', (override) => {
    expect(chooseSuperAgentApprovalTab([approved(override)], opts)).toEqual({ state: 'manage' })
  })
  it.each([
    { pluginSystemEnabled: false },
    { fresh: false },
    { hasWorkspace: false },
    { panelErrors: { [tab]: true as const } }
  ])('keeps existing manager navigation when unavailable (%o)', (extra) => {
    expect(chooseSuperAgentApprovalTab([approved()], { ...opts, ...extra })).toEqual({
      state: 'manage'
    })
  })
  it('never guesses the user project between multiple installed approval cards', () => {
    const anotherKey = 'local.superagent-queue-0123456789ab'
    const another = approved({
      pluginKey: anotherKey,
      status: 'disabled',
      panels: [
        {
          id: 'superagent-approvals',
          title: 'Other',
          tabKey: `plugin:${anotherKey}/superagent-approvals`
        }
      ]
    })
    expect(chooseSuperAgentApprovalTab([approved(), another], opts)).toEqual({ state: 'manage' })
  })
  it('falls back if no actual plugin has been installed', () => {
    expect(chooseSuperAgentApprovalTab([], opts)).toEqual({ state: 'manage' })
  })
})

const navigation = vi.hoisted(() => ({
  getApp: vi.fn(),
  getCatalog: vi.fn(),
  manage: vi.fn(),
  select: vi.fn(),
  open: vi.fn(),
  refresh: vi.fn()
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: navigation.getApp } }))
vi.mock('@/store/plugins/catalog/plugin-contribution-catalog', () => ({
  usePluginPanelsStore: { getState: navigation.getCatalog }
}))
vi.mock('../../app-rail/open-plugins-shortcut', () => ({
  openPluginsFromShortcut: navigation.manage
}))

describe('Super-Agent shortcut uses existing navigation without executing an approval', () => {
  const active = () => ({
    settings: { pluginSystemEnabled: true },
    activeView: 'terminal',
    activeWorktreeId: 'worktree-original',
    setRightSidebarTab: navigation.select,
    setRightSidebarOpen: navigation.open
  })
  beforeEach(() => {
    vi.clearAllMocks()
    navigation.getApp.mockReset().mockImplementation(active)
    navigation.getCatalog.mockReset().mockImplementation(() => ({
      fetchPlugins: navigation.refresh,
      plugins: [approved()],
      fetchStatus: 'ready',
      panelErrors: {}
    }))
    navigation.refresh.mockReset().mockResolvedValue(undefined)
  })
  it('refreshes live authority then opens the exact existing panel', async () => {
    await openSuperAgentApprovals()
    expect(navigation.refresh).toHaveBeenCalledTimes(1)
    expect(navigation.select).toHaveBeenCalledExactlyOnceWith(tab)
    expect(navigation.open).toHaveBeenCalledExactlyOnceWith(true)
    expect(navigation.manage).not.toHaveBeenCalled()
  })
  it('opens only the manager for missing or revoked authority', async () => {
    navigation.getCatalog.mockImplementation(() => ({
      fetchPlugins: navigation.refresh,
      plugins: [approved({ needsReconsent: true })],
      fetchStatus: 'ready',
      panelErrors: {}
    }))
    await openSuperAgentApprovals()
    expect(navigation.manage).toHaveBeenCalledTimes(1)
    expect(navigation.select).not.toHaveBeenCalled()
    expect(navigation.open).not.toHaveBeenCalled()
  })
  it('opens only manager after refresh failure in unchanged workspace', async () => {
    navigation.refresh.mockRejectedValue(new Error('host unavailable'))
    await openSuperAgentApprovals()
    expect(navigation.manage).toHaveBeenCalledTimes(1)
    expect(navigation.select).not.toHaveBeenCalled()
  })
  it('does not navigate after user changes workspace while waiting', async () => {
    navigation.getApp.mockImplementationOnce(active).mockImplementation(() => ({
      ...active(),
      activeWorktreeId: 'another-worktree'
    }))
    await openSuperAgentApprovals()
    expect(navigation.select).not.toHaveBeenCalled()
    expect(navigation.manage).not.toHaveBeenCalled()
  })
  it('does not navigate after user changes view and refresh fails', async () => {
    navigation.getApp.mockImplementationOnce(active).mockImplementation(() => ({
      ...active(),
      activeView: 'settings'
    }))
    navigation.refresh.mockRejectedValue(new Error('host unavailable'))
    await openSuperAgentApprovals()
    expect(navigation.select).not.toHaveBeenCalled()
    expect(navigation.manage).not.toHaveBeenCalled()
  })
})
