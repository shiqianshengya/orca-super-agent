/** Native model scheduling policy (shadow only). Neither the registry nor scoring launches an
 * agent. A catalogue model name or a configured role is never capability, family or cost proof. */
export const MODEL_ROUTING_CAPABILITIES = [
  'investigation', 'coding', 'reasoning', 'visual', 'documentation', 'verification', 'tools'
] as const
export const MODEL_ROUTING_PERMISSIONS = ['read', 'write', 'command', 'network', 'tools'] as const
export type RoutingCapability = (typeof MODEL_ROUTING_CAPABILITIES)[number]
export type RoutingPermission = (typeof MODEL_ROUTING_PERMISSIONS)[number]
export type RoutingPurpose = 'investigate' | 'implement' | 'verify'
export type RouteIdentity = Readonly<{
  launcher: string
  provider: string
  model: string
  accountFingerprint: string
  endpointFingerprint: string
}>
export type Evidence<T> =
  | { readonly state: 'unknown' }
  | { readonly state: 'denied' }
  | { readonly state: 'verified'; readonly value: T; readonly observedAt: number; readonly expiresAt: number }
export type RoutingScope = Readonly<{
  runtimeId: string
  runId: string
  generation: number
  callerFingerprint: string
  requestId: string
  payloadHash: string
}>
export type RoutingRequirements = Readonly<{
  purpose: RoutingPurpose
  requiredCapabilities: readonly RoutingCapability[]
  requiredPermissions: readonly RoutingPermission[]
  contextTokens: number
  maxLatencyMs: number
  maxCostMicros: number
  currency: string
  independentReview: boolean
}>
export type RouteEvidence = Readonly<{
  identity: RouteIdentity
  scope: RoutingScope
  authorityId: string
  authorityEpoch: number
  evidenceId: string
  /** Monotonic revision of this exact route and scope from the registered authority. */
  sequence: number
  membership: Evidence<boolean>
  available: Evidence<boolean>
  capability: Partial<Record<RoutingCapability, Evidence<boolean>>>
  grant: Evidence<readonly RoutingPermission[]>
  contextTokens: Evidence<number>
  efforts: Evidence<readonly string[]>
  lock: Evidence<'free' | 'held'>
  family: Evidence<string>
  producerFamily: Evidence<string>
  quote: Evidence<{ currency: string; costMicros: number; reservedMicros: number; remainingMicros: number }>
  latencyP95Ms: Evidence<number>
  reasoningQualityBasisPoints: Evidence<number>
  loadBasisPoints: Evidence<number>
}>
export type RouteAuthority = Readonly<{
  id: string
  epoch: number
  /** Independent registered authority verifies the exact evidence envelope and its origin. */
  verify: (evidence: RouteEvidence) => boolean
}>
export type RoutingOperationState = 'fresh' | 'authoritative-not-started' | 'unknown' | 'entered' | 'settled'
export type ShadowRequest = Readonly<{
  scope: RoutingScope | null
  requirements: RoutingRequirements | null
  operation: RoutingOperationState
  explicitLauncher: string | null
  explicitModel: string | null
  explicitEffort: string | null
}>
export type DeclineReason =
  | 'invalid-scope' | 'requirements-unknown' | 'previous-operation-not-replaceable'
  | 'authority-unavailable' | 'wrong-scope' | 'wrong-explicit-launcher' | 'wrong-explicit-model'
  | 'membership' | 'availability' | 'capability' | 'permission' | 'context' | 'effort'
  | 'lock' | 'independence' | 'budget' | 'latency' | 'quality' | 'load' | 'no-eligible-route'
export type ShadowDecision = Readonly<{
  mode: 'shadow'
  state: 'hold' | 'recommend'
  reason: DeclineReason | 'verified-shadow-recommendation'
  considered: number
  eligible: number
  rejected: Readonly<Partial<Record<DeclineReason, number>>>
  /** An opaque recommendation, not permission, a budget charge, or an execution receipt. */
  recommendation?: { readonly identity: RouteIdentity; readonly score: number; readonly evidenceId: string }
}>

const MAX_FACT_LIFETIME_MS = 60 * 60 * 1000
const MAX_ROUTES = 256
const MAX_EVIDENCE_IDS = 4096
const MAX_VALUE = 1_000_000_000_000
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512 && value === value.trim()
const boundedInt = (value: unknown, min = 0, max = MAX_VALUE): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const fingerprint = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const key = (identity: RouteIdentity) => JSON.stringify([identity.launcher, identity.provider, identity.model, identity.accountFingerprint, identity.endpointFingerprint])
const scopeKey = (scope: RoutingScope) => JSON.stringify([scope.runtimeId, scope.runId, scope.generation, scope.callerFingerprint, scope.requestId, scope.payloadHash])
function validIdentity(identity: RouteIdentity): boolean {
  return !!identity && text(identity.launcher) && text(identity.provider) && text(identity.model) && fingerprint(identity.accountFingerprint) && fingerprint(identity.endpointFingerprint)
}
function validScope(scope: RoutingScope | null): scope is RoutingScope {
  return !!scope && text(scope.runtimeId) && text(scope.runId) && boundedInt(scope.generation) && text(scope.callerFingerprint) && text(scope.requestId) && fingerprint(scope.payloadHash)
}
const MAX_EVIDENCE_BYTES = 32 * 1024

/** Bounds the actual DTO before cloning, serializing or asking the registered verifier. Require
 * plain own enumerable data properties so unknown nesting and accessors are not traversed. */
function dataFields(value: unknown, allowed: readonly string[], allowMissing = false): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return null
  const result: Record<string, unknown> = {}
  // Stop on the first unexpected enumerable field before collecting own keys.
  for (const name in value) if (!Object.hasOwn(value, name) || !allowed.includes(name)) return null
  const keys = Reflect.ownKeys(value)
  if (keys.length > allowed.length || (!allowMissing && keys.length !== allowed.length)) return null
  for (const name of keys) {
    if (typeof name !== 'string' || !allowed.includes(name)) return null
    const field = Object.getOwnPropertyDescriptor(value, name)
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return null
    result[name] = field.value
  }
  return result
}
function denseTextList(value: unknown, cap: number, check: (item: unknown) => boolean): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > cap || Reflect.ownKeys(value).length !== value.length + 1) return false
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, String(i))
    if (!item?.enumerable || !Object.hasOwn(item, 'value') || !check(item.value)) return false
  }
  return true
}
function factShape(value: unknown, check: (item: unknown) => boolean): boolean {
  const fact = dataFields(value, ['state', 'value', 'observedAt', 'expiresAt'], true)
  if (!fact) return false
  if (fact.state === 'unknown' || fact.state === 'denied') return Object.keys(fact).length === 1
  // Expired/future and out-of-policy numeric facts can enter as typed evidence but score ineligible.
  return fact.state === 'verified' && Object.keys(fact).length === 4 && Number.isSafeInteger(fact.observedAt) && Number.isSafeInteger(fact.expiresAt) && check(fact.value)
}
export function boundedEnvelope(value: unknown): value is RouteEvidence {
  const route = dataFields(value, ['identity','scope','authorityId','authorityEpoch','evidenceId','sequence','membership','available','capability','grant','contextTokens','efforts','lock','family','producerFamily','quote','latencyP95Ms','reasoningQualityBasisPoints','loadBasisPoints'])
  if (!route) return false
  const identity = dataFields(route.identity, ['launcher','provider','model','accountFingerprint','endpointFingerprint'])
  const scope = dataFields(route.scope, ['runtimeId','runId','generation','callerFingerprint','requestId','payloadHash'])
  const capability = dataFields(route.capability, MODEL_ROUTING_CAPABILITIES, true)
  if (!identity || !scope || !capability || !text(identity.launcher) || !text(identity.provider) || !text(identity.model) || !fingerprint(identity.accountFingerprint) || !fingerprint(identity.endpointFingerprint) || !text(scope.runtimeId) || !text(scope.runId) || !boundedInt(scope.generation) || !text(scope.callerFingerprint) || !text(scope.requestId) || !fingerprint(scope.payloadHash) || !text(route.authorityId) || !boundedInt(route.authorityEpoch) || !text(route.evidenceId) || !boundedInt(route.sequence,1)) return false
  const bool = (x: unknown) => typeof x === 'boolean'
  const integer = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x)
  const quote = (x: unknown) => {
    const q = dataFields(x, ['currency','costMicros','reservedMicros','remainingMicros'])
    return !!q && typeof q.currency === 'string' && q.currency.length <= 16 && integer(q.costMicros) && integer(q.reservedMicros) && integer(q.remainingMicros)
  }
  if (!factShape(route.membership, bool) || !factShape(route.available, bool) || !Object.values(capability).every(x => factShape(x, bool)) ||
      !factShape(route.grant, x => denseTextList(x, MODEL_ROUTING_PERMISSIONS.length, item => typeof item === 'string' && item.length <= 32)) ||
      !factShape(route.contextTokens, integer) || !factShape(route.efforts, x => denseTextList(x, 32, item => typeof item === 'string' && item.length > 0 && item.length <= 128)) ||
      !factShape(route.lock, x => x === 'free' || x === 'held') || !factShape(route.family, text) || !factShape(route.producerFamily, text) || !factShape(route.quote, quote) ||
      !factShape(route.latencyP95Ms, integer) || !factShape(route.reasoningQualityBasisPoints, integer) || !factShape(route.loadBasisPoints, integer)) return false
  // All nested types and string/array lengths above are finitely bounded. No unbounded object is serialized.
  return new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_EVIDENCE_BYTES
}

function verified<T>(fact: Evidence<T> | undefined, now: number): T | undefined {
  if (fact?.state !== 'verified' || !Number.isSafeInteger(fact.observedAt) || !Number.isSafeInteger(fact.expiresAt) || fact.observedAt < 0 || fact.observedAt > now || fact.expiresAt <= now || fact.expiresAt - fact.observedAt > MAX_FACT_LIFETIME_MS) return undefined
  return fact.value
}
function validRequirements(r: RoutingRequirements | null): r is RoutingRequirements {
  return !!r && ['investigate', 'implement', 'verify'].includes(r.purpose) && Array.isArray(r.requiredCapabilities) && r.requiredCapabilities.length <= MODEL_ROUTING_CAPABILITIES.length && r.requiredCapabilities.every(c => MODEL_ROUTING_CAPABILITIES.includes(c)) && Array.isArray(r.requiredPermissions) && r.requiredPermissions.length <= MODEL_ROUTING_PERMISSIONS.length && r.requiredPermissions.every(c => MODEL_ROUTING_PERMISSIONS.includes(c)) && boundedInt(r.contextTokens, 1) && boundedInt(r.maxLatencyMs, 1) && boundedInt(r.maxCostMicros) && /^[A-Z]{3}$/.test(r.currency) && typeof r.independentReview === 'boolean'
}

/** Bounded process-local registry. Stock native runtime has no registered route authority. The host
 * must wire a real independent verifier; an arbitrary caller or model listing cannot self-register. */
export class ModelRoutingRegistry {
  private readonly records = new Map<string, RouteEvidence>()
  private readonly retired = new Set<string>()
  private readonly usedEvidenceIds = new Set<string>()
  private readonly sequenceFloors = new Map<string, number>()
  private active: { authority: RouteAuthority; id: string; epoch: number; verify: RouteAuthority['verify'] } | null = null
  private sealed = false
  private revision = 0
  private readonly current: () => RouteAuthority | null
  constructor(current: () => RouteAuthority | null) {
    this.current = current
  }

  /** An observed withdrawal/source change retires the old identity and epoch, not just a callback's
   * object pointer. Restoring an old authority cannot resurrect its previous route recommendations. */
  private capture(): typeof this.active {
    if (this.sealed) return null
    let authority: RouteAuthority | null = null
    try { authority = this.current() } catch { /* A failed authority read is also a withdrawal. */ }
    const before = this.active
    if (before && (!authority || authority !== before.authority || authority.id !== before.id || authority.epoch !== before.epoch || authority.verify !== before.verify)) {
      if (this.retired.size >= MAX_ROUTES) this.sealed = true
      this.retired.add(JSON.stringify([before.id, before.epoch]))
      this.records.clear()
      this.revision++
      this.usedEvidenceIds.clear()
      this.sequenceFloors.clear()
      this.active = null
    }
    if (this.sealed || !authority || !text(authority.id) || !boundedInt(authority.epoch) || this.retired.has(JSON.stringify([authority.id, authority.epoch]))) return null
    this.active ??= { authority, id:authority.id, epoch:authority.epoch, verify:authority.verify }
    return this.active
  }

  register(evidence: RouteEvidence): boolean {
    try {
      if (!boundedEnvelope(evidence)) return false
      const copy = structuredClone(evidence)
      const source = this.capture()
      if (!source || !validIdentity(copy.identity) || !validScope(copy.scope) || !text(copy.evidenceId) || !boundedInt(copy.sequence,1)) return false
      if (copy.authorityId !== source.id || copy.authorityEpoch !== source.epoch) return false
      const entryKey = scopeKey(copy.scope) + ':' + key(copy.identity)
      const prior = this.records.get(entryKey)
      let valid = false
      try { valid = source.verify(structuredClone(copy)) === true } catch { /* Treat a verifier error as a refusal. */ }
      if (this.capture() !== source) return false
      if (!valid) {
        if (prior && prior.evidenceId === copy.evidenceId && prior.sequence === copy.sequence && this.records.get(entryKey) === prior) {
          // An exact original verification refusal retires the original. A corrupt variant cannot
          // masquerade as such a refusal: reverify the stored original itself under the same source.
          let originalValid = false
          let exact = false
          try { exact = JSON.stringify(prior) === JSON.stringify(copy) } catch { /* Reverify the stored original. */ }
          if (!exact) {
            try { originalValid = source.verify(structuredClone(prior)) === true } catch { /* Refusal of the stored proof. */ }
            if (this.capture() !== source) return false
          }
          if (!originalValid) this.retireEvidence(entryKey, prior)
        }
        return false
      }
      const previous = this.records.get(entryKey)
      if (copy.sequence <= (this.sequenceFloors.get(entryKey) ?? 0)) return false
      if (previous && copy.sequence <= previous.sequence) {
        // Identical same-sequence reads are harmless; never roll a newer denial/grant back.
        return copy.sequence === previous.sequence && copy.evidenceId === previous.evidenceId && JSON.stringify(previous) === JSON.stringify(copy)
      }
      if (this.usedEvidenceIds.has(copy.evidenceId) || this.usedEvidenceIds.size >= MAX_EVIDENCE_IDS) return false
      if (!previous && this.records.size >= MAX_ROUTES) return false
      this.records.set(entryKey, copy)
      this.usedEvidenceIds.add(copy.evidenceId)
      this.revision++
      return true
    } catch {
      return false
    }
  }

  private retireEvidence(entryKey: string, original: RouteEvidence): void {
    // Never remove a different, newer record reentrantly installed during a verifier callback.
    if (this.records.get(entryKey) !== original) return
    this.records.delete(entryKey)
    this.sequenceFloors.set(entryKey, original.sequence)
    this.revision++
  }

  snapshot(scope: RoutingScope): { authorityAvailable: boolean; records: RouteEvidence[] } {
    try {
      const source = this.capture()
      if (!source) return { authorityAvailable: false, records: [] }
      const snapshotRevision = this.revision
      const records: RouteEvidence[] = []
      for (const [recordKey, record] of this.records) {
        if (scopeKey(record.scope) !== scopeKey(scope) || record.authorityId !== source.id || record.authorityEpoch !== source.epoch) continue
        if (this.capture() !== source || this.revision !== snapshotRevision) return { authorityAvailable: false, records: [] }
        let valid = false
        try { valid = source.verify(structuredClone(record)) === true } catch { /* Never retain an unverifiable record. */ }
        if (this.capture() !== source || this.revision !== snapshotRevision) return { authorityAvailable: false, records: [] }
        if (!valid) {
          // The same evidence ID must never revive after its verifier rejects it. Keep its tombstone
          // and sequence floor; a new revision is required from the currently bound authority.
          this.retireEvidence(recordKey, record)
          return { authorityAvailable: false, records: [] }
        }
        records.push(structuredClone(record))
        if (this.capture() !== source || this.revision !== snapshotRevision) return { authorityAvailable: false, records: [] }
      }
      return { authorityAvailable: true, records }
    } catch {
      return { authorityAvailable: false, records: [] }
    }
  }
}
function routeScore(request: ShadowRequest & { scope: RoutingScope; requirements: RoutingRequirements }, record: RouteEvidence, now: number): number | DeclineReason {
  const r = request.requirements
  if (!validIdentity(record.identity) || scopeKey(record.scope) !== scopeKey(request.scope)) return 'wrong-scope'
  if (request.explicitLauncher !== null && record.identity.launcher !== request.explicitLauncher) return 'wrong-explicit-launcher'
  if (request.explicitModel !== null && record.identity.model !== request.explicitModel) return 'wrong-explicit-model'
  if (verified(record.membership, now) !== true) return 'membership'
  if (verified(record.available, now) !== true) return 'availability'
  if (r.requiredCapabilities.some(c => verified(record.capability?.[c], now) !== true)) return 'capability'
  const grant = verified(record.grant, now)
  if (!Array.isArray(grant) || grant.some(p => !MODEL_ROUTING_PERMISSIONS.includes(p)) || r.requiredPermissions.some(p => !grant.includes(p)) || grant.some(p => !r.requiredPermissions.includes(p))) return 'permission'
  const context = verified(record.contextTokens, now)
  if (!boundedInt(context, r.contextTokens)) return 'context'
  const efforts = verified(record.efforts, now)
  if (request.explicitEffort !== null && (!Array.isArray(efforts) || !efforts.includes(request.explicitEffort))) return 'effort'
  if (verified(record.lock, now) !== 'free') return 'lock'
  if (r.independentReview) {
    const family = verified(record.family, now), producer = verified(record.producerFamily, now)
    if (!text(family) || !text(producer) || family === producer) return 'independence'
  }
  const q = verified(record.quote, now)
  if (!q || q.currency !== r.currency || !boundedInt(q.costMicros, 0, r.maxCostMicros) || !boundedInt(q.reservedMicros, q.costMicros, r.maxCostMicros) || !boundedInt(q.remainingMicros, q.reservedMicros)) return 'budget'
  const latency = verified(record.latencyP95Ms, now)
  if (!boundedInt(latency, 0, r.maxLatencyMs)) return 'latency'
  const quality = verified(record.reasoningQualityBasisPoints, now)
  if (!boundedInt(quality, 0, 10_000)) return 'quality'
  const load = verified(record.loadBasisPoints, now)
  if (!boundedInt(load, 0, 10_000)) return 'load'
  // Integer, dimension-normalized scores: higher observed reasoning quality, lower measured p95,
  // lower verified price and lower load. Zero cost is allowed only when independently quoted.
  const ratio = (value: number, max: number) => max === 0 ? 0 : Number(BigInt(value) * 10_000n / BigInt(max))
  return quality * 5 - ratio(latency, r.maxLatencyMs) * 2 - ratio(q.costMicros, r.maxCostMicros) * 2 - load
}

export function decideModelRoutingShadow(request: ShadowRequest, registry: ModelRoutingRegistry, now: number): ShadowDecision {
  const hold = (reason: DeclineReason): ShadowDecision => ({ mode:'shadow', state:'hold', reason, considered:0, eligible:0, rejected:{} })
  // An uncertain or previously entered send can never be replaced by a better scoring model.
  if (request.operation !== 'fresh') return hold('previous-operation-not-replaceable')
  if (!validScope(request.scope) || !Number.isSafeInteger(now) || now < 0) return hold('invalid-scope')
  if (!validRequirements(request.requirements)) return hold('requirements-unknown')
  const candidates = registry.snapshot(request.scope)
  if (!candidates.authorityAvailable) return hold('authority-unavailable')
  const scoped = { ...request, scope: request.scope, requirements: request.requirements }
  const rejected: Partial<Record<DeclineReason, number>> = {}
  const eligible: { record: RouteEvidence; score: number }[] = []
  for (const record of candidates.records) {
    const score = routeScore(scoped, record, now)
    if (typeof score === 'number') eligible.push({ record, score })
    else rejected[score] = (rejected[score] ?? 0) + 1
  }
  eligible.sort((a,b) => b.score-a.score || compare(key(a.record.identity),key(b.record.identity)))
  const best=eligible[0]
  return best
    ? { mode:'shadow', state:'recommend', reason:'verified-shadow-recommendation', considered:candidates.records.length, eligible:eligible.length, rejected, recommendation:{ identity:best.record.identity, score:best.score, evidenceId:best.record.evidenceId } }
    : { mode:'shadow', state:'hold', reason:'no-eligible-route', considered:candidates.records.length, eligible:0, rejected }
}
