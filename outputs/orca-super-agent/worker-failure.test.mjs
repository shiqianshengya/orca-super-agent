import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Controller, Store } from './controller.mjs';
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
      for (const word of ['document-term', 'quota exceeded', 'usageLimitReached']) {
        const text = 'user sensitive words detected: ' + word + ' (request id: fixture)';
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
