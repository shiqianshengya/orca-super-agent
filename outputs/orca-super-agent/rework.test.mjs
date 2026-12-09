import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Controller, Store } from './controller.mjs';

test('group rework via the panel bridge reopens one child and only its transitive dependents', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-rework-'));
  const dataDir = join(root, 'state');
  const configuration = join(root, 'config.json');
  const config = { mode: 'orca', projectPath: root, dataDir, approvals: true, maxParallel: 2, maxAttempts: 6,
    workers: [{ id: 'fake', agent: 'test', roles: ['any'] }] };
  writeFileSync(configuration, JSON.stringify(config));
  const store = new Store(dataDir);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const create = (key, dependsOn = []) => ({
    key, dependsOn, goal: `实现 ${key}`, readOnly: false, intensity: 'low', acceptance: [`核验 ${key}`],
  });
  const rootTask = store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '隔离返工测试',
    tasks: [create('survey'), create('build', ['survey']), create('verify', ['build']), create('summarize', ['verify']), create('peer')],
  }));
  const [survey, build, verify, summarize, peer] = rootTask.childIds;
  for (const child of rootTask.childIds) store.change(child, (row) => {
    row.state = 'completed';
    row.worktreeId = `worktree:${child}`;
    row.worktreePath = join(root, child);
    row.result = { version: 1, summary: 'verified' };
  });
  store.settleGroups();
  const original = store.get(build);
  const api = fileURLToPath(new URL('./approval-panel-api.mjs', import.meta.url));
  const call = (name, args) => JSON.parse(execFileSync(process.execPath, [api, configuration, name, JSON.stringify(args)],
    { encoding: 'utf8' }));
  const board = call('list', {});
  assert.equal(board.result.reviews[0].reworkChoices.length, 5);
  const payload = { id: rootTask.id, version: 1, text: '调整样例页面布局' };
  assert.match(call('rework', payload).error, /选择/);
  const report = call('rework', { ...payload, childId: build });
  assert.deepEqual(report, { ok: true, result: { id: build, waiting: [verify, summarize] } });
  assert.equal(store.get(rootTask.id).state, 'group_active');
  assert.equal(store.get(rootTask.id).version, 2);
  assert.equal(store.get(rootTask.id).result, null);
  assert.equal(call('rework', { ...payload, childId: build }).ok, false);
  assert.equal(store.get(verify).version, 2);
  assert.equal(store.get(summarize).state, 'queued');
  assert.equal(store.get(survey).version, 1);
  assert.equal(store.get(peer).state, 'completed');
  assert.equal(store.get(build).worktreePath, original.worktreePath);
  assert.deepEqual(store.get(build).acceptance, original.acceptance);

  const launches = [];
  const worker = {
    async launch({ task }) { launches.push(task.id); return { worktreeId: task.worktreeId, worktreePath: task.worktreePath }; },
  };
  const controller = new Controller(config, store, worker);
  controller.start();
  try { await controller.tick(); }
  finally { controller.close(); }
  assert.deepEqual(launches, [build]);
  assert.equal(store.get(verify).state, 'queued');
});

test('all rework records the shared reason and preserves dependency order and workspaces', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-all-rework-'));
  const store = new Store(join(root, 'state'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const task = store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '测试全部返工',
    tasks: [
      { key: 'first', goal: '实现第一项', readOnly: false, intensity: 'low', acceptance: ['通过第一项'], dependsOn: [] },
      { key: 'other', goal: '实现另一项', readOnly: false, intensity: 'low', acceptance: ['通过另一项'], dependsOn: [] },
      { key: 'verify', goal: '核验两项', readOnly: true, intensity: 'low', acceptance: ['通过核验'], dependsOn: ['first', 'other'] },
    ],
  }));
  for (const id of task.childIds) store.change(id, (row) => {
    row.state = 'completed';
    row.worktreeId = `worktree:${id}`;
    row.result = { version: 1, summary: 'verified' };
  });
  store.settleGroups();
  const original = task.childIds.map((id) => store.get(id));
  const options = { all: true, isAccepted: () => false };
  const reason = '按统一的样例版式重新整理。';
  assert.throws(() => store.rework(task.id, 1, ' ', options), /返工要求/);
  assert.throws(() => store.rework(task.id, 1, reason, { ...options, childId: task.childIds[0] }), /不能同时/);
  assert.deepEqual(store.rework(task.id, 1, reason, options), {
    id: task.id, waiting: [task.childIds[2]], reopened: task.childIds,
  });
  assert.throws(() => store.rework(task.id, 1, reason, options), /状态已变化/);
  assert.equal(store.get(task.id).version, 2);
  for (const old of original) {
    const next = store.get(old.id);
    assert.equal(next.state, 'queued');
    assert.equal(next.version, 2);
    assert.equal(next.worktreeId, old.worktreeId);
    assert.deepEqual(next.acceptance, old.acceptance);
    assert.deepEqual(next.dependencies, old.dependencies);
    assert.ok(next.instructions.at(-1).text.endsWith(reason));
  }
  assert.equal(store.history(task.id).at(-1).payload.instruction, reason);
  const launched = [];
  const controller = new Controller({ maxParallel: 3, maxAttempts: 6,
    workers: [{ id: 'fake', agent: 'test', roles: ['any'] }] }, store, {
    async launch({ task: child }) {
      launched.push(child.id);
      return { worktreeId: child.worktreeId };
    },
  });
  controller.start();
  try { await controller.tick(); }
  finally { controller.close(); }
  assert.deepEqual(launched, task.childIds.slice(0, 2));
  assert.equal(store.get(task.childIds[2]).state, 'queued');
});

test('the panel can resume a reworked child while its dependent waits for the new result', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-resume-'));
  const dataDir = join(root, 'state');
  const configuration = join(root, 'config.json');
  writeFileSync(configuration, JSON.stringify({
    mode: 'orca', projectPath: root, dataDir, approvals: true,
    workers: [{ id: 'fake', agent: 'test', roles: ['any'] }],
  }));
  const store = new Store(dataDir);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const parent = store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '测试返工后补充要求',
    tasks: [
      { key: 'build', goal: '更新样例页面', readOnly: false, intensity: 'low', acceptance: ['页面可访问'], dependsOn: [] },
      { key: 'verify', goal: '核验页面', readOnly: true, intensity: 'low', acceptance: ['核验通过'], dependsOn: ['build'] },
    ],
  }));
  const [build, verify] = parent.childIds;
  for (const id of parent.childIds) store.change(id, (row) => {
    row.state = 'completed';
    row.attempt = 1;
    row.runVersion = 1;
    row.attemptsThisVersion = 1;
    row.worktreeId = `worktree:${id}`;
    row.worktreePath = join(root, id);
    row.result = { version: 1, summary: 'verified' };
  });
  store.settleGroups();
  store.rework(parent.id, 1, '更新页面。', { all: true, isAccepted: () => false });
  store.change(build, (row) => { row.state = 'needs_input'; });
  const before = store.get(build);
  const waiting = store.get(verify);
  assert.equal(waiting.state, 'queued');
  assert.equal(waiting.runVersion, 1);
  assert.equal(waiting.attemptsThisVersion, 0);

  const api = fileURLToPath(new URL('./approval-panel-api.mjs', import.meta.url));
  const resume = (version, text = '使用隔离环境核验样例。') => JSON.parse(execFileSync(process.execPath,
    [api, configuration, 'resume', JSON.stringify({ id: build, version, text })], { encoding: 'utf8' }));
  assert.match(resume(before.version, '  ').error, /补充内容/);
  assert.match(resume(undefined).error, /状态已变/);
  assert.deepEqual(resume(before.version), { ok: true, result: { id: build } });
  const after = store.get(build);
  assert.equal(after.version, before.version + 1);
  assert.equal(after.state, 'queued');
  assert.equal(after.worktreePath, before.worktreePath);
  assert.deepEqual(after.acceptance, before.acceptance);
  assert.equal(after.instructions.at(-1).text, '使用隔离环境核验样例。');
  assert.deepEqual(store.get(verify), waiting);
  assert.match(resume(before.version).error, /状态已变/);
  assert.deepEqual(store.get(build), after);

  store.change(build, (row) => { row.state = 'needs_input'; });
  store.change(verify, (row) => {
    row.runVersion = row.version;
    row.attemptsThisVersion = 1;
    row.attempt++;
  });
  assert.match(resume(after.version).error, /依赖此结果的子任务已开始/);
  assert.equal(store.get(build).state, 'needs_input');
  assert.equal(store.get(build).version, after.version);
});
