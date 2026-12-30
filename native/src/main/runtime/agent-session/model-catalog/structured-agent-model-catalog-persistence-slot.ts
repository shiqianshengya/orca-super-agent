import { resolve } from 'node:path'
import {
  agentModelCatalogStore,
  rotateAgentModelCatalogStore,
  type AgentModelCatalogStore
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createAgentModelCatalogFilePersistence } from '../../../native-chat/agent-model-catalog/agent-model-catalog-persistence'

type Profile = {
  readonly directory: string
  readonly store: AgentModelCatalogStore
  readonly persistence: ReturnType<typeof createAgentModelCatalogFilePersistence>
  readonly ready: Promise<void>
}
let profile: Profile | null = null
let retiring = false
let closing: Promise<void> | null = null

/** A live catalogue belongs to exactly one profile. Another directory has to wait for confirmed
 * retirement rather than reuse the process-global prior account's rows or write into its DB. */
export async function attachAgentModelCatalogPersistenceOnce(stateDirectory: string): Promise<AgentModelCatalogStore> {
  assertAgentModelCatalogProfile(stateDirectory)
  const directory = resolve(stateDirectory)
  if (!profile) {
    const store = agentModelCatalogStore
    const persistence = createAgentModelCatalogFilePersistence(directory)
    // Preserve existing optional-cache behavior for an unreadable old catalogue. The exact owner
    // nevertheless remains retained and must be closed before attaching another profile.
    const ready = store.attachPersistence(persistence).catch(() => {})
    profile = { directory, store, persistence, ready }
  }
  const original = profile
  await original.ready
  if (retiring || profile !== original || agentModelCatalogStore !== original.store) throw new Error('catalogue profile retired before attachment')
  return original.store
}

export function assertAgentModelCatalogProfile(stateDirectory: string): void {
  if (retiring) throw new Error('catalogue profile retirement is pending')
  if (profile && profile.directory !== resolve(stateDirectory)) throw new Error('catalogue is already attached to another profile')
}

export function beginAgentModelCatalogPersistenceRetirement(): void {
  retiring = true
}

export function isAgentModelCatalogPersistenceRetiring(): boolean {
  return retiring
}

/** The actual runtime calls this only after stopping the original catalogue source and joining the
 * original runtime/record-store teardown. Failure retains the same retiring owner; a later stop
 * may retry its original pending save, but no profile can reattach or consume its rows meanwhile. */
export function closeAgentModelCatalogPersistence(): Promise<void> {
  if (closing) return closing
  retiring = true
  const original = profile
  const work = (async () => {
    if (original) {
      await original.ready
      await original.persistence.close()
      if (profile !== original || !rotateAgentModelCatalogStore(original.store)) throw new Error('catalogue profile changed before retirement completed')
      profile = null
    }
    retiring = false
  })()
  const pending = work.finally(() => { if (closing === pending) closing = null })
  closing = pending
  return pending
}