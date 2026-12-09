import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as current from '../outputs/orca-super-agent/controller.mjs';

const ignored = new Set(['at', 'createdAt', 'updatedAt', 'updatedRunAt', 'receivedAt', 'launchToken']);
const compareData = (value) => JSON.parse(JSON.stringify(value, (key, item) => ignored.has(key) ? undefined : item));
const expected = [
  ['A-001.1:1', 'gemini'], ['A-001.2:1', 'gemini'],
  ['A-001.3:1', 'gemini'], ['A-001.3:2', 'gemini'], ['A-001.3:3', 'sol'],
];

async function run(versions) {
  const root = mkdtempSync(join(tmpdir(), 'orca-queue-parity-'));
  const config = { maxParallel: 2, maxAttempts: 8, workers: [
    { id: 'gemini', agent: 'antigravity', roles: ['verify'], priority: 5, effort: 'low' },
    { id: 'sol', agent: 'codex', roles: ['verify'], effort: 'low' },
  ] };
  const launches = new Map(), recovery = [], trace = [];
  let reportAvailable = false;
  const executor = {
    async launch({ task, worker, attempt, prompt }) {
      const dispatchId = `${task.id}:${attempt}`;
      assert.ok(!launches.has(dispatchId));
      const run = { kind: 'supervised', dispatchId, taskId: task.id, version: task.version, attempt,
        worktreeId: task.worktreeId ?? task.id, worktreePath: task.worktreePath ?? 'fixture/' + task.id };
      const promptWithStableTime = prompt.replace(/"at":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/g, '"at":"fixture-time"');
      launches.set(dispatchId, { worker: worker.id, prompt: promptWithStableTime, run, acceptance: task.acceptance });
      if (dispatchId === expected[0][0]) throw Object.assign(new Error('reply lost'), { requestId: 'fixture-1' });
      return run;
    },
    async recover(task) {
      const run = launches.get(`${task.id}:${task.attempt}`)?.run;
      if (run) recovery.push(run.dispatchId);
      return run;
    },
    async inspect(run) {
      const { taskId, dispatchId, version, attempt } = run;
      if (dispatchId === expected[0][0] && !reportAvailable) {
        return { state: 'idle', completion: { dispatchId, messageId: 'fixture-completion' } };
      }
      if (dispatchId === expected[3][0]) return { state: 'exited', quota: true, detail: 'Gemini quota exceeded' };
      const blocked = dispatchId === expected[2][0];
      return { state: 'exited', report: {
        taskId, version, attempt, outcome: blocked ? 'blocked' : 'success',
        summary: '隔离复核', ...(blocked && { question: '需要哪个隔离入口？' }),
        checks: blocked ? [] : [{ criterionId: 'C1', name: '复核', status: 'passed', details: '读取隔离样本通过' }],
        files: ['proof.txt'],
      } };
    },
  };
  let queue, controller;
  let point = 0;
  const restart = () => {
    const { Store, Controller } = versions[point++ % versions.length];
    controller?.close();
    queue?.close();
    queue = new Store(root);
    controller = new Controller(config, queue, executor);
    controller.start();
  };
  const observe = async (label) => {
    await controller.tick();
    const tasks = queue.list();
    const events = [null, ...tasks.map(({ id }) => id)].flatMap((id) =>
      queue.history(id, 200).map((event) => ({ id, ...event }))).sort((a, b) => a.seq - b.seq);
    trace.push(compareData({ label, tasks, events }));
  };
  try {
    restart();
    const plan = 'SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: '隔离验收', tasks: ['first', 'second', 'review'].map((key) => ({
      key, goal: '核验 ' + key, readOnly: true, intensity: 'low', acceptance: ['保留验收证据'],
      dependsOn: key === 'review' ? ['first', 'second'] : [],
      ...(key === 'review' && { workspaceFrom: 'first' }),
    })) });
    const parent = queue.create(plan, { requestId: 'fixture-submit-001' });
    assert.equal(queue.create(plan, { requestId: 'fixture-submit-001' }).id, parent.id);
    const [first, second, review] = parent.childIds;
    for (const id of parent.childIds) queue.change(id, { retryPhase: 'verify' });
    await observe('初次派工');
    assert.equal(queue.get(first).state, 'attention');
    restart();
    await observe('重启认领回执');
    assert.equal(queue.get(first).state, 'report_pending');
    assert.equal(queue.get(second).state, 'completed');
    reportAvailable = true;
    await observe('原报告到达');
    await observe('下游继承工作区');
    await observe('下游提出问题');
    const answer = { version: 1, questionId: 'v1-r1', text: '用隔离入口和原验收证据。' };
    assert.equal(queue.answer(review, answer).duplicate, false);
    restart();
    assert.equal(queue.answer(review, answer).duplicate, true);
    await observe('沿原版本继续');
    await observe('额度用尽后只改派该子任务');
    await observe('子任务与总任务验收');
    assert.equal(queue.get(parent.id).state, 'completed');
    assert.equal(queue.get(first).worktreePath, queue.get(review).worktreePath);
    assert.deepEqual(recovery, [expected[0][0]]);
    assert.deepEqual([...launches].map(([id, { worker }]) => [id, worker]), expected);
    return { trace, launches: compareData([...launches]) };
  } finally {
    controller?.close();
    queue?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function reopenLegacy({ Store }) {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-parity-'));
  const answer = { version: 1, questionId: 'v1-r2', text: '沿用隔离环境。' };
  let queue;
  const open = (Queue) => {
    queue?.close();
    queue = null;
    queue = new Queue(root);
  };
  try {
    open(Store);
    const task = queue.create('只读核对交付结果');
    queue.change(task.id, (current) => {
      Object.assign(current, { state: 'needs_input', attempt: 2, runVersion: 1, worktreePath: 'fixture/old',
        acceptance: [{ id: 'C1', text: '保留原验收项' }],
        evidence: { taskId: task.id, version: 1, attempt: 2, phase: 'verify',
          workerId: 'sol', question: '复核哪个环境？' },
      });
    }, 'fixture_saved');
    const before = queue.get(task.id);
    const history = queue.history(task.id);
    open(current.Store);
    assert.deepEqual(queue.get(task.id), before);
    assert.deepEqual(queue.history(task.id), history);
    assert.equal(queue.answer(task.id, answer).duplicate, false);
    open(Store);
    const after = queue.get(task.id);
    assert.equal(queue.answer(task.id, answer).duplicate, true);
    assert.equal(after.state, 'queued');
    for (const key of ['version', 'worktreePath', 'acceptance', 'evidence']) {
      assert.deepEqual(after[key], before[key]);
    }
    assert.deepEqual(queue.history(task.id).slice(0, history.length), history);
  } finally {
    queue?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

assert.ok(process.argv[2], 'Pass a reference controller.mjs.');
const reference = await import(pathToFileURL(resolve(process.argv[2])));
const baseline = await run([reference]);
for (const versions of [[current], [reference, current]]) {
  const candidate = await run(versions);
  assert.equal(candidate.trace.length, baseline.trace.length);
  for (const [i, snapshot] of candidate.trace.entries()) {
    assert.deepEqual(snapshot, baseline.trace[i], snapshot.label);
  }
  assert.deepEqual(candidate.launches, baseline.launches, 'Worker identity, acceptance and full prompt');
}
const legacyPath = process.argv[3];
if (legacyPath) reopenLegacy(await import(pathToFileURL(resolve(legacyPath))));
console.log(JSON.stringify({ snapshots: baseline.trace.length, launches: baseline.launches.length,
  events: baseline.trace.at(-1).events.length, exactParity: true, compatibleAfterRollback: true,
  ...(legacyPath && { legacyQueueReopened: true }) }));
