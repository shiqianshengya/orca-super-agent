import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { Controller, Store } from './controller.mjs';
import { Orca } from './orca.mjs';
import { budgetQuote } from './quota.mjs';
import { decide } from './router.mjs';
import { effortFor, parseTaskPlan } from './task-plan.mjs';

const workers = [
  { id: 'fast', agent: 'fixture', effort: 'low', roles: ['fast'] },
  { id: 'implementation', agent: 'fixture', effort: 'medium', roles: ['implement'] },
  { id: 'reviewer', agent: 'fixture', effort: 'high', roles: ['verify'] },
];
const config = { workers, maxParallel: 2, maxAttempts: 8, staleMs: 60_000 };

class FixtureExecutor {
  sessions = new Map();
  launches = [];
  stopRequests = [];
  loseReceiptFor = null;

  async launch({ task, worker, attempt, prompt }) {
    const run = {
      sessionId: `${task.id}:${attempt}`, worktreeId: `worktree:${task.id}`,
      worktreePath: `fixture/${task.id}`, workerId: worker.id,
    };
    this.launches.push({ run, task, prompt });
    this.sessions.set(run.sessionId, { state: 'running', task });
    if (task.id === this.loseReceiptFor) throw new Error('Fixture: launch receipt was lost');
    return run;
  }

  async inspect(run) {
    const { state, report } = this.sessions.get(run.sessionId);
    return { state, report };
  }

  async stop(run) {
    this.stopRequests.push(run.sessionId);
    return { confirmed: false, detail: 'Fixture: waiting for actual stop' };
  }

  finish(run, checks = []) {
    const session = this.sessions.get(run.sessionId);
    const task = session.task;
    session.state = 'idle';
    session.report = {
      taskId: task.id, version: task.version, attempt: task.attempt, outcome: 'success',
      summary: `Fixture report for ${run.sessionId}`, checks,
    };
  }

  exit(run) {
    this.sessions.get(run.sessionId).state = 'exited';
  }
}

function setup(t, options = {}, executor = new FixtureExecutor()) {
  const tempRoot = resolve(tmpdir());
  const directory = mkdtempSync(join(tempRoot, 'orca-super-agent-test-'));
  let store, controller;
  const close = () => {
    controller?.close();
    store?.close();
    controller = null;
    store = null;
  };
  const restart = () => {
    close();
    store = new Store(directory);
    controller = new Controller({ ...config, ...options }, store, executor);
    controller.start();
  };
  t.after(() => {
    close();
    assert.equal(dirname(resolve(directory)), tempRoot);
    rmSync(directory, { recursive: true, force: true });
  });
  restart();
  return { get store() { return store; }, directory, executor, tick: (options) => controller.tick(options),
    drain: () => controller.drain(), restart };
}

const verified = [{ name: 'Fixture regression test', status: 'passed', details: 'Deterministic test evidence' }];

test('a held receipt recovery leaves the free slot usable and never repeats the original launch', async (t) => {
  const fixture = setup(t);
  const first = fixture.store.create('添加独立导出按钮');
  fixture.executor.loseReceiptFor = first.id;
  await fixture.tick();
  assert.equal(fixture.store.get(first.id).state, 'attention');
  fixture.restart();
  const second = fixture.store.create('添加独立导入按钮');
  const held = Promise.withResolvers();
  let recoveries = 0;
  fixture.executor.recover = async () => {
    recoveries++;
    await held.promise;
    return fixture.executor.launches[0].run;
  };
  try {
    await fixture.tick({ waitForDispatch: false });
    await setImmediate();
    assert.equal(fixture.store.get(second.id).state, 'running');
    assert.equal(fixture.store.get(first.id).state, 'attention');
    await fixture.tick({ waitForDispatch: false });
    assert.equal(recoveries, 1);
  } finally {
    held.resolve();
    await fixture.drain();
  }
  assert.equal(fixture.store.get(first.id).state, 'running');
  assert.equal(fixture.executor.launches.filter(({ task }) => task.id === first.id).length, 1);
});

test('an unconfirmed launch does not delay collecting a different Worker report or duplicate the launch', async (t) => {
  const fixture = setup(t);
  const first = fixture.store.create('添加独立导出按钮');
  const second = fixture.store.create('添加独立导入按钮');
  const launch = fixture.executor.launch.bind(fixture.executor);
  const held = Promise.withResolvers();
  const ready = Promise.withResolvers();
  let heldAttempts = 0;
  fixture.executor.launch = async (spec) => {
    if (spec.task.id === first.id) {
      heldAttempts++;
      await held.promise;
    }
    const run = await launch(spec);
    if (spec.task.id === second.id && spec.attempt === 1) ready.resolve(run);
    return run;
  };
  try {
    await fixture.tick({ waitForDispatch: false });
    const run = await ready.promise;
    await setImmediate();
    assert.equal(fixture.store.get(second.id).state, 'running');
    fixture.executor.finish(run, verified);
    await fixture.tick({ waitForDispatch: false });
    assert.equal(fixture.store.get(first.id).state, 'launching');
    assert.equal(fixture.store.get(second.id).evidence.attempt, 1);
    assert.equal(heldAttempts, 1);
  } finally {
    held.resolve();
    await fixture.drain();
  }
  assert.equal(fixture.store.get(first.id).state, 'running');
});

test('a slow Worker status check does not delay a sibling report or block routing in a later tick', async (t) => {
  const fixture = setup(t);
  const a = fixture.store.create('添加 CSV 导出按钮');
  const b = fixture.store.create('添加 CSV 导入按钮');
  await fixture.tick();
  const left = fixture.store.get(a.id).run;
  const right = fixture.store.get(b.id).run;
  const inspect = fixture.executor.inspect.bind(fixture.executor);
  const held = Promise.withResolvers();
  let checks = 0;
  fixture.executor.inspect = async (run) => {
    if (run.sessionId === left.sessionId) {
      checks++;
      await held.promise;
    }
    return inspect(run);
  };
  fixture.executor.finish(right, verified);
  try {
    await fixture.tick({ waitForDispatch: false });
    await setImmediate();
    assert.equal(fixture.store.get(b.id).evidence.attempt, 1);
    await fixture.tick({ waitForDispatch: false });
    await setImmediate();
    assert.equal(fixture.store.get(b.id).phase, 'verify');
    assert.equal(checks, 1);
  } finally {
    held.resolve();
    await fixture.drain();
  }
});

test('a paused group keeps the current receipt and its pending work stays paused after restart', async (t) => {
  const fixture = setup(t, { maxParallel: 1 });
  const group = fixture.store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '只读核对两个文件',
    tasks: ['first', 'second'].map((key) => ({
      key, goal: `核对 ${key}`, dependsOn: [], readOnly: true, intensity: 'low', acceptance: ['核对通过'],
    })),
  }));
  const [first, second] = group.childIds;
  await fixture.tick();
  const initial = fixture.store.get(first);
  assert.equal(initial.state, 'running');
  fixture.store.setPaused(group.id, true);
  fixture.store.setPaused(second, true);
  fixture.executor.finish(initial.run);
  fixture.restart();
  await fixture.tick();
  assert.equal(fixture.executor.launches.length, 1);
  assert.equal(fixture.store.get(first).evidence.attempt, initial.attempt);
  assert.equal(fixture.store.pausedBy(fixture.store.get(first)), group.id);
  fixture.store.setPaused(group.id, false);
  await fixture.tick();
  assert.equal(fixture.executor.launches.length, 2);
  assert.equal(fixture.executor.launches[1].task.id, first);
  assert.equal(fixture.store.pausedBy(fixture.store.get(second)), second);
});

test('binding recovery runs before new dispatches and definitive rejection does not occupy the queue', async (t) => {
  const fixture = setup(t, { maxParallel: 1, maxAttempts: 1 });
  const task = fixture.store.create('核对前端页面');
  let preflight = 0;
  fixture.executor.ensureCoordinator = async () => {
    if (++preflight === 1) throw new Error('stale coordinator');
  };
  const launch = fixture.executor.launch.bind(fixture.executor);
  let calls = 0;
  fixture.executor.launch = async (input) => {
    if (++calls === 1) throw Object.assign(new Error('binding rejected'), { uncertain: false, bindingRejected: true });
    return launch(input);
  };
  await fixture.tick();
  assert.equal(calls, 0);
  await fixture.tick();
  const rejected = fixture.store.get(task.id);
  assert.equal(rejected.state, 'queued');
  assert.equal(rejected.launchUncertain, false);
  assert.equal(rejected.attemptsThisVersion, 0);
  await fixture.tick();
  assert.equal(fixture.executor.launches.length, 1);
  assert.equal(fixture.store.get(task.id).state, 'running');
});

test('a durable Worker completion without structured checks waits for the original report across restart', async (t) => {
  const fixture = setup(t);
  const task = fixture.store.create('核对原报告');
  await fixture.tick();
  fixture.executor.inspect = async () => ({ state: 'idle', completion: {
    dispatchId: 'fixture-dispatch', messageId: 'fixture-message', reportPath: 'reports/original.md',
  } });
  fixture.restart();
  await fixture.tick();
  const next = fixture.store.get(task.id);
  assert.equal(next.state, 'report_pending');
  assert.equal(next.workerReceipt.messageId, 'fixture-message');
  assert.equal(fixture.executor.launches.length, 1);
  fixture.restart();
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'report_pending');
  assert.equal(fixture.store.history(task.id).filter(({ kind }) => kind === 'worker_completion_received').length, 1);
  fixture.store.change(task.id, (row) => { row.workerReceipt.receivedAt = new Date(0).toISOString(); });
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'needs_input');
  assert.equal(fixture.executor.launches.length, 1);
});

test('a late matching report advances once through independent verification and starts its dependent', async (t) => {
  const fixture = setup(t, { maxParallel: 1 });
  const group = fixture.store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '验证预览报告后继续依赖任务',
    tasks: [
      { key: 'preview', goal: '实现预览页面', dependsOn: [], readOnly: false, intensity: 'low', acceptance: ['预览返回 HTTP 200'] },
      { key: 'next', goal: '只读核对前置证据', dependsOn: ['preview'], readOnly: true, intensity: 'low', acceptance: ['确认前置证据'] },
    ],
  }));
  const [preview, next] = group.childIds;
  await fixture.tick();
  const original = fixture.executor.launches[0];
  const inspect = fixture.executor.inspect.bind(fixture.executor);
  fixture.executor.inspect = async () => ({ state: 'idle', completion: { dispatchId: 'fixture-original' } });
  await fixture.tick();
  fixture.restart();
  await fixture.tick();
  assert.equal(fixture.store.get(preview).state, 'report_pending');
  assert.equal(fixture.executor.launches.length, 1);
  fixture.executor.inspect = inspect;
  const evidence = [{ criterionId: 'C1', name: 'HTTP', status: 'passed', details: 'GET returned 200' }];
  fixture.executor.finish(original.run, evidence);
  await fixture.tick();
  const verification = fixture.executor.launches[1];
  assert.equal(verification.task.id, preview);
  assert.equal(verification.task.phase, 'verify');
  assert.notEqual(verification.task.workerId, original.task.workerId);
  assert.equal(fixture.store.get(next).state, 'queued');
  fixture.executor.finish(verification.run, evidence);
  await fixture.tick();
  await fixture.tick();
  assert.equal(fixture.store.get(preview).state, 'completed');
  assert.equal(fixture.executor.launches[2].task.id, next);
  assert.equal(fixture.executor.launches.filter(({ task }) => task.id === preview && task.phase === 'implement').length, 1);
});

test('an Orca report arriving after the grace period is attached to its original dispatch without a new implementation', async (t) => {
  const fixture = setup(t, { maxParallel: 1 });
  const task = fixture.store.create('实现预览页面');
  await fixture.tick();
  fixture.store.change(task.id, (row) => {
    Object.assign(row.run, { kind: 'supervised', dispatchId: 'dispatch-original', version: row.version, attempt: row.attempt });
  });
  const inspect = fixture.executor.inspect.bind(fixture.executor);
  fixture.executor.inspect = async () => ({ state: 'idle', completion: { dispatchId: 'dispatch-original' } });
  await fixture.tick();
  fixture.store.change(task.id, (row) => { row.workerReceipt.receivedAt = new Date(0).toISOString(); });
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'needs_input');
  fixture.store.change(task.id, (row) => { row.lateReport.checkAfter = 0; });
  fixture.restart();
  fixture.executor.inspect = inspect;
  fixture.executor.finish(fixture.executor.launches[0].run);
  await fixture.tick();
  assert.equal(fixture.executor.launches.length, 2);
  assert.equal(fixture.executor.launches[1].task.phase, 'verify');
  assert.ok(fixture.store.history(task.id).some(({ kind, payload }) =>
    kind === 'worker_report' && payload.late && payload.dispatchId === 'dispatch-original'));
});

test('two tasks run concurrently and a new instruction fences off a stale review', async (t) => {
  const { store, executor, tick } = setup(t);
  const a = store.create('解释导出流程');
  const b = store.create('添加测试夹具');
  await tick();

  const investigation = store.get(a.id);
  const other = store.get(b.id);
  assert.equal(investigation.state, 'running');
  assert.equal(investigation.phase, 'investigate');
  assert.equal(investigation.workerId, 'fast');
  assert.equal(other.state, 'running');
  assert.notEqual(investigation.worktreeId, other.worktreeId);

  executor.finish(investigation.run);
  await tick();
  const oldReview = store.get(a.id);
  assert.equal(oldReview.phase, 'verify');
  assert.equal(oldReview.workerId, 'reviewer');
  store.update(a.id, '现在修复导出按钮');
  executor.finish(oldReview.run, verified);
  await tick();

  const implementation = store.get(a.id);
  assert.equal(implementation.state, 'running');
  assert.equal(implementation.runVersion, 2);
  assert.equal(implementation.phase, 'implement');
  assert.equal(implementation.evidence, null);
  assert.equal(implementation.worktreeId, investigation.worktreeId);
  assert.match(executor.launches.at(-1).prompt, /v2 现在修复导出按钮/);
  assert.ok(store.history(a.id).some(({ kind, payload }) => kind === 'worker_report' && payload.phase === 'verify' && payload.version === 1));
  assert.deepEqual(store.get(b.id).run, other.run);
  assert.equal(executor.launches.filter(({ task }) => task.id === b.id).length, 1);

  executor.finish(implementation.run);
  await tick();
  const review = store.get(a.id);
  assert.equal(review.phase, 'verify');
  assert.notEqual(review.workerId, implementation.workerId);
  assert.equal(review.runVersion, 2);
  executor.finish(review.run, verified);
  await tick();
  assert.equal(store.get(a.id).state, 'completed');
  assert.equal(store.get(a.id).result.version, 2);
  assert.equal(store.get(b.id).state, 'running');
});

test('restart reattaches a running session and cancellation waits for confirmation', async (t) => {
  const fixture = setup(t);
  const task = fixture.store.create('添加导出按钮');
  await fixture.tick();
  const active = fixture.store.get(task.id);
  fixture.restart();
  await fixture.tick();
  assert.deepEqual(fixture.store.get(task.id).run, active.run);
  assert.equal(fixture.executor.launches.length, 1);

  fixture.store.cancel(task.id);
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'cancel_pending');
  assert.deepEqual(fixture.executor.stopRequests, [active.run.sessionId]);
  fixture.restart();
  fixture.executor.exit(active.run);
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'cancelled');
  assert.equal(fixture.store.get(task.id).run, null);
  assert.deepEqual(fixture.executor.stopRequests, [active.run.sessionId]);
  assert.equal(fixture.executor.launches.length, 1);
});

test('bound signals are deduplicated and recorded separately from task instructions', (t) => {
  const fixture = setup(t);
  const task = fixture.store.create('检查现有验证');
  fixture.store.bind(task.id, 'local:export');
  const event = { id: 'build-17', thread: 'local:export', source: 'test-observer', text: '预期的测试信号' };
  assert.deepEqual(fixture.store.signal(event), { inserted: true, taskId: task.id });
  assert.deepEqual(fixture.store.signal({ ...event, text: '重复发送' }), { inserted: false, taskId: task.id });
  assert.equal(fixture.store.get(task.id).lastSignal.text, event.text);
  assert.equal(fixture.store.get(task.id).version, 1);
  const unrelated = fixture.store.signal({ ...event, id: 'build-18', thread: 'local:unbound' });
  assert.deepEqual(unrelated, { inserted: true, taskId: null });
  fixture.restart();
  assert.equal(fixture.store.history(task.id).filter(({ kind }) => kind === 'signal').length, 1);
  assert.equal(fixture.store.list().length, 1);
});

test('lost launch receipt remains ambiguous after restart without duplicating the Worker', async (t) => {
  const fixture = setup(t);
  const task = fixture.store.create('添加导出按钮');
  fixture.executor.loseReceiptFor = task.id;
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'attention');
  assert.equal(fixture.executor.sessions.size, 1);

  fixture.restart();
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'attention');
  fixture.store.update(task.id, '添加边界条件测试');
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'attention');
  assert.equal(fixture.executor.launches.length, 1);
});

test('a failed investigation routes to another eligible Worker and no-write updates stay read-only', async () => {
  const candidates = [{ id: 'deep', agent: 'fixture', effort: 'max', roles: ['deep'] }, ...workers];
  const task = {
    id: 'A-001', version: 3, goal: '修改导出模块',
    instructions: [{ version: 3, text: '只读排查偶发并发问题' }, { version: 2, text: '现在修复导出按钮' }],
  };
  const evidence = {
    taskId: task.id, version: 3, attempt: 1, workerId: 'deep', phase: 'investigate', outcome: 'failed',
    summary: '仍无法找到最小复现',
  };
  const decision = await decide({ task, workers: candidates, evidence });
  assert.equal(decision.phase, 'investigate');
  assert.equal(decision.workerId, 'fast');
  const investigated = { ...evidence, attempt: 2, workerId: 'fast', outcome: 'success', summary: '定位了复现路径' };
  const review = await decide({ task, workers: candidates, evidence: investigated });
  assert.equal(review.phase, 'verify');
  assert.equal(review.action, 'review');
});

test('trusted Git observations create just one read-only review and imported events do not start jobs', (t) => {
  const { store } = setup(t);
  const event = { id: 'commit-a', thread: 'git:main', source: 'local-git', text: 'commit-a' };
  const first = store.signal(event, { autoReview: true });
  assert.equal(store.get(first.taskId).readOnly, true);
  assert.equal(store.signal(event, { autoReview: true }).inserted, false);
  store.signal({ ...event, id: 'imported', thread: 'untrusted' });
  assert.equal(store.list().length, 1);
  store.signal({ ...event, id: 'commit-b', text: 'commit-b' }, { autoReview: true });
  store.signal({ ...event, id: 'commit-c', text: 'commit-c' }, { autoReview: true });
  assert.equal(store.list().length, 1);
  store.cancel(first.taskId);
  const backlog = store.signal({ ...event, id: 'commit-c', text: 'commit-c' }, { autoReview: true });
  assert.match(store.get(backlog.taskId).goal, /commit-c/);
  assert.equal(store.list().length, 2);
});

test('state is scoped to one project and executor', (t) => {
  const { store, directory } = setup(t);
  store.verifyScope(resolve('first-project'), 'orca');
  store.verifyScope(resolve('first-project'), 'orca');
  assert.throws(() => store.verifyScope(resolve('second-project'), 'orca'), /dataDir/);
  assert.throws(() => store.verifyScope(resolve('first-project'), 'codex'), /dataDir/);
  const reader = new Store(directory);
  try {
    reader.db.exec('PRAGMA busy_timeout = 0');
    store.transaction(() => {
      store.event(null, 'fixture_write');
      reader.verifyScope(resolve('first-project'), 'orca');
      assert.throws(() => reader.verifyScope(resolve('second-project'), 'orca'), /dataDir/);
    });
  } finally { reader.close(); }
});

// Only an explicit provider refusal before execution can corroborate the short
// report or detail. Bind it to the launch, independently of the observed text.
class QuotaExecutor extends FixtureExecutor {
  async launch(args) {
    const run = await super.launch(args);
    return Object.assign(run, { taskId: args.task.id, version: args.task.version,
      attempt: args.attempt, operationId: args.task.launchToken });
  }

  refuseBeforeStart(task, { source = 'report', state = 'idle', summary = 'quota exceeded' } = {}) {
    const { operationId, sessionId } = task.run;
    const session = this.sessions.get(sessionId);
    session.state = state;
    if (source === 'flag') {
      session.quota = true;
      return;
    }
    const error = { code: 'insufficient_quota', data: { operationId, sessionId, retrySafe: true, executionStarted: false } };
    const report = { taskId: task.id, version: task.version, attempt: task.attempt, outcome: 'failed', summary };
    const text = source === 'report' ? 'SUPER_AGENT_REPORT\n' + JSON.stringify(report) : summary;
    session.provider = new Orca(config, { execute(_exe, [, command, address], _options, callback) {
      const result = command === 'show' ? { places: [{ state: 'idle' }] } : {
        state: 'done', orcaSessionId: address, error, entries: [{ kind: 'message', role: 'assistant', text }],
      };
      callback(null, JSON.stringify({ ok: true, result }));
    } });
  }

  async inspect(run) {
    const session = this.sessions.get(run.sessionId);
    if (session.quota) return { state: session.state, quota: true };
    if (!session.provider) return super.inspect(run);
    const observed = await session.provider.inspect(run);
    if (observed.quotaSource !== 'session_error') throw Error('Missing provider admission evidence');
    return { ...observed, state: session.state };
  }
}

test('quota exhaustion skips Gemini after restart, resumes the same workspace on Sol low, then verifies', async (t) => {
  const sol = { id: 'sol-low', agent: 'codex', model: 'gpt-6.2-sol', effort: 'low', family: 'openai',
    roles: ['implement', 'investigate'], capabilities: ['coding'] };
  const deepseek = { id: 'deepseek-low', agent: 'dsh', model: 'deepseek-flash', effort: 'low', family: 'deepseek',
    roles: ['investigate', 'verify'], capabilities: ['investigation', 'verification'], readOnly: true };
  const gemini = { id: 'gemini', agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'medium', family: 'gemini',
    roles: ['implement', 'verify'], capabilities: ['visual', 'frontend', 'verification'] };
  const fixture = setup(t, { workers: [sol, deepseek, gemini] }, new QuotaExecutor());
  const task = fixture.store.create('修改前端 CSS，让移动端布局与截图一致');
  await fixture.tick();
  const first = fixture.store.get(task.id);
  assert.equal(first.workerId, 'gemini');
  fixture.executor.refuseBeforeStart(first);
  await fixture.tick();
  fixture.restart();
  assert.equal(fixture.store.quotaPaused('gemini'), true);
  const fallback = fixture.store.get(task.id);
  assert.equal(fallback.workerId, 'sol-low');
  assert.equal(fallback.phase, 'implement');
  assert.equal(fallback.worktreeId, first.worktreeId);
  const later = fixture.store.create('修改前端页面 CSS');
  fixture.executor.finish(fallback.run);
  await fixture.tick();
  const review = fixture.store.get(task.id);
  assert.equal(review.workerId, 'deepseek-low');
  assert.equal(review.phase, 'verify');
  assert.equal(fixture.store.get(later.id).workerId, 'sol-low');
  fixture.executor.finish(review.run, verified);
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'completed');
  assert.equal(fixture.executor.launches.filter(({ run }) => run.workerId === 'gemini').length, 1);
});

const groupPlan = {
  goal: '交付一个示例页面和一个可核验的本地报告',
  constraints: '只使用隔离仓库，不推送',
  tasks: [
    { key: 'frontend', goal: '修改前端 CSS 使移动端布局与截图一致', readOnly: false,
      intensity: 'low', acceptance: ['核实两个视口布局'], dependsOn: [] },
    { key: 'python', goal: '新增 Python 脚本的排序参数', readOnly: false,
      intensity: 'low', acceptance: ['核实参数解析'], dependsOn: [] },
    { key: 'review', goal: '只读核对两项输出并给出位置', readOnly: true,
      intensity: 'low', acceptance: ['明确两项产物来源'], dependsOn: ['frontend', 'python'] },
  ],
};
const serializedPlan = (plan) => 'SUPER_AGENT_PLAN\n' + JSON.stringify(plan);

test('A-004: coordinator refusal and lost acknowledgement have distinct retry rules at every restart boundary', async (t) => {
  for (const uncertain of [true, false]) for (const restarts of [0, 1, 2, 3]) {
    const f = setup(t, { maxAttempts: 1 });
    const { id } = f.store.create('edit CSS');
    let calls = 0;
    const launch = f.executor.launch.bind(f.executor);
    f.executor.launch = async (args) => {
      if (++calls === 1) throw Object.assign(new Error('unconfirmed'), { uncertain, bindingRejected: !uncertain });
      return launch(args);
    };
    await f.tick();
    for (let i = 0; i < 2; i++) {
      if (restarts & (1 << i)) f.restart();
      await f.tick();
    }
    const task = f.store.get(id);
    assert.equal(task.state, uncertain ? 'attention' : 'running');
    assert.equal(task.attemptsThisVersion, 1);
    assert.equal(calls, uncertain ? 1 : 2);
  }
});

test('A-002.3: quota only reassigns the failed sibling, for each restart boundary and source of quota evidence', async (t) => {
  const { workers } = JSON.parse((await import('node:fs')).readFileSync(new URL('./models.example.json', import.meta.url)));
  for (const restarts of [0, 1, 2, 3]) for (const source of ['report', 'detail', 'flag']) {
    const f = setup(t, { workers }, new QuotaExecutor());
    const [front, sibling, downstream] = f.store.create(serializedPlan(groupPlan)).childIds;
    await f.tick();
    if (restarts & 1) f.restart();
    const first = f.store.get(front), peer = f.store.get(sibling);
    f.executor.refuseBeforeStart(first, { source, state: 'exited' });
    await f.tick();
    if (restarts & 2) f.restart();
    await f.tick();
    const retry = f.store.get(front);
    assert.equal(first.workerId, 'gemini-frontend');
    assert.equal(retry.workerId, 'sol-implement');
    assert.equal(retry.effort, 'low');
    assert.equal(retry.attempt, 2);
    for (const key of ['version', 'worktreeId', 'worktreePath', 'phase', 'acceptance']) assert.deepEqual(retry[key], first[key]);
    assert.deepEqual(f.store.get(sibling).run, peer.run);
    assert.equal(f.store.get(downstream).attempt, 0);
    assert.equal(f.executor.launches.length, 3);
    assert.ok(f.store.quotaPaused('gemini'));
  }
});

test('a grouped task fences acceptance, keeps a sibling running during quota failover and waits for dependencies', async (t) => {
  const { workers: configured } = JSON.parse((await import('node:fs')).readFileSync(new URL('./models.example.json', import.meta.url)));
  const f = setup(t, { workers: configured }, new QuotaExecutor());
  const group = f.store.create(serializedPlan(groupPlan));
  const [front, python, final] = group.childIds;
  await f.tick();
  const first = f.store.get(front);
  const sibling = f.store.get(python);
  assert.equal(first.workerId, 'gemini-frontend');
  assert.equal(sibling.workerId, 'sol-implement');
  assert.equal(sibling.effort, 'low');
  assert.notEqual(first.worktreeId, sibling.worktreeId);
  assert.equal(f.store.get(final).attempt, 0);
  f.executor.refuseBeforeStart(first, { summary: 'Quota exceeded' });
  await f.tick();
  const fallback = f.store.get(front);
  assert.equal(fallback.workerId, 'sol-implement');
  assert.equal(fallback.worktreeId, first.worktreeId);
  assert.deepEqual(fallback.acceptance, first.acceptance);
  assert.deepEqual(f.store.get(python).run, sibling.run);
  f.executor.finish(fallback.run);
  f.executor.finish(sibling.run);
  await f.tick();
  const checked = [{ ...verified[0], criterionId: 'C1' }];
  f.executor.finish(f.store.get(front).run, verified);
  f.executor.finish(f.store.get(python).run, checked);
  await f.tick();
  assert.notEqual(f.store.get(front).state, 'completed');
  assert.equal(f.store.get(final).attempt, 0);
  f.executor.finish(f.store.get(front).run, checked);
  await f.tick();
  await f.tick();
  const dependent = f.store.get(final);
  assert.equal(dependent.state, 'running');
  assert.match(f.executor.launches.at(-1).prompt, /前置任务/);
  assert.match(f.executor.launches.at(-1).prompt, /核实参数解析|Fixture report/);
  f.executor.finish(dependent.run);
  await f.tick();
  f.executor.finish(f.store.get(final).run, checked);
  await f.tick();
  assert.equal(f.store.get(group.id).state, 'completed');
  assert.equal(f.store.get(group.id).result.children.length, 3);
});

test('invalid cyclic plans are rejected and same-model deep effort rises only with substantive evidence', () => {
  const invalid = structuredClone(groupPlan);
  invalid.tasks[0].dependsOn = ['review'];
  assert.throws(() => parseTaskPlan(serializedPlan(invalid)), /循环/);
  const worker = { effort: 'low', effortLevels: { routine: 'low', complex: 'high', hard: 'max' } };
  const task = { version: 1, intensity: 'high' };
  assert.equal(effortFor(worker, task, {}, []).effort, 'high');
  assert.equal(effortFor(worker, task, {}, [{ kind: 'worker_report',
    payload: { version: 1, outcome: 'failed', effort: 'high', files: ['test.js'] } }]).effort, 'max');
  assert.equal(effortFor(worker, task, {}, [{ kind: 'worker_report',
    payload: { version: 1, outcome: 'blocked', question: '环境离线' } }]).effort, 'high');
});

test('daily model budget reserves atomically across dispatches and survives restart', async (t) => {
  const fixture = setup(t, { modelBudget: { dailyUnits: 2, taskUnits: 2, defaultUnits: 2 } });
  const first = fixture.store.create('Implement the first requested change');
  const second = fixture.store.create('Implement the second requested change');
  await fixture.tick();
  assert.equal(fixture.executor.launches.length, 1);
  await fixture.tick();
  assert.equal(fixture.executor.launches.length, 1);
  assert.equal(fixture.store.get(second.id).state, 'needs_input');
  assert.equal(fixture.store.history(first.id).find(({ kind }) => kind === 'budget_reserved').payload.units, 2);
  fixture.restart();
  const third = fixture.store.create('Implement the third requested change');
  await fixture.tick();
  assert.equal(fixture.store.get(third.id).state, 'needs_input');
  assert.equal(fixture.executor.launches.length, 1);
});

test('task model budget blocks the next phase despite remaining daily budget', async (t) => {
  const fixture = setup(t, { modelBudget: { dailyUnits: 100, taskUnits: 2, defaultUnits: 2 } });
  const task = fixture.store.create('Implement the requested change');
  await fixture.tick();
  fixture.executor.finish(fixture.store.get(task.id).run);
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).state, 'needs_input');
  assert.equal(fixture.executor.launches.length, 1);
});

test('UTC daily budget is a single day, task budget spans all reservations after clock drift', (t) => {
  const { store } = setup(t);
  const budget = { dailyUnits: 20, taskUnits: 40, defaultUnits: 1 };
  const rows = [];
  for (const day of ['2024-02-28','2024-02-29','2024-03-01','2026-12-31','2027-01-01']) {
    for (const id of ['A-001','A-002']) {
      for (const time of ['00:00:00.000Z','23:59:59.999Z']) {
        const at = day + 'T' + time;
        const units = rows.length % 7 + 1;
        rows.push({ id, at, units });
        store.statement("INSERT INTO events(task_id, kind, at, payload) VALUES (?, 'budget_reserved', ?, ?)")
          .run(id, at, JSON.stringify({ units }));
      }
    }
  }
  for (const { id, at } of rows) {
    const quote = budgetQuote(store, budget, id, {id:'worker'}, 'low', new Date(at));
    const sum = predicate => rows.filter(predicate).reduce((n, r) => n+r.units, 0);
    const daily = sum(r=>r.at.slice(0,10)===at.slice(0,10));
    const task = sum(r=>r.id===id);
    assert.deepEqual([quote.daily,quote.task,quote.blocked], [daily,task,daily>=20 || task>=40]);
  }
});

test('budget forecast learns duration from matching worker reports and ignores quota failures', (t) => {
  const { store } = setup(t);
  const task = store.create('Implement the requested change');
  const worker = { id: 'implementation', model: 'example' };
  const sample = (attempt, duration, quota) => {
    const add = (kind, at, payload) => store.statement(
      'INSERT INTO events (task_id, kind, at, payload) VALUES (?, ?, ?, ?)'
    ).run(task.id, kind, at, JSON.stringify({ attempt, version: 1, ...payload }));
    add('launched', '2026-12-17T00:00:00.000Z');
    add('worker_report', duration, { workerId: worker.id, model: worker.model, effort: 'low', quota });
  };
  sample(1, '2026-12-17T00:03:00.000Z', false);
  sample(2, '2026-12-17T00:59:00.000Z', true);
  const budget = { dailyUnits: 6, taskUnits: 5, defaultUnits: 2 };
  const quote = budgetQuote(store, budget, task.id, worker, 'low');
  assert.equal(quote.samples, 1);
  assert.equal(quote.units, 6);
  assert.equal(quote.blocked, true);
  assert.equal(budgetQuote(store, budget, task.id, worker, 'high').units, 2);
});

test('budget routes visual work to an affordable worker without changing its criteria', async (t) => {
  const sol = { id: 'sol', agent: 'codex', effort: 'low', roles: ['implement'], capabilities: ['coding'] };
  const gemini = { id: 'gemini', agent: 'antigravity', effort: 'medium', roles: ['implement'],
    capabilities: ['visual', 'frontend'], priority: 4 };
  const fixture = setup(t, { workers: [sol, gemini],
    modelBudget: { dailyUnits: 2, taskUnits: 2, defaultUnits: 1, workerUnits: { gemini: 3 } } });
  const task = fixture.store.create('Update frontend CSS and keep the screenshot consistent');
  await fixture.tick();
  assert.equal(fixture.store.get(task.id).workerId, 'sol');
  assert.deepEqual(fixture.store.get(task.id).acceptance, task.acceptance);
  assert.equal(fixture.store.history(task.id).find(({ kind }) => kind === 'budget_blocked').payload.workerId, 'gemini');
});

// The same legacy receipt can follow zero or one external writes. The queue
// cannot see this file, so counting events alone would miss a replay.
function* legacyQuotaScenarios() {
  for (const source of ['report', 'detail']) {
    for (const state of ['idle', 'exited']) {
      for (const veto of [false, true]) {
        for (const written of [true, false]) {
          for (const restarts of [0, 1, 2, 3]) yield { source, state, veto, written, restarts };
        }
      }
    }
  }
}

test('ambiguous legacy quota never repeats an external write across restart boundaries', async t => {
  const { workers } = JSON.parse(readFileSync(new URL('./models.example.json', import.meta.url)));
  for (const { source, state, veto, written, restarts } of legacyQuotaScenarios()) {
    const scenario = JSON.stringify({ source, state, veto, written, restarts });
    const f = setup(t, { workers });
    const sink = join(f.directory, 'external-writes.txt');
    writeFileSync(sink, '');
    const launch = f.executor.launch.bind(f.executor);
    f.executor.launch = async args => {
      if (written || args.attempt > 1) appendFileSync(sink, 'x');
      return launch(args);
    };
    const { id } = f.store.create('修改前端 CSS，让移动端布局与截图一致');
    await f.tick();
    const first = f.store.get(id);
    assert.equal(first.workerId, 'gemini-frontend', scenario);
    const report = { taskId: id, version: first.version, attempt: first.attempt, outcome: 'failed', summary: 'quota exceeded' };
    const observation = { state, ...(veto && { quota: false }),
      ...(source === 'report' ? { report } : { detail: report.summary }) };
    f.executor.inspect = async run => run.sessionId === first.run.sessionId ? observation : { state: 'running' };
    if (restarts & 1) f.restart();
    await f.tick();
    if (restarts & 2) f.restart();
    await f.tick();
    assert.equal(readFileSync(sink, 'utf8'), written ? 'x' : '', scenario);
    assert.equal(f.executor.launches.length, 1, scenario);
    assert.equal(f.store.get(id).state, 'needs_input', scenario);
    assert.equal(f.store.history(id, 5, 'worker_reassign').length, 0, scenario);
    assert.equal(f.store.history(id, 5, 'worker_report').length, source === 'report' ? 1 : 0, scenario);
    assert.equal(f.store.quotaPaused('gemini'), false, scenario);
  }
});
