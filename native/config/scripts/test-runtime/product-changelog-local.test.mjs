import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { randomUUID } from 'node:crypto'
const root = new URL('../../../', import.meta.url)
const read = (file) => readFileSync(new URL(file, root), 'utf8')
const mod = (code) => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const own = 'shiqianshengya/orca-super-agent'
const tag = 'v2.3.4'
const api = 'https://api.github.com/repos/' + own + '/releases/tags/' + tag
const notes = 'https://github.com/' + own + '/releases/tag/' + tag
const good = {
  tag_name: tag,
  draft: false,
  html_url: notes,
  name: 'Product 2.3.4',
  body: 'Actual own release notes.'
}
async function load(payload = good, response = {}) {
  const key = 'product-changelog-' + randomUUID()
  const s = { calls: [], payload, response }
  globalThis[key] = s
  let code = stripTypeScriptTypes(read('src/main/updater/releases/updater-changelog.ts'), {
    mode: 'strip'
  })
  const stub = mod(
    'const s=globalThis[' +
      JSON.stringify(key) +
      ']; export const net={fetch:async(url,options)=>{s.calls.push({url,options});if(s.response.throw)throw Error("timeout or redirect");return {ok:true,url,redirected:false,json:async()=>s.payload,...s.response}}}'
  )
  code = code.replace("from 'electron'", 'from ' + JSON.stringify(stub))
  code = code.replace(
    "from './updater-fallback'",
    'from ' + JSON.stringify(mod('export const compareVersions=()=>-1'))
  )
  code = code.replace(
    "from '../../../shared/updater/product-update-source'",
    'from ' +
      JSON.stringify(
        mod(
          stripTypeScriptTypes(read('src/shared/updater/product-update-source.ts'), {
            mode: 'strip'
          })
        )
      )
  )
  const module = await import(mod(code + '\n// ' + key))
  return { s, module, close: () => delete globalThis[key] }
}
test('real product changelog requests only exact own released tag and opens own notes', async () => {
  const h = await load()
  try {
    const result = await h.module.fetchChangelog('2.3.4', '2.3.3')
    assert.equal(h.s.calls.length, 1)
    assert.equal(h.s.calls[0].url, api)
    assert.equal(h.s.calls[0].options.redirect, 'error')
    assert.equal(h.s.calls[0].options.credentials, 'omit')
    assert.deepEqual(result, {
      release: {
        title: 'Product 2.3.4',
        description: 'Actual own release notes.',
        releaseNotesUrl: notes
      },
      releasesBehind: null
    })
  } finally {
    h.close()
  }
})
test('real changelog rejects unknown/wrong/upstream/redirected release and never promotes a URL', async () => {
  for (const [body, response] of [
    [{ ...good, tag_name: 'v2.3.5' }, {}],
    [{ ...good, html_url: 'https://github.com/stablyai/orca/releases/tag/' + tag }, {}],
    [{ ...good, html_url: notes + '?redirect=https://evil.test' }, {}],
    [{ ...good, html_url: 'https://github.com.evil.test/' + own + '/releases/tag/' + tag }, {}],
    [{ ...good, draft: true }, {}],
    [{ ...good, body: null }, {}],
    [good, { ok: false }],
    [good, { redirected: true }],
    [good, { url: 'https://api.github.com/repos/stablyai/orca/releases/tags/' + tag }],
    [good, { throw: true }]
  ]) {
    const h = await load(body, response)
    try {
      assert.equal(await h.module.fetchChangelog('2.3.4', '2.3.3'), null)
      assert.equal(h.s.calls.length, 1)
      assert.equal(h.s.calls[0].url, api)
    } finally {
      h.close()
    }
  }
})
test('invalid tag/path/query/redirect/look-alike never makes changelog request', async () => {
  for (const version of [
    '2.3.4/../other',
    'https://evil.test',
    '2.3.4?redirect=x',
    '2.3.4#x',
    '2.3.4%2fother',
    ' 2.3.4 ',
    '',
    '2.3',
    '2.03.4',
    '2.3.4-',
    '2.3.4+build',
    'v2.3.4\n'
  ]) {
    const h = await load()
    try {
      assert.equal(await h.module.fetchChangelog(version, '2.3.3'), null)
      assert.equal(h.s.calls.length, 0, version)
    } finally {
      h.close()
    }
  }
})
