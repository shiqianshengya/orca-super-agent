import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { patrolSnapshot } from './controller.mjs';
import { Orca } from './orca.mjs';

test('read-only patrol exposes only the active identity and confirmed retired receipts', t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'patrol-'));
  const db = new DatabaseSync(join(dataDir, 'tasks.sqlite'));
  t.after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });
  db.exec('CREATE TABLE controller(pid,heartbeat); CREATE TABLE tasks(id,data); CREATE TABLE dispatch_audit(task_id,receipt)');
  db.prepare('INSERT INTO controller VALUES (?,?)').run(process.pid, new Date().toISOString());
  const config = { dataDir, staleMs: 60000, orcaRunId: 'run' };
  const put = db.prepare('INSERT INTO tasks VALUES (?,?)');
  const audit = db.prepare('INSERT INTO dispatch_audit VALUES (?,?)');
  const states = ['running','routing','launching','cancel_pending','report_pending','needs_input','queued','attention','cancelled','completed'];
  const retired = new Set();
  for (const [index, state] of states.entries()) {
    const id = 'task' + index, dispatchId = 'ctx_' + index;
    const run = { taskId: id, version: 1, attempt: 2, orcaRunId: 'run', dispatchId };
    const row = { id, state, goal: 'private', detail: 'private', version: 1, attempt: 2 };
    if (index < 5) row.run = [run, null, { ...run, attempt: 1 }, { ...run, version: 0 }, { ...run, orcaRunId: 'other' }][index];
    put.run(id, JSON.stringify(row));
    audit.run(id, JSON.stringify({ dispatchId, worktreePath: 'private' }));
    retired.add(dispatchId);
  }
  audit.run('task9', JSON.stringify({ dispatchId: 'ctx_0' }));
  audit.run('task9', JSON.stringify({ dispatchId: 'ctx_9' }));
  const before = db.prepare('PRAGMA data_version').get();
  const snapshot = patrolSnapshot(config, retired);
  assert.deepEqual(db.prepare('PRAGMA data_version').get(), before);
  assert.equal(snapshot.healthy, true);
  assert.deepEqual(snapshot.active.map(a => a.dispatchId), ['ctx_0', null, null, null, null]);
  assert.deepEqual(snapshot.candidates, [{ id: 'task8', dispatchId: 'ctx_8' }, { id: 'task9', dispatchId: 'ctx_9' }]);
  assert.ok(!JSON.stringify(snapshot).includes('private'));
  db.exec('DELETE FROM controller');
  assert.deepEqual(patrolSnapshot(config, retired).candidates, []);
  assert.equal(patrolSnapshot(config, retired).healthy, false);
});

test('patrol reads paged worker inventory without touching active, user-kept or unbound workers', async () => {
  const commands = [];
  const executor = new Orca({ orcaRunId: 'run' }, { execute(_exe, args, _opts, done) {
    commands.push(args.slice(0, 4));
    const terminalState = args[args.indexOf('--terminal-state') + 1];
    const dispatchId = args.includes('--cursor') ? 'page2' : terminalState;
    const row = { terminalState, dispatchId, runId: 'run', workerState: 'stopped', resource: { ownerDispatchId: dispatchId } };
    const workers = [row];
    for (const [id, patch] of [['live', { workerState: 'running' }], ['foreign', { runId: 'unrelated' }],
      ['detached', { resource: {} }], ['kept', { resource: { ownerDispatchId: 'kept', retainedReason: 'user_requested' } }]]) {
      workers.push({ ...row, dispatchId: id, resource: { ownerDispatchId: id }, ...patch });
    }
    const nextCursor = dispatchId === 'retained' ? 'next' : null;
    done(null, JSON.stringify({ ok: true, result: { workers, nextCursor } }));
  } });
  assert.deepEqual(await executor.retiredWorkers(), new Set(['reclaimable','retained','page2']));
  assert.deepEqual(commands, Array(3).fill(['orchestration','worker-list','--run','run']));
});
