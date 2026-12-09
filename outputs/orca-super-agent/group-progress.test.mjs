import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from './controller.mjs';

test('group progress stays consistent across separate writers, restart and legacy migration', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-dirty-groups-'));
  const queue = new Store(root);
  let reader;
  t.after(() => { reader?.close(); queue.close(); rmSync(root, { recursive: true, force: true }); });
  const create = () => queue.create('SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: '检查多种样例',
    tasks: ['first', 'second'].map((key) => ({ key, goal: '核验 ' + key, readOnly: true, intensity: 'low',
      acceptance: ['证据齐全'], dependsOn: [] })),
  }));
  const parent = create();
  const untouched = create();
  const [first, second] = parent.childIds;
  queue.settleGroups();
  const other = queue.get(untouched.id);
  queue.change(first, (child) => { child.state = 'completed'; });
  reader = new Store(root);
  reader.settleGroups();
  assert.match(reader.get(parent.id).detail, /1\/2/);
  assert.deepEqual(reader.get(untouched.id), other);
  const before = reader.history(parent.id, 100, 'group_progress');
  reader.settleGroups();
  assert.deepEqual(reader.history(parent.id, 100, 'group_progress'), before);
  reader.close();
  reader = undefined;

  queue.db.exec('DROP TRIGGER mark_group_insert; DROP TRIGGER mark_group_update; DROP TABLE dirty_task_groups;');
  queue.change(second, (child) => { child.state = 'completed'; });
  reader = new Store(root);
  reader.settleGroups();
  assert.equal(reader.get(parent.id).state, 'completed');
  assert.deepEqual(reader.get(untouched.id), other);
});

test('legacy plans expand once and a concurrent instruction fences off a previously read plan', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-plans-'));
  const controller = new Store(root);
  const writer = new Store(root);
  t.after(() => {
    writer.close();
    controller.close();
    rmSync(root, { recursive: true, force: true });
  });
  const goal = 'SUPER_AGENT_PLAN\n' + JSON.stringify({
    goal: '复核隔离目录',
    tasks: ['first', 'second'].map((key) => ({
      key, goal: '核验 ' + key, readOnly: true, intensity: 'low', dependsOn: [], acceptance: ['证据齐全'],
    })),
  });
  const untouched = writer.insertTask(goal);
  const revised = writer.insertTask(goal);
  const malformed = writer.insertTask('SUPER_AGENT_PLAN\n{');
  const transaction = controller.transaction.bind(controller);
  controller.transaction = (apply) => {
    controller.transaction = transaction;
    writer.update(revised.id, '请等补充材料。');
    return transaction(apply);
  };
  controller.expandPendingPlans();
  controller.expandPendingPlans();
  assert.deepEqual(controller.get(untouched.id).childIds, [`${untouched.id}.1`, `${untouched.id}.2`]);
  assert.equal(controller.history(untouched.id, 10, 'task_plan').length, 1);
  assert.equal(controller.get(revised.id).version, 2);
  assert.equal(controller.get(revised.id).childIds, undefined);
  assert.equal(controller.get(malformed.id).state, 'needs_input');
});
