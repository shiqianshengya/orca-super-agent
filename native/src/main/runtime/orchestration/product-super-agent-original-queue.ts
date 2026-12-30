import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'

/** Only an independently registered product owner may supply these original
 * read functions from an authenticated, retained 46a runtime. This module
 * deliberately is not a renderer/RPC/config entry and never loads code by a
 * user path; the local tests supply the actual fixed original functions. */
export type OriginalCoreReadFunctions = Readonly<{
  queueIdentity(reader: { statement(sql: string): StatementSync }): string
  validateSchema(db: DatabaseSync, projectPath: string, mode: 'orca'): string
  unresolvedEffects(
    reader: { statement(sql: string): StatementSync },
    queueScope: string
  ): readonly { queueScope: string }[]
}>

export type ExistingCoreQueue = Readonly<{
  dataDir: string
  projectPath: string
  queueScope: string
}>

export type OriginalCoreQueueObservation = Readonly<{
  state: 'blocked' | 'idle-observed'
  reason:
    | 'missing-original-queue'
    | 'invalid-original-binding'
    | 'original-scope-changed'
    | 'legacy-owner-present'
    | 'original-effects-unsettled'
    | 'original-active-tasks'
    | 'original-read-unverified'
    | 'no-owner-observed'
  // A read snapshot CANNOT establish retirement or grant a new launch. The
  // original same-file claimWatchdog + native effect lease must still succeed.
  mayLaunch: false
  ownerRows?: number
  pendingEffects?: number
  activeTasks?: number
}>

const validHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const blocked = (reason: OriginalCoreQueueObservation['reason']): OriginalCoreQueueObservation =>
  Object.freeze({ state: 'blocked', reason, mayLaunch: false })

/** Non-mutating original-queue observation only. Never searches a user's
 * directories or reads project.json/credentials/makes a new tasks.sqlite.
 * Lack of a heartbeat or a missing row is NOT proof of original retirement.
 */
export function observeExistingProductSuperAgentQueue(
  original: ExistingCoreQueue,
  read: OriginalCoreReadFunctions
): OriginalCoreQueueObservation {
  if (
    !original ||
    typeof original.dataDir !== 'string' ||
    typeof original.projectPath !== 'string' ||
    !isAbsolute(original.dataDir) ||
    !isAbsolute(original.projectPath) ||
    !validHash(original.queueScope) ||
    !read ||
    typeof read.queueIdentity !== 'function' ||
    typeof read.validateSchema !== 'function' ||
    typeof read.unresolvedEffects !== 'function'
  ) {
    return blocked('invalid-original-binding')
  }
  const expected = Object.freeze({
    dataDir: original.dataDir,
    projectPath: original.projectPath,
    queueScope: original.queueScope
  })
  const methods = Object.freeze({
    queueIdentity: read.queueIdentity,
    validateSchema: read.validateSchema,
    unresolvedEffects: read.unresolvedEffects
  })
  const stable = () =>
    original.dataDir === expected.dataDir &&
    original.projectPath === expected.projectPath &&
    original.queueScope === expected.queueScope &&
    read.queueIdentity === methods.queueIdentity &&
    read.validateSchema === methods.validateSchema &&
    read.unresolvedEffects === methods.unresolvedEffects
  const file = join(expected.dataDir, 'tasks.sqlite')
  try {
    const directory = lstatSync(expected.dataDir)
    const database = lstatSync(file)
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      !database.isFile() ||
      database.isSymbolicLink()
    ) {
      return blocked('invalid-original-binding')
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? blocked('missing-original-queue')
      : blocked('original-read-unverified')
  }
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500; BEGIN')
    if (db.prepare('PRAGMA query_only').get()?.query_only !== 1) {
      return blocked('original-read-unverified')
    }
    const fixedDb = db
    const reader = { statement: (sql: string) => fixedDb.prepare(sql) }
    if (!validHash(methods.validateSchema.call(read, fixedDb, expected.projectPath, 'orca'))) {
      return blocked('invalid-original-binding')
    }
    if (
      !stable() ||
      methods.queueIdentity.call(read, reader) !== expected.queueScope ||
      !stable()
    ) {
      return blocked('original-scope-changed')
    }
    const count = (sql: string): number => {
      const value = fixedDb.prepare(sql).get()?.n
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new Error('original count unverified')
      }
      return value
    }
    // A stale PID/heartbeat never authorizes killing or replacing the old
    // owner. Include original grants/tickets even if owner rows are absent.
    const ownerRows = [
      'controller',
      'controller_grant',
      'watchdog_owner',
      'watchdog_ticket'
    ].reduce((total, table) => total + count(`SELECT COUNT(*) AS n FROM ${table}`), 0)
    const pending = methods.unresolvedEffects.call(read, reader, expected.queueScope)
    if (
      !Array.isArray(pending) ||
      pending.some((row) => row.queueScope !== expected.queueScope) ||
      !stable()
    ) {
      return blocked('original-read-unverified')
    }
    const activeTasks = count(
      "SELECT COUNT(*) AS n FROM tasks WHERE json_extract(data,'$.state') IN ('routing','launching','running','cancel_pending','report_pending')"
    )
    if (
      !stable() ||
      methods.queueIdentity.call(read, reader) !== expected.queueScope ||
      !stable()
    ) {
      return blocked('original-scope-changed')
    }
    const result = {
      mayLaunch: false as const,
      ownerRows,
      pendingEffects: pending.length,
      activeTasks
    }
    if (ownerRows) {
      return Object.freeze({ ...result, state: 'blocked', reason: 'legacy-owner-present' })
    }
    if (pending.length) {
      return Object.freeze({ ...result, state: 'blocked', reason: 'original-effects-unsettled' })
    }
    if (activeTasks) {
      return Object.freeze({ ...result, state: 'blocked', reason: 'original-active-tasks' })
    }
    return Object.freeze({ ...result, state: 'idle-observed', reason: 'no-owner-observed' })
  } catch {
    return blocked('original-read-unverified')
  } finally {
    db?.close()
  }
}
