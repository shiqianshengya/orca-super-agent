import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import test from 'node:test'
import integrity from '../../../../src/shared/orchestration/product-super-agent-core-integrity.cjs'

const repo = resolve(import.meta.dirname, '../../../..')
const fixture = join(import.meta.dirname, 'evolution-fixture')
const names = ['evolution-agent.test.mjs', 'evolution-lifecycle.test.mjs', 'evolution-upgrade.test.mjs']
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

test('exact packaged runtime exercises actual Evolution local Controller, SQLite and offline plan', t => {
  integrity.verifyProductSuperAgentCoreBeforePack(repo)
  const temp = mkdtempSync(join(tmpdir(), 'orca-product-evolution-'))
  t.after(() => {
    assert(resolve(temp).startsWith(resolve(tmpdir()) + sep))
    rmSync(temp, { recursive: true, force: true, maxRetries: 8 })
  })
  const payload = join(temp, 'resources', 'super-agent-core')
  mkdirSync(join(temp, 'resources'))
  cpSync(join(repo, 'resources', 'super-agent-core'), payload, { recursive: true })
  const verified = integrity.verifyProductSuperAgentCoreAfterPack(join(temp, 'resources'))
  const runtime = join(temp, 'outputs', 'orca-super-agent')
  mkdirSync(join(temp, 'outputs'))
  cpSync(join(payload, 'runtime'), runtime, { recursive: true })
  cpSync(join(fixture, 'outputs', 'orca-super-agent'), runtime, { recursive: true })
  cpSync(join(fixture, 'review'), join(temp, 'review'), { recursive: true })
  const manifest = JSON.parse(readFileSync(join(payload, 'manifest.json')))
  for (const record of manifest.files.filter(row => row.path.startsWith('runtime/'))) {
    const file = record.path.slice('runtime/'.length)
    assert.equal(digest(readFileSync(join(runtime, file))), record.sha256, file)
  }
  assert.equal(digest(readFileSync(verified.agentEntry)), manifest.files.find(r => r.path === 'runtime/agent.mjs').sha256)
  const env = { ...process.env }
  delete env.ORCA_LIFECYCLE_BASE
  delete env.NODE_OPTIONS
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', ...names.map(n => join(runtime, n))], {
    cwd: temp, env, windowsHide: true, timeout: 75_000, encoding: 'utf8', maxBuffer: 1024 * 1024
  })
  console.log(result.stdout ?? '')
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /# tests 7\b/)
  assert.match(result.stdout, /# pass 7\b/)
  assert.match(result.stdout, /# fail 0\b/)
  assert.match(result.stdout, /# skipped 0\b/)
})
