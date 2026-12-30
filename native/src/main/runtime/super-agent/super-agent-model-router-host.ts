import { createHash, randomUUID } from 'node:crypto'
import { defaultHttpModelGateway, type ModelGatewayInvoker } from './super-agent-model-gateway.ts'

export { defaultHttpModelGateway, type ModelGatewayInvoker }

export type ModelTier = 'fast' | 'balanced' | 'deep' | 'reasoning'
export type ModelProviderName = 'openai' | 'anthropic' | 'gemini' | 'deepseek'

export type RegisteredModelProfile = {
  readonly id: string
  readonly provider: ModelProviderName
  readonly model: string
  readonly modelVersion: string
  readonly tier: ModelTier
  readonly endpoint: string
  readonly endpointSHA256: string
  readonly capabilities: readonly string[]
  readonly estimatedCostMicrosPerCall: number
}

export type ModelBudgetAuthorization = {
  readonly accountId: string
  readonly authorizationId: string
  readonly authorizationExpiresAt: number
  readonly maxCalls: number
  readonly maxCostMicros: number
  readonly allowedProviders?: readonly ModelProviderName[]
}

export type ModelProviderCredentials = {
  readonly provider: ModelProviderName
  readonly apiKey: string
  readonly headers?: Readonly<Record<string, string>>
}

export type ModelTierSelectionRequest = {
  readonly phase: 'investigate' | 'implement' | 'verify'
  readonly complexity: 'low' | 'medium' | 'high'
  readonly requiredCapabilities?: readonly string[]
  readonly excludeProvider?: ModelProviderName
}

export type ModelExecutionRequest = {
  readonly taskId: string
  readonly accountId: string
  readonly selection: ModelTierSelectionRequest
  readonly payload: Readonly<Record<string, unknown>>
}

export type ModelUsageReceipt = {
  readonly operationId: string
  readonly providerRequestId: string
  readonly profileId: string
  readonly provider: ModelProviderName
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costMicros: number
}

export type ModelExecutionResult =
  | { readonly ok: true; readonly receipt: ModelUsageReceipt; readonly output: unknown }
  | { readonly ok: false; readonly reason: string }

type AccountBudgetLedger = {
  readonly authorization: ModelBudgetAuthorization
  callsUsed: number
  costMicrosUsed: number
  openOperationId: string | null
  readonly receipts: ModelUsageReceipt[]
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex')

function validateEndpoint(endpoint: string): string {
  const url = new URL(endpoint)
  if (url.username || url.password || url.search || url.hash || url.href !== endpoint) {
    throw new Error('Model endpoint must be a clean canonical URL without credentials or query')
  }
  const isLocalLoopback = url.protocol === 'http:' && url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !isLocalLoopback) {
    throw new Error('Model endpoint must use HTTPS (or 127.0.0.1 HTTP for local gateway)')
  }
  return endpoint
}

/**
 * Production model auto-routing host:
 * - Registers verified model profiles & endpoints (no hardcoded API keys).
 * - Enforces hard per-account budget authorizations (maxCalls, maxCostMicros,
 *   expiry, and single-in-flight operation fencing matching model-v2.mjs).
 * - Performs automatic tier selection based on phase, complexity, capabilities,
 *   and remaining budget.
 */
export class SuperAgentModelRouterHost {
  private readonly profiles = new Map<string, RegisteredModelProfile>()
  private readonly ledgers = new Map<string, AccountBudgetLedger>()
  private readonly credentialResolver: (
    accountId: string,
    provider: ModelProviderName
  ) => ModelProviderCredentials | null
  private readonly invoker: ModelGatewayInvoker

  constructor(options: {
    credentialResolver: (
      accountId: string,
      provider: ModelProviderName
    ) => ModelProviderCredentials | null
    invoker?: ModelGatewayInvoker
  }) {
    this.credentialResolver = options.credentialResolver
    this.invoker = options.invoker ?? defaultHttpModelGateway
  }

  registerProfile(input: Omit<RegisteredModelProfile, 'endpointSHA256'>): RegisteredModelProfile {
    const endpoint = validateEndpoint(input.endpoint)
    if (
      !Number.isSafeInteger(input.estimatedCostMicrosPerCall) ||
      input.estimatedCostMicrosPerCall < 0
    ) {
      throw new Error('estimatedCostMicrosPerCall must be a non-negative safe integer')
    }
    const profile: RegisteredModelProfile = Object.freeze({
      ...input,
      endpoint,
      endpointSHA256: sha256(endpoint),
      capabilities: Object.freeze([...input.capabilities])
    })
    this.profiles.set(profile.id, profile)
    return profile
  }

  authorizeBudget(auth: ModelBudgetAuthorization): void {
    if (
      !auth.accountId.trim() ||
      !auth.authorizationId.trim() ||
      !Number.isSafeInteger(auth.maxCalls) ||
      auth.maxCalls <= 0 ||
      !Number.isSafeInteger(auth.maxCostMicros) ||
      auth.maxCostMicros <= 0 ||
      !Number.isSafeInteger(auth.authorizationExpiresAt)
    ) {
      throw new Error('Invalid model budget authorization')
    }
    this.ledgers.set(auth.accountId, {
      authorization: Object.freeze({ ...auth }),
      callsUsed: 0,
      costMicrosUsed: 0,
      openOperationId: null,
      receipts: []
    })
  }

  getStatusSummary(): Readonly<{
    profileCount: number
    activeAccountCount: number
  }> {
    const now = Date.now()
    let activeAccountCount = 0
    for (const ledger of this.ledgers.values()) {
      if (ledger.authorization.authorizationExpiresAt > now) {
        activeAccountCount += 1
      }
    }
    return Object.freeze({
      profileCount: this.profiles.size,
      activeAccountCount
    })
  }

  getBudgetSnapshot(accountId: string): {
    readonly authorized: boolean
    readonly callsUsed: number
    readonly callsRemaining: number
    readonly costMicrosUsed: number
    readonly costMicrosRemaining: number
    readonly openOperationId: string | null
  } {
    const ledger = this.ledgers.get(accountId)
    if (!ledger || ledger.authorization.authorizationExpiresAt <= Date.now()) {
      return Object.freeze({
        authorized: false,
        callsUsed: ledger?.callsUsed ?? 0,
        callsRemaining: 0,
        costMicrosUsed: ledger?.costMicrosUsed ?? 0,
        costMicrosRemaining: 0,
        openOperationId: ledger?.openOperationId ?? null
      })
    }
    return Object.freeze({
      authorized: true,
      callsUsed: ledger.callsUsed,
      callsRemaining: Math.max(0, ledger.authorization.maxCalls - ledger.callsUsed),
      costMicrosUsed: ledger.costMicrosUsed,
      costMicrosRemaining: Math.max(0, ledger.authorization.maxCostMicros - ledger.costMicrosUsed),
      openOperationId: ledger.openOperationId
    })
  }

  selectModelTier(
    accountId: string,
    request: ModelTierSelectionRequest
  ): RegisteredModelProfile | null {
    const ledger = this.ledgers.get(accountId)
    if (!ledger || ledger.authorization.authorizationExpiresAt <= Date.now()) {
      return null
    }
    const remainingMicros = ledger.authorization.maxCostMicros - ledger.costMicrosUsed
    if (ledger.callsUsed >= ledger.authorization.maxCalls || remainingMicros <= 0) {
      return null
    }

    const preferredTiers: ModelTier[] =
      request.complexity === 'high' || request.phase === 'verify'
        ? ['reasoning', 'deep', 'balanced', 'fast']
        : request.phase === 'implement'
          ? ['balanced', 'deep', 'reasoning', 'fast']
          : ['fast', 'balanced', 'deep', 'reasoning']

    const requiredCaps = request.requiredCapabilities ?? []
    const allowedProviders = ledger.authorization.allowedProviders
    const candidates = [...this.profiles.values()].filter((profile) => {
      if (allowedProviders && !allowedProviders.includes(profile.provider)) {
        return false
      }
      if (request.excludeProvider && profile.provider === request.excludeProvider) {
        return false
      }
      if (profile.estimatedCostMicrosPerCall > remainingMicros) {
        return false
      }
      return requiredCaps.every((cap) => profile.capabilities.includes(cap))
    })

    for (const tier of preferredTiers) {
      const match = candidates.find((profile) => profile.tier === tier)
      if (match) {
        return match
      }
    }
    return null
  }

  async execute(request: ModelExecutionRequest): Promise<ModelExecutionResult> {
    const ledger = this.ledgers.get(request.accountId)
    if (!ledger) {
      return { ok: false, reason: 'missing-budget-authorization' }
    }
    if (ledger.authorization.authorizationExpiresAt <= Date.now()) {
      return { ok: false, reason: 'budget-authorization-expired' }
    }
    if (ledger.openOperationId !== null) {
      return { ok: false, reason: 'unresolved-paid-operation-in-flight' }
    }
    if (ledger.callsUsed >= ledger.authorization.maxCalls) {
      return { ok: false, reason: 'max-calls-exceeded' }
    }
    const profile = this.selectModelTier(request.accountId, request.selection)
    if (!profile) {
      return { ok: false, reason: 'no-eligible-model-within-budget' }
    }
    const credentials = this.credentialResolver(request.accountId, profile.provider)
    if (!credentials || !credentials.apiKey.trim()) {
      return { ok: false, reason: 'missing-provider-credentials' }
    }
    const operationId = `op_${randomUUID()}`
    ledger.openOperationId = operationId
    try {
      const response = await this.invoker({
        profile,
        operationId,
        credentials,
        payload: request.payload
      })
      const remaining = ledger.authorization.maxCostMicros - ledger.costMicrosUsed
      if (
        !Number.isSafeInteger(response.costMicros) ||
        response.costMicros < 0 ||
        response.costMicros > remaining
      ) {
        return { ok: false, reason: 'provider-cost-exceeded-remaining-budget' }
      }
      ledger.callsUsed += 1
      ledger.costMicrosUsed += response.costMicros
      ledger.openOperationId = null
      const receipt: ModelUsageReceipt = Object.freeze({
        operationId,
        providerRequestId: response.providerRequestId,
        profileId: profile.id,
        provider: profile.provider,
        model: profile.model,
        inputTokens: response.inputTokens,
        outputTokens: response.outputTokens,
        costMicros: response.costMicros
      })
      ledger.receipts.push(receipt)
      return { ok: true, receipt, output: response.output }
    } catch {
      // Preserve openOperationId on unknown/failed settlement to match model-v2 fail-closed fencing.
      return { ok: false, reason: 'provider-invocation-unconfirmed' }
    }
  }
}
