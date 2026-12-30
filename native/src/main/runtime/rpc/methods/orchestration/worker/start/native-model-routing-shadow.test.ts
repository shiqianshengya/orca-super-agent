import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { canonicalRunV2 } from '../../../../../orchestration/db/runs/native-run-v2-canonical-wire'
import { NATIVE_RUN_GRANT_PROTOCOL } from '../../../../../orchestration/db/runs/super-agent-native-run-grant-writer'
import {
  MODEL_OBSERVATION_DOMAIN,
  MODEL_OBSERVATION_RIGHT,
  type NativeModelObservationSource
} from '../../../../../orchestration/model-routing/native-model-observation-authority'
import type { RouteEvidence } from '../../../../../orchestration/model-routing/verified-model-routing'
import { evaluateNativeWorkerRouteShadow } from '../../../../../orchestration/model-routing/native-worker-route-shadow'
import {
  installNativeOwnerMain,
  type NativeOwnerMainIngress
} from '../../../../super-agent-native-owner-main-composition'
import { agentModelCatalogStore } from '../../../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { RuntimeMessageWaiters } from '../../../../../orchestration/mailbox/runtime-message-waiters'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { createLocalWorkerStartDispatch } from './local-worker-start-dispatch'
import { createWorkerLaunchReceipt } from './launch/worker-launch-preferences'

// Only the real local dispatch admission is called; no agent process or network is started.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub includes all members called by the admission under test.
const stub = <T>(members: Partial<T>): T => members as T
const requirements = {
  purpose: 'implement',
  requiredCapabilities: ['coding'],
  requiredPermissions: ['read'],
  contextTokens: 4000,
  maxLatencyMs: 1000,
  maxCostMicros: 0,
  currency: 'USD',
  independentReview: false
}

it('records a passive hold beside the original durable native request; a reopened pending receipt never dispatches a replacement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-shadow-actual-db-'))
  const path = join(dir, 'orchestration.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const run = db.createRun({
      objective: 'fixture',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'fixture no actual launch' })
    const params = WorkerStartParams.parse({
      from: 'term_coord',
      task: task.id,
      agent: 'codex',
      model: 'fixture-model',
      effort: 'high',
      modelRoutingShadow: requirements
    })
    const mode = {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'requested',
      detail: 'fixture'
    } as const
    const launch = createWorkerLaunchReceipt({
      agent: 'codex',
      model: 'fixture-model',
      effort: 'high'
    })
    const mutation = {
      callerFingerprint: 'synthetic-caller',
      requestId: 'synthetic-request',
      method: 'orchestration.workerStart',
      payloadHash: 'a'.repeat(64)
    }
    const start = (m = mutation) => {
      const runtime = stub<OrcaRuntimeService>({
        getOrchestrationDb: () => db,
        getRuntimeId: () => 'fixture-runtime',
        getNestedWorkerMaxDepth: () => Number.MAX_SAFE_INTEGER,
        getTerminalPaneKey: () => null,
        bots: stub<OrcaRuntimeService['bots']>({ list: () => [] })
      })
      return createLocalWorkerStartDispatch(
        {
          params,
          runtime,
          db,
          bindRun: () => run,
          taskDeps: undefined,
          coordinator: null,
          existingTask: task,
          orchestrationMutation: m,
          mode,
          parentPermission: undefined
        },
        {
          params,
          requestedWorktree: 'current',
          createsWorktree: false,
          mode,
          resolvedWorktreeId: 'fixture-worktree',
          repoSelector: undefined,
          agent: 'codex',
          launchReceipt: launch
        }
      )
    }
    const first = start().started
    const state = db.getWorkerDispatch(first.dispatch.id)!
    expect(state).toMatchObject({
      state: 'starting',
      stage: 'accepted',
      agent_terminal_handle: null
    })
    const options = JSON.parse(state.start_options)
    expect(options.launch).toEqual(launch)
    expect(options.modelRoutingShadow).toMatchObject({
      mode: 'shadow',
      state: 'hold',
      reason: 'authority-unavailable',
      considered: 0,
      eligible: 0,
      catalogObservedModels: 0
    })
    expect(options.modelRoutingShadow.recommendation).toBeUndefined()
    const receipt = db.getMutationReceipt(mutation.callerFingerprint, mutation.requestId)!
    expect(receipt).toMatchObject({ state: 'pending', payload_hash: mutation.payloadHash })
    expect(JSON.parse(receipt.receipt!)).toEqual({
      accepted: { taskId: task.id, dispatchId: first.dispatch.id }
    })
    const before = db.db.prepare('SELECT COUNT(*) AS n FROM worker_dispatches').get()
    db.close()
    db = new OrchestrationDb(path)
    expect(db.getWorkerDispatch(first.dispatch.id)?.start_options).toBe(state.start_options)
    for (const [m, code] of [
      [mutation, 'operation_unknown'],
      [{ ...mutation, payloadHash: 'b'.repeat(64) }, 'request_mismatch']
    ] as const) {
      try {
        start(m)
        throw Error('unexpected duplicate acceptance')
      } catch (e) {
        expect(e).toBeInstanceOf(OrchestrationError)
        expect(e).toHaveProperty('code', code)
      }
    }
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM worker_dispatches').get()).toEqual(before)
    expect(db.getMutationReceipt(mutation.callerFingerprint, mutation.requestId)).toMatchObject({
      state: 'pending',
      receipt: receipt.receipt
    })
  } finally {
    db.close()
    const resolved = realpathSync(dir)
    if (
      dirname(resolved) !== realpathSync(tmpdir()) ||
      !basename(resolved).startsWith('orca-shadow-actual-db-')
    )
      throw Error('unexpected fixture directory')
    rmSync(resolved, { recursive: true, force: true })
  }
})

it('the actual native RPC accepts only advisory requirements, never a caller supplied route identity or quote', () => {
  const original = { from: 'term_coord', spec: 'fixture', agent: 'codex', model: 'specified' }
  expect(WorkerStartParams.parse(original).modelRoutingShadow).toBeUndefined()
  expect(
    WorkerStartParams.safeParse({ ...original, modelRoutingShadow: requirements }).success
  ).toBe(true)
  for (const extra of [
    { provider: 'spoofed' },
    { endpointFingerprint: 'a'.repeat(64) },
    { quote: { cost: 0 } },
    { capabilityVerified: true },
    { action: 'dispatch' },
    { maxCostMicros: -1 },
    { currency: 'free' }
  ]) {
    expect(
      WorkerStartParams.safeParse({
        ...original,
        modelRoutingShadow: { ...requirements, ...extra }
      }).success
    ).toBe(false)
  }
})
it('actual native private observation, exact existing account catalogue, and original accepted worker receipt share one original dispatch identity; no repeat or model switch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-shadow-actual-db-'))
  const path = join(dir, 'orchestration.sqlite')
  const db = new OrchestrationDb(path)
  const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex')
  const account = sha('isolated synthetic catalog account for real dispatch fixture')
  const model = 'fixture-qualified-model',
    runtimeId = 'fixture-runtime'
  const waiters = new RuntimeMessageWaiters()
  let detach: (() => void) | null = null
  try {
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()
    const run = db.createRun({
      objective: 'fixture',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = db.createTask({
      runId: run.id,
      spec: 'isolate actual admission without launching'
    })
    const params = WorkerStartParams.parse({
      from: 'term_coord',
      task: task.id,
      agent: 'codex',
      model,
      effort: 'high',
      modelRoutingShadow: requirements
    })
    const mode = {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'requested',
      detail: 'fixture'
    } as const
    const launch = createWorkerLaunchReceipt({ agent: 'codex', model, effort: 'high' })
    const mutation = {
      callerFingerprint,
      requestId: 'fixture-original-route-request',
      method: 'orchestration.workerStart',
      payloadHash: sha('original payload')
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_800_000_000_000)
    const now = 1_800_000_000_000,
      runKeys = generateKeyPairSync('ed25519'),
      modelKeys = generateKeyPairSync('ed25519')
    const runDer = runKeys.publicKey.export({ format: 'der', type: 'spki' }),
      modelDer = modelKeys.publicKey.export({ format: 'der', type: 'spki' })
    const runSigner = {
      protocol: NATIVE_RUN_GRANT_PROTOCOL,
      runtimeId,
      callerFingerprint,
      signerPin: sha(runDer),
      signerEpoch: 1,
      publicKeyDer: runDer,
      notBefore: now - 1000,
      notAfter: now + 120000
    } as const
    const modelSigner = {
      domain: MODEL_OBSERVATION_DOMAIN,
      runtimeId,
      callerFingerprint,
      authorityId: 'fixture-independent-model-observation',
      signerPin: sha(modelDer),
      signerEpoch: 1,
      publicKeyDer: modelDer,
      notBefore: now - 1000,
      notAfter: now + 120000
    } as const
    const fact = <T>(value: T) => ({
      state: 'verified' as const,
      value,
      observedAt: now - 10,
      expiresAt: now + 60000
    })
    const evidence: RouteEvidence = {
      identity: {
        launcher: 'codex',
        provider: 'synthetic-provider',
        model,
        accountFingerprint: account,
        endpointFingerprint: sha('fixture-only endpoint')
      },
      scope: {
        runtimeId,
        runId: run.id,
        generation: run.consumer_generation,
        callerFingerprint,
        requestId: mutation.requestId,
        payloadHash: mutation.payloadHash
      },
      authorityId: modelSigner.authorityId,
      authorityEpoch: 1,
      evidenceId: 'fixture-native-observation',
      sequence: 1,
      membership: fact(true),
      available: fact(true),
      capability: { coding: fact(true) },
      grant: fact(['read'] as const),
      contextTokens: fact(8000),
      efforts: fact(['high']),
      lock: fact('free' as const),
      family: fact('fixture-family'),
      producerFamily: fact('fixture-origin-family'),
      quote: fact({ currency: 'USD', costMicros: 0, reservedMicros: 0, remainingMicros: 0 }),
      latencyP95Ms: fact(25),
      reasoningQualityBasisPoints: fact(8000),
      loadBasisPoints: fact(200)
    }
    const payload = {
      domain: MODEL_OBSERVATION_DOMAIN,
      right: MODEL_OBSERVATION_RIGHT,
      signerPin: modelSigner.signerPin,
      signerEpoch: 1,
      issuedAt: now,
      expiresAt: now + 60000,
      sourceRecordSha: sha('fixture-only provider source'),
      quoteReceiptSha: sha('fixture-only quote'),
      latencyReceiptSha: sha('fixture-only latency'),
      evidence
    }
    const wire = canonicalRunV2({
      payload,
      signature: sign(
        null,
        Buffer.from(MODEL_OBSERVATION_DOMAIN + '\0' + canonicalRunV2(payload)),
        modelKeys.privateKey
      ).toString('base64')
    })
    const source: NativeModelObservationSource = {
      currentSigner: () => modelSigner,
      currentWire: (id) => (id === evidence.evidenceId ? wire : null)
    }
    let ingress: NativeOwnerMainIngress | null = null
    detach = installNativeOwnerMain(
      {
        runtimeId,
        currentDb: () => db,
        isCurrent: () => true,
        readPinnedTerminalIdentity: () => null,
        captureMessageWaiterCancellation: waiters.captureCancellation.bind(waiters)
      },
      {
        callerFingerprint,
        authority: {
          isHostCurrent: () => true,
          currentSigner: () => runSigner,
          isRegistrationCurrent: () => false,
          isGrantCurrent: () => false
        },
        readSource: { current: () => null },
        modelObservationSource: source,
        attach: (i) => {
          ingress = i
          return () => {}
        }
      }
    )
    expect(detach).not.toBeNull()
    // The peer is synthetic, but this is the actual private host ingress, original SQLite and
    // real model catalogue store with its own input stamp/completeness requirements.
    const register = () => {
      if (!ingress) throw Error('missing private ingress')
      return ingress.registerModelRoutingEvidence(wire)
    }
    expect(register()).toBe(true)
    const inspect = () =>
      evaluateNativeWorkerRouteShadow({
        db,
        scope: evidence.scope,
        requirements: params.modelRoutingShadow ?? null,
        priorOperation: false,
        requestedAgent: 'codex',
        requestedModel: model,
        requestedEffort: 'high'
      })
    expect(inspect()).toMatchObject({
      state: 'hold',
      reason: 'catalog-observation-unavailable',
      catalogObservedModels: 0
    })
    agentModelCatalogStore.observeInputs(account, 'isolated-fixture-catalog-stamp')
    await agentModelCatalogStore.refresh(account, 'codex', async () => ({
      origin: 'probe',
      complete: true,
      accountKnown: true,
      models: [
        {
          id: model,
          label: 'Fixture only',
          isDefault: true,
          efforts: [{ value: 'high', label: 'High' }]
        }
      ]
    }))
    expect(inspect()).toMatchObject({
      state: 'recommend',
      catalogObservedModels: 1,
      recommendation: { observationSha256: sha(wire) }
    })
    const runtime = stub<OrcaRuntimeService>({
      getOrchestrationDb: () => db,
      getRuntimeId: () => runtimeId,
      getNestedWorkerMaxDepth: () => Number.MAX_SAFE_INTEGER,
      getTerminalPaneKey: () => null,
      bots: stub<OrcaRuntimeService['bots']>({ list: () => [] })
    })
    const start = () =>
      createLocalWorkerStartDispatch(
        {
          params,
          runtime,
          db,
          bindRun: () => run,
          taskDeps: undefined,
          coordinator: null,
          existingTask: task,
          orchestrationMutation: mutation,
          mode,
          parentPermission: undefined
        },
        {
          params,
          requestedWorktree: 'current',
          createsWorktree: false,
          mode,
          resolvedWorktreeId: 'fixture-worktree',
          repoSelector: undefined,
          agent: 'codex',
          launchReceipt: launch
        }
      )
    const accepted = start().started
    const options = JSON.parse(db.getWorkerDispatch(accepted.dispatch.id)!.start_options)
    expect(options.modelRoutingShadow).toMatchObject({
      mode: 'shadow',
      state: 'recommend',
      catalogObservedModels: 1,
      recommendation: { model, observationSha256: sha(wire) }
    })
    expect(db.db.prepare('SELECT wire_sha FROM native_model_observations').get()?.wire_sha).toBe(
      sha(wire)
    )
    expect(options.launch).toEqual(launch)
    const receipt = db.getMutationReceipt(callerFingerprint, mutation.requestId)!
    expect(JSON.parse(receipt.receipt!)).toEqual({
      accepted: { taskId: task.id, dispatchId: accepted.dispatch.id }
    })
    expect(() => start()).toThrow(OrchestrationError)
    expect(register()).toBe(false)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM worker_dispatches').get()?.n).toBe(1)
    expect(db.getWorkerDispatch(accepted.dispatch.id)?.agent_terminal_handle).toBeNull()
    expect(db.getMutationReceipt(callerFingerprint, mutation.requestId)).toEqual(receipt)
  } finally {
    vi.useRealTimers()
    detach?.()
    agentModelCatalogStore.observeInputs(account, 'fixture-retired')
    db.close()
    const resolved = realpathSync(dir)
    if (
      dirname(resolved) !== realpathSync(tmpdir()) ||
      !basename(resolved).startsWith('orca-shadow-actual-db-')
    )
      throw Error('unexpected fixture directory')
    rmSync(resolved, { recursive: true, force: true })
  }
})
