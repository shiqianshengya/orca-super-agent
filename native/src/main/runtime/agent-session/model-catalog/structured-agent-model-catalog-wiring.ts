import type { AgentModelCatalogRunningAccountDeps } from '../../../native-chat/agent-model-catalog/agent-model-catalog-running-account'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionPinnedLaunchDirectory } from '../records/agent-session-record-launch-directory'
import { resolve } from 'node:path'
import type { AgentModelCatalogProbe } from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import {
  attachAgentModelCatalogPersistenceOnce,
  beginAgentModelCatalogPersistenceRetirement,
  isAgentModelCatalogPersistenceRetiring
} from './structured-agent-model-catalog-persistence-slot'
export { attachAgentModelCatalogPersistenceOnce }
import { createAgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service'
import type {
  AgentModelCatalogService,
  AgentModelCatalogServiceDeps
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import {
  agentReadsProjectModelConfig,
  workspaceMayOverrideDefaultModel
} from '../../../native-chat/agent-model-catalog/agent-project-model-override'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type {
  StructuredAgentModelCatalogContext,
  StructuredAgentRuntimeRegistration
} from '../installation/structured-agent-runtime-registration-types'
import type { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentDrivesSession } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import {
  STRUCTURED_AGENT_RUNTIME_METADATA,
  structuredAgentRuntimeMetadata
} from '../installation/structured-agent-runtime-metadata'

type CatalogRegistration = Pick<StructuredAgentRuntimeRegistration, 'definition' | 'modelCatalog'>

/** What the catalog service learns from the registration list, the only agent roster. */
export function registeredModelCatalogDiscovery(
  registrations: readonly CatalogRegistration[],
  context: StructuredAgentModelCatalogContext
): {
  probes: Record<string, AgentModelCatalogProbe>
  listingNamesConfiguredModel: Set<string>
  listsInChatFolder: Set<string>
  listsOnDemand: Set<string>
} {
  const probes: Record<string, AgentModelCatalogProbe> = {}
  const listingNamesConfiguredModel = new Set<string>()
  const listsInChatFolder = new Set<string>()
  const listsOnDemand = new Set<string>()
  for (const registration of registrations) {
    const { agent } = registration.definition
    const discovery = registration.modelCatalog(context)
    if (discovery.kind === 'probe') {
      probes[agent] = discovery.probe
      if (discovery.listingNamesConfiguredModel) {
        listingNamesConfiguredModel.add(agent)
      }
      if (discovery.listsInChatFolder) {
        listsInChatFolder.add(agent)
      }
      if (discovery.listsOnDemand) {
        listsOnDemand.add(agent)
      }
    }
  }
  return { probes, listingNamesConfiguredModel, listsInChatFolder, listsOnDemand }
}

/** Build the existing catalog from late-bound session access; no journal is needed for discovery. */
export async function modelCatalogHostDeps(input: {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'getConversation' | 'listConversations'>
  agents: Pick<StructuredAgentRegistry, 'definition'>
  registrations: readonly CatalogRegistration[]
  host: () => StructuredAgentSessionHost | null
  deps: StructuredAgentModelCatalogContext['deps']
  environment: StructuredAgentModelCatalogContext['environment']
}): Promise<{ modelCatalog?: AgentModelCatalogService }> {
  const catalogStore = await attachAgentModelCatalogPersistenceOnce(input.deps.stateDirectory)
  const { deps } = input
  if (!deps.resolveAgentAccountHome) {
    return {}
  }
  return {
    modelCatalog: createAgentModelCatalogService({
      store: catalogStore,
      getConversation: (id) => input.store.getConversation(id) ?? undefined,
      getRecord: (id) => input.store.getRecord(id) ?? undefined,
      drivesRecord: (record) => agentDrivesSession(input.agents, record),
      resolveAccountHome: deps.resolveAgentAccountHome,
      ...structuredAgentModelCatalogAccountReads(input.host),
      recordWorkspacePath: async (record) =>
        agentSessionPinnedLaunchDirectory(record) ??
        (await deps.resolveWorkspacePath(record.location.workspaceId).catch(() => null)),
      agentReadsProjectModelConfig,
      workspaceMayOverrideDefaultModel,
      hasChatRecords: (agent) =>
        input.store.listConversations().some((record) => record.provider === agent),
      ...registeredModelCatalogDiscovery(input.registrations, {
        deps,
        environment: input.environment
      })
    })
  }
}

type SessionAccess = {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'getConversation' | 'listConversations'>
  host: StructuredAgentSessionHost
}

export type CatalogOwner = {
  environment: StructuredAgentModelCatalogContext['environment']
  modelCatalog?: AgentModelCatalogService
  attach: (access: SessionAccess) => () => void
  stop: () => Promise<void>
}
type CatalogOwnerSlot = {
  directory: string
  constructing: Promise<CatalogOwner>
  pending: Promise<CatalogOwner>
  retired: boolean
}
let ownerSlot: CatalogOwnerSlot | null = null
let retiringOwner: CatalogOwnerSlot | null = null
let ownerStopping: Promise<void> | null = null

/** Catalog demand and legitimate host installation share one profile generation, without opening a journal. */
export function ensureStructuredAgentModelCatalogOwner(
  deps: StructuredAgentModelCatalogContext['deps']
): Promise<CatalogOwner> {
  if (ownerStopping || retiringOwner || isAgentModelCatalogPersistenceRetiring()) return Promise.reject(new Error('catalogue profile retirement is pending'))
  const directory = resolve(deps.stateDirectory)
  if (ownerSlot) {
    if (ownerSlot.directory !== directory) return Promise.reject(new Error('catalogue is already attached to another profile'))
    return ownerSlot.pending
  }
  // Retain raw construction: if the accepted owner promise is retired, the stop path still joins
  // and stops the actual constructed original instead of treating its rejected acceptance as exit.
  const constructing = constructCatalogOwner(deps)
  const slot: CatalogOwnerSlot = { directory, constructing, pending: constructing, retired: false }
  ownerSlot = slot
  slot.pending = constructing.then(owner => {
    if (slot.retired) throw new Error('catalog runtime stopped during construction')
    return owner
  }).catch(error => {
    if (ownerSlot === slot) ownerSlot = null
    throw error
  })
  return slot.pending
}

async function constructCatalogOwner(
  deps: StructuredAgentModelCatalogContext['deps']
): Promise<CatalogOwner> {
  await attachAgentModelCatalogPersistenceOnce(deps.stateDirectory)
  const environment = createStructuredAgentEnvironmentResolvers(deps)
  const unbind = environment.bindCatalogSources(
    STRUCTURED_AGENT_RUNTIME_METADATA.map(({ definition }) => definition.agent)
  )
  let access: SessionAccess | null = null
  let stopped = false
  let unbound = false
  try {
    const agents: Pick<StructuredAgentRegistry, 'definition'> = {
      definition: (agent) => structuredAgentRuntimeMetadata(agent)?.definition ?? null
    }
    const { modelCatalog } = await modelCatalogHostDeps({
      deps,
      environment,
      agents,
      registrations: STRUCTURED_AGENT_RUNTIME_METADATA,
      host: () => access?.host ?? null,
      store: {
        getConversation: (id) => access?.store.getConversation(id) ?? null,
        getRecord: (id) => access?.store.getRecord(id) ?? null,
        listConversations: () => access?.store.listConversations() ?? []
      }
    })
    return {
      environment,
      modelCatalog,
      attach(next) {
        if (stopped) {
          throw new Error('catalog runtime stopped before host attachment')
        }
        access = next
        return () => {
          if (access === next) {
            access = null
          }
        }
      },
      async stop() {
        if (!stopped) {
          stopped = true
          access = null
        }
        if (!unbound) {
          unbind()
          unbound = true
        }
        await modelCatalog?.stop()
      }
    }
  } catch (error) {
    unbind()
    throw error
  }
}

/** Clear authority before waiting so late initialization cannot resurrect this generation. */
export function stopStructuredAgentModelCatalogOwner(): Promise<void> {
  if (ownerStopping) return ownerStopping
  beginAgentModelCatalogPersistenceRetirement()
  const original = ownerSlot ?? retiringOwner
  ownerSlot = null
  if (original) {
    original.retired = true
    retiringOwner = original
  }
  const work = (async () => {
    if (original) {
      const owner = await original.constructing.catch(() => null)
      await owner?.stop()
      if (retiringOwner === original) retiringOwner = null
    }
  })()
  const pending = work.finally(() => { if (ownerStopping === pending) ownerStopping = null })
  ownerStopping = pending
  return pending
}

/** Capture the constructing runtime's host lazily; global installation is a separate lifetime. */
export function structuredAgentModelCatalogAccountReads(
  readHost: () => Pick<StructuredAgentSessionHost, 'childAccountHome'> | null
): Pick<AgentModelCatalogRunningAccountDeps, 'liveAccountHome'> {
  return {
    liveAccountHome: (id) => readHost()?.childAccountHome(id)
  }
}

/** Relevant settings warm an existing owner; they never construct one or expand the used-agent policy. */
export function prewarmStructuredAgentModelCatalogs(): void {
  void ownerSlot?.pending.then((owner) => owner.modelCatalog?.prewarm()).catch(() => {})
}

// Re-exported so the runtime deps type can reference the resolver shape without
// importing the service module directly.
export type RuntimeAgentAccountHomeResolver = AgentModelCatalogServiceDeps['resolveAccountHome']
