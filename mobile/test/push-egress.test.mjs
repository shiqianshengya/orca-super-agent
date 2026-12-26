import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createECDH, randomBytes } from 'node:crypto'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import { isIP } from 'node:net'
import { allowedPushEndpoint, generateVapidKeys, lookupPushHost, sendWebPush } from '../notify.mjs'
import { fixture } from './fixture.mjs'

const host = 'push.example.invalid'
const hosts = new Set([host])
const endpoint = `https://${host}/test`
const keys = {
  p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
  auth: randomBytes(16).toString('base64url'),
}

test('push checks the computer policy at subscription and again before sending stored entries', async t => {
  const calls = []
  const send = async (url, options) => {
    calls.push(url)
    assert.equal(options.redirect, 'error')
    return { ok: false, status: 307 }
  }
  const f = await fixture(t, { pushIntervalMs: 0, fetchImpl: send })
  const token = await f.pair()
  const vapid = generateVapidKeys()
  for (const url of [123, 'not a URL', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/',
    `http://${host}/`, `https://user@${host}/`, `https://${host}:8443/`, `https://${host}.invalid/`,
    `https://${host}./`, `${endpoint}#fragment`, `https://other.example.invalid/`]) {
    const subscription = { endpoint: url, keys }
    assert.equal((await f.api({ op: 'push_subscribe', subscription }, token)).status, 403)
    assert.equal((await sendWebPush(subscription, {}, vapid, send, hosts)).status, 0)
  }
  assert.deepEqual(f.queue.pushSubscriptions(), [])
  assert.deepEqual(calls, [])
  assert.equal(allowedPushEndpoint('https://web.push.apple.com/sample'), true)
  assert.equal((await sendWebPush({ endpoint, keys }, {}, vapid, send, hosts)).status, 307)
  assert.deepEqual(calls, [endpoint])
})

test('only filtered socket addresses reach the connector in both DNS callback modes', async () => {
  const resolve = (ips, all) => new Promise((resolve, reject) => {
    lookupPushHost(host, { all }, (err, value) => err ? reject(err) : resolve(value),
      (_, options, cb) => cb(null, ips.map(address => ({ address, family: isIP(address) }))))
  })
  const blocked = ['127.0.0.1', '10.2.3.4', '172.16.0.1', '192.168.0.1', '169.254.1.2', '100.64.0.1',
    '198.18.1.1', '::', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1', '2002::1']
  for (const all of [true, false]) {
    await assert.rejects(resolve(blocked, all), /unavailable/)
    const result = await resolve([...blocked, '1.1.1.1', '2606:4700:4700::1111'], all)
    assert.deepEqual(result, all ? [{ address: '1.1.1.1', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }] : '1.1.1.1')
  }
})

test('default HTTPS transport rejects private DNS answers before connection', async t => {
  let resolutions = 0
  const mocked = t.mock.method(dns, 'lookup', (name, options, cb) => {
    assert.equal(name, host)
    assert.equal(options.all, true)
    resolutions++
    queueMicrotask(() => cb(null, [{ address: '127.0.0.1', family: 4 }]))
  })
  syncBuiltinESMExports()
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports() })
  const result = await sendWebPush({ endpoint, keys }, {}, generateVapidKeys(), undefined, hosts)
  assert.equal(resolutions, 1)
  assert.deepEqual(result, { ok: false, status: 0, expired: false, error: 'Push request failed' })
})
