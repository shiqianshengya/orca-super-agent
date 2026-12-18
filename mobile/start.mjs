import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, fstatSync, ftruncateSync, mkdirSync, openSync, readSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gateway } from './server.mjs'
import { connectQueue } from './queue.mjs'
import { probe,relayHealth } from './probe.mjs'

const folder = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(process.argv[2] || join(process.env.LOCALAPPDATA, 'OrcaSuperAgent-PLC'))
const logDir = join(process.env.LOCALAPPDATA, 'OrcaMobileCenter')
const logPath = join(logDir, 'startup.log')
const shutdown = new AbortController()
const backoff = [5000, 15000, 60000, 300000]
let center, tunnel

function note(message) {
  try {
    mkdirSync(logDir, { recursive: true })
    appendFileSync(logPath, new Date().toISOString() + ' ' + message + '\n')
    const fd = openSync(logPath, 'r+')
    try {
      const size = fstatSync(fd).size
      if (size > 65536) {
        const tail = Buffer.alloc(65536)
        const count = readSync(fd, tail, 0, tail.length, size - tail.length)
        const start = tail.indexOf(10) + 1
        writeSync(fd, tail, start, count - start, 0)
        ftruncateSync(fd, count - start)
      }
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    console.error('Cannot write startup.log:', error.code)
  }
}

function stop() {
  shutdown.abort()
  tunnel?.kill()
  center?.close()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

// Anonymous HTTPS relay. Never offer user identities, agent sockets or SSH config.
const options = ['BatchMode=yes','IdentitiesOnly=yes','IdentityFile=none','IdentityAgent=none',
  'PreferredAuthentications=none','PasswordAuthentication=no','ServerAliveInterval=30',
  'ServerAliveCountMax=3','ExitOnForwardFailure=yes','ConnectTimeout=18','HostKeyAlgorithms=ssh-ed25519',
  'UserKnownHostsFile=./relay_hosts','GlobalKnownHostsFile=none','StrictHostKeyChecking=yes']

async function runTunnel(onPublished) {
  const disconnected=relayHealth()
  const attempt = new AbortController()
  const signal = AbortSignal.any([shutdown.signal, attempt.signal])
  const child = tunnel = spawn(join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe'), [
    '-T','-F','none',...options.flatMap(option => ['-o', option]),
    '-R','80:127.0.0.1:' + new URL(center.internal).port,
    'nokey@localhost.run','--','--inject-http-proxy-headers'
  ], { windowsHide: true, cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] })
  let reason = 'SSH disconnected'
  const closed = new Promise(resolve => child.once('close', (code, killedBy) => {
    reason += ' (exit ' + (killedBy ?? code) + ')'
    attempt.abort()
    resolve()
  }))
  child.on('error', error => { reason = 'SSH error ' + error.code })
  let output = '', origin
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => {
      output = (output + chunk).replace(/\x1b\[[0-9;]*m/g, '').slice(-16000)
      origin ??= output.match(/https:\/\/[a-z0-9-]{8,63}\.app\.lhr\.life(?=\s)/)?.[0]
    })
  }
  note('SSH started pid=' + child.pid)
  const deadline = Date.now() + 90000
  let published = false
  let nextCheck = 0
  try {
    while (!signal.aborted) {
      if (!await probe(center.adminOrigin, center.marker, signal)) {
        if (!signal.aborted) {
          reason = 'Pairing page request failed'
          center.close()
          center = undefined
        }
        break
      }
      if (origin && Date.now() >= nextCheck) {
        // The gateway accepts the relay host only after publish sets its origin.
        if (!published) {
          await center.publish(origin)
          published = true
        }
        const ok=await probe(origin,center.marker,signal)
        const lost=disconnected(ok)
        if (!ok) {
          if (signal.aborted) break
          if (nextCheck ? lost : Date.now() >= deadline) {
            reason = 'Public relay request failed'
            break
          }
        } else if (!signal.aborted) {
          if (!nextCheck) {
            note('Relay published pid=' + child.pid)
            console.log('Mobile entry ' + origin)
            onPublished()
          }
          nextCheck = Date.now() + 30000
        }
      } else if (!origin && Date.now() >= deadline) {
        reason = 'SSH connection timed out'
        break
      }
      await delay(5000, undefined, { signal })
    }
  } catch (error) {
    if (!signal.aborted) reason = 'Relay setup failed (' + error.name + ')'
  } finally {
    if (published && center) center.unpublish(origin)
    if (!attempt.signal.aborted) child.kill()
    await closed
    tunnel = undefined
  }
  return reason
}

async function openCenter() {
  const queue = await connectQueue(root)
  try {
    center = await gateway(queue, { adminPort: 47631, onStop: stop })
  } catch (error) {
    queue.close()
    throw error
  }
  if (shutdown.signal.aborted) {
    center.close()
    return
  }
  note('Pairing page listening at ' + center.adminOrigin)
  console.log('Pairing page ' + center.adminOrigin)
}

let failures = 0
while (!shutdown.signal.aborted) {
  let reason
  try {
    if (!center) await openCenter()
    if (shutdown.signal.aborted) break
    reason = await runTunnel(() => { failures = 0 })
    if (!center && !shutdown.signal.aborted) await openCenter()
  } catch (error) {
    // A concurrent launcher may have won the loopback bind.
    if (error.code === 'EADDRINUSE') { note('Pairing port already in use'); process.exitCode=1; break }
    reason = 'Startup failed (' + (error.code || error.name) + ')'
  }
  if (shutdown.signal.aborted) break
  const wait = backoff[Math.min(failures++, backoff.length - 1)]
  note(reason + '; retry in ' + wait / 1000 + 's')
  await delay(wait, undefined, { signal: shutdown.signal }).catch(() => {})
}
if (shutdown.signal.aborted) note('Mobile center stopped')
