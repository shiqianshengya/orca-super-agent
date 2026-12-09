import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Controller, Store } from '../outputs/orca-super-agent/controller.mjs';

const workload = 150;
const acceptance = [{ id: 'C1', text: '模拟结果与输入编号对应。' }];
const percentile = (values, p) => Number(values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1].toFixed(2));

function simulator(limit, start) {
  const runs = new Map();
  const reserved = new Set();
  const executing = new Set();
  const lost = new Set();
  let peak = 0, recovered = 0, probeFailures = 0, delayed = 0;
  const executor = {
    async launch({ task, attempt }) {
      assert.ok(!runs.has(task.id), `duplicate launch of ${task.id}`);
      const resource = task.worktreeId;
      assert.ok(!reserved.has(resource), `overlapping turns on ${resource}`);
      reserved.add(resource);
      executing.add(task.id);
      peak = Math.max(peak, executing.size);
      assert.ok(peak <= limit, 'dispatch exceeded concurrency limit');
      const index = Number(task.id.slice(2));
      const now = performance.now();
      const run = {
        kind: 'simulation', taskId: task.id, version: task.version, attempt, dispatchId: 'sim-' + task.id,
        worktreeId: resource, worktreePath: task.worktreePath,
      };
      runs.set(task.id, { index, run, acceptedMs: now - start, reportAt: now + 180 + (index * 31 % 140) });
      if (index % 15 === 0) {
        lost.add(task.id);
        throw Object.assign(new Error('simulated acknowledgement loss'), { requestId: run.dispatchId });
      }
      return run;
    },
    async recover(task) {
      const known = runs.get(task.id)?.run;
      if (known && lost.delete(task.id)) recovered++;
      return known ?? null;
    },
    async inspect(run) {
      const entry = runs.get(run.taskId);
      assert.deepEqual(run, entry.run);
      if (entry.index % 13 === 0 && !entry.probeFailed) {
        entry.probeFailed = true;
        probeFailures++;
        throw new Error('simulated transient observation failure');
      }
      const now = performance.now();
      if (now < entry.reportAt) return { state: 'running' };
      executing.delete(run.taskId);
      if (entry.index % 11 === 0 && !entry.waitedForReport) {
        entry.waitedForReport = true;
        delayed++;
        return { state: 'idle', completion: { dispatchId: run.dispatchId, outcome: 'succeeded' } };
      }
      reserved.delete(run.worktreeId);
      entry.finishedMs = now - start;
      return { state: 'idle', report: { taskId: run.taskId, version: run.version, attempt: run.attempt,
        outcome: 'success', summary: '模拟结果已通过独立检查。', checks: [
          { criterionId: 'C1', name: '结果对应性', status: 'passed', details: `fixture input/output: ${entry.index}` },
        ] } };
    },
  };
  return { executor, runs, stats: () => ({ peak, recovered, probeFailures, delayed, remainingReservations: reserved.size }) };
}

async function exercise(limit, contention, implementation) {
  const { Store, Controller } = implementation;
  const root = mkdtempSync(join(tmpdir(), `orca-scale-${limit}-`));
  let store = new Store(join(root, 'state'));
  let controller;
  try {
    const configured = { maxParallel: limit, staleMs: 300000, maxAttempts: 3,
      workers: [{ id: 'sim', agent: 'fixture', roles: ['verify'] }] };
    const expected = Array.from({ length: workload }, (_, i) => ({
      id: `A-${String(i + 1).padStart(3, '0')}`, version: 1, attempt: 0, state: 'queued',
      goal: '核验通用仿真结果', instructions: [], readOnly: true, retryPhase: 'verify', acceptance,
      worktreeId: contention && i % 5 === 0 ? `shared-${i % 3}` : `private-${i}`,
      worktreePath: join(root, `fixture-${i}`),
    }));
    store.transaction(() => {
      for (const task of expected) store.put(task);
      for (let i = 1; i <= 5000; i++) store.put({ id: `A-${i + 1000}`, state: 'completed',
        version: 1, goal: '归档历史任务' });
    });
    const start = performance.now();
    const sim = simulator(limit, start);
    const reopenController = () => {
      controller = new Controller(configured, store, sim.executor);
      controller.start();
    };
    reopenController();
    await controller.tick();
    controller.close();
    store.close();
    store = new Store(join(root, 'state'));
    reopenController();
    let final;
    do {
      if (performance.now() - start >= 30_000) {
        const pending = store.list().filter(({ state }) => state !== 'completed');
        const counts = Object.groupBy(pending, ({ state }) => state);
        assert.fail(`concurrency ${limit}: ${JSON.stringify(Object.entries(counts).map(([state, tasks]) =>
          [state, tasks.length, tasks[0].id, tasks[0].detail]))}`);
      }
      await delay(5);
      await controller.tick();
      final = expected.map(({ id }) => store.get(id));
    } while (final.some(({ state }) => state !== 'completed'));
    const ms = performance.now() - start;
    const stats = sim.stats();
    assert.equal(stats.peak, limit);
    assert.equal(stats.remainingReservations, 0);
    assert.equal(stats.recovered, Math.floor(workload / 15));
    assert.equal(stats.probeFailures, Math.floor(workload / 13));
    assert.equal(stats.delayed, Math.floor(workload / 11));
    assert.equal(sim.runs.size, expected.length);
    assert.equal(final.length, expected.length);
    final.forEach((task, i) => {
      assert.equal(task.version, expected[i].version);
      assert.equal(task.worktreeId, expected[i].worktreeId);
      assert.equal(task.attempt, 1);
      assert.deepEqual(task.acceptance, expected[i].acceptance);
      assert.equal(task.result.checks[0].status, 'passed');
    });
    const observed = [...sim.runs.values()];
    return { limit, contention, completed: final.length, ...stats, throughputTasksPerSec: Number((workload * 1000 / ms).toFixed(2)),
      queueP95ms: percentile(observed.map(({ acceptedMs }) => acceptedMs), 0.95),
      completionP95ms: percentile(observed.map(({ finishedMs }) => finishedMs), 0.95) };
  } finally {
    controller?.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const reference = process.argv[2] && await import(pathToFileURL(resolve(process.argv[2])));
const repeat = Number(process.argv[3] ?? '1');
assert.ok(Number.isSafeInteger(repeat) && repeat >= 1 && repeat <= 9, 'Pass a sample count from 1 to 9.');
const implementations = { ...(reference && { baseline: reference }), current: { Store, Controller } };
const results = [];
for (const contention of [false, true]) {
  for (const limit of [10, 30, 100]) {
    const samples = Object.fromEntries(Object.keys(implementations).map((name) => [name, []]));
    for (let i = 0; i < repeat; i++) {
      const versions = Object.entries(implementations);
      for (const [name, implementation] of (i % 2 ? versions.reverse() : versions)) {
        samples[name].push(await exercise(limit, contention, implementation));
      }
    }
    const metrics = ['throughputTasksPerSec', 'queueP95ms', 'completionP95ms'];
    const medians = Object.fromEntries(Object.entries(samples).map(([name, observations]) => [
      name, { ...observations[0], ...Object.fromEntries(metrics.map((metric) =>
        [metric, percentile(observations.map((observation) => observation[metric]), 0.5)])) },
    ]));
    results.push({ ...medians, ...(repeat > 1 && { samples }) });
  }
}
console.log(JSON.stringify({ workload, archived: 5000, ...(repeat > 1 && { repeat }), results }, null, 2));
