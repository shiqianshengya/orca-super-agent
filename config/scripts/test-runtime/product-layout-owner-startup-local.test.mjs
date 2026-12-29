import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks, createRequire } from 'node:module'
import { existsSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL) {
    for (const candidate of [specifier + '.ts', specifier + '/index.ts']) {
      const url = new URL(candidate, context.parentURL)
      if (existsSync(url)) return next(url.href, context)
    }
  }
  return next(specifier, context)
} })

const { createLayoutOwnerBanner, resolvesLayoutOwnerBeforeModules } =
  await import('../../build-plugins/layout-owner-banner.ts')
const { resolveHostLayoutOwner, settleServerLayoutOwnerEnv } =
  await import('../../../src/main/layout-owner/host-layout-owner.ts')
const { layoutOwnerBuildProfile } =
  await import('../../../src/shared/workspace-layout/layout-owner-startup.ts')
const { darkBuildDefines, assertNotDarkBuild } =
  createRequire(import.meta.url)('../../dark-build-switches.cjs')

function executeBanner(buildProfile, env, server, flag) {
  const scope = {}, warnings = []
  const reads = { fs: 0, electron: 0 }
  const fakeRequire = id => {
    if (id === 'node:path') return path
    if (id === 'electron') {
      reads.electron++
      return { app: { isPackaged: true, getPath: () => '/user-data', getName: () => 'Orca' } }
    }
    if (id === 'node:fs') {
      return { readFileSync: () => {
        reads.fs++
        if (flag === undefined) throw new Error('ENOENT')
        return flag
      } }
    }
    throw new Error(id)
  }
  const code = createLayoutOwnerBanner(buildProfile)
  const execute = () => new Function('require', 'process', 'globalThis', 'console', code)(
    fakeRequire,
    { env, argv: server ? ['orca', '--serve'] : ['orca'], platform: 'darwin' },
    scope,
    { warn: warning => warnings.push(warning) }
  )
  return { execute, reads, scope, warnings, code }
}

test('existing stock/dark real host startup code resolves same owner and warnings in desktop banner and orcad', () => {
  const inputs = [{}, { ORCA_LAYOUT_OWNER: 'main' }, { ORCA_LAYOUT_OWNER: 'window' },
    { ORCA_LAYOUT_OWNER: 'invalid' }, { ORCA_SERVER_LAYOUT_OWNER: 'main' },
    { ORCA_LAYOUT_OWNER: '', ORCA_SERVER_LAYOUT_OWNER: '' },
    { ORCA_LAYOUT_OWNER: 'main', ORCA_SERVER_LAYOUT_OWNER: 'window' },
    { ORCA_LAYOUT_OWNER_RESOLVED: 'main' }]
  for (const profile of ['stock', 'dark-test']) {
    for (const server of [false, true]) {
      for (const original of inputs) {
        for (const flag of [undefined, 'main\n', 'window', 'bad']) {
          const env = { ...original }
          const expected = resolveHostLayoutOwner({ server, env, readFlag: () => flag, buildProfile: profile })
          const actual = executeBanner(profile, env, server, flag)
          actual.execute()
          if (profile === 'stock') {
            assert.deepEqual(env, original)
            assert.deepEqual(actual.reads, { fs: 0, electron: 0 })
            assert.equal(expected.owner, 'window')
          } else {
            assert.equal(env.ORCA_LAYOUT_OWNER_RESOLVED, expected.owner)
            assert.deepEqual(actual.warnings, expected.warning ? [expected.warning] : [])
            if (server) assert.deepEqual(actual.reads, { fs: 0, electron: 0 })
          }
        }
      }
    }
  }
})

test('explicit product candidate aborts actual host resolver before profile reads or mutation, never falls back', () => {
  for (const server of [false, true]) {
    const env = { ORCA_LAYOUT_OWNER: 'main', ORCA_SERVER_LAYOUT_OWNER: 'main',
      ORCA_LAYOUT_OWNER_RESOLVED: 'main' }
    const before = { ...env }
    let reads = 0
    assert.throws(() => resolveHostLayoutOwner({ server, env, readFlag: () => {
      reads++
      return 'main'
    }, buildProfile: 'product-candidate' }), /lacks verified build and profile migration qualification/)
    assert.equal(reads, 0)
    assert.deepEqual(env, before)
  }
})

test('actual desktop pre-module banner rejects unqualified product before userData read, env or renderer claim', () => {
  for (const server of [false, true]) {
    const env = { ORCA_LAYOUT_OWNER: 'main', ORCA_LAYOUT_OWNER_RESOLVED: 'main',
      ORCA_SERVER_LAYOUT_OWNER: 'main' }
    const before = { ...env }
    const actual = executeBanner('product-candidate', env, server, 'main')
    assert.equal(resolvesLayoutOwnerBeforeModules(actual.code + 'require("./chunks/shared.js")'), true)
    assert.throws(actual.execute, /lacks verified build and profile migration qualification/)
    assert.deepEqual(actual.reads, { fs: 0, electron: 0 })
    assert.deepEqual(actual.scope, {})
    assert.deepEqual(env, before)
  }
})

test('actual orcad pre-module resolution refuses product candidate before changing inherited env', () => {
  const env = { ORCA_LAYOUT_OWNER: 'main', ORCA_LAYOUT_OWNER_RESOLVED: 'main',
    ORCA_SERVER_LAYOUT_OWNER: 'main' }
  const before = { ...env }
  assert.throws(() => settleServerLayoutOwnerEnv(env, 'product-candidate'),
    /lacks verified build and profile migration qualification/)
  assert.deepEqual(env, before)
})

test('stock cannot select main or product by env/renderer startup strings; invalid and conflicting build profiles deny', () => {
  const env = { ORCA_LAYOUT_OWNER: 'main', ORCA_LAYOUT_OWNER_PRODUCT: 'main',
    ORCA_LAYOUT_OWNER_RESOLVED: 'main' }
  assert.equal(resolveHostLayoutOwner({ server: false, env, readFlag: () => 'main',
    buildProfile: 'stock' }).owner, 'window')
  assert.throws(() => layoutOwnerBuildProfile('qualified-product'), /unknown layout owner build profile/)
  assert.throws(() => resolveHostLayoutOwner({ server: false, env, readFlag: () => 'main',
    buildProfile: 'dark-test', buildEnabled: false }), /conflicting layout owner build profile/)
})

test('actual dark build package guard unchanged: stock default, env and dark marker denied', () => {
  assert.equal(darkBuildDefines({}).ORCA_LAYOUT_OWNER, '"window"')
  assert.equal(darkBuildDefines({ ORCA_LAYOUT_OWNER: 'main' }).ORCA_LAYOUT_OWNER, '"main"')
  assert.throws(() => assertNotDarkBuild([], { ORCA_LAYOUT_OWNER: 'main' }), /dark test builds/)
  const dir = mkdtempSync(path.join(tmpdir(), 'orca-owner-product-guard-'))
  const marker = path.join(dir, 'ORCA_LAYOUT_OWNER_MAIN')
  try {
    writeFileSync(marker, 'dark test only')
    assert.throws(() => assertNotDarkBuild([dir], {}), /rebuild it without that variable/)
  } finally {
    unlinkSync(marker)
    rmdirSync(dir)
  }
})