import { createHash } from 'node:crypto'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { RoutingRequirements, RoutingScope, ShadowDecision, ShadowRequest } from './verified-model-routing'
import type { OrchestrationDb } from '../db/orchestration-db'
import { evaluateNativeModelObservation } from './native-model-observation-authority'

// Stock has no trusted product/owner route attestor, real provider budget quote, or registered
// endpoint authority. Do not fabricate one from a model label or a catalogue listing. Future
// enrollment must be a separately reviewed host composition with actual independent verifiers.


type NativeShadowReceipt = Readonly<{
  mode: 'shadow'
  state: ShadowDecision['state']
  reason: ShadowDecision['reason'] | 'shadow-evaluation-failed' | 'catalog-observation-unavailable'
  considered: number
  eligible: number
  rejected: ShadowDecision['rejected']
  catalogObservedModels: number
  // Account and endpoint evidence are intentionally not exported through conventional worker-show.
  recommendation?: { model: string; routeFingerprint: string; score: number; evidenceId: string; observationSha256:string }
}>

export function evaluateNativeWorkerRouteShadow(args: {
  db?: OrchestrationDb
  scope: RoutingScope | null
  requirements: RoutingRequirements | null
  priorOperation: boolean
  requestedAgent: string | null
  requestedModel: string | null
  requestedEffort: string | null
}): NativeShadowReceipt {
  try {
    const request: ShadowRequest = {
      scope: args.scope,
      requirements: args.requirements,
      operation: args.priorOperation ? 'unknown' : 'fresh',
      explicitLauncher: args.requestedAgent,
      explicitModel: args.requestedModel,
      explicitEffort: args.requestedEffort
    }
    const {decision,observationSha256}=evaluateNativeModelObservation(args.db,request)
    const rec = decision.recommendation
    // No unregistered caller/worker gets even a count of other accounts' catalogue rows.
    // A future verified recommendation may only observe its independently bound account and model.
    // This purely passive listing remains informational; it is not endpoint or capability proof.
    const catalogObservedModels = rec ? agentModelCatalogStore.routingObservations().filter(row =>
      row.launcher === rec.identity.launcher && row.accountFingerprint === rec.identity.accountFingerprint && row.model === rec.identity.model && (args.requestedEffort===null||row.efforts?.includes(args.requestedEffort)===true)
    ).length : 0
    // Both the signed independent route observation and the exact local account catalogue
    // are necessary; no catalogue match does not authorize an alternative route.
    if(rec&&(!observationSha256||catalogObservedModels===0))return {
      mode:'shadow',state:'hold',reason:'catalog-observation-unavailable',considered:decision.considered,
      eligible:0,rejected:decision.rejected,catalogObservedModels:0
    }
    return {
      mode:'shadow', state:decision.state, reason:decision.reason,
      considered:decision.considered, eligible:decision.eligible, rejected:decision.rejected,
      catalogObservedModels,
      ...(rec && observationSha256 ? { recommendation: {
        model: rec.identity.model,
        routeFingerprint: createHash('sha256').update(JSON.stringify(rec.identity)).digest('hex'),
        score:rec.score, evidenceId:rec.evidenceId,observationSha256
      } } : {})
    }
  } catch {
    // An optional advisory policy cannot affect the normal worker-start path. Record the failure,
    // never substitute a model and never claim to know the old operation's outcome.
    return { mode:'shadow', state:'hold', reason:'shadow-evaluation-failed', considered:0, eligible:0, rejected:{}, catalogObservedModels:0 }
  }
}
