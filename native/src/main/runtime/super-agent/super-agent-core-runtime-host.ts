import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  verifyProductSuperAgentCore,
  type ProductSuperAgentCodeClosure
} from '../../../shared/orchestration/product-super-agent-core-integrity.cjs'
import type { NativeOwnerMainIngress } from '../rpc/super-agent-native-owner-main-composition'
import type { SuperAgentEvolutionManager } from './super-agent-evolution-manager'
import type {
  ModelTierSelectionRequest,
  SuperAgentModelRouterHost
} from './super-agent-model-router-host'

export type SuperAgentTaskState =
  | 'queued'
  | 'routing'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type SuperAgentQueuedTask = {
  readonly taskId: string
  readonly projectPath: string
  readonly goal: string
  readonly phase: 'investigate' | 'implement' | 'verify'
  readonly complexity: 'low' | 'medium' | 'high'
  state: SuperAgentTaskState
  assignedWorkerId: string | null
  assignedModelId: string | null
  lastReportSummary: string | null
  readonly createdAt: number
  updatedAt: number
}

export type SuperAgentWorkerReport = {
  readonly taskId: string
  readonly workerId: string
  readonly outcome: 'success' | 'failed' | 'blocked'
  readonly summary: string
  readonly files: readonly string[]
}

export type SuperAgentWorkerExecutor = {
  dispatch(input: {
    readonly task: SuperAgentQueuedTask
    readonly modelId: string | null
    readonly ingress: NativeOwnerMainIngress
  }): Promise<SuperAgentWorkerReport>
}

export type WatchdogStatus = {
  readonly running: boolean
  readonly healthy: boolean
  readonly lastHeartbeatAt: number | null
  readonly restartCount: number
  readonly maxRestarts: number
}

export type SuperAgentCoreRuntimeHostOptions = {
  readonly coreRoot: string
  readonly getIngress: () => NativeOwnerMainIngress | null
  readonly modelRouter: SuperAgentModelRouterHost
  readonly evolutionManager: SuperAgentEvolutionManager
  readonly workerExecutor?: SuperAgentWorkerExecutor
  readonly watchdogIntervalMs?: number
  readonly heartbeatTimeoutMs?: number
  readonly maxRestarts?: number
  readonly onRecovery?: (restartCount: number) => void
}

export function resolveSuperAgentCoreRoot(options: {
  readonly isPackaged: boolean
  readonly resourcesPath: string
  readonly appPath: string
}): string {
  return options.isPackaged
    ? join(options.resourcesPath, 'super-agent-core')
    : join(options.appPath, 'resources', 'super-agent-core')
}

/**
 * Unified formal runtime host for Super-Agent Core, Controller, Worker, and Watchdog:
 * - Verifies `resources/super-agent-core` payload integrity before activation.
 * - Binds the Controller task queue & dispatch entrypoint to the enrolled Owner Main ingress.
 * - Bridges Worker execution, model tier selection, and result reporting.
 * - Runs Watchdog lifecycle management, heartbeat checks, and bounded anomaly recovery.
 */
export class SuperAgentCoreRuntimeHost {
  private readonly options: SuperAgentCoreRuntimeHostOptions
  private readonly tasks = new Map<string, SuperAgentQueuedTask>()
  private verifiedClosure: ProductSuperAgentCodeClosure | null = null
  private started = false
  private closed = false
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private lastHeartbeatAt: number | null = null
  private restartCount = 0

  constructor(options: SuperAgentCoreRuntimeHostOptions) {
    this.options = options
  }

  /** Verifies Super-Agent core package integrity before any runtime startup. */
  verifyCoreIntegrity():
    | { readonly ok: true; readonly closure: ProductSuperAgentCodeClosure }
    | { readonly ok: false; readonly reason: string } {
    try {
      const closure = verifyProductSuperAgentCore(this.options.coreRoot)
      this.verifiedClosure = closure
      return { ok: true, closure }
    } catch (error) {
      this.verifiedClosure = null
      return {
        ok: false,
        reason: error instanceof Error ? error.message : 'core-integrity-verification-failed'
      }
    }
  }

  /** Starts the Controller + Watchdog lifecycle once core integrity & Owner Main ingress are ready. */
  start(): boolean {
    if (this.closed || this.started) {
      return false
    }
    if (!this.verifiedClosure) {
      const check = this.verifyCoreIntegrity()
      if (!check.ok) {
        return false
      }
    }
    if (!this.options.getIngress()) {
      return false
    }
    this.started = true
    this.lastHeartbeatAt = Date.now()
    this.startWatchdog()
    return true
  }

  isReady(): boolean {
    return (
      !this.closed &&
      this.verifiedClosure !== null &&
      this.started &&
      this.options.getIngress() !== null
    )
  }

  hasWorkerExecutor(): boolean {
    return Boolean(this.options.workerExecutor)
  }

  getCoreClosure(): ProductSuperAgentCodeClosure | null {
    return this.verifiedClosure
  }

  // --- Controller: native task queue binding ---

  enqueueTask(input: {
    readonly projectPath: string
    readonly goal: string
    readonly phase?: 'investigate' | 'implement' | 'verify'
    readonly complexity?: 'low' | 'medium' | 'high'
  }): SuperAgentQueuedTask {
    if (!this.isReady()) {
      throw new Error('Super-Agent runtime host is not verified and enrolled')
    }
    const now = Date.now()
    const task: SuperAgentQueuedTask = {
      taskId: `sa_${randomUUID()}`,
      projectPath: input.projectPath,
      goal: input.goal,
      phase: input.phase ?? 'implement',
      complexity: input.complexity ?? 'medium',
      state: 'queued',
      assignedWorkerId: null,
      assignedModelId: null,
      lastReportSummary: null,
      createdAt: now,
      updatedAt: now
    }
    this.tasks.set(task.taskId, task)
    this.recordHeartbeat()
    return task
  }

  getTask(taskId: string): SuperAgentQueuedTask | null {
    return this.tasks.get(taskId) ?? null
  }

  listTasks(): readonly SuperAgentQueuedTask[] {
    return Object.freeze([...this.tasks.values()])
  }

  cancelTask(taskId: string): boolean {
    const task = this.tasks.get(taskId)
    if (!task || task.state === 'completed' || task.state === 'cancelled') {
      return false
    }
    task.state = 'cancelled'
    task.updatedAt = Date.now()
    this.recordHeartbeat()
    return true
  }

  // --- Worker: model selection, native execution, and result callback ---

  async dispatchTask(
    taskId: string,
    accountId: string,
    selectionOverride?: Partial<ModelTierSelectionRequest>
  ): Promise<SuperAgentWorkerReport> {
    if (!this.isReady()) {
      throw new Error('Super-Agent runtime host is not ready for worker dispatch')
    }
    const ingress = this.options.getIngress()
    if (!ingress) {
      throw new Error('Owner Main ingress is no longer active')
    }
    const task = this.tasks.get(taskId)
    if (!task || task.state !== 'queued') {
      throw new Error(`Task ${taskId} is not queued`)
    }
    if (!this.options.workerExecutor) {
      throw new Error('No native worker executor bound to Super-Agent runtime host')
    }

    task.state = 'routing'
    task.updatedAt = Date.now()
    const selectedProfile = this.options.modelRouter.selectModelTier(accountId, {
      phase: selectionOverride?.phase ?? task.phase,
      complexity: selectionOverride?.complexity ?? task.complexity,
      requiredCapabilities: selectionOverride?.requiredCapabilities,
      excludeProvider: selectionOverride?.excludeProvider
    })
    task.assignedModelId = selectedProfile?.id ?? null
    task.state = 'running'
    task.updatedAt = Date.now()
    this.recordHeartbeat()

    try {
      const report = await this.options.workerExecutor.dispatch({
        task,
        modelId: task.assignedModelId,
        ingress
      })
      task.assignedWorkerId = report.workerId
      task.lastReportSummary = report.summary
      task.state = report.outcome === 'success' ? 'completed' : 'failed'
      task.updatedAt = Date.now()
      this.recordHeartbeat()
      return report
    } catch (error) {
      task.state = 'failed'
      task.lastReportSummary = error instanceof Error ? error.message : 'worker-dispatch-failed'
      task.updatedAt = Date.now()
      throw error
    }
  }

  // --- Watchdog: lifecycle management, heartbeat detection, and anomaly recovery ---

  recordHeartbeat(now = Date.now()): void {
    if (!this.closed && this.started) {
      this.lastHeartbeatAt = now
    }
  }

  checkWatchdogHealth(now = Date.now()): WatchdogStatus {
    const timeoutMs = this.options.heartbeatTimeoutMs ?? 30_000
    const maxRestarts = this.options.maxRestarts ?? 5
    const stale =
      this.started && this.lastHeartbeatAt !== null && now - this.lastHeartbeatAt > timeoutMs

    if (stale && !this.closed && this.restartCount < maxRestarts) {
      this.restartCount += 1
      this.lastHeartbeatAt = now
      this.options.onRecovery?.(this.restartCount)
    }

    return Object.freeze({
      running: this.watchdogTimer !== null && !this.closed,
      healthy:
        this.isReady() && this.lastHeartbeatAt !== null && now - this.lastHeartbeatAt <= timeoutMs,
      lastHeartbeatAt: this.lastHeartbeatAt,
      restartCount: this.restartCount,
      maxRestarts
    })
  }

  private startWatchdog(): void {
    if (this.watchdogTimer !== null) {
      return
    }
    const intervalMs = this.options.watchdogIntervalMs ?? 5_000
    this.watchdogTimer = setInterval(() => {
      this.checkWatchdogHealth()
    }, intervalMs)
    if (typeof this.watchdogTimer.unref === 'function') {
      this.watchdogTimer.unref()
    }
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.started = false
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer)
      this.watchdogTimer = null
    }
  }
}
