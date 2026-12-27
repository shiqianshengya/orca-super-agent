import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { patrolSnapshot } from './controller.mjs';
import { Orca } from './orca.mjs';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';

test('precheck skips only confirmed idle, reports bad config, stalled inventory and active work', async t => {
  const dir=mkdtempSync(join(tmpdir(),'guard-patrol-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cfg=join(dir,'project.json'), entry=join(import.meta.dirname,'agent.mjs');
  const run=()=>spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',`
    import {Orca} from '${new URL('./orca.mjs',import.meta.url).href}';
    import {main} from '${new URL('./agent.mjs',import.meta.url).href}';
    Orca.prototype.retiredWorkers=async()=>new Set();
    await main(['patrol','--precheck','--json','--config',process.argv[1]]);
  `,cfg],{windowsHide:true,encoding:'utf8',timeout:9000});
  for(const file of [undefined,'{','{}']){
    if(file)writeFileSync(cfg,file);
    const r=run();
    assert.equal(r.status,0,r.stderr);
    assert.equal(JSON.parse(r.stdout).healthy,false);
  }
  writeFileSync(cfg,JSON.stringify({projectPath:'./test',dataDir:'.',orcaRunId:'test'}));
  const db=new DatabaseSync(join(dir,'tasks.sqlite'));
  try{
    db.exec('CREATE TABLE controller(pid,heartbeat); CREATE TABLE tasks(id,data)');
    db.prepare('INSERT INTO controller VALUES (?,?)').run(process.pid,new Date().toISOString());
    const idle=run();
    assert.equal(idle.status,3,idle.stderr);
    assert.deepEqual(JSON.parse(idle.stdout),{healthy:true,active:0,candidates:0});
    db.prepare('INSERT INTO tasks VALUES (?,?)').run('T',JSON.stringify({id:'T',state:'running',goal:'private'}));
    const busy=run();
    assert.equal(busy.status,0);
    assert.deepEqual(JSON.parse(busy.stdout),{healthy:true,active:1,candidates:0});
    const local=spawnSync(process.execPath,['--no-warnings',entry,'patrol','--local','--json','--config',cfg],{windowsHide:true,encoding:'utf8'});
    assert.deepEqual(JSON.parse(local.stdout),{healthy:true,active:1});
    await assert.rejects(new Orca({orcaRunId:'test'}).retiredWorkers(0),/分页超时/);
  }finally{db.close()}
});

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
