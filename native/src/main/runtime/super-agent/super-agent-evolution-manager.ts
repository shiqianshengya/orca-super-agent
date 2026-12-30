import { createHash } from 'node:crypto'
import { isAbsolute, normalize } from 'node:path'

export type EvolutionProjectSettings = {
  readonly enabled: boolean
  readonly batchSize: number
  readonly maxFacts: number
  readonly minSignals: number
  readonly proposalsPerDay: number
  readonly maxTickMs: number
  readonly repairLifecycle: boolean
}

export type EvolutionProjectAuthorization = {
  readonly projectPath: string
  readonly authorized: boolean
  readonly authorizedBy: string
  readonly authorizedAt: number
  readonly policyFingerprint: string
  readonly settings: EvolutionProjectSettings
}

export type EvolutionRevisionRecord = {
  readonly revision: number
  readonly projectPath: string
  readonly mode: 'disabled' | 'shadow' | 'enabled'
  readonly verified: boolean
  readonly verificationDigest: string
  readonly previousRevision: number | null
  readonly rollbackOf: number | null
  readonly recordedAt: number
}

export type EvolutionVerificationInput = {
  readonly projectPath: string
  readonly candidateMode: 'disabled' | 'shadow' | 'enabled'
  readonly checksPassed: boolean
  readonly verificationEvidence: string
}

export type EvolutionDecisionResult =
  | { readonly ok: true; readonly revision: EvolutionRevisionRecord }
  | { readonly ok: false; readonly reason: string }

const DEFAULT_SETTINGS: EvolutionProjectSettings = Object.freeze({
  enabled: false,
  batchSize: 32,
  maxFacts: 4096,
  minSignals: 3,
  proposalsPerDay: 2,
  maxTickMs: 20,
  repairLifecycle: false
})

const normalizeProject = (projectPath: string): string => {
  if (!isAbsolute(projectPath)) {
    throw new Error('Evolution projectPath must be an absolute path')
  }
  const normalized = normalize(projectPath)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

const sha256 = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

/**
 * Manages per-project self-evolution authorization, enable/disable toggle,
 * pre-activation verification, and atomic rollback to prior verified revisions.
 *
 * Security invariants:
 * - Default disabled for every project until explicitly authorized & enabled.
 * - Cannot activate an unverified candidate revision.
 * - Rollback always restores a previously verified revision and records an
 *   append-only audit entry.
 */
export class SuperAgentEvolutionManager {
  private readonly authorizations = new Map<string, EvolutionProjectAuthorization>()
  private readonly revisions = new Map<string, EvolutionRevisionRecord[]>()

  authorizeProject(input: {
    projectPath: string
    authorizedBy: string
    policyFingerprint: string
    enabled?: boolean
    settings?: Partial<Omit<EvolutionProjectSettings, 'enabled'>>
  }): EvolutionProjectAuthorization {
    const key = normalizeProject(input.projectPath)
    if (!input.authorizedBy.trim()) {
      throw new Error('authorizedBy is required for self-evolution project authorization')
    }
    if (!/^[a-f0-9]{64}$/.test(input.policyFingerprint)) {
      throw new Error('policyFingerprint must be a 64-hex SHA-256 digest')
    }
    const settings: EvolutionProjectSettings = Object.freeze({
      ...DEFAULT_SETTINGS,
      ...input.settings,
      enabled: input.enabled === true
    })
    const record: EvolutionProjectAuthorization = Object.freeze({
      projectPath: key,
      authorized: true,
      authorizedBy: input.authorizedBy.trim(),
      authorizedAt: Date.now(),
      policyFingerprint: input.policyFingerprint,
      settings
    })
    this.authorizations.set(key, record)
    if (!this.revisions.has(key)) {
      this.revisions.set(key, [
        Object.freeze({
          revision: 1,
          projectPath: key,
          mode: settings.enabled ? 'shadow' : 'disabled',
          verified: true,
          verificationDigest: sha256(['baseline', key, input.policyFingerprint]),
          previousRevision: null,
          rollbackOf: null,
          recordedAt: Date.now()
        })
      ])
    }
    return record
  }

  setEnabled(projectPath: string, enabled: boolean): EvolutionProjectAuthorization {
    const key = normalizeProject(projectPath)
    const current = this.authorizations.get(key)
    if (!current || !current.authorized) {
      throw new Error('Cannot toggle self-evolution before explicit project authorization')
    }
    const updated: EvolutionProjectAuthorization = Object.freeze({
      ...current,
      settings: Object.freeze({
        ...current.settings,
        enabled
      })
    })
    this.authorizations.set(key, updated)
    return updated
  }

  revokeProject(projectPath: string): void {
    const key = normalizeProject(projectPath)
    const current = this.authorizations.get(key)
    if (!current) {
      return
    }
    this.authorizations.set(
      key,
      Object.freeze({
        ...current,
        authorized: false,
        settings: Object.freeze({ ...current.settings, enabled: false })
      })
    )
  }

  getAuthorization(projectPath: string): EvolutionProjectAuthorization | null {
    const key = normalizeProject(projectPath)
    return this.authorizations.get(key) ?? null
  }

  getStatusSummary(): Readonly<{
    authorizedProjectCount: number
    enabledProjectCount: number
  }> {
    let authorizedProjectCount = 0
    let enabledProjectCount = 0
    for (const auth of this.authorizations.values()) {
      if (auth.authorized) {
        authorizedProjectCount += 1
        if (auth.settings.enabled) {
          enabledProjectCount += 1
        }
      }
    }
    return Object.freeze({ authorizedProjectCount, enabledProjectCount })
  }

  getEffectiveEvolutionConfig(projectPath: string): EvolutionProjectSettings {
    const auth = this.getAuthorization(projectPath)
    if (!auth || !auth.authorized || !auth.settings.enabled) {
      return DEFAULT_SETTINGS
    }
    return auth.settings
  }

  getCurrentRevision(projectPath: string): EvolutionRevisionRecord | null {
    const key = normalizeProject(projectPath)
    const history = this.revisions.get(key)
    return history && history.length > 0 ? history.at(-1)! : null
  }

  getRevisionHistory(projectPath: string): readonly EvolutionRevisionRecord[] {
    const key = normalizeProject(projectPath)
    return Object.freeze([...(this.revisions.get(key) ?? [])])
  }

  verifyAndApplyRevision(input: EvolutionVerificationInput): EvolutionDecisionResult {
    const key = normalizeProject(input.projectPath)
    const auth = this.authorizations.get(key)
    if (!auth || !auth.authorized || !auth.settings.enabled) {
      return { ok: false, reason: 'project-evolution-not-authorized-or-disabled' }
    }
    if (!input.checksPassed || !input.verificationEvidence.trim()) {
      return { ok: false, reason: 'evolution-verification-failed' }
    }
    const history = this.revisions.get(key) ?? []
    const prev = history.at(-1) ?? null
    const nextRevision: EvolutionRevisionRecord = Object.freeze({
      revision: (prev?.revision ?? 0) + 1,
      projectPath: key,
      mode: input.candidateMode,
      verified: true,
      verificationDigest: sha256([
        key,
        input.candidateMode,
        input.verificationEvidence,
        auth.policyFingerprint
      ]),
      previousRevision: prev?.revision ?? null,
      rollbackOf: null,
      recordedAt: Date.now()
    })
    history.push(nextRevision)
    this.revisions.set(key, history)
    return { ok: true, revision: nextRevision }
  }

  rollbackToRevision(projectPath: string, targetRevision?: number): EvolutionDecisionResult {
    const key = normalizeProject(projectPath)
    const history = this.revisions.get(key)
    if (!history || history.length < 2) {
      return { ok: false, reason: 'no-prior-verified-revision' }
    }
    const current = history.at(-1)!
    const target =
      targetRevision !== undefined
        ? history.find((item) => item.revision === targetRevision && item.verified)
        : history
            .slice(0, -1)
            .toReversed()
            .find((item) => item.verified && item.revision !== current.revision)
    if (!target) {
      return { ok: false, reason: 'target-revision-not-found-or-unverified' }
    }
    const restored: EvolutionRevisionRecord = Object.freeze({
      revision: current.revision + 1,
      projectPath: key,
      mode: target.mode,
      verified: true,
      verificationDigest: sha256(['rollback', key, current.revision, target.revision]),
      previousRevision: current.revision,
      rollbackOf: current.revision,
      recordedAt: Date.now()
    })
    history.push(restored)
    return { ok: true, revision: restored }
  }
}
