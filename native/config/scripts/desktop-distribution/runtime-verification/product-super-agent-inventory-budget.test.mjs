import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'

const require = createRequire(import.meta.url)
const fs = require('node:fs')
const verifierPath =
  require.resolve('../../../../src/shared/orchestration/product-super-agent-core-integrity.cjs')
const repo = resolve(import.meta.dirname, '../../../..')
const source = join(repo, 'resources', 'super-agent-core')
function stage(t) {
  const base = fs.mkdtempSync(join(tmpdir(), 'orca-core-budget-'))
  t.after(() => {
    if (!resolve(base).startsWith(resolve(tmpdir()) + sep)) {
      throw new Error('refuse cleanup outside temp')
    }
    fs.rmSync(base, { recursive: true, force: true })
  })
  const resources = join(base, 'resources'),
    target = join(resources, 'super-agent-core')
  fs.mkdirSync(resources)
  fs.cpSync(source, target, { recursive: true })
  return { resources, target }
}

function withActualFsInstrumentation(wrap, run) {
  const names = [
    'readdirSync',
    'opendirSync',
    'lstatSync',
    'openSync',
    'closeSync',
    'readSync',
    'readFileSync'
  ]
  const original = Object.fromEntries(names.map((name) => [name, fs[name]]))
  try {
    for (const name of names) {
      if (wrap[name]) {
        fs[name] = (...args) => wrap[name](original[name], ...args)
      }
    }
    delete require.cache[verifierPath]
    return run(require(verifierPath))
  } finally {
    for (const name of names) {
      fs[name] = original[name]
    }
    delete require.cache[verifierPath]
  }
}

test('actual filesystem never descends into an unlisted extra directory', (t) => {
  const { resources, target } = stage(t)
  const unexpected = join(target, 'unexpected-tree')
  fs.mkdirSync(unexpected)
  for (let n = 0; n < 64; n++) {
    const dir = join(unexpected, `branch-${n}`)
    fs.mkdirSync(dir)
    fs.writeFileSync(join(dir, 'payload.txt'), 'synthetic extra')
  }
  const visited = []
  const track = (original, p, ...args) => {
    visited.push(resolve(p))
    return original(p, ...args)
  }
  withActualFsInstrumentation({ readdirSync: track, opendirSync: track }, (v) => {
    assert.throws(() => v.verifyProductSuperAgentCoreAfterPack(resources), /inventory mismatch/)
  })
  assert.ok(visited.length > 0, 'real enumeration happened')
  assert.equal(
    visited.some((p) => p === unexpected || p.startsWith(unexpected + sep)),
    false,
    'unknown subtree must be rejected before any enumeration of its actual descendants'
  )
})

test('real package file expanded after its last checked size does not trigger an oversized content read', (t) => {
  const { resources, target } = stage(t)
  const file = join(target, 'runtime', 'agent.mjs')
  const expected = fs.statSync(file).size
  let stats = 0,
    expanded = false,
    maxWholeRead = 0,
    boundedRead = 0
  const fds = new Set()
  const wrappers = {
    lstatSync(original, p, ...args) {
      const stat = original(p, ...args)
      if (typeof p === 'string' && resolve(p) === file && ++stats === 3) {
        fs.appendFileSync(file, Buffer.alloc(64 * 1024, 65))
        expanded = true
      }
      return stat
    },
    readFileSync(original, p, ...args) {
      const value = original(p, ...args)
      if (typeof p === 'string' && resolve(p) === file) {
        maxWholeRead = Math.max(maxWholeRead, value.length)
      }
      return value
    },
    openSync(original, p, ...args) {
      const fd = original(p, ...args)
      if (typeof p === 'string' && resolve(p) === file) {
        fds.add(fd)
      }
      return fd
    },
    closeSync(original, fd) {
      fds.delete(fd)
      return original(fd)
    },
    readSync(original, fd, buffer, offset, length, position) {
      if (fds.has(fd)) {
        boundedRead += typeof length === 'number' ? length : buffer.length
      }
      return original(fd, buffer, offset, length, position)
    }
  }
  withActualFsInstrumentation(wrappers, (v) => {
    assert.throws(
      () => v.verifyProductSuperAgentCoreAfterPack(resources),
      /size mismatch|content mismatch|byte budget|changed/
    )
  })
  assert.equal(expanded, true, 'actual test file was expanded in the lstat/read gap')
  assert.equal(fs.statSync(file).size, expected + 64 * 1024)
  assert.ok(maxWholeRead <= expected, 'never read the whole oversized replacement')
  assert.ok(boundedRead <= expected + 1, 'maximum exact bytes plus EOF sentinel')
})
