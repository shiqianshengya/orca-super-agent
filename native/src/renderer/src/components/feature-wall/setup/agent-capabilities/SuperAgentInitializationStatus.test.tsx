// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  observeSuperAgentInitializationHost,
  observeSuperAgentRuntimeHost
} from '../../../../../../shared/orchestration/super-agent-initialization-status'
import { SuperAgentInitializationStatus } from './SuperAgentInitializationStatus'

const fixture = vi.hoisted(() => ({
  host: vi.fn(),
  plugins: vi.fn(),
  openApprovals: vi.fn(),
  refreshSkills: vi.fn(),
  unsubscribe: vi.fn(),
  onChanged: vi.fn(),
  app: {
    settings: { pluginSystemEnabled: true },
    activeView: 'terminal',
    activeWorktreeId: 'original-workspace'
  },
  catalog: { panelErrors: {} }
}))
vi.mock('@/store/index', () => ({
  useAppStore: (select: (state: typeof fixture.app) => unknown) => select(fixture.app)
}))
vi.mock('@/store/plugins/catalog/plugin-contribution-catalog', () => ({
  usePluginPanelsStore: (select: (state: typeof fixture.catalog) => unknown) =>
    select(fixture.catalog)
}))
vi.mock('../../../plugins/integration/open-super-agent-approvals', () => ({
  openSuperAgentApprovals: fixture.openApprovals
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, text: string, vars?: { state: string }) =>
    vars ? text.replace('{{state}}', vars.state) : text
}))

const originalApi = Object.getOwnPropertyDescriptor(window, 'api')
beforeEach(() => {
  vi.clearAllMocks()
  fixture.host.mockReset().mockResolvedValue(observeSuperAgentInitializationHost(false))
  fixture.plugins.mockReset().mockResolvedValue([])
  fixture.refreshSkills.mockReset().mockResolvedValue(undefined)
  fixture.onChanged.mockReset().mockReturnValue(fixture.unsubscribe)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      runtime: { getSuperAgentInitializationStatus: fixture.host },
      plugins: { list: fixture.plugins, onChanged: fixture.onChanged }
    }
  })
})
afterEach(() => {
  cleanup()
  if (originalApi) {
    Object.defineProperty(window, 'api', originalApi)
  } else {
    Reflect.deleteProperty(window, 'api')
  }
})

describe('visible unified setup uses the current local read-only bridge', () => {
  it('shows all custom connections as unverified, refreshes actual skills and status, and opens only existing approvals navigation', async () => {
    render(
      <SuperAgentInitializationStatus localScope={true} refreshSkills={fixture.refreshSkills} />
    )
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('not enrolled'))
    expect(screen.getByText('Approval panel not installed')).toBeTruthy()
    expect(screen.getByText('Core integrity not verified; no automatic start')).toBeTruthy()
    expect(screen.getAllByText('Verified connection unavailable; no automatic start')).toHaveLength(
      4
    )
    expect(fixture.host).toHaveBeenCalledOnce()
    expect(fixture.plugins).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(fixture.host).toHaveBeenCalledTimes(2))
    expect(fixture.refreshSkills).toHaveBeenCalledOnce()
    expect(fixture.plugins).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Open approvals / Plugin Manager' }))
    expect(fixture.openApprovals).toHaveBeenCalledOnce()
  })

  it('distinguishes verified data bytes from signed host and local registration from workspace authority', async () => {
    const pluginKey = 'local.superagent-queue-approvals'
    fixture.host.mockResolvedValue(observeSuperAgentInitializationHost(false, 'verified-bytes'))
    fixture.plugins.mockResolvedValue([
      {
        pluginKey,
        publisher: 'local',
        official: false,
        bundled: false,
        isDev: false,
        execution: 'trusted-worker',
        hasWorker: true,
        consentFingerprint: `sha256-${'A'.repeat(43)}=`,
        needsReconsent: false,
        status: 'running',
        source: {
          kind: 'local-path',
          reference: 'synthetic',
          resolvedCommit: null,
          contentHash: 'a'.repeat(64)
        },
        panels: [
          {
            id: 'superagent-approvals',
            title: 'Approval',
            tabKey: `plugin:${pluginKey}/superagent-approvals`
          }
        ]
      }
    ])
    render(
      <SuperAgentInitializationStatus localScope={true} refreshSkills={fixture.refreshSkills} />
    )
    await waitFor(() =>
      expect(
        screen.getByText(
          'Bundled code integrity checked (not a runtime signature or authorization)'
        )
      ).toBeTruthy()
    )
    expect(
      screen.getByText(
        'Local approval panel registered; current workspace authorization is not verified'
      )
    ).toBeTruthy()
    expect(
      screen.getByText(
        'Compiled data bundled; signed Windows host and current authorization not verified'
      )
    ).toBeTruthy()
    expect(screen.getAllByText('Verified connection unavailable; no automatic start')).toHaveLength(
      3
    )
    expect(
      screen.getByText(
        'Core bundled; project opt-in not verified. Off by default; no automatic install or publish.'
      )
    ).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('not enrolled')
    expect(fixture.openApprovals).not.toHaveBeenCalled()
  })

  it('does not scan this machine from a remote setup', async () => {
    render(
      <SuperAgentInitializationStatus localScope={false} refreshSkills={fixture.refreshSkills} />
    )
    expect(screen.getByRole('status').textContent).toContain('Select this computer')
    expect(
      (screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled
    ).toBe(true)
    expect(fixture.host).not.toHaveBeenCalled()
    expect(fixture.plugins).not.toHaveBeenCalled()
    expect(fixture.openApprovals).not.toHaveBeenCalled()
  })

  it('invalidates a late local result when the scope changes', async () => {
    let resolveHost!: (value: unknown) => void
    fixture.host.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHost = resolve
        })
    )
    const { rerender } = render(
      <SuperAgentInitializationStatus localScope={true} refreshSkills={fixture.refreshSkills} />
    )
    await waitFor(() => expect(fixture.host).toHaveBeenCalledOnce())
    rerender(
      <SuperAgentInitializationStatus localScope={false} refreshSkills={fixture.refreshSkills} />
    )
    resolveHost(observeSuperAgentInitializationHost(false))
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Select this computer')
    )
    expect(screen.queryByText('Approval panel not installed')).toBeNull()
  })

  it('renders live connected protocol v3 status for Owner Main, Controller, Worker, Watchdog, Evolution, Model Router, and bundled approvals', async () => {
    fixture.host.mockResolvedValue(
      observeSuperAgentRuntimeHost({
        ownerMain: 'enrolled-active',
        corePayload: 'verified-bytes',
        dispatcher: 'connected',
        worker: 'connected',
        watchdog: 'running',
        evolution: 'disabled-default',
        modelRouter: 'ready-no-credentials',
        orcaLive: 'compiled-data-unsigned'
      })
    )
    fixture.plugins.mockResolvedValue([
      {
        pluginKey: 'stablyai.superagent-approvals',
        publisher: 'stablyai',
        official: true,
        bundled: true,
        isDev: false,
        execution: 'trusted-worker',
        hasWorker: true,
        consentFingerprint: `sha256-${'A'.repeat(43)}=`,
        needsReconsent: false,
        status: 'pending',
        source: {
          kind: 'bundled',
          reference: 'bundled:stablyai.superagent-approvals',
          resolvedCommit: null,
          contentHash: 'b'.repeat(64)
        },
        panels: [
          {
            id: 'superagent-approvals',
            title: 'Approval',
            tabKey: 'plugin:stablyai.superagent-approvals/superagent-approvals'
          }
        ]
      }
    ])
    render(
      <SuperAgentInitializationStatus localScope={true} refreshSkills={fixture.refreshSkills} />
    )
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('enrolled and active')
    )
    expect(screen.getByText('Core integrity verified and bound to desktop runtime')).toBeTruthy()
    expect(screen.getByText('Connected to native task queue and dispatch host')).toBeTruthy()
    expect(
      screen.getByText('Connected to native Worker executor and model tier selector')
    ).toBeTruthy()
    expect(screen.getByText('Running (heartbeat healthy, anomaly recovery active)')).toBeTruthy()
    expect(
      screen.getByText(
        'Bundled approval panel installed; open Plugin Manager to approve and activate'
      )
    ).toBeTruthy()
    expect(
      screen.getByText('Connected to runtime (awaiting runtime API credentials and budget cap)')
    ).toBeTruthy()
  })
})
