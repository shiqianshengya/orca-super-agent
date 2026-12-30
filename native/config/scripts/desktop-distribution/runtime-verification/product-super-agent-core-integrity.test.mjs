import assert from 'node:assert/strict'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import integrity from '../../../../src/shared/orchestration/product-super-agent-core-integrity.cjs'
import { observeExistingProductSuperAgentQueue } from '../../../../src/main/runtime/orchestration/product-super-agent-original-queue.ts'

const repo = resolve(import.meta.dirname, '../../../..')
const payload = join(repo, 'resources', 'super-agent-core')
const pinned = 'edbfd4ebbb16be88d626a23fd428d6cc602fe5a8e091febc37b22f79d8c9addb'
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'orca-core-closure-'))
  t.after(() => {
    if (!resolve(root).startsWith(resolve(tmpdir()) + sep)) {
      throw new Error('refuse cleanup outside temp')
    }
    rmSync(root, { recursive: true, force: true })
  })
  return root
}
function stage(t) {
  const root = scratch(t),
    resources = join(root, 'resources')
  mkdirSync(resources)
  const target = join(resources, integrity.superAgentCoreExtraResource.to)
  cpSync(payload, target, { recursive: true })
  return { root, resources, target }
}
test('actual product extraResources mapping copies the exact closure and original CLI entry', (t) => {
  integrity.verifyProductSuperAgentCoreBeforePack(repo)
  assert.equal(integrity.superAgentCoreExtraResource.from, 'resources/super-agent-core')
  const { resources, target } = stage(t)
  const closure = integrity.verifyProductSuperAgentCoreAfterPack(resources)
  assert.equal(closure.manifestSHA256, pinned)
  assert.equal(closure.sourceCommit, '90565ff4ff0c5527d42e1e7413d27380868d953a')
  assert.equal(closure.agentEntry, join(target, 'runtime', 'agent.mjs'))
  assert.deepEqual(closure.watchdog, ['watchdog', '--follow', '--recover'])
  assert.equal(closure.liveDataOnly, true)
  assert.equal(integrity.observeProductSuperAgentPayload(resources), 'verified-bytes')
  const help = execFileSync(process.execPath, [closure.agentEntry, '--help'], {
    encoding: 'utf8',
    windowsHide: true
  })
  assert.match(help, /watchdog/)
  assert.equal(existsSync(join(target, 'runtime', 'tasks.sqlite')), false)
  assert.equal(existsSync(join(target, 'approval-template', 'src', 'local.json')), false)
})
test('a byte replacement, even same length, is rejected by actual afterPack and runtime observation', (t) => {
  const { resources, target } = stage(t),
    file = join(target, 'runtime', 'agent.mjs')
  const bytes = readFileSync(file)
  bytes[0] ^= 1
  writeFileSync(file, bytes)
  assert.throws(() => integrity.verifyProductSuperAgentCoreAfterPack(resources), /content mismatch/)
  assert.equal(integrity.observeProductSuperAgentPayload(resources), 'invalid')
})
test('manifest substitution never approves forged entries', (t) => {
  const { resources, target } = stage(t),
    file = join(target, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file))
  manifest.liveData.releaseAllowed = true
  writeFileSync(file, JSON.stringify(manifest))
  assert.throws(
    () => integrity.verifyProductSuperAgentCoreAfterPack(resources),
    /manifest digest mismatch/
  )
})
test('unlisted Windows executable, config, and empty directory cannot enter the package', (t) => {
  const { resources, target } = stage(t)
  writeFileSync(join(target, 'runtime', 'unlisted.exe'), 'not a real executable')
  assert.throws(
    () => integrity.verifyProductSuperAgentCoreAfterPack(resources),
    /inventory mismatch/
  )
  const second = stage(t)
  writeFileSync(join(second.target, 'approval-template', 'src', 'local.json'), '{}')
  assert.throws(
    () => integrity.verifyProductSuperAgentCoreAfterPack(second.resources),
    /inventory mismatch/
  )
  const third = stage(t)
  mkdirSync(join(third.target, 'empty'))
  assert.throws(
    () => integrity.verifyProductSuperAgentCoreAfterPack(third.resources),
    /inventory mismatch/
  )
})
test('directory junction to an outside original folder is refused', (t) => {
  const { root, resources, target } = stage(t)
  const outside = join(root, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret-placeholder.txt'), 'synthetic')
  symlinkSync(outside, join(target, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => integrity.verifyProductSuperAgentCoreAfterPack(resources), /link|non-regular/)
  assert.equal(integrity.observeProductSuperAgentPayload(resources), 'invalid')
  assert.equal(readFileSync(join(outside, 'secret-placeholder.txt'), 'utf8'), 'synthetic')
})
test('native authority sources are a separate exact source/build gate, never an enrollment claim', () => {
  const actual = integrity.inspectProductLiveNativeSourceInputs(repo)
  assert.equal(actual.checked, 149)
  if (actual.mismatched.length > 0) {
    assert.throws(
      () => integrity.verifyProductLiveNativeSourceInputs(repo),
      /combined source\/build/
    )
  } else {
    assert.deepEqual(integrity.verifyProductLiveNativeSourceInputs(repo), actual)
  }
})

const closure = integrity.verifyProductSuperAgentCore(payload)
const runtime = (url) => import(pathToFileURL(join(payload, 'runtime', url)).href)
const { Store } = await runtime('controller.mjs')
const { Approvals } = await runtime('approvals.mjs')
const { queueIdentity } = await runtime('controller-persistence.mjs')
const { mobileQueueSnapshot } = await runtime('controller-read.mjs')
const { unresolvedEffects, operate } = await runtime('operation-journal.mjs')
const { intent, canonicalHash, bytesHash } = await runtime('contract-v2.mjs')
assert.equal(closure.sourceCommit, '90565ff4ff0c5527d42e1e7413d27380868d953a')
const read = {
  queueIdentity: (reader) => queueIdentity.call(reader),
  validateSchema: mobileQueueSnapshot,
  unresolvedEffects
}
function existing(t, initializeApprovals = true) {
  const root = mkdtempSync(join(tmpdir(), 'orca-core-original-')),
    dataDir = join(root, 'state'),
    projectPath = join(root, 'project')
  mkdirSync(dataDir)
  mkdirSync(projectPath)
  const store = new Store(dataDir)
  store.verifyScope(projectPath, 'orca')
  if (initializeApprovals) {
    new Approvals(store, { dataDir, projectPath, mode: 'orca', approvals: true })
    assert.match(mobileQueueSnapshot(store.db, projectPath, 'orca'), /^[a-f0-9]{64}$/)
  }
  t.after(() => {
    store.close()
    if (!resolve(root).startsWith(resolve(tmpdir()) + sep)) {
      throw new Error('refuse cleanup outside temp')
    }
    rmSync(root, { recursive: true, force: true })
  })
  return { store, original: { dataDir, projectPath, queueScope: store.queueIdentity() } }
}
test('no installed queue is created or silently replaced by a new product root', (t) => {
  const root = scratch(t),
    dataDir = join(root, 'missing')
  const result = observeExistingProductSuperAgentQueue(
    { dataDir, projectPath: root, queueScope: '0'.repeat(64) },
    read
  )
  assert.deepEqual(result, { state: 'blocked', reason: 'missing-original-queue', mayLaunch: false })
  assert.equal(existsSync(dataDir), false)
})
test('a merely created database missing the original desktop approval schema is blocked without repairing it', (t) => {
  const { store, original } = existing(t, false)
  assert.throws(() => mobileQueueSnapshot(store.db, original.projectPath, 'orca'), /approval_cards/)
  const observed = observeExistingProductSuperAgentQueue(original, read)
  assert.equal(observed.reason, 'original-read-unverified')
  assert.equal(observed.mayLaunch, false)
  assert.equal(
    store.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='approval_cards'")
      .get(),
    undefined
  )
})
test('real original queue identity, owner lease, and different root never create launch authority', (t) => {
  const { store, original } = existing(t)
  const idle = observeExistingProductSuperAgentQueue(original, read)
  assert.equal(idle.state, 'idle-observed')
  assert.equal(idle.mayLaunch, false)
  assert.equal(store.claimWatchdog('isolated-owner'), true)
  const owner = observeExistingProductSuperAgentQueue(original, read)
  assert.equal(owner.reason, 'legacy-owner-present')
  assert.equal(owner.mayLaunch, false)
  assert.ok(owner.ownerRows >= 1)
  store.statement('UPDATE watchdog_owner SET heartbeat=?').run('1970-01-01T00:00:00.000Z')
  assert.equal(observeExistingProductSuperAgentQueue(original, read).reason, 'legacy-owner-present')
  const wrong = observeExistingProductSuperAgentQueue(
    { ...original, queueScope: '0'.repeat(64) },
    read
  )
  assert.equal(wrong.reason, 'original-scope-changed')
  assert.equal(wrong.mayLaunch, false)
  const other = existing(t)
  assert.notEqual(other.original.queueScope, original.queueScope)
  const transplanted = observeExistingProductSuperAgentQueue(
    { ...other.original, queueScope: original.queueScope },
    read
  )
  assert.equal(transplanted.reason, 'original-scope-changed')
  store.releaseWatchdog('isolated-owner')
  assert.equal(observeExistingProductSuperAgentQueue(original, read).mayLaunch, false)
})
test('original journal prepared or unknown effect remains unsettled across read-only migration observation', async (t) => {
  const { store, original } = existing(t)
  const principal = {
    receiverId: 'synthetic-owner',
    runtimeId: 'synthetic-runtime',
    queueScope: original.queueScope
  }
  const task = store.insertTask('Synthetic local no-effect test', true)
  const i = intent(
    principal,
    {
      taskId: task.id,
      runVersion: 1,
      attempt: 1,
      launchToken: 'token',
      operationId: 'original-operation',
      dispatchKey: 'original-key',
      grantSHA256: canonicalHash(null),
      budgetSHA256: canonicalHash(null)
    },
    'model.route',
    'target',
    'resource',
    {
      argumentsSHA256: canonicalHash(['local-fixture']),
      contentSHA256: bytesHash(new Uint8Array([1])),
      contextSHA256: canonicalHash(null)
    }
  )
  let transmissions = 0
  const result = await operate(
    store,
    i,
    {
      principal,
      capability: async () => null,
      status: async () => null,
      mutate: async () => {
        transmissions++
        throw new Error('must not send')
      }
    },
    { current: () => true, observer: () => true, validate: () => false }
  )
  assert.notEqual(result.state, 'applied')
  assert.equal(transmissions, 0)
  const observed = observeExistingProductSuperAgentQueue(original, read)
  assert.equal(observed.reason, 'original-effects-unsettled')
  assert.equal(observed.mayLaunch, false)
  assert.ok(observed.pendingEffects >= 1)
})

test('a substituted original observation source cannot manufacture idle or a launch right', (t) => {
  const { original } = existing(t)
  const source = { ...read }
  source.validateSchema = (db, projectPath, mode) => {
    const result = read.validateSchema(db, projectPath, mode)
    source.queueIdentity = () => original.queueScope
    return result
  }
  const observed = observeExistingProductSuperAgentQueue(original, source)
  assert.equal(observed.state, 'blocked')
  assert.equal(observed.mayLaunch, false)
})
