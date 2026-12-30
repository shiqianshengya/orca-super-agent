import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {isAbsolute} from 'node:path'
import {lstatSync,realpathSync} from 'node:fs'

// Actual fixed unsigned WPF image. Every case uses a NONEMPTY argv, so no
// normal desktop window / capture / operation is started. Only the real
// formal installer verification probe may return the observed rejection 4.
const exe=process.env.ORCA_FORMAL_PROBE_EXE
assert.ok(exe&&isAbsolute(exe)&&realpathSync.native(exe)===exe&&lstatSync(exe).isFile(),'explicit isolated actual WPF image required')
const cases=[
 [['--verify-observation-host'],4],
 [['--Verify-Observation-Host'],2],
 [['--verify-observation-host','wrong-root'],2],
 [['--verify-observation-host=wrong-root'],2],
 [['--local-intake'],2],
 [['--local-video-acceptance','invalid'],2],
 [['--local-joint-acceptance','invalid'],2],
 [['--help'],2],
 [['unexpected'],2]
]
for(const [args,expected] of cases)test('actual formal probe argv '+args.join(' '),()=>{
 const result=spawnSync(exe,args,{windowsHide:true,stdio:'ignore',timeout:5000})
 assert.ifError(result.error)
 assert.equal(result.status,expected)
})