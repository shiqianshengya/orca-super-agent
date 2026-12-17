import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gateway } from './server.mjs'
import { connectQueue } from './queue.mjs'

const folder=fileURLToPath(new URL('.',import.meta.url))
const root=resolve(process.argv[2] || join(process.env.LOCALAPPDATA,'OrcaSuperAgent-PLC'))
const queue=await connectQueue(root)
let tunnel,center,stopping=false
function stop(status=0){
  if(stopping)return
  stopping=true
  tunnel?.kill()
  center?.close()
  process.exitCode=status
}
center=await gateway(queue,{adminPort:47631,onStop:()=>stop()})
process.once('SIGINT',()=>stop())
process.once('SIGTERM',()=>stop())
console.log('电脑配对页 '+center.adminOrigin)
// Anonymous HTTPS relay. Never offer user identities, agent sockets or SSH config.
const options=['BatchMode=yes','IdentitiesOnly=yes','IdentityFile=none','IdentityAgent=none',
  'PreferredAuthentications=none','PasswordAuthentication=no','ServerAliveInterval=30',
  'ServerAliveCountMax=3','ExitOnForwardFailure=yes','ConnectTimeout=18','HostKeyAlgorithms=ssh-ed25519',
  'UserKnownHostsFile=./relay_hosts','GlobalKnownHostsFile=none','StrictHostKeyChecking=yes']
tunnel=spawn(join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe'),[
  '-T','-F','none',...options.flatMap(o=>['-o',o]),'-R','80:127.0.0.1:'+new URL(center.internal).port,
  'nokey@localhost.run','--','--inject-http-proxy-headers'
],{windowsHide:true,cwd:folder,stdio:['ignore','pipe','pipe']})
let log='',opening=false
const timer=setTimeout(()=>{if(!opening){console.error('未能连接临时隧道，请检查网络。');stop(1)}},90000)
timer.unref()
function onLog(chunk){
  log=(log+chunk.toString()).replace(/\x1b\[[0-9;]*m/g,'').slice(-16000)
  const origin=log.match(/https:\/\/[a-z0-9-]{8,63}\.app\.lhr\.life(?=\s)/)?.[0]
  if(!opening && origin){
    opening=true
    center.publish(origin).then(()=>console.log('手机安装入口 '+origin)).catch(()=>stop(1))
  }
}
for(const stream of [tunnel.stdout,tunnel.stderr])stream.on('data',onLog)
tunnel.once('error',()=>{console.error('未找到 Windows OpenSSH 客户端。');stop(1)})
tunnel.once('exit',()=>{if(!stopping){console.error('临时隧道已退出，请重新启动。');stop(1)}})
