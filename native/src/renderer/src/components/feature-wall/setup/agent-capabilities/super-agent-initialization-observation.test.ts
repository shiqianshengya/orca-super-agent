import { describe, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../../../../shared/plugins/plugin-list-entry'
import {
  observeSuperAgentInitializationHost,
  observeSuperAgentRuntimeHost
} from '../../../../../../shared/orchestration/super-agent-initialization-status'
import {
  classifySuperAgentInitialization,
  observeSuperAgentInitialization
} from './super-agent-initialization-observation'

const key = 'local.superagent-queue-approvals'
const tab = `plugin:${key}/superagent-approvals` as const
const options = { pluginSystemEnabled: true, hasWorkspace: true, panelErrors: {} }
function plugin(overrides: Partial<PluginHostListEntry> = {}): PluginHostListEntry {
  return {
    pluginKey: key,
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
      reference: 'synthetic-approval-card',
      resolvedCommit: null,
      contentHash: 'a'.repeat(64)
    },
    panels: [{ id: 'superagent-approvals', title: 'Approval', tabKey: tab }],
    ...overrides
  } as PluginHostListEntry
}

describe('Unified initialization only reports observed local facts', () => {
  it('keeps host registration separate from the actual installed approval panel', () => {
    const observed = classifySuperAgentInitialization(
      observeSuperAgentInitializationHost(false),
      [plugin()],
      options
    )
    expect(observed).toEqual({
      ownerMain: 'not-enrolled',
      approval: 'registered',
      pluginWorkerStatus: 'running'
    })
    expect(Object.keys(observed).sort()).toEqual(['approval', 'ownerMain', 'pluginWorkerStatus'])
  })

  it.each([
    { needsReconsent: true },
    { consentFingerprint: null },
    { status: 'pending' },
    { status: 'disabled' },
    { status: 'errored' },
    { status: 'invalid' },
    { isDev: true },
    { hasWorker: false },
    { execution: 'sandboxed-ui' },
    { source: undefined },
    { blockedByKillList: { reason: 'blocked' } },
    { panels: [] }
  ] as Partial<PluginHostListEntry>[])(
    'never reports a revoked, fake or incomplete registration (%o)',
    (override) => {
      const observed = classifySuperAgentInitialization(
        observeSuperAgentInitializationHost(true),
        [plugin(override)],
        options
      )
      expect(observed).toEqual({
        ownerMain: 'enrollment-attempted-unverified',
        approval: 'not-current',
        pluginWorkerStatus: null
      })
    }
  )

  it('accepts the v2 byte observation without interpreting it as a live owner or worker receipt', () => {
    const result = classifySuperAgentInitialization(
      observeSuperAgentInitializationHost(false, 'verified-bytes'),
      [plugin()],
      options
    )
    expect(result).toEqual({
      ownerMain: 'not-enrolled',
      corePayload: 'verified-bytes',
      approval: 'registered',
      pluginWorkerStatus: 'running'
    })
    expect(
      classifySuperAgentInitialization(
        {
          protocol: 'orca-superagent-initialization/2',
          ownerMain: 'not-enrolled',
          corePayload: 'ready'
        },
        [],
        options
      ).ownerMain
    ).toBe('unknown')
  })

  it('distinguishes absent, ambiguous and unavailable without selecting a project', () => {
    expect(classifySuperAgentInitialization(null, [], options)).toEqual({
      ownerMain: 'unknown',
      approval: 'not-found',
      pluginWorkerStatus: null
    })
    expect(
      classifySuperAgentInitialization(
        null,
        [plugin(), plugin({ pluginKey: 'local.superagent-queue-0123456789ab' })],
        options
      ).approval
    ).toBe('ambiguous')
    expect(classifySuperAgentInitialization(null, null, options).approval).toBe('unknown')
    expect(
      classifySuperAgentInitialization(null, [plugin()], { ...options, pluginSystemEnabled: false })
        .approval
    ).toBe('not-current')
    expect(
      classifySuperAgentInitialization(null, [plugin()], { ...options, hasWorkspace: false })
        .approval
    ).toBe('not-current')
    expect(
      classifySuperAgentInitialization(null, [plugin()], {
        ...options,
        panelErrors: { [tab]: true }
      }).approval
    ).toBe('not-current')
  })

  it('never treats a new or malformed host response as proof', () => {
    for (const host of [
      null,
      {},
      { protocol: 'orca-superagent-initialization/1', ownerMain: 'ready' },
      { protocol: 'orca-superagent-initialization/1', ownerMain: 'not-enrolled', live: true }
    ]) {
      expect(classifySuperAgentInitialization(host, [], options).ownerMain).toBe('unknown')
    }
  })

  it('uses the actual read-only query ports only for a local desktop scope', async () => {
    const ports = {
      readHostStatus: vi.fn(async () => observeSuperAgentInitializationHost(false)),
      listLocalPlugins: vi.fn(async () => [plugin()])
    }
    expect(await observeSuperAgentInitialization(false, ports, options)).toEqual({
      ownerMain: 'unknown',
      approval: 'unknown',
      pluginWorkerStatus: null
    })
    expect(ports.readHostStatus).not.toHaveBeenCalled()
    expect(ports.listLocalPlugins).not.toHaveBeenCalled()
    expect((await observeSuperAgentInitialization(true, ports, options)).approval).toBe(
      'registered'
    )
    expect(ports.readHostStatus).toHaveBeenCalledOnce()
    expect(ports.listLocalPlugins).toHaveBeenCalledOnce()
    ports.listLocalPlugins.mockRejectedValueOnce(new Error('unavailable'))
    expect(await observeSuperAgentInitialization(true, ports, options)).toEqual({
      ownerMain: 'not-enrolled',
      approval: 'unknown',
      pluginWorkerStatus: null
    })
  })

  it('all input host/permission combinations retain the independent no-proof boundary', () => {
    for (const attempted of [true, false]) {
      for (const enabled of [true, false]) {
        for (const workspace of [true, false]) {
          for (const panelFault of [true, false]) {
            for (const installed of [true, false]) {
              for (const status of [
                'running',
                'idle',
                'restarting',
                'pending',
                'errored',
                'invalid',
                'disabled'
              ] as const) {
                const observed = classifySuperAgentInitialization(
                  observeSuperAgentInitializationHost(attempted),
                  installed ? [plugin({ status })] : [],
                  {
                    pluginSystemEnabled: enabled,
                    hasWorkspace: workspace,
                    panelErrors: panelFault ? { [tab]: true } : {}
                  }
                )
                expect(observed.ownerMain).toBe(
                  attempted ? 'enrollment-attempted-unverified' : 'not-enrolled'
                )
                const registered =
                  installed &&
                  enabled &&
                  workspace &&
                  !panelFault &&
                  ['running', 'idle', 'restarting'].includes(status)
                expect(observed.approval).toBe(
                  !installed ? 'not-found' : registered ? 'registered' : 'not-current'
                )
                expect(observed.pluginWorkerStatus).toBe(registered ? status : null)
              }
            }
          }
        }
      }
    }
  })

  it('reports protocol v3 live runtime state and bundled approval consent lifecycle', () => {
    const bundledPending = {
      ...plugin({
        pluginKey: 'stablyai.superagent-approvals',
        publisher: 'stablyai',
        official: true,
        bundled: true,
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
      })
    } as PluginHostListEntry
    const liveHost = observeSuperAgentRuntimeHost({
      ownerMain: 'enrolled-active',
      corePayload: 'verified-bytes',
      dispatcher: 'connected',
      worker: 'connected',
      watchdog: 'running',
      evolution: 'disabled-default',
      modelRouter: 'ready-no-credentials',
      orcaLive: 'compiled-data-unsigned'
    })
    const pendingObserved = classifySuperAgentInitialization(liveHost, [bundledPending], {
      ...options,
      hasWorkspace: false
    })
    expect(pendingObserved).toEqual({
      ownerMain: 'enrolled-active',
      corePayload: 'verified-bytes',
      dispatcher: 'connected',
      worker: 'connected',
      watchdog: 'running',
      evolution: 'disabled-default',
      modelRouter: 'ready-no-credentials',
      orcaLive: 'compiled-data-unsigned',
      approval: 'needs-consent',
      pluginWorkerStatus: null
    })
    const activeObserved = classifySuperAgentInitialization(
      liveHost,
      [{ ...bundledPending, status: 'running' }],
      { ...options, hasWorkspace: false }
    )
    expect(activeObserved.approval).toBe('registered')
    expect(activeObserved.pluginWorkerStatus).toBe('running')
  })
})
