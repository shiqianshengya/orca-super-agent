import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const require = createRequire(import.meta.url)
const esbuild = require(process.env.ORCA_TEST_ESBUILD_MODULE ?? 'esbuild')
const endpoint = 'https://orca.dev/v1/feedback'
const profile = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orca-test-upstream-fence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const report = (id = randomUUID()) => ({
  id,
  createdAt: new Date().toISOString(),
  status: 'pending',
  source: 'renderer',
  processType: 'test-renderer',
  reason: 'crashed',
  exitCode: 1,
  appVersion: '1.4.291',
  platform: process.platform,
  osRelease: 'fixture',
  arch: process.arch,
  electronVersion: 'fixture',
  chromeVersion: 'fixture',
  details: {}
})
const crash = (overrides = {}) => ({
  notes: 'synthetic isolated crash report',
  includeDiagnosticLogs: false,
  upstreamConsent: true,
  submitAnonymously: true,
  githubLogin: 'not-sent',
  githubEmail: 'not-sent@example.invalid',
  ...overrides
})
const feedback = (overrides = {}) => ({
  feedback: 'synthetic isolated ordinary feedback',
  upstreamConsent: true,
  submitAnonymously: true,
  githubLogin: 'not-sent',
  githubEmail: 'not-sent@example.invalid',
  ...overrides
})
async function actual(dir, opts = {}) {
  const key = 'orca-upstream-fence-' + randomUUID()
  const sender = new EventEmitter(),
    frame = { routingId: 9, processId: 10 }
  sender.id = 41
  sender.mainFrame = frame
  sender.isDestroyed = () => false
  sender.getURL = () => 'file:///app/renderer/index.html'
  const owner = { isDestroyed: () => false, isVisible: () => true, webContents: sender }
  const captured = opts.report ?? report()
  const h = {
    dir,
    sender,
    frame,
    owner,
    trusted: true,
    dialogs: [],
    received: [],
    transport: [],
    copied: [],
    handlers: new Map(),
    response: 1,
    holdDialog: opts.holdDialog ?? false,
    diagnostics: opts.diagnostics ?? false,
    status: opts.status ?? 200,
    drop: opts.drop ?? false
  }
  const server = createServer((req, res) => {
    const buffers = []
    req.on('data', (chunk) => buffers.push(chunk))
    req.on('end', () => {
      // An independent real loopback receiver records the original effect before returning
      // the injected negative response or losing the connection. No real upstream traffic.
      h.received.push({
        contentType: req.headers['content-type'],
        body: Buffer.concat(buffers).toString()
      })
      if (h.drop) {
        res.destroy()
        return
      }
      res.statusCode = h.status
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ imagesDelivered: true }))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  h.localUrl = 'http://127.0.0.1:' + server.address().port + '/fixture'
  globalThis[key] = h
  const stub = (s) => 'const h=globalThis[' + JSON.stringify(key) + '];\n' + s
  const mocks = new Map([
    [
      'electron',
      stub(
        "export const app={getVersion:()=> '1.4.291',getPath:()=>h.dir};export const ipcMain={removeHandler(){},handle(c,f){h.handlers.set(c,f)},removeAllListeners(){},on(){}};export const BrowserWindow={fromWebContents:s=>s===h.sender?h.owner:null};export const dialog={async showMessageBox(owner,opts){h.dialogs.push({owner,opts});if(h.holdDialog)await new Promise(r=>h.releaseDialog=r);return {response:h.response}}};export const clipboard={writeText(text){h.copied.push(text)}};export const net={async fetch(url,init){if(url!=='https://orca.dev/v1/feedback')throw Error('unexpected recipient');h.transport.push({url,redirect:init.redirect});return fetch(h.localUrl,init)}}"
      )
    ],
    ['../ui', stub('export function isTrustedUIRenderer(s){return s===h.sender&&h.trusted}')],
    ['../../i18n/main-i18n', stub('export function translateMain(k,s){return s}')],
    [
      '../../persistence/loading-store/user-data-path',
      stub('export function getCanonicalUserDataPath(){return h.dir}')
    ],
    [
      '../../hang-watchdog/native-hang-capture-store',
      stub('export function nativeHangCaptureDirectory(){return h.dir}')
    ],
    [
      '../../hang-watchdog/previous-native-hang-report',
      stub('export function createPreviousNativeHangReport(){return {ensureImported:async()=>{}}}')
    ],
    [
      '../../hang-watchdog/previous-unrecovered-stall-import',
      stub('export async function unrecoveredStallImportSettled(){}')
    ],
    [
      './crash-reporting-renderer-error-report',
      stub('export async function recordRendererErrorReport(){return {ok:false}}')
    ],
    [
      './crash-reporting-renderer-breadcrumbs',
      stub('export function recordRendererBreadcrumbFromRenderer(){}')
    ],
    [
      '../../observability/index',
      stub(
        "export function getDiagnosticsStatus(){return {bundleEnabled:h.diagnostics}};export async function collectDiagnosticBundle(){h.diagnosticCollections=(h.diagnosticCollections??0)+1;return {bundleSubmissionId:'fixture-bundle',payload:'{\"synthetic\":true}',bytes:18,spanCount:1}}"
      )
    ],
    [
      '../../observability/diagnostic-upload-endpoint',
      stub("export function resolveDiagnosticOrcaChannel(){return 'fixture'}")
    ]
  ])
  const code = await esbuild
    .build({
      stdin: {
        contents:
          "export {registerCrashReportingHandlers} from './src/main/ipc/crash-reporting/crash-reporting.ts';export {registerFeedbackHandlers} from './src/main/ipc/feedback/feedback.ts'",
        resolveDir: root,
        sourcefile: 'fixture.ts'
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'explicit-local-host-seams',
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) =>
              mocks.has(args.path) ? { path: args.path, namespace: 'fixture' } : undefined
            )
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
              contents: mocks.get(args.path),
              loader: 'js'
            }))
          }
        }
      ]
    })
    .catch(async (error) => {
      delete globalThis[key]
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
      throw error
    })
  const loaded = await import(
    'data:text/javascript;base64,' + Buffer.from(code.outputFiles[0].text).toString('base64')
  ).catch(async (error) => {
    delete globalThis[key]
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
    throw error
  })
  const store = {
    async getById(id) {
      return id === captured.id ? { ...captured } : null
    },
    async listRecent() {
      return [{ ...captured }]
    },
    async getLatestPending() {
      return { ...captured }
    },
    async markSent(id) {
      assert.equal(id, captured.id)
      if (opts.failMark) throw Error('synthetic persistence failure')
      captured.status = 'sent'
      return { ...captured }
    },
    async markDismissedSent(id) {
      return this.markSent(id)
    },
    async dismiss(id) {
      assert.equal(id, captured.id)
      captured.status = 'dismissed'
      return { ...captured }
    }
  }
  const ipc = {
    handle(channel, fn) {
      h.handlers.set(channel, fn)
    }
  }
  loaded.registerCrashReportingHandlers(store, ipc)
  loaded.registerFeedbackHandlers(ipc)
  const event = { sender, senderFrame: frame }
  return {
    h,
    captured,
    callCrash: (args, ev = event) => h.handlers.get('crashReports:submit')(ev, args),
    callFeedback: (args, ev = event) => h.handlers.get('feedback:submit')(ev, args),
    async close() {
      delete globalThis[key]
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
    }
  }
}
async function waitFor(predicate) {
  for (let i = 0; !predicate() && i < 100; i++) await new Promise((r) => setTimeout(r, 5))
  assert.ok(predicate(), 'expected actual event')
}
test('real captured receiver writes then 503: only one POST and no resend after reopened source', async (t) => {
  const dir = profile(t),
    rec = report(),
    x = await actual(dir, { report: rec, status: 503 })
  try {
    const result = await x.callCrash(crash({ reportId: rec.id }))
    assert.equal(x.h.received.length, 1, 'original receiver saw exactly one request')
    assert.equal(x.h.dialogs.length, 1, 'native third party approval')
    assert.equal(result.ok, false)
    assert.equal(result.deliveryState, 'unknown')
    assert.equal(x.h.transport[0].redirect, 'error')
    const y = await actual(dir, { report: { ...rec }, status: 200 })
    try {
      const after = await y.callCrash(
        crash({ reportId: rec.id, notes: 'edited after response loss' })
      )
      assert.equal(y.h.received.length, 0, 'durable captured original blocked on new source')
      assert.equal(after.deliveryState, 'unknown')
    } finally {
      await y.close()
    }
  } finally {
    await x.close()
  }
})
test('real uncaptured diagnostic receiver loses response: do not strip logs and resend', async (t) => {
  const dir = profile(t),
    x = await actual(dir, { drop: true, diagnostics: true })
  try {
    const draft = randomUUID()
    const first = await x.callCrash(crash({ submissionId: draft, includeDiagnosticLogs: true }))
    assert.equal(x.h.received.length, 1, 'receiver stored attachment once')
    assert.match(x.h.received[0].contentType, /multipart\/form-data/)
    assert.match(x.h.received[0].body, /fixture-bundle/)
    assert.equal(first.ok, false)
    assert.equal(first.deliveryState, 'unknown')
    assert.equal(first.diagnosticBundle?.status, 'unknown')
    const second = await x.callCrash(
      crash({ submissionId: draft, includeDiagnosticLogs: false, notes: 'edited after unknown' })
    )
    assert.equal(second.ok, false)
    assert.equal(x.h.received.length, 1, 'same uncaptured draft cannot be retried stripped')
    const y = await actual(dir, { status: 200 })
    try {
      const reopen = await y.callCrash(
        crash({ submissionId: randomUUID(), includeDiagnosticLogs: false })
      )
      assert.equal(reopen.ok, false)
      assert.equal(
        y.h.received.length,
        0,
        'same semantic uncaptured report cannot replay after restart'
      )
    } finally {
      await y.close()
    }
  } finally {
    await x.close()
  }
})
test('actual ordinary feedback native prompt and crash route share one sender admission', async (t) => {
  const x = await actual(profile(t), { holdDialog: true })
  try {
    const pending = x.callFeedback(feedback())
    await waitFor(() => typeof x.h.releaseDialog === 'function')
    const competing = await x.callCrash(crash({ reportId: x.captured.id }))
    assert.equal(competing.ok, false)
    assert.equal(x.h.received.length, 0, 'crash cannot bypass pending approval')
    x.h.releaseDialog()
    assert.equal((await pending).ok, true)
    assert.equal(x.h.dialogs.length, 1)
    assert.equal(x.h.received.length, 1)
  } finally {
    if (x.h.releaseDialog) x.h.releaseDialog()
    await x.close()
  }
})
test('untrusted/subframe and unknown explicit captured ID never silently submit uncaptured', async (t) => {
  const x = await actual(profile(t))
  try {
    x.h.trusted = false
    assert.equal((await x.callCrash(crash({ reportId: x.captured.id }))).ok, false)
    x.h.trusted = true
    assert.equal(
      (
        await x.callCrash(crash({ reportId: x.captured.id }), {
          sender: x.h.sender,
          senderFrame: {}
        })
      ).ok,
      false
    )
    assert.equal((await x.callCrash(crash({ reportId: randomUUID() }))).ok, false)
    assert.equal(
      (await x.callCrash({ ...crash({ reportId: x.captured.id }), upstreamConsent: false })).ok,
      false
    )
    assert.equal(x.h.received.length, 0)
    assert.equal(x.h.dialogs.length, 0)
  } finally {
    await x.close()
  }
})
test('successful original is not retransmitted on later local mark failure/restart', async (t) => {
  const dir = profile(t),
    rec = report(),
    x = await actual(dir, { report: rec, failMark: true })
  try {
    const sent = await x.callCrash(crash({ reportId: rec.id }))
    assert.equal(sent.ok, true)
    assert.equal(x.h.received.length, 1)
    const y = await actual(dir, { report: { ...rec, status: 'pending' }, status: 200 })
    try {
      const same = await y.callCrash(crash({ reportId: rec.id }))
      assert.equal(same.ok, true)
      assert.equal(y.h.received.length, 0, 'known accepted original not sent twice')
    } finally {
      await y.close()
    }
  } finally {
    await x.close()
  }
})
test('manual original aliases retain unknown despite changed metadata, unrelated new report is separate', async (t) => {
  const dir = profile(t),
    x = await actual(dir, { status: 503 })
  try {
    const firstDraft = randomUUID()
    const original = feedback({ submissionId: firstDraft })
    assert.equal((await x.callFeedback(original)).deliveryState, 'unknown')
    assert.equal(x.h.received.length, 1)
    x.h.status = 200
    const changedDraft = await x.callFeedback({
      ...original,
      feedback: 'edited text of same original'
    })
    assert.equal(changedDraft.deliveryState, 'unknown')
    const changedMetadata = await x.callFeedback({
      ...original,
      submissionId: randomUUID(),
      githubLogin: 'another',
      submitAnonymously: false
    })
    assert.equal(changedMetadata.deliveryState, 'unknown')
    assert.equal(x.h.received.length, 1)
    assert.equal(x.h.dialogs.length, 1)
    const distinct = await x.callFeedback(
      feedback({
        submissionId: randomUUID(),
        feedback: 'new separately approved synthetic request'
      })
    )
    assert.equal(distinct.ok, true)
    assert.equal(x.h.received.length, 2)
    assert.equal(x.h.dialogs.length, 2)
  } finally {
    await x.close()
  }
})

test('profile switch while original native approval is pending cannot dispatch elsewhere', async (t) => {
  const x = await actual(profile(t), { holdDialog: true })
  try {
    const pending = x.callFeedback(feedback())
    await waitFor(() => typeof x.h.releaseDialog === 'function')
    x.h.dir = profile(t)
    x.h.releaseDialog()
    assert.equal((await pending).ok, false)
    assert.equal(x.h.received.length, 0)
  } finally {
    if (x.h.releaseDialog) x.h.releaseDialog()
    await x.close()
  }
})

test('a copied identical crash text cannot be replayed via ordinary feedback after unknown', async (t) => {
  const x = await actual(profile(t), { status: 503 })
  try {
    const first = await x.callCrash(crash({ reportId: x.captured.id }))
    assert.equal(first.deliveryState, 'unknown')
    assert.equal(x.h.received.length, 1)
    const original = JSON.parse(x.h.received[0].body)
    assert.equal(original.submissionType, 'crash')
    assert.equal(typeof original.feedback, 'string')
    const replay = await x.callFeedback(
      feedback({ feedback: original.feedback, submissionId: randomUUID() })
    )
    assert.equal(replay.deliveryState, 'unknown')
    assert.equal(x.h.received.length, 1)
    assert.equal(x.h.dialogs.length, 1)
  } finally {
    await x.close()
  }
})

test('native cancellation is not admission: local copy remains usable and one later fresh approval may send', async (t) => {
  const x = await actual(profile(t))
  try {
    x.h.response = 0
    const args = crash({ reportId: x.captured.id })
    const before = await x.callCrash(args)
    assert.equal(before.deliveryState, 'not-sent')
    assert.equal(x.h.received.length, 0)
    const copied = await x.h.handlers.get('crashReports:copyLatestDiagnostics')(
      {},
      { reportId: x.captured.id }
    )
    assert.equal(copied.ok, true)
    assert.equal(x.h.copied.length, 1)
    assert.match(x.h.copied[0], /Crash report/i)
    x.h.response = 1
    assert.equal((await x.callCrash(args)).ok, true)
    assert.equal(x.h.received.length, 1)
    assert.equal(x.h.dialogs.length, 2)
  } finally {
    await x.close()
  }
})

test('prior confirmed manual draft cannot acknowledge a new draft, new attachments or identity', async (t) => {
  const x = await actual(profile(t))
  try {
    const original = feedback({
      submissionId: randomUUID(),
      images: [{ contentType: 'image/png', data: new Uint8Array([1, 2, 3]) }]
    })
    assert.equal((await x.callFeedback(original)).ok, true)
    assert.equal(x.h.received.length, 1)
    const exact = await x.callFeedback(original)
    assert.equal(exact.ok, true)
    assert.equal(exact.alreadySubmitted, true)
    const collisions = [
      { ...original, submissionId: randomUUID() },
      { ...original, images: [{ contentType: 'image/png', data: new Uint8Array([1, 2, 4]) }] },
      { ...original, submitAnonymously: false, githubLogin: 'different-account' }
    ]
    for (const collision of collisions) {
      const result = await x.callFeedback(collision)
      assert.equal(result.ok, false, 'new payload/draft was never acknowledged')
      assert.equal(result.deliveryState, 'unknown')
    }
    assert.equal(x.h.received.length, 1, 'no duplicate physical request')
    assert.equal(x.h.dialogs.length, 1)
  } finally {
    await x.close()
  }
})

test('accepted crash original does not acknowledge copied ordinary feedback or edited captured payload', async (t) => {
  const x = await actual(profile(t))
  try {
    const original = crash({ reportId: x.captured.id })
    assert.equal((await x.callCrash(original)).ok, true)
    assert.equal(x.h.received.length, 1)
    const exact = await x.callCrash(original)
    assert.equal(exact.ok, true, 'exact original with changed local sent status may be recognized')
    assert.equal(exact.alreadySubmitted, true)
    const body = JSON.parse(x.h.received[0].body)
    const copied = await x.callFeedback(
      feedback({ feedback: body.feedback, submissionId: randomUUID() })
    )
    assert.equal(copied.ok, false, 'different lane cannot inherit captured acknowledgement')
    assert.equal(copied.deliveryState, 'unknown')
    const edited = await x.callCrash({ ...original, notes: 'a materially revised report' })
    assert.equal(edited.ok, false, 'local sent status does not acknowledge changed notes')
    assert.equal(edited.deliveryState, 'unknown')
    assert.equal(x.h.received.length, 1)
    assert.equal(x.h.dialogs.length, 1)
  } finally {
    await x.close()
  }
})

test('legacy local sent flag without exact persisted payload cannot acknowledge a new draft', async (t) => {
  const old = { ...report(), status: 'sent' }
  const x = await actual(profile(t), { report: old })
  try {
    const result = await x.callCrash(crash({ reportId: old.id, notes: 'new unacknowledged note' }))
    assert.equal(result.ok, false)
    assert.equal(result.deliveryState, 'unknown')
    assert.equal(x.h.received.length, 0)
    assert.equal(x.h.dialogs.length, 0)
  } finally {
    await x.close()
  }
})

test('known original with actual logs cannot be acknowledged again by recollecting different bytes', async (t) => {
  const x = await actual(profile(t), { diagnostics: true })
  try {
    const args = crash({ reportId: x.captured.id, includeDiagnosticLogs: true })
    assert.equal((await x.callCrash(args)).ok, true)
    assert.equal(x.h.received.length, 1)
    assert.equal(x.h.diagnosticCollections, 1)
    const result = await x.callCrash(args)
    assert.equal(result.ok, false)
    assert.equal(result.deliveryState, 'unknown')
    assert.equal(x.h.diagnosticCollections, 1, 'do not recollect or reinterpret prior log payload')
    assert.equal(x.h.received.length, 1)
    assert.equal(x.h.dialogs.length, 1)
  } finally {
    await x.close()
  }
})
