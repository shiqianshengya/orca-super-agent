import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { randomUUID } from 'node:crypto'

const root = new URL('../../../', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8')
const dataModule = (source) =>
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
const src = 'src/shared/github/repositories/product-public-links.ts'
const owner = 'shiqianshengya/orca-super-agent'
const endpoint = 'user/starred/' + owner
const ghHost = 'github.com'
const repoUrl = 'https://github.com/' + owner

function replaceExact(source, old, value) {
  assert(source.includes(old), 'Missing real original import ' + old)
  return source.replace(old, value)
}

function productLinkModuleUrl() {
  const releaseSource = stripTypeScriptTypes(read('src/shared/updater/product-update-source.ts'), {
    mode: 'strip'
  })
  let s = read(src)
  s = replaceExact(
    s,
    "from '../../updater/product-update-source'",
    'from ' + JSON.stringify(dataModule(releaseSource))
  )
  return dataModule(stripTypeScriptTypes(s, { mode: 'strip' }))
}

/**
 * Execute the checked-in real star service with strictly scoped in-process fixture ports.
 * No gh executable, credential, filesystem write outside the candidate, or external request.
 * This verifies actual argv/options/unknown handling; it is NOT a real GitHub star mutation.
 */
async function loadRealStar({ writeFailure = false, readFailure = null } = {}) {
  const key = 'orca-brand-test-' + randomUUID()
  const state = { calls: [], acquired: 0, released: 0, actorClicks: 0, writeFailure, readFailure }
  globalThis[key] = state
  const stub = (body) => dataModule('const s=globalThis[' + JSON.stringify(key) + '];\n' + body)
  const ports = [
    [
      '../../../git/command-runner/hosted-cli/gh-exec-file',
      stub(
        "export async function ghExecFileAsync(args, options){s.calls.push({args:[...args],options:{...options}});if(args.includes('PUT')){if(s.writeFailure)throw Error('unknown after send');return {stdout:'',stderr:''}}if(s.readFailure)throw Error(s.readFailure);return {stdout:'HTTP/2 204',stderr:''}}"
      )
    ],
    [
      '../../execution/github-operation-slots',
      stub('export async function acquire(){s.acquired++} export function release(){s.released++}')
    ],
    [
      '../../../git/command-runner/hosted-cli/default-wsl-cli-fallback',
      stub('export async function runAsDefaultWslCliUserAct(fn){s.actorClicks++;return fn()}')
    ],
    [
      '../../api/rate-limit',
      stub(
        'export function noteRateLimitSpend(){} export function rateLimitGuard(){return {blocked:false}}'
      )
    ]
  ]
  let source = read('src/main/github/client/fetch/orca-star.ts')
  if (existsSync(new URL(src, root))) {
    ports.push([
      '../../../../shared/github/repositories/product-public-links',
      productLinkModuleUrl()
    ])
  }
  for (const [original, replacement] of ports)
    source = replaceExact(source, "from '" + original + "'", 'from ' + JSON.stringify(replacement))
  const m = await import(
    dataModule(stripTypeScriptTypes(source, { mode: 'strip' }) + '\n// ' + key)
  )
  return { state, m, close: () => delete globalThis[key] }
}

test('actual read queries only own public GitHub repository and exact host', async () => {
  const h = await loadRealStar()
  try {
    assert.equal(await h.m.checkOrcaStarred(), true)
    assert.equal(await h.m.checkOrcaStarred(), true)
    assert.equal(h.state.calls.length, 1, 'cached read remains shared')
    assert.deepEqual(h.state.calls[0].args, ['api', '--hostname', ghHost, '--include', endpoint])
    assert.equal(h.state.actorClicks, 0)
  } finally {
    h.close()
  }
})

test('actual click PUT targets only own repository once, unknown result stays failed', async () => {
  for (const writeFailure of [false, true]) {
    const h = await loadRealStar({ writeFailure })
    try {
      assert.equal(await h.m.starOrca(), !writeFailure)
      assert.equal(h.state.calls.length, 1, 'no automatic re-send after unknown')
      assert.deepEqual(h.state.calls[0].args, ['api', '--hostname', ghHost, '-X', 'PUT', endpoint])
      assert.equal(h.state.calls[0].options.idempotent, false)
      assert.equal(h.state.actorClicks, 1)
      assert.equal(h.state.acquired, h.state.released)
    } finally {
      h.close()
    }
  }
})

test('actual browser fallback surfaces no longer contain upstream repo target', () => {
  for (const file of [
    'src/renderer/src/components/star-nag/StarNagCard.tsx',
    'src/renderer/src/components/star-nag/StarNagToastHost.tsx',
    'src/renderer/src/components/onboarding/landing/Landing.tsx',
    'src/renderer/src/components/settings/general/GeneralSupportSection.tsx'
  ]) {
    const text = read(file)
    assert(!text.includes('https://github.com/stablyai/orca'), file + ' sends rating upstream')
    assert(
      text.includes("productPublicLink('repository')"),
      'Real fallback must use product route: ' + file
    )
  }
})

test('closed product public route keys have exact owned HTTPS destinations, reject lookalikes, redirect parameters, arbitrary paths', async () => {
  const m = await import(productLinkModuleUrl())
  const expected = {
    repository: repoUrl,
    docs: repoUrl + '/blob/main/README.md',
    changelog: repoUrl + '/blob/main/CHANGELOG.md',
    issues: repoUrl + '/issues',
    newIssue: repoUrl + '/issues/new',
    releases: repoUrl + '/releases',
    mobileDocs: repoUrl + '/blob/main/mobile/README.md',
    privacy: repoUrl + '/blob/main/PRIVACY.md'
  }
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(m.productPublicLink(key), value)
    const u = new URL(value)
    assert.equal(u.protocol, 'https:')
    assert.equal(u.host, ghHost)
    assert.equal(u.username + u.password + u.search + u.hash, '')
    assert(u.pathname === '/' + owner || u.pathname.startsWith('/' + owner + '/'))
  }
  const bad = [
    'https://github.com/stablyai/orca',
    'https://github.com.evil.test/' + owner,
    repoUrl + '?redirect=https://evil.test',
    repoUrl + '/issues/new?body=private',
    repoUrl + '/../orca',
    repoUrl.replace('github.com', 'gitһub.com'),
    'repository/../../evil',
    'repository?redirect=',
    '__proto__',
    'toString',
    'constructor',
    '',
    'Repository',
    'repository ',
    null,
    undefined,
    0,
    {},
    [],
    new URL(repoUrl)
  ]
  for (const selector of bad)
    assert.throws(() => m.productPublicLink(selector), TypeError, String(selector))
  assert.equal(m.PRODUCT_STAR_GH_ENDPOINT, endpoint)
  assert.equal(m.PRODUCT_GITHUB_HOST, ghHost)
})

test('generated adversarial route selectors cannot expand the closed product URL surface', async () => {
  const m = await import(productLinkModuleUrl())
  const keys = [
    'repository',
    'docs',
    'changelog',
    'issues',
    'newIssue',
    'releases',
    'mobileDocs',
    'privacy'
  ]
  const suffixes = [
    '?redirect=',
    '/../',
    '#',
    '%2f',
    '@evil.test',
    '//evil.test',
    '\\evil.test',
    ' ',
    '\u0000'
  ]
  let seed = 0x51a73d0f
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 256; i++) {
    const key = keys[next() % keys.length]
    const suffix = suffixes[next() % suffixes.length] + next().toString(16)
    assert.throws(() => m.productPublicLink(key + suffix), TypeError, 'seed 51a73d0f case ' + i)
    assert.throws(
      () => m.productPublicLink(repoUrl + suffix),
      TypeError,
      'seed 51a73d0f URL case ' + i
    )
  }
})
test('actual read 404 is definitive not starred; 503/timeout stays unknown and never writes', async () => {
  for (const [failure, expected] of [
    ['HTTP 404', false],
    ['HTTP 503', null],
    ['timeout after possible send', null]
  ]) {
    const h = await loadRealStar({ readFailure: failure })
    try {
      assert.equal(await h.m.checkOrcaStarred(), expected)
      assert.equal(h.state.calls.length, 1)
      assert.deepEqual(h.state.calls[0].args, ['api', '--hostname', ghHost, '--include', endpoint])
      assert.equal(h.state.actorClicks, 0)
    } finally {
      h.close()
    }
  }
})
