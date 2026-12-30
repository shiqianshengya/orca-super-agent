import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ANCHOR_PREFIX = 'orca-upstream-feedback-admissions-v1:'
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const MAX_OPERATIONS = 10_000
const HASH = /^[a-f0-9]{64}$/

export type ExistingUpstreamAdmission = 'unknown' | 'ambiguous' | 'confirmed'
type AdmissionObservation = ExistingUpstreamAdmission | 'verify-confirmed'
export type UpstreamSubmissionIdentity = {
  readonly primary: string | null
  readonly aliases: readonly string[]
}
export type UpstreamAdmission =
  | { state: 'admitted'; id: string; payloadHash: string }
  | { state: ExistingUpstreamAdmission }

/** Domain-separate aliases; persist only opaque digests, not notes, recipients or attachments. */
export function upstreamFeedbackIdentity(kind: string, value: string): string {
  return createHash('sha256')
    .update('orca-upstream-feedback-v1\0')
    .update(kind)
    .update('\0')
    .update(value)
    .digest('hex')
}

function fileExists(file: string): boolean {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('Invalid upstream admission persistence')
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

function openLedger(userDataPath: string, create: boolean): DatabaseSync | null {
  if (!userDataPath) {
    throw new Error('Missing upstream admission profile')
  }
  const root = resolve(userDataPath)
  const anchor = join(root, 'upstream-feedback-admissions.anchor')
  const file = join(root, 'upstream-feedback-admissions.sqlite')
  const anchorExists = fileExists(anchor)
  const dbExists = fileExists(file)
  if (anchorExists !== dbExists) {
    // Missing persistence after initialization is not a new, never-sent profile.
    throw new Error('Upstream admission history is unavailable')
  }
  if (!anchorExists && !create) {
    return null
  }
  let identity: string
  if (anchorExists) {
    if (lstatSync(anchor).size !== Buffer.byteLength(ANCHOR_PREFIX) + 37) {
      throw new Error('Invalid upstream admission anchor')
    }
    const marker = readFileSync(anchor, 'utf8')
    identity = marker.slice(ANCHOR_PREFIX.length, -1)
    if (!ID.test(identity) || marker !== ANCHOR_PREFIX + identity + '\n') {
      throw new Error('Invalid upstream admission anchor')
    }
  } else {
    identity = randomUUID()
    mkdirSync(root, { recursive: true })
    // If initialization is interrupted, the orphaned anchor deliberately fences future sends.
    const fd = openSync(anchor, 'wx', 0o600)
    try {
      writeFileSync(fd, ANCHOR_PREFIX + identity + '\n')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL')
    if (!anchorExists) {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE operations (
          id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, state TEXT NOT NULL
            CHECK(state IN ('admitted', 'confirmed')), created_at INTEGER NOT NULL,
          confirmed_at INTEGER, primary_key TEXT
        ) WITHOUT ROWID;
        CREATE TABLE operation_keys (
          key TEXT PRIMARY KEY, operation_id TEXT NOT NULL REFERENCES operations(id)
        ) WITHOUT ROWID;
        CREATE TABLE ledger_identity (
          id TEXT PRIMARY KEY
        ) WITHOUT ROWID;
        PRAGMA user_version=2;
      `)
      db.prepare('INSERT INTO ledger_identity(id) VALUES(?)').run(identity)
      db.exec('COMMIT')
    }
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (version !== 1 && version !== 2) {
      throw new Error('Invalid upstream admission schema')
    }
    const stored = db.prepare('SELECT id FROM ledger_identity LIMIT 2').all()
    if (stored.length !== 1 || stored[0].id !== identity) {
      throw new Error('Upstream admission database identity mismatch')
    }
    if (version === 1) {
      // The earlier local format did not distinguish strong original identity from aliases.
      // Preserve every admitted and confirmed row, but never backfill a guessed primary.
      db.exec('BEGIN IMMEDIATE')
      try {
        const original = db.prepare('PRAGMA user_version').get()?.user_version
        if (original === 1) {
          db.exec('ALTER TABLE operations ADD COLUMN primary_key TEXT; PRAGMA user_version=2')
        } else if (original !== 2) {
          throw new Error('Invalid upstream admission migration')
        }
        db.exec('COMMIT')
      } catch (error) {
        try {
          db.exec('ROLLBACK')
        } catch {
          /* original error remains decisive */
        }
        throw error
      }
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function validatedKeys(identity: UpstreamSubmissionIdentity): string[] {
  const primary = identity.primary
  const result = [...new Set([...(primary === null ? [] : [primary]), ...identity.aliases])]
  if (
    result.length < 1 ||
    result.length > 4 ||
    result.some((key) => typeof key !== 'string' || !HASH.test(key))
  ) {
    throw new Error('Invalid upstream submission identity')
  }
  return result
}

function lookup(
  db: DatabaseSync,
  keys: readonly string[],
  primary: string | null,
  payloadHash?: string
): AdmissionObservation | null {
  const read = db.prepare(
    'SELECT operations.id,operations.state,operations.primary_key,operations.payload_hash FROM operation_keys JOIN operations ON operations.id = operation_keys.operation_id WHERE operation_keys.key = ?'
  )
  let matched: { id: string; primary: string | null; payloadHash: string } | null = null
  let conflicting = false
  let primaryMatched = false
  for (const key of keys) {
    const row = read.get(key)
    if (!row) {
      continue
    }
    if (row.state === 'admitted') {
      return 'unknown'
    }
    if (
      row.state !== 'confirmed' ||
      typeof row.id !== 'string' ||
      !ID.test(row.id) ||
      typeof row.payload_hash !== 'string' ||
      !HASH.test(row.payload_hash) ||
      (row.primary_key !== null &&
        (typeof row.primary_key !== 'string' || !HASH.test(row.primary_key)))
    ) {
      throw new Error('Invalid upstream admission state')
    }
    if (matched && matched.id !== row.id) {
      conflicting = true
    }
    matched = { id: row.id, primary: row.primary_key, payloadHash: row.payload_hash }
    primaryMatched ||= primary !== null && key === primary && row.primary_key === primary
  }
  if (!matched) {
    return null
  }
  // A soft alias (even exact text) may be a different draft, changed attachments, identity
  // or lane. An old row without an independently stored original primary is also ambiguous.
  if (conflicting || !primaryMatched || primary !== matched.primary) {
    return 'ambiguous'
  }
  if (payloadHash === undefined) {
    return 'verify-confirmed'
  }
  return payloadHash === matched.payloadHash ? 'confirmed' : 'ambiguous'
}

export function peekUpstreamAdmission(
  userDataPath: string,
  identity: UpstreamSubmissionIdentity,
  payloadHash?: string
): AdmissionObservation | null {
  const keys = validatedKeys(identity)
  if (payloadHash !== undefined && !HASH.test(payloadHash)) {
    throw new Error('Invalid upstream payload digest')
  }
  const db = openLedger(userDataPath, false)
  if (!db) {
    return null
  }
  try {
    db.exec('BEGIN')
    const state = lookup(db, keys, identity.primary, payloadHash)
    db.exec('COMMIT')
    return state
  } finally {
    db.close()
  }
}
/** Commit before any request is entered. Unknown original operations are never evicted or replayed. */
export function admitUpstreamFeedback(
  userDataPath: string,
  identity: UpstreamSubmissionIdentity,
  payloadHash: string
): UpstreamAdmission {
  const aliases = validatedKeys(identity)
  if (!HASH.test(payloadHash)) {
    throw new Error('Invalid upstream payload digest')
  }
  const db = openLedger(userDataPath, true)
  if (!db) {
    throw new Error('Upstream admission unavailable')
  }
  try {
    db.exec('BEGIN IMMEDIATE')
    try {
      const existing = lookup(db, aliases, identity.primary, payloadHash)
      if (existing === 'verify-confirmed') {
        throw new Error('Original payload verification unavailable')
      }
      if (existing) {
        db.exec('COMMIT')
        return { state: existing }
      }
      const count = Number(db.prepare('SELECT count(*) AS n FROM operations').get()?.n)
      if (!Number.isSafeInteger(count) || count >= MAX_OPERATIONS) {
        throw new Error('Upstream admission history is full')
      }
      const id = randomUUID()
      db.prepare(
        'INSERT INTO operations(id,payload_hash,state,created_at,primary_key) VALUES(?,?,?,?,?)'
      ).run(id, payloadHash, 'admitted', Date.now(), identity.primary)
      const key = db.prepare('INSERT INTO operation_keys(key,operation_id) VALUES(?,?)')
      for (const alias of aliases) {
        key.run(alias, id)
      }
      db.exec('COMMIT')
      return { state: 'admitted', id, payloadHash }
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* original error remains decisive */
      }
      throw error
    }
  } finally {
    db.close()
  }
}

/** The original one-shot HTTP success may settle only its own durable immutable admission. */
export function confirmUpstreamFeedback(
  userDataPath: string,
  admission: Extract<UpstreamAdmission, { state: 'admitted' }>
): void {
  const db = openLedger(userDataPath, false)
  if (!db) {
    throw new Error('Upstream admission history disappeared')
  }
  try {
    const result = db
      .prepare(
        'UPDATE operations SET state=?,confirmed_at=? WHERE id=? AND payload_hash=? AND state=?'
      )
      .run('confirmed', Date.now(), admission.id, admission.payloadHash, 'admitted')
    if (Number(result.changes) !== 1) {
      throw new Error('Original upstream admission could not be confirmed')
    }
  } finally {
    db.close()
  }
}
