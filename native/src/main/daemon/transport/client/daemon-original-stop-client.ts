import type { DaemonClient } from './daemon-client'
import {
  checkEffectGrant,
  claimEffectSend,
  attestMainEffectSend,
  effectWire,
  sameEffect,
  EFFECT_SEND,
  EFFECT_READ,
  type EffectGrantBinding,
  type EffectPeer,
  type VerifiedEffect
} from '../../server/daemon-original-stop-effect-contract'

type EffectClient = Pick<
  DaemonClient,
  | 'isConnected'
  | 'getAuthenticatedConnectionGeneration'
  | 'getDaemonIdentity'
  | 'request'
  | 'clientId'
>

type UnknownOutcome = Readonly<{ state: 'unknown'; physicalOutcome: 'unknown' }>
const unknownOutcome: UnknownOutcome = Object.freeze({
  state: 'unknown',
  physicalOutcome: 'unknown'
})

/** An authenticated local connection is necessary but never sufficient to authorize an effect. */
function readPeer(client: EffectClient): EffectPeer | null {
  if (!client.isConnected()) return null
  const clientId = client.clientId
  const connectionGeneration = client.getAuthenticatedConnectionGeneration()
  const launchNonce = client.getDaemonIdentity()?.launchNonce
  if (
    typeof clientId !== 'string' || clientId.length === 0 ||
    typeof connectionGeneration !== 'number' ||
    !Number.isSafeInteger(connectionGeneration) || connectionGeneration <= 0 ||
    typeof launchNonce !== 'string' || launchNonce.length === 0
  ) return null
  return { clientId, connectionGeneration, launchNonce }
}

function samePeer(left: EffectPeer, right: EffectPeer | null): boolean {
  return right !== null && left.clientId === right.clientId &&
    left.connectionGeneration === right.connectionGeneration &&
    left.launchNonce === right.launchNonce
}

/**
 * Send at most once on the original, authenticated connection after the effect grant and its
 * durable send claim have both been checked. An explicit read uses a distinct read-only RPC.
 *
 * A response to this transport is NOT proof of the original process effect. A timeout, denial,
 * stale response, malformed result or any plain RPC success cannot release the send claim or
 * authorize a retry. Physical proof/readback must be validated independently before it can
 * be exposed. An unavailable product binding therefore keeps this entire route dark.
 */
export async function dispatchOriginalDaemonStop(
  client: EffectClient,
  binding: EffectGrantBinding | null,
  input: unknown,
  epoch: number,
  mode: 'send' | 'read',
  current: () => boolean
): Promise<UnknownOutcome> {
  try {
    if (!binding || (mode !== 'send' && mode !== 'read') || !current()) return unknownOutcome
    const peer = readPeer(client)
    if (!peer) return unknownOutcome
    const db = binding.db
    const stableGrant = (original?: VerifiedEffect): VerifiedEffect | null => {
      if (!current() || binding.db !== db || !samePeer(peer, readPeer(client))) return null
      const checked = checkEffectGrant(binding, input, epoch, peer)
      if (!checked || (original && !sameEffect(original, checked))) return null
      return current() && binding.db === db && samePeer(peer, readPeer(client)) ? checked : null
    }
    const original = stableGrant()
    if (!original) return unknownOutcome

    // The immutable wire is prepared before the last authorization check. No reconnect,
    // normal 'kill' fallback, await, or opportunistic retry exists in this send path.
    // READ never contains a signed SEND witness.
    if (!stableGrant(original)) return unknownOutcome
    if (mode === 'send' && !claimEffectSend(db, original)) return unknownOutcome
    // Once claimed, even a grant/connection change before transmission is ambiguous from the
    // sender's durable state. Never clear the claim or reuse it after any failed check.
    if (!stableGrant(original)) return unknownOutcome

    const witness = mode === 'send' ? attestMainEffectSend(binding, original) : null
    if ((mode === 'send' && !witness) || !stableGrant(original)) return unknownOutcome
    const wire = effectWire(original, mode, witness)
    // DaemonClient.request captures its present control socket synchronously (no reconnect).
    // Ignore the reply's values: only a separately verified physical receipt is actionable.
    await client.request<unknown>(mode === 'send' ? EFFECT_SEND : EFFECT_READ, wire)
    if (!stableGrant(original)) return unknownOutcome
    return unknownOutcome
  } catch {
    return unknownOutcome
  }
}
