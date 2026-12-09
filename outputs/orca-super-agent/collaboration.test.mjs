import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Controller, Store } from './controller.mjs';
import { applyDependency } from './collaboration.mjs';

test('a Worker waits for its new dependency while an unrelated task keeps running', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-collaboration-'));
  let store = new Store(root);
  let controller;
  t.after(() => { controller?.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const goal = 'SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '核对三份样例交付物',
    tasks: ['检查数据摘要', '核对说明文档', '生成数据清单'].map((goal, i) => ({
      key: 'work' + i, goal, readOnly: true, intensity: 'low', acceptance: ['核对实际产物'], dependsOn: [],
    })),
  });
  const options = { requestId: 'fixture-submission-1' };
  const plan = store.create(goal, options);
  assert.equal(store.create(goal, options).id, plan.id);
  assert.throws(() => store.create('另一项任务', options), /不同内容/);
  const [requester, independent, producer] = plan.childIds;
  const expected = store.get(requester).acceptance;
  const launches = [];
  const config = { approvals: false, maxParallel: 2, maxAttempts: 6, pollMs: 1000, mode: 'orca',
    workers: [{ id: 'fixture', model: 'gpt-6.2-sol', agent: 'codex', effort: 'low', roles: ['investigate', 'verify'] }] };
  const executor = {
    async launch({ task, attempt }) {
      launches.push([task.id, attempt]);
      return { taskId: task.id, version: task.version, attempt, dispatchId: task.id + ':' + attempt };
    },
    async inspect(run) {
      if (run.taskId === requester && run.attempt === 1) return { state: 'idle', report: {
        taskId: requester, version: 1, attempt: 1, outcome: 'blocked', summary: '缺少同组的数据清单。',
        collaboration: { taskId: producer, reason: '需要核验清单来源。' },
      } };
      return { state: 'running' };
    },
  };
  controller = new Controller(config, store, executor);
  controller.start();
  await controller.tick();
  await controller.tick();
  assert.deepEqual(launches, [[requester, 1], [independent, 1], [producer, 1]]);
  assert.deepEqual(store.get(requester).dependencies, [producer]);
  assert.equal(store.get(requester).state, 'queued');
  assert.equal(store.get(independent).state, 'running');
  controller.close();
  store.close();

  store = new Store(root);
  assert.equal(store.create(goal, options).id, plan.id);
  assert.equal(store.list().length, 4);
  controller = new Controller(config, store, executor);
  controller.start();
  await controller.tick();
  assert.equal(launches.length, 3);
  store.change(producer, (task) => { task.state = 'completed'; task.run = null; });
  await controller.tick();
  assert.deepEqual(launches.at(-1), [requester, 2]);
  assert.equal(store.get(requester).version, 1);
  assert.deepEqual(store.get(requester).acceptance, expected);
  assert.equal(store.history(requester, 8, 'dependency_added').length, 1);

  store.change(producer, (task) => { task.state = 'queued'; applyDependency(store, task, { taskId: requester, reason: '循环' }); });
  assert.equal(store.get(producer).state, 'needs_input');
  assert.match(store.get(producer).detail, /循环/);
  assert.deepEqual(store.get(producer).dependencies, []);
  store.change(requester, (task) => applyDependency(store, task, { taskId: producer, reason: '重复' }));
  assert.deepEqual(store.get(requester).dependencies, [producer]);
  assert.match(store.get(requester).detail, /已登记/);
});
