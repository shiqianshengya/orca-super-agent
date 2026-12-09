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
