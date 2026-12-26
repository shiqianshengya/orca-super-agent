import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { handoffFor } from './handoff.mjs';
import { Store } from './controller.mjs';
import { taskCommand } from './task-commands.mjs';

test('handoff reuses versioned evidence across code, documents and data without changing queued work', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-handoff-'));
  let store = new Store(root);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const cases = [['代码回归', 'src.mjs'], ['文档评审', 'report.md'], ['数据核对', 'results.csv']];
  store.event(null, 'workspace_note', { text: '交付前核对数据来源。' });
  for (let i = 0; i < 210; i++) store.event(null, 'audit', { i });

  const ids = cases.map(([goal, file]) => {
    const task = store.create(goal);
    writeFileSync(join(root, file), goal);
    store.change(task.id, (current) => {
      current.worktreePath = root;
      current.version = 2;
      current.attempt = 3;
      current.acceptance = [{ id: 'C1', text: '能找到实际交付物。' }];
    });
    for (const [version, attempt, files, quota] of [
      [1, 1, ['stale.txt']], [2, 2, [file, '../outside', 'C:\\absolute.txt']], [2, 3, ['quota.txt'], true],
    ]) {
      store.event(task.id, 'worker_report', { taskId: task.id, version, attempt, phase: 'investigate',
        outcome: 'success', summary: '已有证据。', checks: [], files, quota });
    }
    return task.id;
  });
  const snapshot = ids.map((id) => store.get(id));
  store.close();
  store = new Store(root);
  for (const [index, id] of ids.entries()) {
    const stored = store.get(id);
    const pack = taskCommand(store, {}, 'handoff', { id, version: 2 });
    assert.equal(pack.worktree, root);
    assert.deepEqual(pack.acceptance, stored.acceptance);
    assert.deepEqual(pack.artifacts.map(({ path }) => path), [cases[index][1]]);
    assert.equal(pack.reports[0].attempt, 2);
    assert.equal(pack.notes[0].text, '交付前核对数据来源。');
    assert.equal(pack.reports[0].verificationPassed, false);
  }
  assert.deepEqual(ids.map((id) => store.get(id)), snapshot);
  assert.equal(taskCommand(store, {}, 'memory').length, 1);
});

test('checkpoints expose counters only for a matching worktree and phase until a report arrives', t => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-checkpoint-'));
  const db = new Store(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const task = db.change(db.create('Resume fixture').id, { version: 2, attempt: 3, phase: 'implement',
    worktreeId: 'tree', run: { dispatchId: 'dispatch' }, acceptance: [{ id: 'C1', text: 'unchanged' }] });
  const fact = { attempt: 3, version: 2, worktreeId: 'tree', dispatchId: 'dispatch', phase: 'implement',
    step: 9, slot: 1, checkpoint: { tools: 5, errors: 1, output: 32768, prompt: 'private' }, source: 'private' };
  db.event(task.id, 'worker_continuation', fact);
  const pack = handoffFor(db, task);
  assert.deepEqual(pack.checkpoint, { attempt: 3, step: 9, slot: 1, tools: 5, errors: 1,
    output: 32768, status: 'worker_continuation' });
  assert.deepEqual(pack.acceptance, task.acceptance);
  assert.deepEqual(pack.reports, []);
  assert.deepEqual(handoffFor(db, { ...task, attempt: 4, run: null }).checkpoint, pack.checkpoint);
  for (const patch of [{ phase: 'verify' }, { version: 3 }, { worktreeId: 'different' }, { attempt: 5 },
    { run: { dispatchId: 'other' } }]) assert.equal(handoffFor(db, { ...task, ...patch }).checkpoint, undefined);
  db.event(task.id, 'worker_report', { taskId: task.id, version: 2, attempt: 3, phase: 'implement',
    outcome: 'blocked', summary: 'Late report', late: true });
  assert.equal(handoffFor(db, task).checkpoint, undefined);
  assert.deepEqual(db.get(task.id), task);
});
