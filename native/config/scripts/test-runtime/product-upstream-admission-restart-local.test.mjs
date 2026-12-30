import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, unlinkSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  admitUpstreamFeedback,
  confirmUpstreamFeedback,
  peekUpstreamAdmission,
  upstreamFeedbackIdentity as identity
} from '../../../src/main/ipc/feedback/upstream-feedback-ledger.ts'

const moduleUrl = new URL(
  '../../../src/main/ipc/feedback/upstream-feedback-ledger.ts',
  import.meta.url
).href
function profile(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'orca-upstream-restart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const hash = (text) => identity('payload', text)
const alias = (text) => identity('original', text)
const submission = (primary, ...aliases) => ({ primary, aliases })

function childAdmit(dir, original, digest) {
  // Real independent OS child uses exact production SQLite module and the same private
  // profile. Its stdout may be lost or process may exit before any transport call.
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--no-warnings',
        '--experimental-strip-types',
        '--input-type=module',
        '-e',
        'import {admitUpstreamFeedback} from ' +
          JSON.stringify(moduleUrl) +
          ';const data=JSON.parse(process.argv[1]);try{const r=admitUpstreamFeedback(data.dir,data.original,data.digest);process.stdout.write(JSON.stringify(r));}catch(e){process.stdout.write(JSON.stringify({state:"blocked",reason:e.name}));}',
        JSON.stringify({ dir, original, digest })
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const stdout = [],
      stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => {
      try {
        assert.equal(code, 0, Buffer.concat(stderr).toString())
        resolve(JSON.parse(Buffer.concat(stdout).toString()))
      } catch (error) {
        reject(error)
      }
    })
  })
}

test('real two-process transactional admission, restart and exact original confirmation', async (t) => {
  const dir = profile(t)
  assert.equal(peekUpstreamAdmission(dir, submission(alias('never'))), null)
  const seed = admitUpstreamFeedback(dir, submission(alias('seed')), hash('independent'))
  assert.equal(seed.state, 'admitted')
  confirmUpstreamFeedback(dir, seed)
  const primary = alias('captured id'),
    body = alias('semantic body')
  const request = submission(primary, body)
  const [a, b] = await Promise.all([
    childAdmit(dir, request, hash('payload A')),
    childAdmit(dir, request, hash('payload B'))
  ])
  const permitted = [a, b].filter((r) => r.state === 'admitted')
  assert.equal(permitted.length, 1, 'exactly one OS process may enter the original operation')
  assert.equal([a, b].filter((r) => r.state === 'unknown').length, 1)
  const original = permitted[0]
  const afterExit = await childAdmit(dir, submission(null, body), hash('changed draft'))
  assert.equal(afterExit.state, 'unknown', 'fresh process cannot replay the original')
  assert.throws(() => confirmUpstreamFeedback(dir, { ...original, payloadHash: hash('wrong ACK') }))
  assert.throws(() => confirmUpstreamFeedback(dir, { ...original, id: 'different-operation' }))
  assert.equal(peekUpstreamAdmission(dir, submission(primary)), 'unknown')
  confirmUpstreamFeedback(dir, original)
  assert.throws(() => confirmUpstreamFeedback(dir, original), 'second ACK cannot mutate original')
  assert.equal(
    peekUpstreamAdmission(dir, request),
    'verify-confirmed',
    'primary alone is not a payload ACK'
  )
  assert.equal((await childAdmit(dir, request, original.payloadHash)).state, 'confirmed')
  assert.equal((await childAdmit(dir, request, hash('another attempt'))).state, 'ambiguous')
  assert.equal(
    (await childAdmit(dir, submission(alias('new draft'), body), original.payloadHash)).state,
    'ambiguous'
  )
})

test('ledger identity/anchor loss quarantines original, never silently recreates', async (t) => {
  const a = profile(t),
    b = profile(t)
  const old = admitUpstreamFeedback(a, submission(alias('same original')), hash('old'))
  assert.equal(old.state, 'admitted')
  assert.equal(
    admitUpstreamFeedback(b, submission(alias('unrelated')), hash('new')).state,
    'admitted'
  )
  const file = 'upstream-feedback-admissions.sqlite',
    anchor = 'upstream-feedback-admissions.anchor'
  const originalAnchor = readFileSync(path.join(a, anchor))
  copyFileSync(path.join(b, file), path.join(a, file))
  assert.throws(
    () => peekUpstreamAdmission(a, submission(alias('same original'))),
    /identity mismatch/
  )
  assert.throws(
    () => admitUpstreamFeedback(a, submission(alias('same original')), hash('replay')),
    /identity mismatch/
  )
  unlinkSync(path.join(a, file))
  assert.throws(
    () => admitUpstreamFeedback(a, submission(alias('same original')), hash('replay')),
    /history is unavailable/
  )
  assert.deepEqual(readFileSync(path.join(a, anchor)), originalAnchor)
  unlinkSync(path.join(b, anchor))
  assert.throws(
    () => admitUpstreamFeedback(b, submission(alias('unrelated')), hash('replay')),
    /history is unavailable/
  )
})

test('bounded identity variation property keeps exact known, ambiguous and unknown originals separate', (t) => {
  const dir = profile(t)
  for (let i = 0; i < 24; i++) {
    const stable = alias('original ' + i),
      body = alias('body ' + i),
      digest = hash('unchanged ' + i)
    const request = submission(stable, body)
    const admission = admitUpstreamFeedback(dir, request, digest)
    assert.equal(admission.state, 'admitted')
    if (i % 3 === 0) confirmUpstreamFeedback(dir, admission)
    const expected = i % 3 === 0 ? 'confirmed' : 'unknown'
    const collision = i % 3 === 0 ? 'ambiguous' : 'unknown'
    for (let j = 0; j < 4; j++) {
      assert.equal(
        admitUpstreamFeedback(
          dir,
          submission(j % 2 === 0 ? stable : alias('new ' + i + '/' + j), body),
          hash('variant ' + i + '/' + j)
        ).state,
        collision
      )
      assert.equal(peekUpstreamAdmission(dir, request, digest), expected)
      assert.equal(admitUpstreamFeedback(dir, request, digest).state, expected)
    }
  }
})

test('exact original primary cannot be inherited from an alias or a conflicting confirmed row', (t) => {
  const dir = profile(t),
    strongA = alias('A'),
    strongB = alias('B'),
    softA = alias('A-soft'),
    softB = alias('B-soft')
  const a = admitUpstreamFeedback(dir, submission(strongA, softA), hash('A payload'))
  const b = admitUpstreamFeedback(dir, submission(strongB, softB), hash('B payload'))
  assert.equal(a.state, 'admitted')
  assert.equal(b.state, 'admitted')
  confirmUpstreamFeedback(dir, a)
  confirmUpstreamFeedback(dir, b)
  assert.equal(admitUpstreamFeedback(dir, submission(softA), a.payloadHash).state, 'ambiguous')
  assert.equal(
    admitUpstreamFeedback(dir, submission(strongA, softB), a.payloadHash).state,
    'ambiguous'
  )
  assert.equal(
    admitUpstreamFeedback(dir, submission(strongA, softA), a.payloadHash).state,
    'confirmed'
  )
})

test('actual version-one migration preserves original history without guessing old primary', (t) => {
  const dir = profile(t),
    storeId = randomUUID()
  const file = path.join(dir, 'upstream-feedback-admissions.sqlite')
  writeFileSync(
    path.join(dir, 'upstream-feedback-admissions.anchor'),
    'orca-upstream-feedback-admissions-v1:' + storeId + '\n'
  )
  const db = new DatabaseSync(file)
  const legacyId = randomUUID(),
    pendingId = randomUUID()
  const legacy = alias('old confirmed'),
    pending = alias('old unknown'),
    digest = hash('old payload')
  try {
    db.exec(`
      CREATE TABLE operations (id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('admitted','confirmed')),created_at INTEGER NOT NULL,confirmed_at INTEGER) WITHOUT ROWID;
      CREATE TABLE operation_keys (key TEXT PRIMARY KEY,operation_id TEXT NOT NULL REFERENCES operations(id)) WITHOUT ROWID;
      CREATE TABLE ledger_identity (id TEXT PRIMARY KEY) WITHOUT ROWID;
      PRAGMA user_version=1;
    `)
    db.prepare('INSERT INTO ledger_identity(id) VALUES(?)').run(storeId)
    db.prepare(
      'INSERT INTO operations(id,payload_hash,state,created_at,confirmed_at) VALUES(?,?,?,?,?)'
    ).run(legacyId, digest, 'confirmed', 1, 2)
    db.prepare('INSERT INTO operations(id,payload_hash,state,created_at) VALUES(?,?,?,?)').run(
      pendingId,
      digest,
      'admitted',
      1
    )
    db.prepare('INSERT INTO operation_keys(key,operation_id) VALUES(?,?)').run(legacy, legacyId)
    db.prepare('INSERT INTO operation_keys(key,operation_id) VALUES(?,?)').run(pending, pendingId)
  } finally {
    db.close()
  }
  assert.equal(peekUpstreamAdmission(dir, submission(legacy), digest), 'ambiguous')
  assert.equal(admitUpstreamFeedback(dir, submission(legacy), digest).state, 'ambiguous')
  assert.equal(admitUpstreamFeedback(dir, submission(pending), digest).state, 'unknown')
  const newOriginal = submission(alias('new real identity'))
  const created = admitUpstreamFeedback(dir, newOriginal, hash('new body'))
  assert.equal(created.state, 'admitted')
  confirmUpstreamFeedback(dir, created)
  assert.equal(peekUpstreamAdmission(dir, newOriginal, created.payloadHash), 'confirmed')
  const inspect = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(inspect.prepare('PRAGMA user_version').get().user_version, 2)
    assert.deepEqual(
      {
        ...inspect
          .prepare('SELECT id,payload_hash,state,primary_key FROM operations WHERE id=?')
          .get(legacyId)
      },
      { id: legacyId, payload_hash: digest, state: 'confirmed', primary_key: null }
    )
    assert.deepEqual(
      {
        ...inspect
          .prepare('SELECT id,payload_hash,state,primary_key FROM operations WHERE id=?')
          .get(pendingId)
      },
      { id: pendingId, payload_hash: digest, state: 'admitted', primary_key: null }
    )
  } finally {
    inspect.close()
  }
})
