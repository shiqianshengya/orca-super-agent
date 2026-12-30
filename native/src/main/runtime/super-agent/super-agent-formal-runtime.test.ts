import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDesktopOwnerMainEnrollment } from './super-agent-owner-main-enrollment'
import { SuperAgentCoreRuntimeHost } from './super-agent-core-runtime-host'
import { SuperAgentEvolutionManager } from './super-agent-evolution-manager'
import { SuperAgentModelRouterHost } from './super-agent-model-router-host'
import type { NativeOwnerMainIngress } from '../rpc/super-agent-native-owner-main-composition'

const CORE_ROOT = join(process.cwd(), 'resources', 'super-agent-core')

function createMockIngress(): NativeOwnerMainIngress {
  return {
    prepareTerminalMailOriginal: () => true,
    prepareTerminalMailCommonEpochOriginal: () => true,
    retireTerminalMailCommonEpochOriginal: () => true,
    observeTerminalMailOriginal: () => null,
    registerRunGrant: () => 'committed',
    registerModelRoutingEvidence: () => true,
    registerSingleModelTurnApproval: () => true,
    receive: () => true,
    receivePrivate: () => true
  }
}

describe('Super-Agent formal runtime integration', () => {
  it('enrolls Owner Main with ApprovedRunGrantSigner and fails closed on retire', () => {
    let active = true
    const handle = createDesktopOwnerMainEnrollment({
      isDesktopActive: () => active,
      readSource: { current: () => null }
    })

    expect(handle.callerFingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(handle.enrollment.authority.isHostCurrent('rt-prod', handle.callerFingerprint)).toBe(
      true
    )
    const signer = handle.enrollment.authority.currentSigner()
    expect(signer?.protocol).toBe('orca.native-run-owner-grant/v1')
    expect(signer?.signerPin).toBe(handle.callerFingerprint)

    const detach = handle.enrollment.attach(createMockIngress())
    expect(handle.isActive()).toBe(true)

    active = false
    expect(handle.isActive()).toBe(false)
    expect(handle.enrollment.authority.currentSigner()).toBeNull()
    detach()
  })

  it('verifies real super-agent-core payload, binds Controller/Worker, and recovers Watchdog', async () => {
    const evolution = new SuperAgentEvolutionManager()
    const router = new SuperAgentModelRouterHost({ credentialResolver: () => null })
    router.registerProfile({
      id: 'openai-balanced',
      provider: 'openai',
      model: 'gpt-4.1',
      modelVersion: '2026-01',
      tier: 'balanced',
      endpoint: 'https://api.openai.com/v1/responses',
      capabilities: ['coding'],
      estimatedCostMicrosPerCall: 1000
    })
    router.authorizeBudget({
      accountId: 'acct-main',
      authorizationId: 'auth-main',
      authorizationExpiresAt: Date.now() + 60_000,
      maxCalls: 3,
      maxCostMicros: 10_000
    })

    const owner = createDesktopOwnerMainEnrollment({
      isDesktopActive: () => true,
      readSource: { current: () => null }
    })
    owner.enrollment.attach(createMockIngress())

    let recoveries = 0
    const host = new SuperAgentCoreRuntimeHost({
      coreRoot: CORE_ROOT,
      getIngress: () => owner.getIngress(),
      modelRouter: router,
      evolutionManager: evolution,
      watchdogIntervalMs: 60_000,
      heartbeatTimeoutMs: 1_000,
      maxRestarts: 2,
      onRecovery: (count) => {
        recoveries = count
      },
      workerExecutor: {
        async dispatch({ task, modelId }) {
          return {
            taskId: task.taskId,
            workerId: 'native-worker-1',
            outcome: 'success',
            summary: `completed with ${modelId}`,
            files: ['src/main.ts']
          }
        }
      }
    })

    const integrity = host.verifyCoreIntegrity()
    expect(integrity.ok).toBe(true)
    expect(host.start()).toBe(true)

    const task = host.enqueueTask({
      projectPath: 'D:\\demo',
      goal: 'Implement feature',
      phase: 'implement',
      complexity: 'medium'
    })
    const report = await host.dispatchTask(task.taskId, 'acct-main')
    expect(report.outcome).toBe('success')
    expect(host.getTask(task.taskId)?.assignedModelId).toBe('openai-balanced')

    const now = Date.now()
    host.recordHeartbeat(now)
    const status = host.checkWatchdogHealth(now + 2_500)
    expect(recoveries).toBe(1)
    expect(status.restartCount).toBe(1)

    host.close()
    expect(host.isReady()).toBe(false)
  })

  it('enforces self-evolution authorization, verification gate, and rollback', () => {
    const evolution = new SuperAgentEvolutionManager()
    const project = 'D:\\evolution-project'
    expect(evolution.getEffectiveEvolutionConfig(project).enabled).toBe(false)

    evolution.authorizeProject({
      projectPath: project,
      authorizedBy: 'owner',
      policyFingerprint: 'b'.repeat(64),
      enabled: true
    })
    const applied = evolution.verifyAndApplyRevision({
      projectPath: project,
      candidateMode: 'enabled',
      checksPassed: true,
      verificationEvidence: 'vitest green'
    })
    expect(applied.ok).toBe(true)

    const rolled = evolution.rollbackToRevision(project)
    expect(rolled.ok).toBe(true)
    expect(evolution.getCurrentRevision(project)?.rollbackOf).toBe(2)
  })

  it('enforces model auto-routing budget caps and credential injection', async () => {
    const router = new SuperAgentModelRouterHost({
      credentialResolver: (accountId, provider) =>
        accountId === 'acct-1' && provider === 'gemini'
          ? { provider: 'gemini', apiKey: 'injected-at-runtime' }
          : null,
      invoker: async ({ profile }) => ({
        providerRequestId: 'prov-req-1',
        inputTokens: 100,
        outputTokens: 50,
        costMicros: profile.estimatedCostMicrosPerCall,
        output: { ok: true }
      })
    })
    router.registerProfile({
      id: 'gemini-fast',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      modelVersion: '2026-01',
      tier: 'fast',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash',
      capabilities: ['investigation'],
      estimatedCostMicrosPerCall: 500
    })
    router.authorizeBudget({
      accountId: 'acct-1',
      authorizationId: 'auth-1',
      authorizationExpiresAt: Date.now() + 60_000,
      maxCalls: 1,
      maxCostMicros: 1_000
    })

    const first = await router.execute({
      taskId: 't1',
      accountId: 'acct-1',
      selection: { phase: 'investigate', complexity: 'low' },
      payload: { prompt: 'inspect' }
    })
    expect(first.ok).toBe(true)

    const second = await router.execute({
      taskId: 't2',
      accountId: 'acct-1',
      selection: { phase: 'investigate', complexity: 'low' },
      payload: { prompt: 'over limit' }
    })
    expect(second.ok).toBe(false)
  })
})
