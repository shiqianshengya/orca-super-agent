import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto'
import { lookup } from 'node:dns'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'

const defaultHosts = new Set([
  'web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com',
  ...(process.env.ORCA_PUSH_HOSTS || '').split(',').map(name => name.trim().toLowerCase()).filter(Boolean),
])

export function allowedPushEndpoint(value, hosts = defaultHosts) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !value.includes('#') &&
    url.href === value && url.hostname.includes('.') && !url.hostname.startsWith('[') &&
    !isIP(url.hostname) && hosts.has(url.hostname)
}

const excluded = new BlockList()
for (const range of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20']) {
  const [address, prefix] = range.split('/')
  excluded.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

// Validate the exact addresses passed to the socket, without a second DNS lookup.
export function lookupPushHost(hostname, options, callback, resolve = lookup) {
  resolve(hostname, { family: options.family, all: true }, (error, records) => {
    if (error) return callback(error)
    const allowed = records.filter(({ address, family }) => {
      if (family !== isIP(address) || address.includes('%')) return false
      if (family === 4) return !excluded.check(address)
      return family === 6 && globalV6.check(address, 'ipv6') && !excluded.check(address, 'ipv6')
    })
    if (!allowed.length) return callback(new Error('Push destination unavailable'))
    if (options.all) return callback(null, allowed)
    callback(null, allowed[0].address, allowed[0].family)
  })
}

function postPush(endpoint, { headers, body, signal }) {
  return new Promise((resolve, reject) => {
    // One TLS request. No shared socket or redirect following.
    const req = request(endpoint, {
      method: 'POST', headers: { ...headers, 'Content-Length': body.length }, signal,
      agent: false, lookup: lookupPushHost, rejectUnauthorized: true,
    }, res => {
      const status = res.statusCode
      res.destroy()
      resolve({ status, ok: status >= 200 && status < 300 })
    })
    req.on('error', reject)
    req.end(body)
  })
}

const ALLOWED_AUDIT_FIELDS = new Set([
  'action',
  'taskId',
  'version',
  'cardId',
  'decision',
  'status',
  'questionId',
  'scope',
  'childId',
  'deviceId',
  'deviceName',
  'targetDeviceId',
  'targetDeviceName',
  'source',
  'outcome',
])

const ALLOWED_AUDIT_ACTIONS = new Set([
  'pair',
  'submit',
  'decide',
  'answer',
  'supplement',
  'pause',
  'unpause',
  'rework',
  'revoke',
])

const SECRET_PATTERN = /\b(gho_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]+)\b/gi

function cleanValue(value) {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value !== 'string') return undefined
  return value.replace(SECRET_PATTERN, '[REDACTED]').slice(0, 120)
}

export function sanitizeAuditEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('Invalid audit entry')
  }
  const action = String(entry.action || '')
  if (!ALLOWED_AUDIT_ACTIONS.has(action)) {
    throw new Error(`Unsupported audit action: ${action}`)
  }
  const clean = { action }
  for (const key of ALLOWED_AUDIT_FIELDS) {
    if (key === 'action' || !(key in entry)) continue
    const val = cleanValue(entry[key])
    if (val !== undefined && val !== '') clean[key] = val
  }
  return clean
}

export function publicKeyFromJwk(jwk) {
  const x = Buffer.from(jwk.x, 'base64url')
  const y = Buffer.from(jwk.y, 'base64url')
  if (x.length !== 32 || y.length !== 32) {
    throw new Error('Invalid P-256 JWK coordinates')
  }
  return Buffer.concat([Buffer.from([0x04]), x, y]).toString('base64url')
}

export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicJwk = publicKey.export({ format: 'jwk' })
  const privateJwk = privateKey.export({ format: 'jwk' })
  return {
    publicKey: publicKeyFromJwk(publicJwk),
    privateJwk,
    publicJwk,
  }
}

export function signVapidJwt(audience, subject, privateJwk, nowSec = Math.floor(Date.now() / 1000)) {
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({
    aud: audience,
    exp: nowSec + 12 * 3600,
    sub: subject,
  })).toString('base64url')
  const unsigned = `${header}.${payload}`
  const signer = createSign('SHA256')
  signer.update(unsigned)
  signer.end()
  const key = createPrivateKey({ key: privateJwk, format: 'jwk' })
  const sig = signer.sign({ key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  return `${unsigned}.${sig}`
}

export function encryptWebPush(subscription, payloadText, vapid, nowSec) {
  const endpoint = new URL(subscription.endpoint)
  const uaPublic = Buffer.from(subscription.keys.p256dh, 'base64url')
  const authSecret = Buffer.from(subscription.keys.auth, 'base64url')
  if (uaPublic.length !== 65 || authSecret.length !== 16) {
    throw new Error('Invalid Web Push subscription key lengths')
  }

  const ecdh = createECDH('prime256v1')
  const asPublic = ecdh.generateKeys()
  const sharedSecret = ecdh.computeSecret(uaPublic)
  const salt = randomBytes(16)

  const infoPrefix = Buffer.from('WebPush: info\0', 'utf8')
  const keyInfo = Buffer.concat([infoPrefix, uaPublic, asPublic])
  const prkKey = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const cek = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12))

  const plaintext = Buffer.concat([Buffer.from(payloadText, 'utf8'), Buffer.from([0x02])])
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])

  const header = Buffer.alloc(21)
  salt.copy(header, 0)
  header.writeUInt32BE(4096, 16)
  header.writeUInt8(asPublic.length, 20)
  const body = Buffer.concat([header, asPublic, encrypted])

  const jwt = signVapidJwt(endpoint.origin, 'mailto:orca@localhost', vapid.privateJwk, nowSec)
  return {
    body,
    headers: {
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Authorization': `vapid t=${jwt}, k=${vapid.publicKey}`,
    },
  }
}

export async function sendWebPush(subscription, payload, vapid, fetchImpl = postPush, hosts = defaultHosts) {
  try {
    if (!allowedPushEndpoint(subscription.endpoint, hosts)) throw new Error('Push destination unavailable')
    const { body, headers } = encryptWebPush(subscription, JSON.stringify(payload), vapid)
    const res = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers,
      body,
      signal: AbortSignal.timeout(8000),
    })
    return {
      ok: res.ok === true && Number.isInteger(res.status) && res.status >= 200 && res.status < 300,
      status: res.status,
      expired: res.ok === false && (res.status === 404 || res.status === 410),
    }
  } catch {
    return {
      ok: false,
      status: 0,
      expired: false,
      error: 'Push request failed',
    }
  }
}
