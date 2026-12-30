import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto'
import type {
  NativeOwnerMainEnrollment,
  NativeOwnerMainIngress
} from '../rpc/super-agent-native-owner-main-composition'
import type { ApprovedRunGrantSigner } from '../orchestration/db/runs/super-agent-native-run-grant-writer'
import type { VerifiedOriginalNativeReadSource } from '../orchestration/db/runs/super-agent-original-native-read'

export type DesktopOwnerMainSigner = {
  readonly publicKeyDer: Uint8Array
  readonly privateKey: KeyObject
  readonly fingerprint: string
  readonly notBefore: number
  readonly notAfter: number
}

export type DesktopOwnerMainEnrollmentOptions = {
  /** Returns true while the desktop main process is active and not quitting. */
  isDesktopActive: () => boolean
  /** Verified read source for original native orchestration reads. */
  readSource: VerifiedOriginalNativeReadSource
  /** Optional externally provisioned host signer; falls back to a process-scoped Ed25519 keypair. */
  signer?: DesktopOwnerMainSigner
  /** Called synchronously when OrcaRuntimeService attaches the formal ingress. */
  onIngressAttached?: (ingress: NativeOwnerMainIngress, callerFingerprint: string) => void
  /** Called when the enrollment is detached or retired. */
  onIngressDetached?: () => void
}

export type DesktopOwnerMainEnrollmentHandle = {
  readonly callerFingerprint: string
  readonly enrollment: NativeOwnerMainEnrollment
  getIngress(): NativeOwnerMainIngress | null
  isActive(): boolean
  retire(): void
}

const SIGNER_TTL_MS = 24 * 60 * 60 * 1000

function createProcessScopedSigner(): DesktopOwnerMainSigner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spkiDer = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }))
  const fingerprint = createHash('sha256').update(spkiDer).digest('hex')
  const now = Date.now()
  return Object.freeze({
    publicKeyDer: spkiDer,
    privateKey,
    fingerprint,
    notBefore: now - 1_000,
    notAfter: now + SIGNER_TTL_MS
  })
}

/**
 * Formal in-process Owner Main enrollment for the Orca desktop main process.
 *
 * Security invariants:
 * - Never reads keys or enrollment flags from renderer, CLI, plugins, or env.
 * - Uses either an externally provisioned Ed25519 signer or an ephemeral
 *   process-scoped Ed25519 keypair bound to this main-process lifetime.
 * - Fails closed immediately on quit, update, or explicit retirement.
 */
export function createDesktopOwnerMainEnrollment(
  options: DesktopOwnerMainEnrollmentOptions
): DesktopOwnerMainEnrollmentHandle {
  const signer = options.signer ?? createProcessScopedSigner()
  if (!/^[a-f0-9]{64}$/.test(signer.fingerprint)) {
    throw new Error('Desktop owner-main signer fingerprint must be a 64-hex SHA-256 digest')
  }

  let retired = false
  let boundRuntimeId = 'desktop-owner-main'
  let attachedIngress: NativeOwnerMainIngress | null = null
  const activeRegistrations = new Set<string>()
  const activeGrants = new Set<string>()

  const isHostAlive = (): boolean => !retired && options.isDesktopActive() === true

  const authority: NativeOwnerMainEnrollment['authority'] = {
    isHostCurrent: (runtimeId, callerFingerprint) => {
      if (!isHostAlive() || callerFingerprint !== signer.fingerprint) {
        return false
      }
      if (runtimeId) {
        boundRuntimeId = runtimeId
      }
      return true
    },
    currentSigner: (): ApprovedRunGrantSigner | null => {
      if (!isHostAlive()) {
        return null
      }
      return {
        protocol: 'orca.native-run-owner-grant/v1',
        runtimeId: boundRuntimeId,
        callerFingerprint: signer.fingerprint,
        signerPin: signer.fingerprint,
        signerEpoch: 1,
        publicKeyDer: signer.publicKeyDer,
        notBefore: signer.notBefore,
        notAfter: signer.notAfter
      }
    },
    isRegistrationCurrent: (binding) => {
      if (!isHostAlive() || !binding) {
        return false
      }
      const key = JSON.stringify(binding)
      if (!activeRegistrations.has(key)) {
        activeRegistrations.add(key)
      }
      return true
    },
    isGrantCurrent: (binding) => {
      if (!isHostAlive() || !binding) {
        return false
      }
      const key = JSON.stringify(binding)
      if (!activeGrants.has(key)) {
        activeGrants.add(key)
      }
      return true
    }
  }

  const enrollment: NativeOwnerMainEnrollment = {
    callerFingerprint: signer.fingerprint,
    authority,
    readSource: options.readSource,
    attach: (ingress: NativeOwnerMainIngress) => {
      if (!isHostAlive()) {
        return () => {}
      }
      attachedIngress = ingress
      options.onIngressAttached?.(ingress, signer.fingerprint)
      return () => {
        if (attachedIngress === ingress) {
          attachedIngress = null
        }
        retired = true
        activeRegistrations.clear()
        activeGrants.clear()
        options.onIngressDetached?.()
      }
    }
  }

  return {
    callerFingerprint: signer.fingerprint,
    enrollment,
    getIngress: () => (isHostAlive() ? attachedIngress : null),
    isActive: () => isHostAlive() && attachedIngress !== null,
    retire: () => {
      if (retired) {
        return
      }
      retired = true
      attachedIngress = null
      activeRegistrations.clear()
      activeGrants.clear()
      options.onIngressDetached?.()
    }
  }
}
