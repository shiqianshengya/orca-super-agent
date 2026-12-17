import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'orca-history-'));
const size = 5000;
const trials = 35;
const open = [];
// Exact state scan used by agent.mjs at d0dbe5e. Its serve function is private.
function baselineWatcher(store, notify) {
  const states = store.statement("SELECT id, json_extract(data, '$.state') AS state FROM tasks INDEXED BY tasks_by_state ORDER BY rowid");
  const previous = new Map(states.all().map(({ id, state }) => [id, state]));
  return () => {
    for (const { id, state } of states.iterate()) {
      if (previous.get(id) !== state && ['completed', 'cancelled', 'needs_input', 'attention'].includes(state)) notify(store.get(id));
      previous.set(id, state);
    }
  };
}

async function fixture(name, directory) {
  const { Store, Controller } = await import(new URL('controller.mjs', directory));
  const { Approvals } = await import(new URL('approvals.mjs', directory));
  const store = new Store(join(root, name));
  open.push(store);
  const board = new Approvals(store, { projectPath: root });
  const parent = store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: 'group',
    tasks: ['a', 'b'].map((key) => ({ key, goal: key, readOnly: true, intensity: 'low', dependsOn: [], acceptance: ['ok'] })) }));
  const first = parent.childIds[0];
  store.transaction(() => {
    for (let i = 2; i <= size; i++) {
      const id = 'A-' + String(i).padStart(3, '0');
      store.put({ id, version: 1, state: i % 2 ? 'completed' : 'needs_input', instructions: [],
        goal: '任务 ' + i + '\n' + 'x'.repeat(1500), result: { version: 1, summary: 'done' } });
      if (i % 5 === 1) board.put({ id: 'card-' + i, taskId: id, version: 1, kind: 'review', status: 'accepted' });
    }
    for (let i = 0; i < 100000; i++) store.event(i % 2 ? null : first, 'noise', { i });
  });
  const messages = [];
  const notify = ({ id, state }) => messages.push([id, state]);
  const poll = name === 'main' ? baselineWatcher(store, notify) : store.watchSettled(notify);
  const controller = new Controller({ maxParallel: 1, staleMs: 60000, workers: [] }, store, {
    async inspect() { return { state: 'running' }; },
    async launch() { assert.fail('all slots are occupied'); },
  });
  return {
    store, first, poll() { poll(); return messages.splice(0); },
    saturate() {
      store.transaction(() => {
        const active = store.get(first);
        store.put({ ...active, state: 'running', run: { dispatchId: 'busy' } });
        for (let i = 0; i < size; i++) store.insertTask('queued ' + i + 'x'.repeat(1500));
      });
      controller.start();
    },
    saturated: () => controller.tick(),
    check() {
      controller.close();
      assert.equal(store.list({ states: ['running'] }).length, 1);
      assert.equal(store.list({ states: ['queued'] }).length, size + trials + 4);
    },
    page: () => board.snapshot({ page: 0 }),
    search: () => board.snapshot({ section: 'blocked', query: '任务 5000', page: 0 }),
    memory: () => store.history(null, 8, 'workspace_note'),
    update: () => store.update(first, 'supplement').version,
    submit: () => store.create('next').id,
  };
}
function summarize(values) {
  values.sort((a, b) => a - b);
  return { p50: +values[17].toFixed(5), p95: +values[33].toFixed(5) };
}
try {
  const main = await fixture('main', pathToFileURL(resolve(process.argv[2]) + '/'));
  const candidate = await fixture('candidate', new URL('../outputs/orca-super-agent/', import.meta.url));
  console.log({ node: process.version, roots: size, events: 100000, trials, unit: 'ms' });
  for (const action of ['page', 'search', 'memory', 'submit', 'update', 'idle', 'changed', 'saturated']) {
    if (action === 'saturated') for (const item of [main, candidate]) item.saturate();
    const times = [[], []];
    for (let i = -3; i < trials; i++) {
      const outputs = [];
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const item = [main, candidate][index];
        if (action === 'changed') item.store.change(item.first, { state: i % 2 ? 'completed' : 'attention' });
        const start = performance.now();
        outputs[index] = action === 'saturated' ? await item.saturated() :
          action === 'idle' || action === 'changed' ? item.poll() : item[action]();
        if (i >= 0) times[index].push(performance.now() - start);
      }
      assert.deepEqual(outputs[1], outputs[0], action);
      if (action === 'changed') assert.equal(outputs[0].length, 1);
    }
    const [before, after] = times.map(summarize);
    console.log(JSON.stringify({ action, before, after, p95Ratio: +(before.p95 / after.p95).toFixed(2) }));
  }
  for (const item of [main, candidate]) item.check();
} finally {
  for (const store of open) store.close();
  rmSync(root, { recursive: true, force: true });
}
