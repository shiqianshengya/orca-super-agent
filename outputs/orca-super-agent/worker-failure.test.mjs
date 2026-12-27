import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Controller, Store } from './controller.mjs';
import { Codex } from './codex.mjs';
import { Orca } from './orca.mjs';

const config = { projectPath: process.cwd(), repoId: 'fixture', orcaRunId: 'run_fixture',
  orcaCoordinatorHandle: 'term_previous' };
const worktreeId = 'fixture::' + config.projectPath;
const supervisedRun = () => ({
  kind: 'supervised', orcaRunId: config.orcaRunId, dispatchId: 'ctx_fixture', handle: 'structworker_fixture',
  taskId: 'A-001', version: 1, attempt: 1, sessionId: 'orca_session_id:fixture',
});

function temporary(t, close) {
  const dataDir = mkdtempSync(join(tmpdir(), 'orca-worker-failure-'));
  t.after(() => {
    try { close?.(); }
    finally { rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }); }
  });
  return dataDir;
}

function temporaryQueue(t) {
  const connections = [];
  function close() {
    while (connections.length) connections.pop().close();
  }
  const dataDir = temporary(t, close);
  function open() {
    const db = new Store(dataDir);
    connections.push(db);
    return db;
  }
  return { dataDir, open, restart() { close(); return open(); } };
}

async function runTick(settings, store, executor) {
  const controller = new Controller(settings, store, executor);
  controller.start();
  try { await controller.tick(); }
  finally { controller.close(); }
}

function assertFields(actual, expected) {
  for (const [field, value] of Object.entries(expected)) assert.equal(actual[field], value, field);
}

const fakeCli = (respond) => (_exe, args, _options, callback) => {
  try {
    const response = respond(args);
    callback(null, JSON.stringify(response?.ok === false ? response :
      { ok: true, result: response, _meta: { runtimeId: 'fresh-runtime' } }));
  } catch (error) { callback(error, ''); }
};

// Orca publishes a status row, then an escalation with automatic continuation.
function limitedChat(run, provider, reset, options = {}) {
  const error = provider + ' hit its usage limit.';
  const payload = { taskId: 'task_fixture', dispatchId: run.dispatchId, handle: run.handle,
    sessionId: 'fixture', agent: provider.toLowerCase(), turnOutcome: 'failure', failureKind: 'usageLimitReached',
    resetsAt: reset, continuesAt: reset, orcaContinues: true, ...options.payload };
  const message = { type: 'escalation', run_id: run.orcaRunId, from_handle: run.handle,
    id: 'notice', ...options.mail, payload: options.json ? JSON.stringify(payload) : payload };
  return new Orca(config, { execute: fakeCli(([, command, address]) => {
    switch (command) {
      case 'worker-show': return { dispatch: { id: run.dispatchId, runId: run.orcaRunId,
        taskId: 'task_fixture', status: options.stopped ? 'failed' : 'dispatched' },
        worker: { dispatchId: run.dispatchId, orcaSessionId: 'fixture', state: options.stopped ? 'stopped' : 'ready',
          stage: options.stopped ? 'process_stopped' : 'input_accepted' }, projection: { stage: { activity: 'idle' } } };
      case 'show': return { places: [{ state: options.location ?? 'idle' }] };
      case 'read': return { state: options.readState, orcaSessionId: address, entries: options.entries ??
        [{ kind: 'message', role: 'user', text: 'task' }, { kind: 'error', text: error }] };
      case 'worker-read': return { dispatchId: run.dispatchId, source: 'transcript', sourceExact: true, transcript: { messages: [] } };
      case 'inbox': return { messages: options.noMail ? [] : [message] };
      case 'worker-stop': return options.stop?.();
      default: throw Error('unexpected command ' + command);
    }
  }) });
}

test('status and escalation bind the quota to the failed turn and reset time', async () => {
  const run = supervisedRun();
  const reset = new Date(Date.now() + 7200000).toISOString();
  for (const provider of ['Codex', 'Antigravity']) for (const json of [false, true]) for (const readState of [undefined, 'done']) {
    const text = provider + ' hit its usage limit.';
    for (const entry of [{ kind: 'error', text }, { kind: 'message', role: 'system', text }, { kind: 'status', text }]) {
      const result = await limitedChat(run, provider, reset, { json, readState, entries: [entry] }).inspect(run);
      assert.equal(result.quota, true);
      assert.equal(result.quotaStop, true);
      assert.equal(result.retryAt, Date.parse(reset));
      assert.equal(result.dispatchId, run.dispatchId);
      const delayed = await limitedChat(run, provider, reset, { noMail: true, entries: [entry] }).inspect(run);
      assert.equal(delayed.quotaStop, true);
    }
  }
});

test('quota mail cannot cross identities or revive a historical error in ordinary conversation', async () => {
  const run = supervisedRun();
  const reset = new Date(Date.now() + 7200000).toISOString();
  for (const options of [{ payload: { sessionId: 'other' } }, { payload: { taskId: 'other' } },
    { payload: { dispatchId: 'other' } }, { payload: { handle: 'other' } }, { mail: { run_id: 'other' } },
    { mail: { from_handle: 'other' } }, { payload: { failureKind: 'other' } }, { payload: { turnOutcome: 'success' } }]) {
    const result = await limitedChat(run, 'Codex', reset, options).inspect(run);
    assert.equal(result.retryAt, undefined);
  }
  const limit = { kind: 'error', text: 'Individual quota reached.' };
  for (const entries of [[limit, { kind: 'message', role: 'user', text: 'resume' }],
    [limit, { kind: 'message', role: 'assistant', text: 'all done' }],
    [{ kind: 'message', role: 'assistant', text: 'The previous session said Individual quota reached.' }],
    [{ kind: 'tool', text: limit.text }], [{ kind: 'message', role: 'user', text: limit.text }]]) {
    const result = await limitedChat(run, 'Codex', reset, { entries }).inspect(run);
    assert.ok(!result.quota && !result.quotaStop);
  }
  for (const location of ['working', 'waiting', 'blocked']) {
    assert.equal((await limitedChat(run, 'Codex', reset, { location }).inspect(run)).state, 'running');
  }
});

test('quota stop and delayed evidence recover exactly once across concurrent observers and restart', async t => {
  const workers = JSON.parse(readFileSync(new URL('./models.example.json', import.meta.url))).workers;
  for (const provider of ['Codex', 'Antigravity']) for (const loseStop of [false, true]) {
    const dataDir = temporary(t);
    const settings = { ...config, dataDir, workers, maxParallel: 1, maxAttempts: 8, quotaCooldownMs: 86400000 };
    const initial = new Store(dataDir);
    const run = supervisedRun();
    const workerId = provider === 'Codex' ? 'sol-implement' : 'gemini-frontend';
    const family = workers.find(w => w.id === workerId).family;
    const reset = new Date(Date.now() + 7200000).toISOString();
    const stopped = { dispatchId: run.dispatchId, state: 'stopped', processAction: 'closed_agent_terminal' };
    let stops = 0;
    const adapter = limitedChat(run, provider, reset, { stop: () => {
      stops++;
      return loseStop ? { ...stopped, state: 'stopping' } : stopped;
    } });
    const peer = new Store(dataDir);
    let acceptance;
    const evidence = { version: 1, attempt: 0, summary: 'preserve checks' };
    try {
      const task = initial.create('修改前端 CSS');
      initial.change(task.id, { run, runVersion: 1, attempt: 1, workerId, worktreeId, worktreePath: config.projectPath,
        phase: 'implement', state: 'report_pending', workerReceipt: { attempt: 1, version: 1, unconfirmed: true,
          receivedAt: new Date().toISOString() }, evidence });
      const snapshot = initial.get(task.id);
      acceptance = snapshot.acceptance;
      await Promise.all([initial, peer].map(db => new Controller(settings, db, adapter).observe(snapshot)));
      assert.equal(stops, 1);
      assert.equal(initial.history(task.id, 10, 'worker_reassign').length, loseStop ? 0 : 1);
      if (loseStop) assert.equal(initial.get(task.id).run.dispatchId, run.dispatchId);
    } finally { initial.close(); peer.close(); }
    const reopened = new Store(dataDir);
    try {
      const launches = [];
      const recovered = limitedChat(run, provider, reset, { stopped: true, entries: [] });
      const executor = {
        inspect: async active => active.dispatchId === run.dispatchId
          ? recovered.inspect(active) : { state: 'running' },
        launch: async input => {
          launches.push(input);
          return { ...run, dispatchId: 'new', attempt: input.attempt, worktreeId };
        },
      };
      await runTick(settings, reopened, executor);
      await runTick(settings, reopened, executor);
      const next = reopened.get(run.taskId);
      assert.equal(launches.length, 1);
      assert.equal(reopened.history(next.id, 10, 'worker_reassign').length, 1);
      assert.equal(reopened.quotaPaused(family), true);
      assert.equal(reopened.statement('SELECT until_ms FROM quota_pauses WHERE provider=?').get(family).until_ms, Date.parse(reset));
      assert.notEqual(next.workerId, workerId);
      assertFields(next, { version: 1, attempt: 2, phase: 'implement', worktreeId });
      assert.deepEqual(next.evidence, evidence);
      assert.deepEqual(next.acceptance, acceptance);
      assert.deepEqual(launches[0].task.acceptance, acceptance);
    } finally { reopened.close(); }
  }
});

test('quota withdrawal rechecks the current chat before stopping a native continuation', async () => {
  const run = supervisedRun();
  for (const location of ['working', 'waiting', 'blocked', 'idle']) {
    let stops = 0;
    const options = { stop: () => { stops++; } };
    const adapter = limitedChat(run, 'Codex', null, options);
    const observed = await adapter.inspect(run);
    options.location = location;
    options.entries = [{ kind: 'message', role: 'assistant', text: 'resumed' }];
    const receipt = await adapter.stop(run, { quotaSession: observed.sessionId });
    assert.equal(stops, 0);
    assert.equal(receipt.confirmed, false);
  }
});

test('exhausted fallback pools wake at the first eligible reset without spending attempts while waiting', async t => {
  const start = Date.now();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  const workers = [
    { id: 'a', agent: 'a', roles: ['implement'] },
    { id: 'b', agent: 'b', roles: ['implement'] },
    { id: 'reader', agent: 'reader', roles: ['investigate'], readOnly: true },
    { id: 'disabled', agent: 'disabled', roles: ['implement'], enabled: false },
  ];
  for (const first of ['a', 'b']) for (const edit of [false, true]) {
    clock = start;
    const settings = { ...config, workers, maxParallel: 1, maxAttempts: 4 };
    const dataDir = temporary(t);
    const initial = new Store(dataDir);
    const starts = [];
    const executor = {
      async inspect() { return { state: 'running' }; },
      async launch({ task, worker }) { starts.push(worker.id); return { sessionId: task.id, worktreeId }; },
    };
    let id;
    try {
      id = initial.create('修改代码').id;
      initial.change(id, { retryPhase: 'implement', phase: 'implement', worktreeId, attempt: 2, attemptsThisVersion: 2 });
      for (const { id: name } of workers) initial.pauseQuota(name, start + (name === first ? 5000 : name === 'reader' ? 1000 : 9000));
      await runTick(settings, initial, executor);
      assertFields(initial.get(id), { state: 'queued', quotaRetryAt: start + 5000, attempt: 2 });
    } finally { initial.close(); }
    const db = new Store(dataDir);
    try {
      for (const ms of [0, 1000, 4999]) {
        clock = start + ms;
        await runTick(settings, db, executor);
      }
      assert.equal(db.history(id, 10, 'routing').length, 1);
      assert.equal(db.history(id, 10, 'budget_reserved').length, 0);
      assert.deepEqual(starts, []);
      if (edit) {
        db.update(id, '变更要求');
        assert.equal(db.get(id).quotaRetryAt, undefined);
        continue;
      }
      clock = start + 5000;
      await runTick(settings, db, executor);
      await runTick(settings, db, executor);
      assert.deepEqual(starts, [first]);
      assertFields(db.get(id), { state: 'running', attempt: 3, worktreeId, quotaRetryAt: undefined });
    } finally { db.close(); }
  }
});

test('provider rejections bind only to the current failed chat even when state is missing', async () => {
  const supervised = supervisedRun();
  const direct = { ...supervised, kind: 'chat', dispatchId: undefined };
  for (const run of [direct, supervised]) {
    for (const readState of [undefined, 'done']) {
      for (const word of ['document-term', 'quota exceeded', 'usageLimitReached', '额度不足']) {
        const prefix = word === 'usageLimitReached' ? 'Internal error: turn failed: ' : '';
        const text = word === '额度不足' ? '请求触发内容安全策略（额度不足），已被拦截。'
          : prefix + 'user sensitive words detected: ' + word + ' (request id: fixture)';
        const failure = { kind: 'error', text };
        const inspect = (entries, options) => limitedChat(run, 'fixture', null, { entries, readState, ...options }).inspect(run);
        const result = await inspect([failure]);
        assert.equal(result.providerRejected, true);
        assert.equal(result.state, 'idle');
        assert.ok(!result.quota && !result.quotaStop && !result.detail?.includes(word));
        for (const entries of [[{ kind: 'tool', text }], [{ ...failure, shortened: true }],
          ...['user', 'assistant'].map(role => [failure, { kind: 'message', role, text }])]) {
          const other = await inspect(entries);
          assert.ok(!other.providerRejected && !other.quotaStop);
        }
        const active = await inspect([failure], { location: 'working' });
        assert.equal(active.state, 'running');
        assert.ok(!active.providerRejected);
      }
    }
  }
});

test('provider rejection survives restart without quota pause, duplicate work or lost evidence', async t => {
  const workers = JSON.parse(readFileSync(new URL('./models.example.json', import.meta.url))).workers;
  for (const supervised of [false, true]) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const settings = { ...config, workers, dataDir: queue.dataDir, maxParallel: 1, maxAttempts: 8 };
    const run = supervisedRun();
    if (!supervised) Object.assign(run, { kind: 'chat', dispatchId: undefined });
    const text = 'user sensitive words detected: quota exceeded (request id: private-marker)';
    const executor = limitedChat(run, 'fixture', null, { entries: [{ kind: 'error', text }] });
    const task = db.create('Check a document');
    db.change(task.id, { run, runVersion: 1, attempt: 1, workerId: workers[0].id, worktreeId,
      worktreePath: config.projectPath, phase: 'implement', state: 'running', evidence: { summary: 'retain' } });
    const original = db.get(task.id);
    await Promise.all([db, queue.open()].map(store => new Controller(settings, store, executor).observe(original)));
    assert.equal(db.get(task.id).workerReceipt?.providerRejected, true);
    db.change(task.id, current => { current.workerReceipt.receivedAt = new Date(Date.now() - 60000).toISOString(); });
    const reopened = queue.restart();
    await runTick(settings, reopened, executor);
    await runTick(settings, reopened, executor);
    const after = reopened.get(task.id);
    assertFields(after, { state: 'needs_input', attempt: 1, version: 1, worktreePath: original.worktreePath });
    assert.deepEqual(after.acceptance, original.acceptance);
    assert.deepEqual(after.evidence, original.evidence);
    assert.match(after.detail, /模型服务拒绝/);
    assert.ok(!JSON.stringify(after).includes('private-marker'));
    assert.equal(reopened.history(task.id, 5, 'worker_reassign').length, 0);
    assert.equal(reopened.history(task.id, 5, 'worker_completion_received').length, 1);
    assert.equal(reopened.statement('SELECT count(*) AS n FROM quota_pauses').get().n, 0);
    if (supervised) assert.equal(after.lateReport.run.dispatchId, run.dispatchId);
  }
});

test('provider rejection yields to a verified late report and ignores mismatched sessions', async t => {
  const run = supervisedRun();
  const entries = [{ kind: 'error', text: 'user sensitive words detected: document-term' }];
  const adapter = limitedChat(run, 'fixture', null, { entries });
  const wrong = await adapter.inspect({ ...run, sessionId: 'orca_session_id:different' });
  assert.equal(wrong.state, 'unknown');
  assert.ok(!wrong.providerRejected);
  const db = temporaryQueue(t).open();
  const task = db.create('Review a document');
  db.change(task.id, { run, runVersion: 1, attempt: 1, workerId: 'reader', worktreeId,
    worktreePath: config.projectPath, phase: 'investigate', state: 'running' });
  const settings = { ...config, workers: [{ id: 'reader', agent: 'dsh' }] };
  await new Controller(settings, db, adapter).observe(db.get(task.id));
  assert.equal(db.get(task.id).state, 'report_pending');
  const report = { taskId: task.id, attempt: 1, version: 1, outcome: 'success', summary: 'delayed' };
  const success = limitedChat(run, 'fixture', null, { readState: 'done', entries: [
    ...entries, { kind: 'message', role: 'assistant', text: 'SUPER_AGENT_REPORT\n' + JSON.stringify(report) },
  ] });
  await new Controller(settings, db, success).observe(db.get(task.id));
  assert.equal(db.get(task.id).evidence?.summary, 'delayed');
  assert.equal(db.history(task.id, 5, 'worker_reassign').length, 0);
});

// Exercise both direct transports with the real helper and a local executable.
// Count a write separately from read-only investigation or independent review.
async function directResult(t, kind, patch, status = {}, exitCode = 0) {
  const queue = temporaryQueue(t);
  const db = queue.open();
  const { dataDir } = queue;
  const workers = ['first', 'backup'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] }));
  const settings = { projectPath: dataDir, dataDir, workers, maxParallel: 1, maxAttempts: 8 };
  const { id } = db.create('Update a local fixture');
  const key = createHash('sha256').update(JSON.stringify([id, 1, 1])).digest('hex').slice(0, 24);
  const runDir = join(dataDir, 'runs', key);
  const run = { kind, taskId: id, version: 1, attempt: 1, workerId: 'first', sessionId: 'fixture', runDir };
  const acceptance = [{ id: 'C1', text: 'One write per task' }];
  const task = db.change(id, { run, runVersion: 1, attempt: 1, workerId: 'first', phase: 'implement', state: 'running',
    worktreeId: 'fixture', worktreePath: dataDir, acceptance });
  mkdirSync(runDir, { recursive: true });
  const report = { taskId: id, version: 1, attempt: 1, outcome: 'success', summary: 'done', ...patch };
  const input = patch === null ? '' : 'SUPER_AGENT_REPORT\n' + JSON.stringify(report);
  const args = ['-e', [
    "const fs = require('node:fs');",
    "const text = fs.readFileSync(0, 'utf8');",
    "if (text) fs.appendFileSync('writes.txt', 'x');",
    kind === 'direct-peer' ? 'process.stdout.write(text);' : "fs.writeFileSync('last-message.txt', text);",
    'process.exitCode = ' + exitCode + ';',
  ].join('\n')];
  writeFileSync(join(runDir, 'request.json'), JSON.stringify({ binary: process.execPath, args, prompt: input,
    directory: runDir, timeout: 15000, time: Date.now() }));
  writeFileSync(join(runDir, 'writes.txt'), '');
  execFileSync(process.execPath, [fileURLToPath(new URL('./codex.mjs', import.meta.url)), '--run', runDir],
    { windowsHide: true, timeout: 20000 });
  assert.equal(JSON.parse(readFileSync(join(runDir, 'result.json'))).code, exitCode);
  const adapter = new Codex(settings);
  const observed = { ...await adapter.inspect(run), ...status };
  const phases = [];
  const executor = {
    inspect: async () => observed,
    launch: async ({ task, worker, attempt }) => {
      phases.push(task.phase);
      if (task.phase === 'implement') appendFileSync(join(runDir, 'writes.txt'), 'x');
      return { ...run, workerId: worker.id, sessionId: 'next', attempt, worktreeId: task.worktreeId, worktreePath: dataDir };
    },
  };
  await Promise.all([db, queue.open()].map(store => new Controller(settings, store, executor).observe(task)));
  const state = db.get(id).state;
  const reopened = queue.restart();
  await runTick(settings, reopened, executor);
  const after = reopened.get(id);
  assert.deepEqual(after.acceptance, acceptance);
  assert.equal(after.worktreePath, dataDir);
  const events = kind => reopened.history(id, 10, kind).map(item => item.payload);
  const reports = events('worker_report');
  if (observed.report && !observed.quota) {
    assert.equal(after.evidence.summary, report.summary);
    assert.equal(after.evidence.outcome, observed.report.outcome);
    assert.deepEqual(after.evidence.files, report.files ?? []);
  }
  const snapshot = { transport: observed.state, state, after: after.state, reports: reports.length,
    attempt: reports[0]?.attempt, invalid: events('invalid_worker_report').length,
    quota: reopened.quotaPaused('first'), reassign: events('worker_reassign').map(item => item.reason), phases,
    writes: readFileSync(join(runDir, 'writes.txt'), 'utf8').length };
  t.diagnostic(JSON.stringify({ kind, patch, ...snapshot }));
  return snapshot;
}

for (const kind of ['direct-codex', 'direct-peer']) {
  test(kind + ' nonzero exit after producing output cannot replay or accept a partial report', async t => {
    for (const patch of [{ outcome: 'success' }, { outcome: 'invalid', quota: false }]) {
      const result = await directResult(t, kind, patch, {}, 19);
      assert.deepEqual(result, { transport: 'exited', state: 'needs_input', after: 'needs_input',
        reports: 0, attempt: undefined, invalid: 1, quota: false, reassign: [], phases: [], writes: 1 });
    }
  });

  test(kind + ' invalid successful exits never repeat side effects, canonical legacy attempts stay compatible', async t => {
    const cases = [{ outcome: undefined }, { outcome: 'invalid' }, { summary: '' }, { summary: '  ' },
      { attempt: '01' }, { question: {} }, { attempt: '1' }, { attempt: '1', outcome: 'succeeded' }];
    const results = [];
    for (const patch of cases) results.push(await directResult(t, kind, patch));
    for (const [i, result] of results.entries()) {
      const valid = i >= 6;
      assert.deepEqual(result, { transport: valid ? 'idle' : 'exited', state: valid ? 'queued' : 'needs_input',
        after: valid ? 'running' : 'needs_input', reports: Number(valid), attempt: valid ? 1 : undefined,
        invalid: Number(!valid), quota: false, reassign: [], phases: valid ? ['verify'] : [], writes: 1 });
    }
  });
}

test('business quota text retains evidence while a simulated transport quota fails over once', async t => {
  const cases = [
    [{ outcome: 'failed', summary: 'The tested product returned usage limit reached after the write.' }],
    [{ outcome: 'blocked', summary: '被测商品提示额度不足，请核对订单。', question: 'Which fixture?' }],
    [{ outcome: 'failed', summary: 'quota exceeded', files: ['writes.txt'] }],
    [{ outcome: 'failed', summary: 'Codex hit its session limit.' }],
    [{ outcome: 'failed', summary: 'business failure' }, { detail: 'Product quota exceeded' }],
    [{ outcome: 'failed', summary: 'quota exceeded' }],
    [null, { quota: true, detail: 'Codex hit its usage limit.' }],
  ];
  const results = [];
  for (const args of cases) results.push(await directResult(t, 'direct-codex', ...args));
  for (const [i, result] of results.entries()) {
    const [patch] = cases[i];
    const provider = patch === null;
    assert.equal(result.quota, provider);
    assert.equal(result.reports, provider ? 0 : 1);
    assert.deepEqual(result.reassign, provider ? ['provider_quota'] : []);
    assert.deepEqual(result.phases, provider ? ['implement'] : patch.question ? [] : ['investigate']);
    assert.equal(result.writes, 1);
  }
});

test('legacy quota replay requires a positive flag and no veto, even after reopen', async t => {
  for (const transport of [undefined, false, true]) for (const envelope of ['none', undefined, false, true]) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const { id } = db.create('Apply a single update');
    const workers = ['first', 'backup'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] }));
    const settings = { projectPath: queue.dataDir, dataDir: queue.dataDir, workers, maxParallel: 1, maxAttempts: 8 };
    const run = { taskId: id, version: 1, attempt: 1, workerId: 'first', sessionId: 'original' };
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1,
      workerId: 'first', worktreeId: 'fixture', worktreePath: queue.dataDir, acceptance: [{ id: 'C1', text: 'One write' }] });
    const observed = { state: 'exited' };
    if (transport !== undefined) observed.quota = transport;
    if (envelope === 'none') observed.detail = 'quota exceeded';
    else {
      observed.report = { taskId: id, version: 1, attempt: 1, outcome: 'failed', summary: 'quota exceeded' };
      if (envelope !== undefined) observed.report.quota = envelope;
    }
    const flags = [transport, envelope];
    const replay = flags.includes(true) && !flags.includes(false);
    const writes = join(queue.dataDir, 'writes.txt');
    writeFileSync(writes, replay ? '' : 'x');
    const launches = [];
    const executor = {
      inspect: async receipt => receipt.sessionId === 'original' ? observed : { state: 'running' },
      launch: async ({ task, worker, attempt }) => {
        launches.push([worker.id, task.phase, attempt]);
        if (task.phase === 'implement') appendFileSync(writes, 'x');
        return { ...run, workerId: worker.id, attempt, sessionId: 'fallback', worktreeId: task.worktreeId, worktreePath: queue.dataDir };
      },
    };
    await Promise.all([db, queue.open()].map(store => new Controller(settings, store, executor).observe(task)));
    for (let i = 0; i < 2; i++) {
      const reopened = queue.restart();
      await runTick(settings, reopened, executor);
      const after = reopened.get(id);
      assert.equal(after.state, replay ? 'running' : 'needs_input');
      assert.equal(after.attempt, replay ? 2 : 1);
      assert.deepEqual(after.acceptance, task.acceptance);
      assert.equal(after.worktreePath, task.worktreePath);
      assert.equal(reopened.quotaPaused('first'), replay);
      const reports = reopened.history(id, 5, 'worker_report');
      assert.equal(reports.length, Number(Boolean(observed.report)));
      if (observed.report) {
        assert.equal(Boolean(reports[0].payload.quota), replay);
        if (!replay) assert.equal(after.evidence.summary, observed.report.summary);
      }
      assert.equal(reopened.history(id, 5, 'quota_unconfirmed').length, Number(!replay));
      assert.deepEqual(reopened.history(id, 5, 'worker_reassign').map(e => e.payload.reason), replay ? ['provider_quota'] : []);
      assert.deepEqual(launches, replay ? [['backup', 'implement', 2]] : []);
      assert.equal(readFileSync(writes, 'utf8'), 'x');
    }
  }
});

test('invalid legacy envelopes block both quota and missing-report replays', async t => {
  const run = { taskId: 'A-001', version: 1, attempt: 1, sessionId: 'orca_session_id:fixture' };
  const bad = { ...run, outcome: 'invalid', summary: 'quota exceeded', quota: false };
  const inspect = (text, error) => new Orca(config, { execute: fakeCli(([, command]) => command === 'show'
    ? { places: [{ state: 'idle' }] }
    : { state: 'done', orcaSessionId: run.sessionId, entries: [{ kind: 'message', role: 'assistant', text }], error }) }).inspect(run);
  const transport = { code: 'insufficient_quota' };
  const text = 'SUPER_AGENT_REPORT\n' + JSON.stringify(bad);
  const invalid = await inspect(text, transport);
  assert.equal(invalid.invalidReport, true);
  assert.equal((await inspect(text)).invalidReport, true);
  assert.equal((await inspect('quota exceeded')).detail, 'quota exceeded');
  assert.equal((await inspect('', transport)).quota, true);
  for (const observation of [invalid, { report: bad }, { report: bad, invalidReport: true }, { invalidReport: true },
    { report: { ...bad, quota: undefined } }, { report: { ...bad, outcome: 'failed', attempt: '1' } }]) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const { id } = db.create('Apply a single update');
    assert.equal(id, run.taskId);
    const workers = ['first', 'backup'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] }));
    const settings = { dataDir: queue.dataDir, workers, maxParallel: 1, maxAttempts: 8 };
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1,
      workerId: 'first', worktreeId: 'fixture', worktreePath: queue.dataDir });
    const writes = join(queue.dataDir, 'writes.txt');
    writeFileSync(writes, 'x');
    const executor = { inspect: async () => ({ state: 'exited', quota: true, ...observation }),
      launch: async () => appendFileSync(writes, 'x') };
    await new Controller(settings, db, executor).observe(task);
    const reopened = queue.restart();
    await runTick(settings, reopened, executor);
    assertFields(reopened.get(id), { state: 'needs_input', attempt: 1 });
    assert.equal(reopened.quotaPaused('first'), false);
    assert.equal(reopened.history(id, 5, 'invalid_worker_report').length, 1);
    assert.equal(reopened.history(id, 5, 'worker_report').length, 0);
    assert.equal(reopened.history(id, 5, 'worker_reassign').length, 0);
    assert.equal(readFileSync(writes, 'utf8'), 'x');
  }
});

test('a session limit is a quota signal on a bound provider status only', async () => {
  const run = supervisedRun();
  const text = 'Codex hit its session limit.';
  for (const entry of [{ kind: 'error', text }, { kind: 'status', text }, { kind: 'message', role: 'assistant', text },
    { kind: 'tool', text }, { kind: 'status', text: 'Example: ' + text }]) {
    const result = await limitedChat(run, 'Codex', null, { entries: [entry] }).inspect(run);
    assert.equal(Boolean(result.quotaStop), ['error', 'status'].includes(entry.kind) && entry.text === text);
  }
});

function cancellation(t) {
  const queue = temporaryQueue(t);
  const db = queue.open();
  const task = db.create('Cancel before next write');
  const run = supervisedRun();
  const settings = { ...config, dataDir: queue.dataDir, workers: [], maxParallel: 1 };
  db.change(task.id, { state: 'running', phase: 'implement', workerId: 'worker', run, runVersion: 1, attempt: 1,
    worktreePath: queue.dataDir, worktreeId: 'fixture', launchToken: 'launch' });
  db.cancel(task.id);
  const calls = [];
  const effects = join(queue.dataDir, 'effects');
  writeFileSync(effects, '');
  let running = true;
  const executor = {
    inspect: async () => ({ state: running ? 'running' : 'exited', sessionId: run.sessionId, dispatchId: run.dispatchId }),
    stop: async target => {
      calls.push(target.dispatchId);
      assert.deepEqual(target, run);
      running = false;
      return { confirmed: true, dispatchId: run.dispatchId };
    },
  };
  function sample(store, name) {
    if (running) appendFileSync(effects, 'x');
    const count = kind => store.history(task.id, 20, kind).length;
    const result = { state: store.get(task.id).state, calls, writes: readFileSync(effects).length,
      requests: count('stop_requested'), confirmed: count('stop_confirmed'), reports: count('worker_report'),
      reassign: count('worker_reassign'), launches: count('launched') };
    t.diagnostic(JSON.stringify({ name, ...result }));
    return result;
  }
  return { db, queue, run, settings, executor, calls, sample, finish() { running = false; } };
}

// Exit just after SQLite commits but before the adapter can be called.
async function crashBeforeStop(module, dir, id) {
  const { Controller, Store } = await import(module);
  const db = new Store(dir);
  const controller = new Controller({}, db, { inspect: async () => ({ state: 'running' }), stop: () => process.exit(71) });
  controller.start();
  const change = db.change.bind(db);
  db.change = (...args) => {
    const task = change(...args);
    if (args[2] === 'stop_requested' && task) process.exit(72);
    return task;
  };
  await controller.observe(db.get(id));
}

test('cancel recovery after process death between durable intent and stop', async t => {
  const { queue, run, settings, executor, sample } = cancellation(t);
  const args = [new URL('./controller.mjs', import.meta.url).href, queue.dataDir, run.taskId];
  const script = `await (${crashBeforeStop.toString()})(...${JSON.stringify(args)})`;
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', script],
    { windowsHide: true, timeout: 15000 }), { status: 72 });
  const reopened = queue.restart();
  assert.equal(reopened.get(run.taskId).state, 'cancel_pending');
  assert.equal(reopened.history(run.taskId, 10, 'stop_requested').length, 1);
  reopened.cancel(run.taskId);
  await runTick(settings, reopened, executor);
  await runTick(settings, reopened, executor);
  assert.deepEqual(sample(reopened, 'before-stop'), { state: 'cancelled', calls: [run.dispatchId], writes: 0,
    requests: 2, confirmed: 1, reports: 0, reassign: 0, launches: 0 });
});

for (const mode of ['throw', 'unconfirmed', 'lost-reply', 'late-report']) {
  test('cancel recovery with ' + mode + ' rechecks the original dispatch across observers and restart', async t => {
    const { db, queue, run, settings, executor, calls, sample, finish } = cancellation(t);
    const stop = executor.stop;
    const completed = mode === 'lost-reply' || mode === 'late-report';
    executor.stop = async target => {
      if (calls.length) return stop(target);
      assert.deepEqual(target, run);
      calls.push(target.dispatchId);
      if (mode === 'lost-reply') finish();
      if (mode === 'throw' || mode === 'lost-reply') throw Error('temporary transport failure');
      return { confirmed: false };
    };
    async function race(store) {
      const snapshot = store.get(run.taskId);
      await Promise.all([store, queue.open()].map(connection => new Controller(settings, connection, executor).observe(snapshot)));
    }
    await new Controller(settings, db, executor).observe(db.get(run.taskId));
    assert.equal(db.get(run.taskId).state, 'cancel_pending');
    assert.equal(calls.length, 1);
    if (mode === 'late-report') {
      finish();
      executor.inspect = async () => ({ state: 'idle', dispatchId: run.dispatchId, sessionId: run.sessionId,
        report: { taskId: run.taskId, version: 1, attempt: 1, outcome: 'success', summary: 'finished during cancellation' } });
    }
    const reopened = queue.restart();
    await race(reopened);
    assert.equal(calls.length, 1);
    // Advance only this fixture's retry deadline, never sleep or change the system clock.
    reopened.change(run.taskId, task => { if (task.stopRequest) task.stopRequest.retryAt = 0; });
    await race(reopened);
    await runTick(settings, reopened, executor);
    const count = completed ? 1 : 2;
    assert.deepEqual(sample(reopened, mode), { state: 'cancelled', calls: Array(count).fill(run.dispatchId), writes: 0,
      requests: count, confirmed: 1, reports: Number(mode === 'late-report'), reassign: 0, launches: 0 });
  });
}

test('cancel recovery cannot target a changed receipt or settle it from an old stop response', async t => {
  const { db, run, settings, executor, calls, sample } = cancellation(t);
  const controller = new Controller(settings, db, executor);
  const stale = db.get(run.taskId);
  for (const change of [{ dispatchId: 'other' }, { sessionId: 'other' }, { attempt: 2 }, { version: 2 }]) {
    db.change(run.taskId, { run: { ...run, ...change } });
    await controller.observe(stale);
    await controller.observe(db.get(run.taskId));
    assert.equal(calls.length, 0);
  }
  db.change(run.taskId, { run, stopAttempted: true, cancelTarget: null }); // Old queue, no retry deadline.
  const original = executor.inspect;
  executor.inspect = async () => ({ state: 'running', dispatchId: 'other' });
  await controller.observe(db.get(run.taskId));
  assert.equal(calls.length, 0);
  executor.inspect = original;
  executor.stop = async target => {
    calls.push(target.dispatchId);
    db.change(run.taskId, { launchToken: 'replacement', run: { ...run, dispatchId: 'other' } });
    return { confirmed: true };
  };
  await controller.observe(db.get(run.taskId));
  assert.equal(db.get(run.taskId).run?.dispatchId, 'other');
  db.change(run.taskId, task => { task.stopRequest.retryAt = 0; });
  executor.inspect = async () => ({ state: 'running', dispatchId: 'other' });
  await controller.observe(db.get(run.taskId));
  assert.deepEqual(sample(db, 'replaced'), { state: 'cancel_pending', calls: [run.dispatchId], writes: 1,
    requests: 1, confirmed: 0, reports: 0, reassign: 0, launches: 0 });
});

test('supervised cancellation retries only the same dispatch and accepts an already-stopped receipt', async t => {
  const { db, run, settings, calls, sample, finish } = cancellation(t);
  const adapter = limitedChat(run, 'fixture', null, { location: 'working', stop: () => {
    calls.push(run.dispatchId);
    if (calls.length === 1) return { dispatchId: 'different', state: 'stopped', processAction: 'closed_agent_session' };
    if (calls.length === 2) return { dispatchId: run.dispatchId, state: 'stopped', processAction: 'closed_agent_session',
      helpers: [{ outcome: 'unconfirmed' }] };
    finish();
    return { dispatchId: run.dispatchId, state: 'already_stopped', processAction: 'already_stopped' };
  } });
  for (let i = 1; i <= 3; i++) {
    await runTick(settings, db, adapter);
    assert.equal(calls.length, i);
    if (i < 3) {
      const pending = db.get(run.taskId);
      assert.equal(pending.state, 'cancel_pending');
      assert.ok(pending.stopRequest.retryAt > Date.now());
      db.change(run.taskId, task => { task.stopRequest.retryAt = 0; });
    }
  }
  assert.deepEqual(sample(db, 'already-stopped'), { state: 'cancelled', calls: Array(3).fill(run.dispatchId), writes: 0,
    requests: 3, confirmed: 1, reports: 0, reassign: 0, launches: 0 });
});

test('concurrent cancellation observers claim one stop even when the first reply is pending', async t => {
  const { db, run, settings, executor, queue, calls, sample, finish } = cancellation(t);
  const reply = Promise.withResolvers();
  executor.stop = async target => {
    calls.push(target.dispatchId);
    return reply.promise;
  };
  const first = new Controller(settings, db, executor).observe(db.get(run.taskId));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  await new Controller(settings, queue.open(), executor).observe(db.get(run.taskId));
  assert.equal(calls.length, 1);
  finish();
  reply.resolve({ confirmed: true });
  await first;
  assert.deepEqual(sample(db, 'in-flight'), { state: 'cancelled', calls: [run.dispatchId], writes: 0,
    requests: 1, confirmed: 1, reports: 0, reassign: 0, launches: 0 });
});

// Both processes read the same snapshot before the first observer can commit.
async function raceObserver(module, dir, id, lane, observation, settings = {}) {
  const { Store, Controller } = await import(module);
  const { appendFileSync, existsSync, writeFileSync } = await import('node:fs');
  const { setTimeout: delay } = await import('node:timers/promises');
  const db = new Store(dir);
  try {
    const task = db.get(id);
    const controller = new Controller(settings, db, {
      async inspect() {
        writeFileSync(dir + '/ready-' + lane, '1');
        const deadline = Date.now() + 10000;
        while (!existsSync(dir + '/ready-' + (1 - lane))) {
          if (Date.now() > deadline) throw Error('peer did not start');
          await delay(10);
        }
        return observation ?? { state: 'running', dispatchId: task.run.dispatchId };
      },
      async stop(run) {
        appendFileSync(dir + '/stops', run.dispatchId + '\n');
        await delay(50);
        return { confirmed: true, dispatchId: run.dispatchId };
      },
    });
    await controller.observe(task);
  } finally { db.close(); }
}

test('two Node processes with the same cancel snapshot issue one stop against the original receipt', async t => {
  const { queue, db, run } = cancellation(t);
  const processes = [0, 1].map(lane => {
    const args = [new URL('./controller.mjs', import.meta.url).href, queue.dataDir, run.taskId, lane];
    const script = `await (${raceObserver.toString()})(...${JSON.stringify(args)})`;
    return promisify(execFile)(process.execPath, ['--no-warnings', '--input-type=module', '-e', script],
      { windowsHide: true, timeout: 20000 });
  });
  for (const result of await Promise.allSettled(processes)) if (result.status === 'rejected') throw result.reason;
  const calls = readFileSync(join(queue.dataDir, 'stops'), 'utf8').trim().split('\n');
  assert.deepEqual(calls, [run.dispatchId]);
  assert.equal(db.get(run.taskId).state, 'cancelled');
  for (const [kind, n] of Object.entries({ stop_requested: 1, stop_confirmed: 1, worker_reassign: 0, launched: 0 })) {
    assert.equal(db.history(run.taskId, 10, kind).length, n, kind);
  }
  t.diagnostic(JSON.stringify({ name: 'two-process', calls, state: db.get(run.taskId).state }));
});

test('a direct chat with a pending or admitted continuation cannot reassign a missing report', async t => {
  for (const admitted of [false, true]) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const run = { ...supervisedRun(), kind: 'chat', dispatchId: undefined };
    const task = db.change(db.create('Output limit').id, { run, workerId: 'fixture', runVersion: 1, attempt: 1,
      launchToken: 'fixture', phase: 'implement', state: 'running' });
    const key = 'continuation:fixture:1';
    db.event(task.id, 'worker_continuation_pending', { reservation: key }, 'pending-fixture');
    if (admitted) db.event(task.id, 'worker_continuation_started', { attempt: 1 }, key + ':started');
    const settings = { workers: [{ id: 'fixture' }, { id: 'backup' }] };
    const executor = { inspect: async () => ({ state: 'idle', sessionId: run.sessionId }) };
    await new Controller(settings, db, executor).observe(task);
    assert.equal(db.get(task.id).state, 'report_pending');
    db.change(task.id, current => { current.workerReceipt.receivedAt = new Date(Date.now() - 60000).toISOString(); });
    const reopened = queue.restart();
    await new Controller(settings, reopened, executor).observe(reopened.get(task.id));
    assert.equal(reopened.get(task.id).state, 'needs_input');
    assert.equal(reopened.history(task.id, 10, 'worker_reassign').length, 0);
  }
});

test('typed Orca receipts cannot turn malformed output or assistant prose into a provider retry', async t => {
  const run = { kind: 'chat', taskId: 'A-001', version: 1, attempt: 1, sessionId: 'orca_session_id:fixture' };
  const bad = 'SUPER_AGENT_REPORT\n' + JSON.stringify({ ...run, summary: 'quota exceeded', quota: false });
  for (const text of [bad, 'quota exceeded']) {
    const entries = [{ kind: 'message', role: 'assistant', text }];
    const adapter = new Orca(config, { execute: fakeCli(([, command]) => command === 'show'
      ? { places: [{ state: 'idle' }] }
      : { state: 'done', orcaSessionId: run.sessionId, entries, error: text === bad ? { code: 'insufficient_quota' } : undefined }) });
    const result = await adapter.inspect(run);
    assert.ok(!result.quota);
    const queue = temporaryQueue(t);
    const db = queue.open();
    const { id } = db.create('Preserve original write');
    const workers = ['first', 'second'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] }));
    const settings = { dataDir: queue.dataDir, workers, maxParallel: 1, maxAttempts: 8 };
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1, workerId: 'first' });
    await new Controller(settings, db, adapter).observe(task);
    const reopened = queue.restart();
    assert.equal(reopened.get(id).state, 'needs_input');
    assert.equal(reopened.history(id, 5, 'worker_reassign').length, 0);
    assert.equal(reopened.quotaPaused('first'), false);
    const supervised = supervisedRun();
    const inspected = await limitedChat(supervised, 'Codex', '', { stopped: true, entries }).inspect(supervised);
    assert.ok(!inspected.quota && !inspected.quotaStop);
    if (text === bad) assert.equal(inspected.invalidReport, true);
  }
  for (const kind of ['direct-codex', 'direct-peer']) {
    const result = await directResult(t, kind, { outcome: 'invalid', quota: false }, { quota: true });
    assert.equal(result.after, 'needs_input');
    assert.deepEqual(result.reassign, []);
    assert.equal(result.writes, 1);
  }
});

test('a quota flag cannot replay success or a report with work or a question after restart', async t => {
  for (const kind of [undefined, 'chat']) for (const signal of ['transport', 'report']) {
    for (const patch of [{ outcome: 'success' }, { files: ['writes.txt'] }, { checks: [{ name: 'write', status: 'passed' }] },
      { question: 'Confirm the previous write?' }]) {
      const queue = temporaryQueue(t);
      const store = queue.open();
      const { id } = store.create('Append once');
      const run = { kind, taskId: id, version: 1, attempt: 1, workerId: 'first', sessionId: 'original' };
      const task = store.change(id, { run, state: 'running', phase: 'implement', workerId: 'first', runVersion: 1, attempt: 1 });
      const report = { taskId: id, version: 1, attempt: 1, outcome: 'failed', summary: 'quota exceeded', ...patch };
      const observation = { state: 'idle', report };
      if (signal === 'report') report.quota = true;
      else observation.quota = true;
      const workers = ['first', 'backup'].map(id => ({ id, family: id, agent: 'codex', roles: ['any'] }));
      const settings = { dataDir: queue.dataDir, workers, maxParallel: 1, maxAttempts: 8 };
      let launches = 0;
      const executor = { inspect: async () => observation, launch: async () => { launches++; return run; } };
      await new Controller(settings, store, executor).observe(task);
      const after = queue.restart();
      await runTick(settings, after, executor);
      assert.equal(after.get(id).state, 'needs_input');
      assert.equal(after.get(id).evidence.quotaUnconfirmed, true);
      assert.equal(after.history(id, 10, 'worker_report').length, 1);
      assert.equal(after.history(id, 10, 'worker_reassign').length, 0);
      assert.equal(after.quotaPaused('first'), false);
      assert.equal(launches, 0);
    }
  }
});

test('a bare legacy report needs a matching retry-safe control-plane failure across restarts', async t => {
  for (const signal of ['safe', 'missing', 'wrong-operation', 'wrong-session', 'unsafe', 'started', 'unknown-start', 'negative', 'progress', 'refusal', 'stale-owner']) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const settings = { ...config, dataDir: queue.dataDir, maxParallel: 1, maxAttempts: 8,
      workers: ['first', 'backup'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] })) };
    const { id, acceptance } = db.create('Apply a single change');
    const run = { taskId: id, version: 1, attempt: 1, workerId: 'first', operationId: 'launch-1', sessionId: 'original' };
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1,
      workerId: 'first', worktreeId, worktreePath: queue.dataDir, launchToken: 'claim' });
    const report = { taskId: id, version: 1, attempt: 1, outcome: 'failed', summary: 'quota exceeded' };
    if (signal === 'negative') report.quota = false;
    if (signal === 'progress') report.files = ['saved.txt'];
    const data = { operationId: signal === 'wrong-operation' ? 'earlier' : run.operationId,
      sessionId: signal === 'wrong-session' ? 'other' : run.sessionId, retrySafe: signal !== 'unsafe',
      executionStarted: signal === 'unknown-start' ? undefined : signal === 'started' };
    const error = signal === 'missing' ? undefined : { code: 'insufficient_quota', data,
      message: signal === 'refusal' ? 'user sensitive words detected: quota exceeded' : 'quota exceeded' };
    const adapter = new Orca(settings, { execute: fakeCli(([, command, address]) => command === 'show'
      ? { places: [{ state: 'idle' }] } : { state: 'done', orcaSessionId: address, error,
        entries: [{ kind: 'message', role: 'assistant', text: 'SUPER_AGENT_REPORT\n' + JSON.stringify(report) }] }) });
    const effects = join(queue.dataDir, 'saved.txt');
    writeFileSync(effects, signal === 'safe' ? '' : 'x');
    if (signal === 'stale-owner') db.change(id, { launchToken: 'new-owner' });
    await Promise.all([db, queue.open()].map(connection => new Controller(settings, connection, adapter).observe(task)));
    const executor = { inspect: async () => ({ state: 'running' }), launch: async ({ worker, task, attempt }) => {
      assert.equal(worker.id, 'backup');
      assert.equal(task.worktreePath, queue.dataDir);
      assert.deepEqual(task.acceptance, acceptance);
      appendFileSync(effects, 'x');
      return { ...run, attempt, sessionId: 'replacement', workerId: worker.id, worktreeId };
    } };
    for (let i = 0; i < 2; i++) {
      const reopened = queue.restart();
      await runTick(settings, reopened, executor);
      assert.equal(reopened.get(id).state, ['safe', 'stale-owner'].includes(signal) ? 'running' : 'needs_input', signal);
      assert.equal(reopened.quotaPaused('first'), signal === 'safe', signal);
      assert.equal(reopened.history(id, 5, 'worker_report').length, signal === 'stale-owner' ? 0 : 1);
      const events = reopened.history(id, 5, 'worker_reassign');
      assert.deepEqual(events.map(e => e.payload.source), signal === 'safe' ? ['session_error'] : []);
      assert.equal(readFileSync(effects, 'utf8'), 'x');
    }
  }
});

test('a supervised bare message can only use a matching terminal failure, never an in-flight dispatch', async () => {
  const run = supervisedRun();
  for (const status of ['failed', 'dispatched']) for (const match of [false, true]) {
    const lastFailure = { code: 'RESOURCE_EXHAUSTED', data: { dispatchId: match ? run.dispatchId : 'earlier', retrySafe: true, executionStarted: false } };
    const adapter = new Orca(config, { execute: fakeCli(([, command, address]) => {
      if (command === 'worker-show') return { dispatch: { id: run.dispatchId, status, lastFailure },
        worker: { dispatchId: run.dispatchId, orcaSessionId: run.sessionId } };
      if (command === 'show') return { places: [{ state: 'idle' }] };
      if (command === 'read') return { state: 'done', orcaSessionId: address,
        entries: [{ role: 'assistant', kind: 'message', text: 'quota exceeded' }] };
      return {};
    }) });
    const observation = await adapter.inspect(run);
    assert.equal(Boolean(observation.quota), status === 'failed' && match);
    if (status === 'dispatched') assert.equal(observation.state, 'unknown');
    if (observation.quota) assert.equal(observation.quotaSource, 'dispatch_failure');
  }
});

test('provider vetoes and malformed progress cannot authorize a second write after reopen', async t => {
  const report = { taskId: 'A-001', version: 1, attempt: 1, outcome: 'failed', summary: 'quota exceeded' };
  const outcomes = [];
  for (const patch of [{ invalidReport: true }, { report: { ...report, quota: 'false' } },
    { report: { ...report, files: [42] } }, { report: { ...report, checks: {} } },
    { report: { ...report, collaboration: { reason: 'after write' } } }, { providerRejected: true }]) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const { id } = db.create('Append once');
    const run = { taskId: id, version: 1, attempt: 1, sessionId: 'original' };
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1,
      workerId: 'first', worktreeId, worktreePath: queue.dataDir });
    const effects = join(queue.dataDir, 'writes');
    writeFileSync(effects, 'x');
    const settings = { ...config, dataDir: queue.dataDir, maxParallel: 1, maxAttempts: 8,
      workers: ['first', 'backup'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] })) };
    const executor = {
      inspect: async () => ({ state: 'idle', quota: true, report, ...patch }),
      launch: async () => { appendFileSync(effects, 'x'); return { ...run, attempt: 2 }; },
    };
    await Promise.all([db, queue.open()].map(store => new Controller(settings, store, executor).observe(task)));
    const reopened = queue.restart();
    await runTick(settings, reopened, executor);
    outcomes.push([reopened.get(id).state, reopened.history(id, 5, 'worker_report').length,
      reopened.history(id, 5, 'worker_reassign').length, reopened.quotaPaused('first'), readFileSync(effects, 'utf8')]);
  }
  assert.deepEqual(outcomes, outcomes.map(() => ['needs_input', 1, 0, false, 'x']));
});

test('Orca must retain explicit no-replay evidence even when a second provider field signals quota', async t => {
  for (const kind of ['chat', 'supervised']) for (const veto of [{ quota: false }, { data: { quota: false } },
    { data: { retrySafe: false } }, { data: { executionStarted: true } }]) {
    const run = { ...supervisedRun(), kind };
    const error = { code: 'insufficient_quota', ...veto };
    const adapter = new Orca(config, { execute: fakeCli(([, command, address]) => {
      if (command === 'worker-show') return { dispatch: { id: run.dispatchId, status: 'failed',
        lastFailure: { code: 'insufficient_quota' } }, worker: { dispatchId: run.dispatchId, orcaSessionId: run.sessionId } };
      if (command === 'show') return { places: [{ state: 'idle' }] };
      if (command === 'read') return { state: 'done', orcaSessionId: address, error,
        entries: [{ kind: 'error', text: 'Codex hit its usage limit.' }] };
      return {};
    }) });
    const result = await adapter.inspect(run);
    assert.ok(!result.quota && !result.quotaStop && result.quotaUnconfirmed, JSON.stringify({ kind, veto, result }));
    const queue = temporaryQueue(t);
    const db = queue.open();
    const { id } = db.create('Retain first write');
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1, workerId: 'first' });
    const settings = { workers: ['first', 'backup'].map(id => ({ id, family: id, roles: ['any'] })) };
    await new Controller(settings, db, adapter).observe(task);
    const reopened = queue.restart();
    if (kind === 'supervised') {
      assert.equal(reopened.get(id).state, 'report_pending');
      assert.equal(reopened.get(id).workerReceipt.replayBlocked, true);
      const pending = reopened.change(id, row => { row.workerReceipt.receivedAt = new Date(0).toISOString(); });
      await new Controller(settings, reopened, limitedChat(run, 'Codex', null)).observe(pending);
      assert.equal(reopened.history(id, 5, 'quota_stop_requested').length, 0);
    }
    assert.equal(reopened.get(id).state, 'needs_input');
    assert.equal(reopened.quotaPaused('first'), false);
    assert.equal(reopened.history(id, 10, 'worker_reassign').length, 0);
  }
});

test('a stopped quota withdrawal cannot outrank a malformed receipt or current refusal', async () => {
  const run = { ...supervisedRun(), quotaStop: { at: 1 } };
  for (const [field, entry] of [
    ['invalidReport', { kind: 'message', role: 'assistant', text: 'SUPER_AGENT_REPORT\n{"quota":false}' }],
    ['providerRejected', { kind: 'error', text: 'user sensitive words detected: fixture' }],
  ]) {
    const result = await limitedChat(run, 'Codex', null, { stopped: true, entries: [entry] }).inspect(run);
    assert.equal(result[field], true, JSON.stringify(result));
    assert.ok(!result.quota && !result.quotaStopped);
  }
});

test('a report that arrives during worker-stop is read before quota reassignment', async t => {
  const queue = temporaryQueue(t);
  const db = queue.open();
  const { id } = db.create('Keep work that finished during stop');
  const run = supervisedRun();
  const settings = { ...config, workers: ['first', 'backup'].map(id => ({ id, family: id, roles: ['any'] })) };
  const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1, workerId: 'first' });
  const report = { taskId: id, version: 1, attempt: 1, outcome: 'success', summary: 'saved' };
  const options = { stop() {
    options.stopped = true;
    options.entries = [{ kind: 'message', role: 'assistant', text: 'SUPER_AGENT_REPORT\n' + JSON.stringify(report) }];
    return { dispatchId: run.dispatchId, state: 'stopped', processAction: 'closed_agent_terminal' };
  } };
  const adapter = limitedChat(run, 'Codex', null, options);
  await new Controller(settings, db, adapter).observe(task);
  const reopened = queue.restart();
  assert.equal(reopened.get(id).evidence.summary, report.summary);
  assert.equal(reopened.history(id, 5, 'quota_stop_requested').length, 1);
  assert.equal(reopened.history(id, 5, 'worker_report').length, 1);
  assert.equal(reopened.history(id, 5, 'worker_reassign').length, 0);
});

test('late quota does not revive a rejected attempt and a clean late report still recovers once', async t => {
  for (const conflict of [true, false]) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const run = supervisedRun();
    const { id } = db.create('Preserve completed changes');
    const settings = { workers: [], maxParallel: 1 };
    const task = db.change(id, { state: 'needs_input', phase: 'implement', workerId: 'first', runVersion: 1, attempt: 1,
      workerReceipt: { attempt: 1, version: 1, unconfirmed: true, providerRejected: true },
      lateReport: { run, until: Date.now() + 60000, checkAfter: 0 } });
    const quota = { state: 'idle', quota: true, quotaStop: true, sessionId: run.sessionId, dispatchId: run.dispatchId };
    const recover = (store, observed, snapshot) =>
      new Controller(settings, store, { inspect: async () => observed }).recoverLateReport(snapshot);
    await recover(db, quota, task);
    const reopened = queue.restart();
    const late = reopened.get(id);
    assert.equal(late.state, 'needs_input');
    assert.equal(late.lateReport.run.dispatchId, run.dispatchId);
    const report = { taskId: id, version: 1, attempt: 1, outcome: 'success', files: ['saved.txt'], summary: 'done', quota: false };
    const observed = { state: 'idle', report, ...(conflict && quota) };
    await recover(reopened, { ...observed, sessionId: 'wrong' }, late);
    assert.equal(reopened.history(id, 5, 'worker_report').length, 0);
    await Promise.all([reopened, queue.open()].map(store => recover(store, observed, late)));
    const after = queue.restart();
    assert.equal(after.get(id).state, conflict ? 'needs_input' : 'queued');
    assert.equal(Boolean(after.get(id).evidence.quotaUnconfirmed), conflict);
    assert.equal(after.history(id, 5, 'worker_report').length, 1);
    assert.equal(after.history(id, 5, 'worker_reassign').length, 0);
    assert.equal(after.quotaPaused('first'), false);
  }
});

test('cross-process quota observers retain one implementation write through a real database reopen', async t => {
  for (const mode of ['veto', 'malformed', 'safe']) {
    const queue = temporaryQueue(t);
    const db = queue.open();
    const { id } = db.create('Append once');
    const run = { taskId: id, version: 1, attempt: 1, sessionId: 'original', workerId: 'first' };
    const task = db.change(id, { state: 'running', phase: 'implement', run, runVersion: 1, attempt: 1,
      workerId: 'first', worktreeId, worktreePath: queue.dataDir });
    const settings = { ...config, dataDir: queue.dataDir, maxParallel: 1, maxAttempts: 8,
      workers: ['first', 'backup'].map(id => ({ id, agent: 'codex', family: id, roles: ['any'] })) };
    const effects = join(queue.dataDir, 'writes');
    const safe = mode === 'safe';
    writeFileSync(effects, safe ? '' : 'x');
    const report = { ...run, outcome: mode === 'malformed' ? 'bad' : 'failed', summary: 'quota exceeded',
      ...(!safe && { quota: false }) };
    const result = { state: 'idle', quota: true, report };
    const processes = [0, 1].map(lane => {
      const args = [new URL('./controller.mjs', import.meta.url).href, queue.dataDir, id, lane, result, settings];
      return promisify(execFile)(process.execPath, ['--no-warnings', '--input-type=module', '-e',
        `await (${raceObserver.toString()})(...${JSON.stringify(args)})`], { windowsHide: true, timeout: 20000 });
    });
    for (const p of await Promise.allSettled(processes)) if (p.status === 'rejected') throw p.reason;
    const executor = { inspect: async () => ({ state: 'running' }), launch: async ({ worker, attempt }) => {
      appendFileSync(effects, 'x');
      return { ...run, workerId: worker.id, attempt, sessionId: 'replacement', worktreeId };
    } };
    for (let i = 0; i < 2; i++) {
      const reopened = queue.restart();
      await runTick(settings, reopened, executor);
      const current = reopened.get(id);
      assert.equal(current.state, safe ? 'running' : 'needs_input');
      assert.equal(current.attempt, safe ? 2 : 1);
      assert.deepEqual(current.acceptance, task.acceptance);
      assert.equal(current.worktreePath, task.worktreePath);
      assert.equal(reopened.history(id, 5, 'worker_report').length, Number(mode !== 'malformed'));
      assert.equal(reopened.history(id, 5, 'worker_reassign').length, Number(safe));
      assert.equal(reopened.quotaPaused('first'), safe);
      assert.equal(readFileSync(effects, 'utf8'), 'x');
    }
  }
});
