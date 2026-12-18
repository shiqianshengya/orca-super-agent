import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto'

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

export async function sendWebPush(subscription, payload, vapid, fetchImpl = fetch) {
  try {
    const { body, headers } = encryptWebPush(subscription, JSON.stringify(payload), vapid)
    const res = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers,
      body,
      signal: AbortSignal.timeout(8000),
    })
    return {
      ok: res.ok,
      status: res.status,
      expired: res.status === 404 || res.status === 410,
    }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      expired: false,
      error: err?.message || 'Push request failed',
    }
  }
}
