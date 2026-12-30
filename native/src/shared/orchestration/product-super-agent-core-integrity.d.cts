/**
 * Observable package bytes only; never a signed host, runtime, or queue lease.
 */
export type ProductSuperAgentPayloadObservation =
  | 'unknown'
  | 'not-packaged'
  | 'invalid'
  | 'verified-bytes'
export type ProductSuperAgentCodeClosure = Readonly<{
  manifestSHA256: string
  sourceCommit: string
  agentEntry: string
  embeddedEntry: string
  inheritedReceiverEntry: string
  watchdog: readonly ['watchdog', '--follow', '--recover']
  approvalTemplate: string
  liveDataSourceManifestSHA256: string
  liveDataOnly: true
}>
export declare const PRODUCT_CORE_MANIFEST_SHA256: string
export declare const PRODUCT_CORE_SOURCE_COMMIT: string
export declare const superAgentCoreExtraResource: Readonly<{ from: string; to: string }>
export function verifyProductSuperAgentCore(root: string): ProductSuperAgentCodeClosure
export function verifyProductSuperAgentCoreBeforePack(repoRoot: string): void
export function verifyProductSuperAgentCoreAfterPack(
  resourcesRoot: string
): ProductSuperAgentCodeClosure
export function observeProductSuperAgentPayload(
  resourcesRoot: string | undefined
): ProductSuperAgentPayloadObservation

export type ProductLiveNativeSourceObservation = Readonly<{
  checked: number
  mismatched: readonly string[]
}>
export function inspectProductLiveNativeSourceInputs(
  repoRoot: string
): ProductLiveNativeSourceObservation
export function verifyProductLiveNativeSourceInputs(
  repoRoot: string
): ProductLiveNativeSourceObservation
