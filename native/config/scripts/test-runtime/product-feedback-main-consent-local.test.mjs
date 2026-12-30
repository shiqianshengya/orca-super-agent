import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripTypeScriptTypes } from 'node:module'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
const root = new URL('../../../', import.meta.url)
const read = (p) => readFileSync(new URL(p, root), 'utf8')
const data = (s) => 'data:text/javascript;base64,' + Buffer.from(s).toString('base64')
function load(path, imports, key = '') {
  let s = read(path)
  for (const [old, next] of imports) {
    const a = "from '" + old + "'"
    if (s.includes(a)) s = s.replace(a, 'from ' + JSON.stringify(next))
  }
  return data(stripTypeScriptTypes(s, { mode: 'strip' }) + '\n// ' + key)
}
async function actual({ response = 1, status = 200, throwFetch = false, hold = false } = {}) {
  const key = randomUUID(),
    sender = new EventEmitter(),
    frame = { routingId: 9, processId: 10 }
  sender.id = 41
  sender.mainFrame = frame
  sender.isDestroyed = () => false
  sender.getURL = () => 'file:///app/renderer/index.html'
  const owner = { isDestroyed: () => false, isVisible: () => true, webContents: sender }
  const h = {
    sender,
    dir: mkdtempSync(join(tmpdir(), 'orca-product-feedback-consent-')),
    frame,
    owner,
    trusted: true,
    dialogs: [],
    calls: [],
    handler: null,
    response,
    status,
    throwFetch,
    hold,
    release: null
  }
  globalThis[key] = h
  const stub = (s) => data('const h=globalThis[' + JSON.stringify(key) + '];\n' + s)
  const electron = stub(
    "export const app={getVersion:()=> '1.4.291'};export const ipcMain={removeHandler(){},handle(c,fn){h.handler=fn}};export const BrowserWindow={fromWebContents:s=>s===h.sender?h.owner:null};export const dialog={async showMessageBox(owner,opts){h.dialogs.push({owner,opts});if(h.hold)await new Promise(r=>h.release=r);return {response:h.response}}};export const net={async fetch(url,init){h.calls.push({url,init});if(h.throwFetch)throw Error('unknown after send');return new Response(JSON.stringify({ok:true,imagesDelivered:true}),{status:h.status})}}"
  )
  const images = load(
    'src/main/ipc/feedback/feedback-image-attachments.ts',
    [
      [
        '../../../shared/network/fetch-response-body',
        stub('export async function readFetchResponseJsonWithinLimit(r){return r.json()}')
      ],
      [
        '../../../shared/feedback/feedback-image-limits',
        load('src/shared/feedback/feedback-image-limits.ts', [])
      ]
    ],
    key
  )
  const request = load(
    'src/main/ipc/feedback/feedback-request.ts',
    [
      ['electron', electron],
      ['./feedback-image-attachments', images]
    ],
    key
  )
  const main = await import(
    load(
      'src/main/ipc/feedback/feedback.ts',
      [
        ['electron', electron],
        ['./feedback-image-attachments', images],
        ['./feedback-request', request],
        [
          './upstream-feedback-ledger',
          load('src/main/ipc/feedback/upstream-feedback-ledger.ts', [], key)
        ],
        [
          '../../persistence/loading-store/user-data-path',
          stub('export function getCanonicalUserDataPath(){return h.dir}')
        ],
        ['../ui', stub('export function isTrustedUIRenderer(s){return s===h.sender&&h.trusted}')],
        ['../../i18n/main-i18n', stub('export function translateMain(k,s){return s}')]
      ],
      key
    )
  )
  main.registerFeedbackHandlers()
  return {
    h,
    call: (args, event = { sender, senderFrame: frame }) => h.handler(event, args),
    close: () => {
      delete globalThis[key]
      rmSync(h.dir, { recursive: true, force: true })
    }
  }
}
const explicit = () => ({
  feedback: 'specific user feedback',
  upstreamConsent: true,
  submitAnonymously: true,
  githubLogin: 'ignored',
  githubEmail: 'ignored@example.invalid'
})
const denied = (r) => assert.equal(r.ok, false)
const wait = async (h) => {
  for (let i = 0; !h.release && i < 25; i++) await new Promise((r) => setImmediate(r))
  assert.equal(typeof h.release, 'function')
}
test('main rejects legacy, bare, false, and malformed consent without prompt/network', async () => {
  const x = await actual()
  try {
    for (const value of [
      undefined,
      {},
      { ...explicit(), upstreamConsent: undefined },
      { ...explicit(), upstreamConsent: false },
      { ...explicit(), upstreamConsent: 'true' },
      { ...explicit(), feedback: 12 },
      { ...explicit(), submitAnonymously: 'yes' }
    ])
      denied(await x.call(value))
    assert.equal(x.h.calls.length, 0)
    assert.equal(x.h.dialogs.length, 0)
  } finally {
    x.close()
  }
})
test('denied native prompt, untrusted and subframe request cannot send', async () => {
  const x = await actual({ response: 0 })
  try {
    denied(await x.call(explicit(), { sender: x.h.sender, senderFrame: {} }))
    x.h.trusted = false
    denied(await x.call(explicit()))
    x.h.trusted = true
    denied(await x.call(explicit()))
    assert.equal(x.h.dialogs.length, 1)
    assert.equal(x.h.dialogs[0].opts.defaultId, 0)
    assert.equal(x.h.dialogs[0].opts.cancelId, 0)
    assert.equal(x.h.calls.length, 0)
  } finally {
    x.close()
  }
})
test('confirmed feedback sends once only to exact host and binds original copied payload', async () => {
  const x = await actual({ hold: true })
  try {
    const args = {
      ...explicit(),
      images: [{ contentType: 'image/png', data: new Uint8Array([5, 6]) }]
    }
    const p = x.call(args)
    await wait(x.h)
    args.feedback = 'not approved'
    args.images[0].data[0] = 99
    assert.equal(x.h.calls.length, 0)
    const d = x.h.dialogs[0].opts
    assert.match(d.message + ' ' + d.detail, /orca\.dev/)
    assert.match(d.detail, /specific user feedback/)
    assert.match(d.detail, /1.*2/)
    x.h.release()
    assert.equal((await p).ok, true)
    assert.equal(x.h.calls.length, 1)
    const { url, init } = x.h.calls[0]
    assert.equal(url, 'https://orca.dev/v1/feedback')
    assert.equal(init.redirect, 'error')
    assert.equal(init.body.get('feedback'), 'specific user feedback')
    assert.equal(init.body.has('githubLogin'), false)
    assert.equal(init.body.has('githubEmail'), false)
    assert.deepEqual(
      [...new Uint8Array(await init.body.get('feedbackImage').arrayBuffer())],
      [5, 6]
    )
  } finally {
    x.close()
  }
})
test('real language request accepts new native confirmation and anonymous text-only payload', async () => {
  const x = await actual()
  try {
    assert.equal(
      (
        await x.call({
          ...explicit(),
          feedback: 'Language request: Polski',
          githubLogin: null,
          githubEmail: null
        })
      ).ok,
      true
    )
    assert.equal(x.h.dialogs.length, 1)
    assert.equal(x.h.calls.length, 1)
    const body = JSON.parse(x.h.calls[0].init.body)
    assert.equal(body.feedback, 'Language request: Polski')
    assert.equal(body.githubLogin, null)
    assert.equal(body.githubEmail, null)
  } finally {
    x.close()
  }
})
test('navigation even back to original, renderer loss and concurrent calls remain closed', async () => {
  for (const e of ['did-start-navigation', 'render-process-gone', 'destroyed']) {
    const x = await actual({ hold: true })
    try {
      const p = x.call(explicit())
      await wait(x.h)
      denied(await x.call(explicit()))
      x.h.sender.emit(e)
      x.h.release()
      denied(await p)
      assert.equal(x.h.calls.length, 0)
      assert.equal(x.h.dialogs.length, 1)
    } finally {
      x.close()
    }
  }
})
test('503/unknown/413 lock the original; a new independent message requires a new confirmation', async () => {
  for (const spec of [{ status: 503 }, { throwFetch: true }, { status: 413 }]) {
    const x = await actual(spec)
    try {
      denied(
        await x.call({
          ...explicit(),
          images: [{ contentType: 'image/png', data: new Uint8Array([3, 4]) }]
        })
      )
      assert.equal(x.h.dialogs.length, 1)
      assert.equal(x.h.calls.length, 1)
    } finally {
      x.close()
    }
  }
  const x = await actual({ status: 503 })
  try {
    denied(await x.call(explicit()))
    assert.equal(x.h.calls.length, 1)
    const repeat = await x.call(explicit())
    denied(repeat)
    assert.equal(repeat.deliveryState, 'unknown')
    assert.equal(x.h.calls.length, 1)
    assert.equal(x.h.dialogs.length, 1)
    denied(
      await x.call({ ...explicit(), feedback: 'a distinct independently authorized new message' })
    )
    assert.equal(x.h.calls.length, 2)
    assert.equal(x.h.dialogs.length, 2)
  } finally {
    x.close()
  }
})

test('both real renderer callsites pass explicit opt-in and keep the original feedback text', () => {
  const language = read('src/renderer/src/components/languages/LanguageRequestForm.tsx')
  const sidebar = read(
    'src/renderer/src/components/sidebar/sidebar-feedback/SidebarFeedbackDialog.tsx'
  )
  assert.match(language, /if \(!upstreamConsent\)/)
  assert.match(language, /feedback: `Language request: \$\{request\}`,\s*upstreamConsent: true/)
  assert.match(sidebar, /if \(!upstreamConsent \|\|/)
  assert.match(sidebar, /feedback: trimmed,\s*upstreamConsent: true/)
})

test('untrusted or pending request does not inspect/copy the submitted feedback payload', async () => {
  const x = await actual({ hold: true })
  try {
    let reads = 0
    const value = {
      ...explicit(),
      get upstreamConsent() {
        reads++
        return true
      }
    }
    x.h.trusted = false
    denied(await x.call(value))
    assert.equal(reads, 0)
    x.h.trusted = true
    const p = x.call(explicit())
    await wait(x.h)
    denied(await x.call(value))
    assert.equal(reads, 0)
    x.h.release()
    assert.equal((await p).ok, true)
    assert.equal(x.h.calls.length, 1)
  } finally {
    x.close()
  }
})

test('actual dialog clearly states long-text preview hides a suffix while original full payload is retained', async () => {
  const x = await actual()
  try {
    const text = 'a'.repeat(2001) + ' original final suffix'
    assert.equal((await x.call({ ...explicit(), feedback: text })).ok, true)
    const d = x.h.dialogs[0].opts.detail
    assert.match(d, /Entire original text will be sent if you approve/)
    assert.doesNotMatch(d, /original final suffix/)
    assert.equal(JSON.parse(x.h.calls[0].init.body).feedback, text)
  } finally {
    x.close()
  }
})
