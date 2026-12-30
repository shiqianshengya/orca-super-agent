import { randomUUID } from 'node:crypto'
import type {
  ModelProviderCredentials,
  RegisteredModelProfile
} from './super-agent-model-router-host'

export type ModelGatewayResponse = {
  readonly providerRequestId: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costMicros: number
  readonly output: unknown
}

export type ModelGatewayInvoker = (input: {
  readonly profile: RegisteredModelProfile
  readonly operationId: string
  readonly credentials: ModelProviderCredentials
  readonly payload: Readonly<Record<string, unknown>>
}) => Promise<ModelGatewayResponse>

/**
 * Default HTTP/HTTPS production model gateway adapter.
 * Credentials are injected strictly at runtime from user/account configuration.
 */
export async function defaultHttpModelGateway(input: {
  readonly profile: RegisteredModelProfile
  readonly operationId: string
  readonly credentials: ModelProviderCredentials
  readonly payload: Readonly<Record<string, unknown>>
}): Promise<ModelGatewayResponse> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-orca-operation-id': input.operationId,
    ...input.credentials.headers
  }
  if (input.profile.provider === 'anthropic') {
    headers['x-api-key'] = input.credentials.apiKey
  } else if (input.profile.provider === 'gemini') {
    headers['x-goog-api-key'] = input.credentials.apiKey
  } else {
    headers.authorization = `Bearer ${input.credentials.apiKey}`
  }
  const response = await fetch(input.profile.endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: input.profile.model,
      ...input.payload
    })
  })
  if (!response.ok) {
    throw new Error(`Model provider HTTP ${response.status}`)
  }
  const body = (await response.json()) as Record<string, unknown>
  const usage = (body.usage ?? {}) as Record<string, unknown>
  const inputTokens = Number(usage.input_tokens ?? usage.prompt_tokens ?? 0)
  const outputTokens = Number(usage.output_tokens ?? usage.completion_tokens ?? 0)
  const costMicros = Number(usage.cost_micros ?? input.profile.estimatedCostMicrosPerCall)
  const providerRequestId =
    typeof body.id === 'string' && body.id.trim().length > 0
      ? body.id.trim()
      : `prov_${randomUUID()}`
  return {
    providerRequestId,
    inputTokens: Number.isSafeInteger(inputTokens) && inputTokens >= 0 ? inputTokens : 0,
    outputTokens: Number.isSafeInteger(outputTokens) && outputTokens >= 0 ? outputTokens : 0,
    costMicros:
      Number.isSafeInteger(costMicros) && costMicros >= 0
        ? costMicros
        : input.profile.estimatedCostMicrosPerCall,
    output: body
  }
}
