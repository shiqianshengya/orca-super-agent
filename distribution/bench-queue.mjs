import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Controller, Store } from '../outputs/orca-super-agent/controller.mjs';

function p95(operation) {
  const durations = Array.from({ length: 35 }, () => {
    const start = performance.now();
    operation();
    return performance.now() - start;
  });
  return Number(durations.sort((a, b) => a - b)[33].toFixed(3));
}

const fixture = mkdtempSync(join(tmpdir(), 'orca-queue-bench-'));
const store = new Store(join(fixture, 'queries'));

function seed(store) {
  store.transaction(() => {
    for (let i = 1; i <= 5000; i++) {
      const first = i - (i - 1) % 5;
      const parentId = first < i ? `A-${first}` : null;
      store.put({ id: `A-${i}`, parentId,
        ...(parentId ? { dependencies: [] } : i <= 1000 ? { childIds: [1, 2, 3, 4].map((n) => `A-${i + n}`) } : {}),
        state: 'completed', version: 1, goal: 'x'.repeat(1500) });
    }
    for (let i = 1; i <= 100000; i++) store.event(`A-${i % 5000}`, i % 4 ? 'state' : 'worker_report');
  });
}

async function idlePoll(implementation, directory) {
  const queue = new implementation.Store(join(fixture, directory));
  const unexpected = () => assert.fail('An idle queue must have no executor calls');
  const controller = new implementation.Controller({ maxParallel: 2, approvals: true }, queue,
    { launch: unexpected, inspect: unexpected, recover: unexpected });
  controller.start();
  try {
    seed(queue);
    await controller.tick();
    const before = queue.list();
    const timings = [];
    for (let i = 0; i < 35; i++) {
      const start = performance.now();
      await controller.tick();
      timings.push(performance.now() - start);
    }
    assert.deepEqual(queue.list(), before);
    timings.sort((a, b) => a - b);
    return { p50: +timings[17].toFixed(3), p95: +timings[33].toFixed(3) };
  } finally {
    controller.close();
    queue.close();
  }
}

async function dispatchDuringRecovery({ Store, Controller }, label) {
  const durations = [];
  for (let trial = 0; trial < 20; trial++) {
    const queue = new Store(join(fixture, `recovery-${label}-${trial}`));
    const original = queue.create('添加导出按钮');
    queue.change(original.id, (task) => Object.assign(task, { state: 'attention', launchUncertain: true, attempt: 1 }));
    const sibling = queue.create('添加导入按钮');
    const launches = [];
    let acceptedAt;
    const controller = new Controller({ maxParallel: 2, maxAttempts: 4,
      workers: [{ id: 'fixture', agent: 'fixture', roles: ['implement'] }] }, queue, {
      async recover() { await delay(200); return null; },
      async launch({ task }) {
        launches.push(task.id);
        acceptedAt = performance.now();
        return { sessionId: `fixture:${task.id}`, worktreeId: `fixture:${task.id}` };
      },
    });
    controller.start();
    try {
      const start = performance.now();
      await controller.tick({ waitForDispatch: false });
      await controller.drain();
      assert.deepEqual(launches, [sibling.id]);
      assert.equal(queue.get(sibling.id).state, 'running');
      assert.equal(queue.get(original.id).state, 'attention');
      durations.push(acceptedAt - start);
    } finally { controller.close(); queue.close(); }
  }
  durations.sort((a, b) => a - b);
  return { p50: +durations[9].toFixed(3), p95: +durations[18].toFixed(3) };
}

async function observeMixedHistory(previous, current) {
  const trials = 35;
  const queueSize = 5000;
  const startAt = new Date(Date.now() - 70_000).toISOString();
  function prepare({ Store, Controller }, label) {
    const queue = new Store(join(fixture, `mixed-${label}`));
    const inspected = [];
    const controller = new Controller({ maxParallel: 2, staleMs: 60_000 }, queue, {
      async inspect(run) { inspected.push(run.dispatchId); return { state: 'running' }; },
    });
    queue.transaction(() => {
      for (let i = 1; i <= queueSize; i++) {
        const active = i === 1;
        queue.put({ id: `A-${i}`, version: 1, goal: 'x'.repeat(1500),
          state: active ? 'running' : i % 3 === 0 ? 'cancelled' : 'needs_input',
          ...(active && { run: { dispatchId: 'live' }, attempt: 1, updatedRunAt: startAt }),
        });
      }
    });
    controller.start();
    const tasks = queue.list();
    return { controller, queue, tasks, inspected, timings: { tick: [], watchdog: [] } };
  }
  const subjects = [prepare(previous, 'reference'), prepare(current, 'current')];
  const collect = (durations) => {
    durations.sort((a, b) => a - b);
    return { p50: +durations[17].toFixed(3), p95: +durations[33].toFixed(3) };
  };
  try {
    for (const { controller } of subjects) { await controller.tick(); controller.watchdog(); }
    for (let i = 0; i < trials; i++) {
      for (const { controller, timings } of (i % 2 ? subjects.slice().reverse() : subjects)) {
        const start = performance.now();
        await controller.tick();
        const ticked = performance.now();
        controller.watchdog();
        timings.tick.push(ticked - start);
        timings.watchdog.push(performance.now() - ticked);
      }
    }
    const results = subjects.map(({ queue, tasks, inspected, timings }) => {
      assert.deepEqual(queue.list(), tasks);
      assert.deepEqual(inspected, Array(trials + 1).fill('live'));
      const notices = queue.history('A-1', 10, 'worker_progress_unconfirmed');
      assert.deepEqual(notices.map(({ payload }) => payload), [{ attempt: 1, since: startAt }]);
      return { tick: collect(timings.tick), watchdog: collect(timings.watchdog) };
    });
    return { tasks: queueSize, trials, previous: results[0], current: results[1] };
  } finally {
    for (const { controller, queue } of subjects) { controller.close(); queue.close(); }
  }
}

try {
  seed(store);
  const legacy = () => store.list().filter((task) => !task.parentId).slice(-8);
  const scoped = () => store.list({ recentRoots: true });
  assert.deepEqual(scoped(), legacy());
  const history = () => store.history('A-100');
  const indexedEvents = history();
  const current = { taskStatusP95: p95(scoped), historyP95: p95(history) };
  store.db.exec('DROP INDEX events_by_task; DROP INDEX events_by_kind');
  assert.deepEqual(history(), indexedEvents);
  const previous = { taskStatusP95: p95(legacy), historyP95: p95(history) };
  const reference = process.argv[2];
  const baseline = reference && await import(pathToFileURL(resolve(reference)));
  const implementations = { previous: baseline, current: { Controller, Store } };
  const idleControllerTick = baseline ? {} : undefined;
  const dispatchWith200msRecovery = baseline ? {} : undefined;
  if (baseline) {
    for (const [label, implementation] of Object.entries(implementations)) {
      idleControllerTick[label] = await idlePoll(implementation, label);
      dispatchWith200msRecovery[label] = await dispatchDuringRecovery(implementation, label);
    }
  }
  console.log(JSON.stringify({ tasks: 5000, events: 100000, trials: 35, unit: 'ms', previous, current,
    idleControllerTick, dispatchWith200msRecovery,
    mixedHistory: baseline && await observeMixedHistory(baseline, implementations.current) }, null, 2));
} finally {
  store.close();
  rmSync(fixture, { recursive: true, force: true });
}
