import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gateway } from './server.mjs'
import { connectQueue } from './queue.mjs'
import { probe,check,fixedAddress,relaySchedule } from './probe.mjs'
import {identity,runRelay} from './relay-client.mjs'

const folder = fileURLToPath(new URL('.', import.meta.url))
const logDir = join(process.env.LOCALAPPDATA, 'OrcaMobileCenter')
const binding = join(logDir,'queue-root.txt')
function queueRoot(){
  if(process.argv[2])return resolve(process.argv[2])
  try {
    const saved=readFileSync(binding,'utf8').trim()
    if(!saved || resolve(saved)!==saved)throw Error('Invalid desktop binding')
    return saved
  }catch(e){if(e.code!=='ENOENT')throw e}
  const legacy=join(process.env.LOCALAPPDATA,'OrcaSuperAgent-PLC')
  return existsSync(legacy)?legacy:join(process.env.LOCALAPPDATA,'OrcaSuperAgent')
}
const logPath = join(logDir, 'startup.log')
const shutdown = new AbortController()
const backoff = [5000, 15000, 60000, 300000]
let center, tunnel

function readFixed() {
  let address
  try { address=readFileSync(join(logDir,'fixed-origin.txt'),'utf8').trim() }
  catch(error) {
    if(error.code!=='ENOENT')throw error
    try { readFileSync(join(logDir,'fixed-client.txt')) }
    catch(e){ if(e.code==='ENOENT')return identity()?.origin; throw e }
    throw Error('Incomplete connector settings')
  }
  return fixedAddress(address)
}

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
  const schedule=relaySchedule(Date.now())
  let published = false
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
      if (origin && schedule.due(Date.now())) {
        if(!published)center.prepare(origin)
        const result=await check(origin,center.marker,signal)
        if(signal.aborted)break
        const event=schedule.result(Date.now(),result==='ok')
        if(result!=='ok')note('Relay probe '+result+' pid='+child.pid)
        if(event==='reconnect'){
          reason = 'Public relay request failed'
          break
        }
        if(event==='publish'){
          await center.publish(origin)
          published=true
          note('Relay published pid=' + child.pid)
          if(process.argv[2])console.log('Mobile entry ' + origin)
          onPublished()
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
    if (origin && center) center.unpublish(origin)
    if (!attempt.signal.aborted) child.kill()
    await closed
    tunnel = undefined
  }
  return reason
}

// Only the process that owns both local listeners supervises the named connector.
// After a crash its existing connector may still be listening on the metrics port.
function connector(onExit){
  let exe
  try {exe=readFileSync(join(logDir,'fixed-client.txt'),'utf8').trim()}
  catch(e){if(e.code==='ENOENT')return;throw e}
  const roots=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
  if(!roots.some(p=>join(p,'cloudflared','cloudflared.exe').toLowerCase()===exe.toLowerCase()))
    throw Error('Invalid connector location')
  let next=0
  return async ()=>{
    if(tunnel || Date.now()<next)return
    try {
      const r=await fetch('http://127.0.0.1:47633/ready',{redirect:'error',signal:AbortSignal.timeout(1500)})
      await r.body?.cancel()
      return
    } catch(e){if(e.cause?.code!=='ECONNREFUSED')return}
    if(shutdown.signal.aborted)return
    next=Date.now()+15000
    const child=tunnel=spawn(exe,['tunnel','--config',join(logDir,'fixed-tunnel.yml'),'--no-autoupdate','run'],
      {windowsHide:true,stdio:'ignore'})
    note('Named connector started pid='+child.pid)
    child.on('error',e=>note('Named connector error '+e.code))
    child.once('close',code=>{
      if(tunnel===child){
        tunnel=undefined
        if(!shutdown.signal.aborted)onExit()
      }
      note('Named connector closed code='+code)
    })
  }
}

async function watchFixed(origin) {
  const signal=shutdown.signal
  let online=false, schedule=relaySchedule(Date.now(),true)
  const device=identity()
  const transport=device && device.origin===origin ? runRelay(device,center.internal,signal).catch(()=>note('Relay transport stopped')) : null
  const ensure=transport ? null : connector(()=>{
    center.unpublish(origin)
    online=false
    schedule=relaySchedule(Date.now(),true)
  })
  try {
    while(!signal.aborted){
      await ensure?.()
      if(schedule.due(Date.now())){
        if(!online)center.prepare(origin)
        const current=schedule
        const result=await check(origin,center.marker,signal)
        if(signal.aborted)break
        if(current!==schedule)continue
        const event=schedule.result(Date.now(),result==='ok')
        if(result!=='ok')note('Fixed probe '+result)
        if(event==='offline' && online){
          center.unpublish(origin)
          online=false
          note('Fixed relay unavailable, waiting for same origin')
        }else if(event==='publish'){
          await center.publish(origin)
          if(current!==schedule){center.unpublish(origin);continue}
          online=true
          note('Fixed relay verified')
        }
      }
      await delay(5000,undefined,{signal})
    }
  }finally{center.unpublish(origin)}
}

async function openCenter(fixedOrigin) {
  const root=queueRoot()
  const queue = await connectQueue(root)
  try {
    if(!process.argv[2] && !existsSync(binding)){
      mkdirSync(logDir,{recursive:true})
      writeFileSync(binding,root,{flag:'wx'})
    }
    const adminPort=process.argv[2] && process.argv[3]==='--ephemeral-admin'?0:47631
    center = await gateway(queue, { adminPort, fixedOrigin, phonePort:fixedOrigin?47632:0, onStop: stop })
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

let failures = 0, fixedOrigin, configured=false
while (!shutdown.signal.aborted) {
  let reason
  try {
    if(!configured){ fixedOrigin=readFixed();configured=true }
    if (!center) await openCenter(fixedOrigin)
    if (shutdown.signal.aborted) break
    reason = fixedOrigin ? await watchFixed(fixedOrigin) : await runTunnel(() => { failures = 0 })
  } catch (error) {
    // A concurrent launcher may have won the loopback bind.
    if (error.code === 'EADDRINUSE') { note('Pairing port already in use'); process.exitCode=1; break }
    reason = (!configured?'Check fixed-origin.txt':'Startup failed')+' (' + (error.code || error.name) + ')'
  }
  if (shutdown.signal.aborted) break
  const wait = backoff[Math.min(failures++, backoff.length - 1)]
  note(reason + '; retry in ' + wait / 1000 + 's')
  await delay(wait, undefined, { signal: shutdown.signal }).catch(() => {})
}
if (shutdown.signal.aborted) note('Mobile center stopped')
