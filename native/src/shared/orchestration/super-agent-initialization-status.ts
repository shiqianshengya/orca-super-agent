/**
 * Diagnostic only: the desktop owner-main route requires a separate, current
 * signed enrollment. An attempt at installing it does not prove registration,
 * a dispatcher, Worker, a Watchdog, or OrcaLive is operational.
 */
import type { ProductSuperAgentPayloadObservation } from './product-super-agent-core-integrity.cjs'

type OwnerMainObservation = 'not-enrolled' | 'enrollment-attempted-unverified'
export type SuperAgentInitializationHostStatus = Readonly<
  | { protocol: 'orca-superagent-initialization/1'; ownerMain: OwnerMainObservation }
  | {
      protocol: 'orca-superagent-initialization/2'
      ownerMain: OwnerMainObservation
      corePayload: ProductSuperAgentPayloadObservation
    }
>

export function observeSuperAgentInitializationHost(
  enrollmentAttempted: boolean,
  corePayload?: ProductSuperAgentPayloadObservation
): SuperAgentInitializationHostStatus {
  const ownerMain = enrollmentAttempted ? 'enrollment-attempted-unverified' : 'not-enrolled'
  return corePayload === undefined
    ? Object.freeze({ protocol: 'orca-superagent-initialization/1', ownerMain })
    : Object.freeze({ protocol: 'orca-superagent-initialization/2', ownerMain, corePayload })
}

export function isSuperAgentInitializationHostStatus(
  value: unknown
): value is SuperAgentInitializationHostStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const candidate = value as Record<string, unknown>
  if (
    candidate.ownerMain !== 'not-enrolled' &&
    candidate.ownerMain !== 'enrollment-attempted-unverified'
  ) {
    return false
  }
  return (
    (Object.keys(candidate).length === 2 &&
      candidate.protocol === 'orca-superagent-initialization/1') ||
    (Object.keys(candidate).length === 3 &&
      candidate.protocol === 'orca-superagent-initialization/2' &&
      ['unknown', 'not-packaged', 'invalid', 'verified-bytes'].some(
        (state) => candidate.corePayload === state
      ))
  )
}
