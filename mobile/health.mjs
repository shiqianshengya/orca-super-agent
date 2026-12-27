// A scheduled health check follows the same single-instance path as Open.cmd.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
// An existing user-level health task can also restore explicitly registered
// guard loops. Neither this task nor the guard invokes any worker commands.
if(process.platform==='win32')for(const root of ['OrcaSuperAgent','OrcaSuperAgent-PLC']){
  const file=join(process.env.LOCALAPPDATA,root,'watchdog-guard.vbs')
  if(!existsSync(file))continue
  const p=spawn(join(process.env.SystemRoot,'System32','wscript.exe'),['//B','//NoLogo',file],{windowsHide:true,stdio:'ignore'})
  p.on('error',()=>console.error('Queue guard launcher unavailable'))
  p.unref()
}
await import('./open.mjs')
