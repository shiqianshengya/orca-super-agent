import { join } from 'node:path'
import { rowCacheWalCheckpoints } from '../../sqlite/row-cache/row-cache-wal-checkpoints'
import { KeyedJsonRowCache } from '../../sqlite/row-cache/keyed-json-row-cache'
import { nextRetryDelayMs } from '../../sqlite/row-cache/row-cache-failure'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import {
  catalogRow,
  catalogRowKey,
  decodeCatalogRowJson,
  encodeCatalogRow,
  needsCatalogRowCompression,
  parseCatalogEntry,
  parseLegacyCatalogEntries
} from './agent-model-catalog-row-codec'

// Older catalogs lack serviceTiers and cannot safely construct Fast requests.
const SCHEMA_VERSION = 3
const SAVE_COALESCE_MS = 500
const MAX_RETRY_DELAY_MS = 60_000

export type AgentModelCatalogPersistence = {
  load: () => Promise<AgentModelCatalogEntry[]>
  /** Coalesce saves; failures leave the in-memory store authoritative. */
  save: (
    snapshot: () => readonly AgentModelCatalogEntry[],
    changedEntries?: readonly AgentModelCatalogEntry[]
  ) => void
  /** Flush at quit because the delayed-save timer is unref'd. */
  flush: () => Promise<void>
}

/** One row per catalog entry, so a save writes only the entries whose listing changed. */
export function createAgentModelCatalogFilePersistence(
  directory: string
): AgentModelCatalogPersistence & { close: () => Promise<void> } {
  // Stored state or an older build's file could not be read: this session saves nothing,
  // leaving both for the next start. Rediscovery refills memory meanwhile.
  let cold = false
  const cache = new KeyedJsonRowCache(join(directory, 'agent-model-catalog.db'), {
    schemaVersion: SCHEMA_VERSION,
    // Earlier builds rewrote this whole file (megabytes) per change; it is imported once, then removed.
    legacyPath: join(directory, 'agent-model-catalog.json')
  })
  let pending: (() => readonly AgentModelCatalogEntry[]) | null = null
  let pendingDirtyKeys: Set<string> | 'full' | null = null
  let needsFullRewrite = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let flushInFlight: Promise<void> | null = null
  let retryDelayMs = SAVE_COALESCE_MS
  let retiring = false
  let closed = false
  let closeInFlight: Promise<void> | null = null
  const activeLoads = new Set<Promise<AgentModelCatalogEntry[]>>()

  const schedule = (delayMs: number): void => {
    if (retiring) return
    timer ??= setTimeout(() => void flush(), delayMs)
    timer.unref?.()
  }

  const runFlush = async (): Promise<void> => {
    while (pending && !cold) {
      const snapshot = pending
      const dirty = pendingDirtyKeys
      pending = null
      pendingDirtyKeys = null
      try {
        const entries = snapshot()
        if (dirty && dirty !== 'full' && dirty.size > 0) {
          const changes = new Map<string, string | null>()
          for (const key of dirty) {
            changes.set(key, null)
          }
          for (const entry of entries) {
            const key = catalogRowKey(entry)
            if (dirty.has(key)) {
              changes.set(key, (await encodeCatalogRow(entry)).json)
            }
          }
          cache.patch(changes, () => entries.map(catalogRow), { reinsertKeys: dirty })
        } else {
          cache.write(await Promise.all(entries.map(encodeCatalogRow)))
        }
        retryDelayMs = SAVE_COALESCE_MS
      } catch {
        // Optional bookkeeping (a lock elsewhere, a full disk): memory stays authoritative and
        // the latest snapshot is retried later unless a newer save replaces it.
        pending ??= snapshot
        if (dirty === 'full' || pendingDirtyKeys === 'full') {
          pendingDirtyKeys = 'full'
        } else if (dirty) {
          pendingDirtyKeys ??= new Set()
          for (const key of dirty) {
            pendingDirtyKeys.add(key)
          }
        }
        retryDelayMs = nextRetryDelayMs(retryDelayMs, {
          minMs: SAVE_COALESCE_MS,
          maxMs: MAX_RETRY_DELAY_MS
        })
        schedule(retryDelayMs)
        return
      }
    }
  }

  const flush = async (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    while (flushInFlight || (pending && !cold)) {
      if (!flushInFlight) {
        flushInFlight = runFlush().finally(() => {
          flushInFlight = null
        })
      }
      await flushInFlight
      if (timer !== null || (retiring && pending)) {
        return
      }
    }
  }

  const load = async (): Promise<AgentModelCatalogEntry[]> => {
      const pool = new AgentModelCatalogInternPool()
      const rawRows: string[] = []
      const loaded = cache.loadStreamed(
        (raw) => parseLegacyCatalogEntries(raw, SCHEMA_VERSION),
        ({ json }) => {
          rawRows.push(json)
        }
      )
      if (loaded.kind === 'unavailable') {
        cold = true
        return loaded.legacy ?? []
      }
      if (loaded.kind === 'rows') {
        if (loaded.rebuilt) {
          return []
        }
        const entries: AgentModelCatalogEntry[] = []
        for (const raw of rawRows) {
          if (needsCatalogRowCompression(raw)) {
            needsFullRewrite = true
          }
          try {
            const entry = parseCatalogEntry(JSON.parse(await decodeCatalogRowJson(raw)), pool)
            if (entry) {
              entries.push(entry)
            }
          } catch {
            // Ignore malformed persisted rows just like parseKeyedJsonRows.
          }
        }
        return entries
      }
      try {
        // An older build's file is newer than the rows: save it now, which removes the file.
        cache.write(await Promise.all(loaded.value.map(encodeCatalogRow)), {
          importReceipt: loaded.receipt
        })
      } catch {
        cold = true
      }
      return loaded.value
  }

  /** An explicit retirement releases real SQLite connections. Stop accepting new work before
   * waiting for reads and flushing the original snapshot; a failed pending save remains retained
   * for a retry of close(), never reported as persisted. Shared WAL checkpoints must actually
   * finish before file removal is safe. */
  const close = (): Promise<void> => {
    if (closed) return Promise.resolve()
    if (closeInFlight) return closeInFlight
    retiring = true
    closeInFlight = (async () => {
      try {
        const reads = await Promise.allSettled(activeLoads)
        if (reads.some(read => read.status === 'rejected')) throw new Error('Model catalogue close: original load failed')
        await flush()
        if (pending) throw new Error('Model catalogue close: original save remains pending')
      } finally {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        cache.close()
        const deadline = performance.now() + 3_000
        while (true) {
          try { rowCacheWalCheckpoints.assertRemovable(cache.path); break }
          catch (error) {
            if (!(error instanceof Error) || error.message !== 'SQLITE_BUSY: row cache checkpoint still running' || performance.now() >= deadline) throw error
            await new Promise<void>(resolve => setTimeout(resolve, 5))
          }
        }
      }
      closed = true
    })().finally(() => { closeInFlight = null })
    return closeInFlight
  }

  return {
    load() {
      if (retiring) return Promise.reject(new Error('Model catalogue persistence is closed'))
      const reading = load()
      activeLoads.add(reading)
      void reading.then(() => activeLoads.delete(reading), () => activeLoads.delete(reading))
      return reading
    },
    save(snapshot, changedEntries) {
      if (retiring) throw new Error('Model catalogue persistence is closed')
      pending = snapshot
      if (!changedEntries || needsFullRewrite) {
        needsFullRewrite = false
        pendingDirtyKeys = 'full'
      } else if (pendingDirtyKeys !== 'full') {
        pendingDirtyKeys ??= new Set()
        for (const entry of changedEntries) {
          pendingDirtyKeys.add(catalogRowKey(entry))
        }
      }
      schedule(SAVE_COALESCE_MS)
    },
    flush: () => retiring ? Promise.reject(new Error('Model catalogue persistence is closed')) : flush(),
    close
  }
}
