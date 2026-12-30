/**
 * Read-only diagnostic protocol for the desktop Super-Agent runtime.
 * Protocol v1/v2 preserve legacy attempt-only reporting; protocol v3 reports
 * verified live main-process enrollment, core integrity, Controller, Worker,
 * Watchdog, Evolution opt-in, model router, and OrcaLive signing state without
 * fabricating external code-signing or third-party credentials.
 */
import type { ProductSuperAgentPayloadObservation } from './product-super-agent-core-integrity.cjs'

export type OwnerMainObservation =
  | 'not-enrolled'
  | 'enrollment-attempted-unverified'
  | 'enrolled-active'

export type SuperAgentDispatcherStatus = 'connected' | 'not-bound'
export type SuperAgentWorkerStatus = 'connected' | 'not-bound'
export type SuperAgentWatchdogStatus = 'running' | 'degraded' | 'not-bound'
export type SuperAgentEvolutionStatus = 'disabled-default' | 'enabled-authorized' | 'unverified'
export type SuperAgentModelRouterStatus = 'ready-no-credentials' | 'configured' | 'not-bound'
export type SuperAgentOrcaLiveStatus =
  | 'verified-signed-host'
  | 'compiled-data-unsigned'
  | 'not-available'

export type SuperAgentRuntimeConnectionState = Readonly<{
  ownerMain: OwnerMainObservation
  corePayload: ProductSuperAgentPayloadObservation
  dispatcher: SuperAgentDispatcherStatus
  worker: SuperAgentWorkerStatus
  watchdog: SuperAgentWatchdogStatus
  evolution: SuperAgentEvolutionStatus
  modelRouter: SuperAgentModelRouterStatus
  orcaLive: SuperAgentOrcaLiveStatus
}>

export type SuperAgentInitializationHostStatus = Readonly<
  | {
      protocol: 'orca-superagent-initialization/1'
      ownerMain: 'not-enrolled' | 'enrollment-attempted-unverified'
    }
  | {
      protocol: 'orca-superagent-initialization/2'
      ownerMain: 'not-enrolled' | 'enrollment-attempted-unverified'
      corePayload: ProductSuperAgentPayloadObservation
    }
  | ({
      protocol: 'orca-superagent-initialization/3'
    } & SuperAgentRuntimeConnectionState)
>

const PAYLOAD_STATES = new Set(['unknown', 'not-packaged', 'invalid', 'verified-bytes'])
const OWNER_MAIN_V3_STATES = new Set([
  'not-enrolled',
  'enrollment-attempted-unverified',
  'enrolled-active'
])
const DISPATCHER_STATES = new Set(['connected', 'not-bound'])
const WORKER_STATES = new Set(['connected', 'not-bound'])
const WATCHDOG_STATES = new Set(['running', 'degraded', 'not-bound'])
const EVOLUTION_STATES = new Set(['disabled-default', 'enabled-authorized', 'unverified'])
const MODEL_ROUTER_STATES = new Set(['ready-no-credentials', 'configured', 'not-bound'])
const ORCA_LIVE_STATES = new Set([
  'verified-signed-host',
  'compiled-data-unsigned',
  'not-available'
])

export function observeSuperAgentInitializationHost(
  enrollmentAttempted: boolean,
  corePayload?: ProductSuperAgentPayloadObservation
): SuperAgentInitializationHostStatus {
  const ownerMain = enrollmentAttempted ? 'enrollment-attempted-unverified' : 'not-enrolled'
  return corePayload === undefined
    ? Object.freeze({ protocol: 'orca-superagent-initialization/1', ownerMain })
    : Object.freeze({ protocol: 'orca-superagent-initialization/2', ownerMain, corePayload })
}

export function observeSuperAgentRuntimeHost(
  state: SuperAgentRuntimeConnectionState
): SuperAgentInitializationHostStatus {
  return Object.freeze({
    protocol: 'orca-superagent-initialization/3',
    ownerMain: state.ownerMain,
    corePayload: state.corePayload,
    dispatcher: state.dispatcher,
    worker: state.worker,
    watchdog: state.watchdog,
    evolution: state.evolution,
    modelRouter: state.modelRouter,
    orcaLive: state.orcaLive
  })
}

export function isSuperAgentInitializationHostStatus(
  value: unknown
): value is SuperAgentInitializationHostStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const candidate = value as Record<string, unknown>
  const keys = Object.keys(candidate)
  if (
    keys.length === 2 &&
    candidate.protocol === 'orca-superagent-initialization/1' &&
    (candidate.ownerMain === 'not-enrolled' ||
      candidate.ownerMain === 'enrollment-attempted-unverified')
  ) {
    return true
  }
  if (
    keys.length === 3 &&
    candidate.protocol === 'orca-superagent-initialization/2' &&
    (candidate.ownerMain === 'not-enrolled' ||
      candidate.ownerMain === 'enrollment-attempted-unverified') &&
    typeof candidate.corePayload === 'string' &&
    PAYLOAD_STATES.has(candidate.corePayload)
  ) {
    return true
  }
  return (
    keys.length === 9 &&
    candidate.protocol === 'orca-superagent-initialization/3' &&
    typeof candidate.ownerMain === 'string' &&
    OWNER_MAIN_V3_STATES.has(candidate.ownerMain) &&
    typeof candidate.corePayload === 'string' &&
    PAYLOAD_STATES.has(candidate.corePayload) &&
    typeof candidate.dispatcher === 'string' &&
    DISPATCHER_STATES.has(candidate.dispatcher) &&
    typeof candidate.worker === 'string' &&
    WORKER_STATES.has(candidate.worker) &&
    typeof candidate.watchdog === 'string' &&
    WATCHDOG_STATES.has(candidate.watchdog) &&
    typeof candidate.evolution === 'string' &&
    EVOLUTION_STATES.has(candidate.evolution) &&
    typeof candidate.modelRouter === 'string' &&
    MODEL_ROUTER_STATES.has(candidate.modelRouter) &&
    typeof candidate.orcaLive === 'string' &&
    ORCA_LIVE_STATES.has(candidate.orcaLive)
  )
}
