// Reserved private host RPC names are never exposed by the ordinary dispatcher.
export const SUPER_AGENT_HOST_ONLY_METHODS = Object.freeze([
  'superAgentV2.runCreateCapability', 'superAgentV2.runCreateAdmit',
  'superAgentV2.runCreateStatus', 'superAgentV2.originalNativeRead',
  'superAgentV2.workerIntentPrepare', 'superAgentV2.workerIntentStatus'
] as const)
export type SuperAgentHostMethod = (typeof SUPER_AGENT_HOST_ONLY_METHODS)[number]
export function isSuperAgentHostOnlyMethod(name: string): name is SuperAgentHostMethod {
  return SUPER_AGENT_HOST_ONLY_METHODS.some(method => method === name)
}
