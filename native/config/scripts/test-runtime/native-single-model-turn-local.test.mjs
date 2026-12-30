import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import * as api from '../../../src/main/runtime/orchestration/model-routing/native-single-model-turn-admission.ts'
import { canonicalRunV2 } from '../../../src/main/runtime/orchestration/db/runs/native-run-v2-canonical-wire.ts'
test('only one matching original Worker turn can consume a signed subscription grant, even across reopen', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'single-turn-'))
  const path = join(dir, 'turn.db')
  const db = new DatabaseSync(path)
  let closed = false
  t.after(() => {
    if (!closed) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const sha = (value) => createHash('sha256').update(value).digest('hex')
  const callerFingerprint = sha('caller'),
    runtimeId = 'local',
    now = Date.now()
  db.exec('CREATE TABLE mutation_caller_identities(transport TEXT,caller_fingerprint TEXT)')
  db.prepare('INSERT INTO mutation_caller_identities VALUES(?,?)').run(
    'local_authenticated_transport',
    callerFingerprint
  )
  const key = (domain) => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' }),
      pin = sha(publicKeyDer)
    return {
      read: () => ({
        domain,
        runtimeId,
        callerFingerprint,
        pin,
        epoch: 1,
        publicKeyDer,
        notBefore: now - 100,
        notAfter: now + 90000
      }),
      issue: (fields) => {
        const payload = {
          domain,
          pin,
          epoch: 1,
          issuedAt: now,
          expiresAt: now + 60000,
          budget: api.SINGLE_MODEL_BUDGET,
          ...fields
        }
        return canonicalRunV2({
          payload,
          signature: sign(
            null,
            Buffer.from(domain + '\0' + canonicalRunV2(payload)),
            privateKey
          ).toString('base64')
        })
      }
    }
  }
  const owner = key(api.SINGLE_MODEL_APPROVAL_DOMAIN),
    provider = key(api.SINGLE_MODEL_PROVIDER_DOMAIN)
  const sessionId = 'worker',
    dispatchId = 'dispatch',
    taskId = 'task',
    runId = 'run',
    model = 'demo',
    effort = 'medium'
  const body = {
    from: { orchestration: { message: 'task', runId, taskId, dispatchId } },
    blocks: [{ type: 'text', text: 'example' }]
  }
  const inputSHA256 = api.fingerprintNativeSingleModelInput(body.blocks)
  const route = { model, effort, sessionId, catalogFingerprint: sha('catalog'), inputSHA256 }
  const identity = { loginSubjectSHA256: sha('account'), endpointSHA256: sha('endpoint') }
  const wire = owner.issue({
    ...route,
    ...identity,
    runtimeId,
    callerFingerprint,
    approvalId: 'grant',
    runId,
    taskId,
    dispatchId,
    runGeneration: 1,
    dispatchGeneration: 1,
    requestId: 'original',
    payloadHash: sha('payload'),
    observationSHA256: null,
    maximumInvocations: 1
  })
  const data = {
    db,
    getRun: () => ({ consumer_generation: 1 }),
    getDispatchContextById: () => ({
      run_id: runId,
      task_id: taskId,
      assignee_orca_session_id: sessionId,
      consumer_generation: 1,
      capability_revoked_at: null,
      status: 'running'
    }),
    getWorkerDispatch: () => ({
      runtime_epoch: runtimeId,
      state: 'ready',
      start_options: JSON.stringify({ launch: { effective: { agent: 'codex', model, effort } } })
    }),
    getMutationReceipt: () => ({
      method: 'orchestration.workerStart',
      payload_hash: sha('payload'),
      receipt: JSON.stringify({ accepted: { taskId, dispatchId } })
    })
  }
  const connection = {},
    attempt = {
      ...route,
      threadId: 'thread',
      clientMessageId: 'message',
      serviceTier: 'default',
      connection,
      pid: 123
    }
  const source = {
    currentOwnerSigner: owner.read,
    currentProviderSigner: provider.read,
    currentApprovalWire: () => wire,
    currentActualProviderWire: ({ connection: c, pid, ...rest }) =>
      c === connection ? provider.issue({ ...rest, ...identity, connectionPid: pid }) : null
  }
  const host = api.installNativeSingleModelTurn({
    db: data,
    source,
    runtimeId,
    callerFingerprint,
    current: () => true,
    otherPins: () => []
  })
  const resolve = () => api.resolveNativeSingleModelTurn(data, sessionId, body)
  assert.equal(resolve().state, 'ordinary')
  assert.equal(host.register(wire), true)
  assert.equal(host.register(wire), false)
  assert.equal(
    api.resolveNativeSingleModelTurn(data, sessionId, { ...body, blocks: [] }).state,
    'denied'
  )
  const first = resolve().selection,
    second = resolve().selection
  assert.equal(first.claim({ ...attempt, connection: {} }), false)
  assert.equal(first.claim({ ...attempt, model: 'other' }), false)
  assert.equal(first.claim(attempt), true)
  assert.equal(second.claim(attempt), false)
  first.observeReply('original')
  first.observeReply('late')
  assert.equal(
    db.prepare('SELECT turn_id FROM native_single_model_replies').get().turn_id,
    'original'
  )
  host.close()
  db.close()
  closed = true
  const reopened = new DatabaseSync(path)
  try {
    assert.equal(
      api.resolveNativeSingleModelTurn({ ...data, db: reopened }, sessionId, body).state,
      'denied'
    )
  } finally {
    reopened.close()
  }
})
