import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync,writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { workspace } from './environment.mjs'

test('real local worker inbox survives agent crash after commit and before receipt, only original status is queried',()=>{
  const root=workspace('recovery')
  const run=(mode,expected)=>{
    const command=fileURLToPath(new URL('./two-workers.mjs',import.meta.url))
    const result=spawnSync(process.execPath,[command,mode,root],{encoding:'utf8',windowsHide:true,timeout:30000,
      env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root,ORCA_BACKGROUND_LAUNCH:'1'}})
    writeFileSync(join(root,mode+'-process.log'),JSON.stringify({command,mode,exit:result.status,signal:result.signal,
      stdout:result.stdout,stderr:result.stderr},null,2))
    assert.equal(result.status,expected,result.stderr||result.error?.message)
    return JSON.parse(readFileSync(join(root,mode+'-metrics.json'),'utf8'))
  }
  const crash=run('crash',74)
  const recover=run('recover',0)
  assert.notEqual(crash.agentPid,recover.agentPid)
  assert.deepEqual(crash.details[0].calls,['capability','mutate'])
  assert.deepEqual(recover.details[0].calls,['status'])
  assert.equal(recover.details[0].state,'done')
  assert.equal(recover.details[0].committed,1)
  console.log(JSON.stringify({crash,recover}))
})
