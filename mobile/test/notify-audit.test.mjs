import test from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixture.mjs'

function decryptAes128Gcm(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16)
  const idlen = body.readUInt8(20)
  const asPublic = body.subarray(21, 21 + idlen)
  const ciphertextWithTag = body.subarray(21 + idlen)
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16)
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16)

  const shared = uaEcdh.computeSecret(asPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaEcdh.getPublicKey(), asPublic])
  const prkKey = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32))
  const cek = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12))

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  assert.equal(plain.at(-1), 0x02)
  return JSON.parse(plain.subarray(0, plain.length - 1).toString('utf8'))
}

test('four notification kinds, server deduplication, read marking, and home backward compatibility', async (t) => {
  const f = await fixture(t, { pushIntervalMs: 0 })
  const key = await f.pair()
  const { group, a, b } = f.seed()
  f.store.event(a.id, 'router_quota', { provider: 'gemini-cli' })
  f.store.event(null, 'coordinator_blocked', { code: 'E_ENV', detail: 'missing display' })

  const h1 = (await f.api({ op: 'home' }, key)).body
  assert.equal(typeof h1.project, 'string')
  assert.equal(typeof h1.unreadNotifications, 'number')
  assert.ok(h1.unreadNotifications >= 4)

  const n1 = (await f.api({ op: 'notifications' }, key)).body
  const kinds = new Set(n1.items.map((x) => x.kind))
  for (const k of ['task_completed', 'approval_pending', 'env_blocked', 'quota_exhausted']) {
    assert.ok(kinds.has(k), `missing notification kind: ${k}`)
  }
  assert.equal(Buffer.from(n1.vapidPublicKey, 'base64url').length, 65)

  // Polling again does not duplicate existing events
  const n2 = (await f.api({ op: 'notifications' }, key)).body
  assert.equal(n2.items.length, n1.items.length)
  assert.equal(n2.unreadCount, n1.unreadCount)

  // Mark one read, then mark all read
  const firstId = n1.items[0].id
  const r1 = (await f.api({ op: 'notifications_read', ids: [firstId] }, key)).body
  assert.equal(r1.unreadCount, n1.unreadCount - 1)
  const r2 = (await f.api({ op: 'notifications_read', all: true }, key)).body
  assert.equal(r2.unreadCount, 0)
  const h2 = (await f.api({ op: 'home' }, key)).body
  assert.equal(h2.unreadNotifications, 0)
  assert.ok(h2.counts && Array.isArray(h2.recent))
})

test('standard Web Push VAPID + RFC 8291 encryption, delivery, and 410 subscription cleanup', async (t) => {
  const deliveries = []
  let nextStatus = 201
  const f = await fixture(t, {
    pushIntervalMs: 0,
    fetchImpl: async (url, init) => {
      deliveries.push({ url, headers: init.headers, body: Buffer.from(init.body) })
      return { ok: nextStatus >= 200 && nextStatus < 300, status: nextStatus }
    },
  })
  const key = await f.pair()

  const uaEcdh = createECDH('prime256v1')
  const p256dh = uaEcdh.generateKeys().toString('base64url')
  const authSecret = randomBytes(16)
  const auth = authSecret.toString('base64url')

  const subRes = await f.api({
    op: 'push_subscribe',
    subscription: { endpoint: 'https://push.example.invalid/sub/1', keys: { p256dh, auth } },
  }, key)
  assert.equal(subRes.status, 200)

  const completed = f.store.create('验证 Web Push 交付')
  f.store.change(completed.id, { state: 'completed', result: { version: 1, summary: 'done' } })
  const pushed = await f.service.dispatchPush()
  assert.equal(pushed.sent, 1)
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].headers['Content-Encoding'], 'aes128gcm')
  assert.match(deliveries[0].headers.Authorization, /^vapid t=[^.]+.[^.]+.[^,]+, k=[A-Za-z0-9_-]+$/)

  const decrypted = decryptAes128Gcm(deliveries[0].body, uaEcdh, authSecret)
  assert.equal(decrypted.kind, 'task_completed')
  assert.equal(decrypted.taskId, completed.id)

  // 410 Gone removes expired subscription cleanly while keeping inbox notification
  nextStatus = 410
  f.store.event(completed.id, 'router_quota', { provider: 'codex' })
  const pushed2 = await f.service.dispatchPush()
  assert.equal(pushed2.sent, 0)
  assert.equal(f.queue.pushSubscriptions().length, 0)
})

test('all seven audit actions are recorded, sanitized, and queryable via mobile and CLI', async (t) => {
  const f = await fixture(t, { pushIntervalMs: 0 })
  const { code } = await f.admin('issue')
  const paired = await f.api({ op: 'pair', code })
  assert.equal(paired.status, 200)
  const key = paired.cookie

  const secretBody = 'gho_SuperSecretToken123456 sk-secret-key-999999 SECRET_TASK_BODY'
  const submitted = (await f.api({ op: 'submit', text: secretBody, requestId: 'mobile-' + 'a'.repeat(32) }, key)).body
  assert.equal(submitted.id, 'A-001')

  const { t: question, group, a } = f.seed()
  assert.equal((await f.api({ op: 'answer', id: question.id, version: 1, questionId: 'v1-r2', text: 'secret answer sk-abc123456789' }, key)).status, 200)
  assert.equal((await f.api({ op: 'pause', id: question.id, version: 1, pausedAt: null }, key)).status, 200)
  assert.equal((await f.api({ op: 'unpause', id: question.id, version: 1, pausedAt: f.store.get(question.id).pausedAt }, key)).status, 200)

  const { card } = (await f.api({ op: 'detail', id: a.id }, key)).body
  assert.equal((await f.api({ op: 'decide', id: a.id, version: 1, cardId: card.id, fingerprint: card.fingerprint, decision: 'approve' }, key)).status, 200)
  assert.equal((await f.api({ op: 'rework', id: group.id, version: 1, scope: 'all', text: 'rework reason gho_Secret987654' }, key)).status, 200)

  const devices = (await f.admin('status')).devices
  await f.admin('revoke', { id: devices[0].id })

  const second = await f.pair()
  const auditRes = (await f.api({ op: 'audit', page: 0 }, second)).body
  const actions = new Set(auditRes.items.map((x) => x.action))
  for (const act of ['pair', 'submit', 'decide', 'answer', 'pause', 'unpause', 'rework', 'revoke']) {
    assert.ok(actions.has(act), `missing audit action: ${act}`)
  }

  const serialized = JSON.stringify(auditRes.items)
  assert.ok(!serialized.includes(code), 'audit leaked pair code')
  assert.ok(!serialized.includes('SECRET_TASK_BODY'), 'audit leaked task body')
  assert.ok(!serialized.includes('gho_SuperSecretToken'), 'audit leaked token')
  assert.ok(!serialized.includes('sk-secret-key'), 'audit leaked api key')
  assert.ok(!serialized.includes('secret answer'), 'audit leaked answer body')
  assert.ok(!serialized.includes('rework reason'), 'audit leaked rework body')

  // CLI query: node outputs/orca-super-agent/agent.mjs audit --config ... --json
  const agentPath = fileURLToPath(new URL('../../outputs/orca-super-agent/agent.mjs', import.meta.url))
  const cliOut = execFileSync(process.execPath, [agentPath, 'audit', '--config', join(f.root, 'project.json'), '--json'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const cliRows = JSON.parse(cliOut)
  assert.ok(cliRows.length >= 8)
  const cliActions = new Set(cliRows.map((x) => x.action))
  for (const act of ['pair', 'submit', 'decide', 'answer', 'pause', 'unpause', 'rework', 'revoke']) {
    assert.ok(cliActions.has(act), `CLI audit missing action: ${act}`)
  }
})
