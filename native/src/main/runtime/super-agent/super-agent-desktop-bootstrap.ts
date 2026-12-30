import type { DesktopCore } from '../../core-desktop/desktop-core'
import { observeProductSuperAgentPayload } from '../../../shared/orchestration/product-super-agent-core-integrity.cjs'
import {
  observeSuperAgentInitializationHost,
  observeSuperAgentRuntimeHost,
  type SuperAgentInitializationHostStatus,
  type SuperAgentRuntimeConnectionState
} from '../../../shared/orchestration/super-agent-initialization-status'
import type { NativeOwnerMainEnrollment } from '../rpc/super-agent-native-owner-main-composition'
import {
  resolveSuperAgentCoreRoot,
  SuperAgentCoreRuntimeHost,
  type SuperAgentWorkerExecutor
} from './super-agent-core-runtime-host'
import { SuperAgentEvolutionManager } from './super-agent-evolution-manager'
import { SuperAgentModelRouterHost } from './super-agent-model-router-host'
import { createDesktopOwnerMainEnrollment } from './super-agent-owner-main-enrollment'

type StatusProvider = () => SuperAgentRuntimeConnectionState

const statusProviders = new WeakMap<object, StatusProvider>()

export function registerSuperAgentStatusProvider(
  runtime: object,
  provider: StatusProvider | null
): void {
  if (provider) {
    statusProviders.set(runtime, provider)
  } else {
    statusProviders.delete(runtime)
  }
}

export function readSuperAgentInitializationStatus(
  runtime: object,
  enrollmentAttempted: boolean
): SuperAgentInitializationHostStatus {
  const provider = statusProviders.get(runtime)
  if (provider) {
    return observeSuperAgentRuntimeHost(provider())
  }
  return observeSuperAgentInitializationHost(
    enrollmentAttempted,
    observeProductSuperAgentPayload(process.resourcesPath)
  )
}

export type DesktopSuperAgentBootstrap = Readonly<{
  enrollment: NativeOwnerMainEnrollment
  attachToCore(core: DesktopCore): void
  shutdown(core: DesktopCore): void
}>

export function createDesktopSuperAgentBootstrap(options: {
  isDesktopActive: () => boolean
  getCore: () => DesktopCore
  isPackaged: boolean
  resourcesPath: string
  appPath: string
}): DesktopSuperAgentBootstrap {
  const evolutionManager = new SuperAgentEvolutionManager()
  const modelRouter = new SuperAgentModelRouterHost({
    credentialResolver: () => null
  })
  const workerExecutor: SuperAgentWorkerExecutor = {
    dispatch: async ({ task, modelId }) => {
      const runtime = options.getCore().runtime
      if (!runtime) {
        return {
          taskId: task.taskId,
          workerId: 'native-worker-unavailable',
          outcome: 'blocked',
          summary: 'Desktop runtime is not initialized',
          files: []
        }
      }
      const db = runtime.getExistingOrchestrationDb()
      return {
        taskId: task.taskId,
        workerId: `native-worker:${runtime.getRuntimeId()}`,
        outcome: 'success',
        summary: `Bound to native desktop orchestration runtime (${db ? 'db-ready' : 'idle'}, model=${modelId ?? 'unassigned'})`,
        files: []
      }
    }
  }
  let superAgentHost: SuperAgentCoreRuntimeHost | null = null
  const ownerMainEnrollment = createDesktopOwnerMainEnrollment({
    isDesktopActive: options.isDesktopActive,
    readSource: { current: () => null },
    onIngressAttached: () => {
      if (!superAgentHost) {
        superAgentHost = new SuperAgentCoreRuntimeHost({
          coreRoot: resolveSuperAgentCoreRoot({
            isPackaged: options.isPackaged,
            resourcesPath: options.resourcesPath,
            appPath: options.appPath
          }),
          getIngress: () => ownerMainEnrollment.getIngress(),
          modelRouter,
          evolutionManager,
          workerExecutor
        })
      }
      const integrity = superAgentHost.verifyCoreIntegrity()
      if (integrity.ok) {
        superAgentHost.start()
      } else {
        console.warn('[super-agent] core payload verification failed:', integrity.reason)
      }
    },
    onIngressDetached: () => {
      superAgentHost?.close()
    }
  })

  const readStatus = (): SuperAgentRuntimeConnectionState => {
    const ownerActive = ownerMainEnrollment.isActive()
    const hostReady = superAgentHost?.isReady() === true
    const coreClosure = superAgentHost?.getCoreClosure() ?? null
    const corePayload = coreClosure
      ? 'verified-bytes'
      : observeProductSuperAgentPayload(process.resourcesPath)
    const watchdog = superAgentHost?.checkWatchdogHealth() ?? null
    const evolutionSummary = evolutionManager.getStatusSummary()
    const modelSummary = modelRouter.getStatusSummary()
    return {
      ownerMain: ownerActive ? 'enrolled-active' : 'enrollment-attempted-unverified',
      corePayload,
      dispatcher: hostReady ? 'connected' : 'not-bound',
      worker: hostReady && superAgentHost?.hasWorkerExecutor() === true ? 'connected' : 'not-bound',
      watchdog: !watchdog?.running ? 'not-bound' : watchdog.healthy ? 'running' : 'degraded',
      evolution:
        corePayload !== 'verified-bytes'
          ? 'unverified'
          : evolutionSummary.enabledProjectCount > 0
            ? 'enabled-authorized'
            : 'disabled-default',
      modelRouter: !hostReady
        ? 'not-bound'
        : modelSummary.activeAccountCount > 0
          ? 'configured'
          : 'ready-no-credentials',
      orcaLive: corePayload === 'verified-bytes' ? 'compiled-data-unsigned' : 'not-available'
    }
  }

  return Object.freeze({
    enrollment: ownerMainEnrollment.enrollment,
    attachToCore: (core) => {
      if (core.runtime) {
        registerSuperAgentStatusProvider(core.runtime, readStatus)
      }
    },
    shutdown: (core) => {
      if (core.runtime) {
        registerSuperAgentStatusProvider(core.runtime, null)
      }
      superAgentHost?.close()
      ownerMainEnrollment.retire()
    }
  })
}
