import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Controller, Store } from '../../outputs/orca-super-agent/controller.mjs';
import { cancellationKey } from '../../outputs/orca-super-agent/policy-decisions.mjs';

const protocol = 'dispatch-v1';
const live = { state: 'running', dispatchId: 'D', sessionId: 'S' };
const proof = { ...live, state: 'exited', cancelProof: 'process_stopped' };
function seed(store) {
  const id = store.create('S4 synthetic stop').id;
  const run = { kind:'supervised', taskId:id, workerId:'w', version:1, attempt:1,
    dispatchId:'D', sessionId:'S', orcaRunId:'run_fixture' };
  store.change(id, { state:'running', phase:'implement', workerId:'w', run, runVersion:1,
    attempt:1, launchToken:'T', worktreeId:'tree' });
  store.cancel(id);
  return id;
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 's4-stop-'));
  const store = new Store(dir);
  const id = seed(store);
  const sink = join(dir, 'received');
  writeFileSync(sink, '');
  t.after(() => {
    store.close();
    rmSync(dir, { recursive:true, force:true, maxRetries:6 });
  });
  const calls = () => readFileSync(sink, 'utf8').split('\n').filter(Boolean);
  return { dir, store, id, sink, calls };
}

// Terminate the writer without closing SQLite, releasing ownership or running finally.
async function writer(moduleURL, dir, id, barrier, sink) {
  const { Store, Controller } = await import(moduleURL);
  const { appendFileSync, writeFileSync } = await import('node:fs');
  const db = new Store(dir);
  const controller = new Controller({}, db, {
    stopReceiptProtocol: () => 'dispatch-v1',
    inspect: async () => ({ state:'running', dispatchId:'D', sessionId:'S' }),
    async stop(run, { issue, requestId }) {
      return issue(() => {
        appendFileSync(sink, String(requestId) + '\n', { flush:true });
        if (barrier === 'transport') process.exit(73);
        return { confirmed:true, dispatchId:run.dispatchId };
      });
    }
  });
  controller.start();
  const exec = db.db.exec.bind(db.db);
  db.db.exec = sql => {
    if (sql === 'COMMIT') {
      const row = db.get(id);
      const phase = row.stopRequest?.phase ?? (row.state === 'cancelled' ? 'settled' : '');
      if (phase && barrier.startsWith(phase+'-')) {
        if (barrier.endsWith('-post')) exec(sql);
        writeFileSync(dir + '/barrier.json', JSON.stringify(row), { flush:true });
        process.exit(72);
      }
    }
    return exec(sql);
  };
  await controller.observe(db.get(id));
  process.exit(74);
}
function crash(f, barrier) {
  const args = [new URL('../../outputs/orca-super-agent/controller.mjs', import.meta.url).href, f.dir, f.id, barrier, f.sink];
  const child = spawnSync(process.execPath, ['--no-warnings','--input-type=module','-e',
    'await (' + writer.toString() + ')(...' + JSON.stringify(args) + ')'],
    { windowsHide:true, timeout:20000, encoding:'utf8' });
  assert.ifError(child.error);
  assert.equal(child.status, barrier === 'transport' ? 73 : 72, child.stderr || 'missed ' + barrier);
  if (barrier !== 'transport') return JSON.parse(readFileSync(join(f.dir, 'barrier.json')));
}

for (const [barrier, visible, writesBefore, writesAfter, requests] of [
  ['prepared-pre', 'none', 0, 1, 1],
  ['prepared-post', 'prepared', 0, 1, 2],
  ['admitted-pre', 'prepared', 0, 1, 2],
  ['admitted-post', 'admitted', 0, 0, 1],
  ['transport', 'admitted', 1, 1, 1],
  ['settled-pre', 'admitted', 1, 1, 1],
  ['settled-post', 'cancelled', 1, 1, 1],
]) test('S4 stop process loss at ' + barrier, async t => {
  const f = fixture(t);
  const { store, id, calls, sink } = f;
  const before = crash(f, barrier);
  const row = store.get(id);
  assert.equal(row.stopRequest?.phase ?? (row.state === 'cancelled' ? 'cancelled' : 'none'), visible);
  assert.equal(calls().length, writesBefore);
  const requestId = store.history(id, 20, 'stop_requested')[0]?.payload.requestId;
  if (visible !== 'none') assert.ok(requestId);
  if (visible === 'prepared') {
    assert.equal(row.stopAttempted, false);
    assert.equal(row.stopRequest.requestId, before.stopRequest.requestId);
    assert.equal(row.stopRequest.targetKey, cancellationKey(row));
  }
  if (visible === 'admitted') assert.equal(row.stopAttempted, true);
  const controller = new Controller({}, store, {
    stopReceiptProtocol: () => protocol,
    inspect: async () => live,
    async stop(run, options) {
      // A second SQLite connection must already see the committed admission.
      const peer = new Store(f.dir);
      try {
        const actual = peer.get(id).stopRequest;
        assert.equal(actual.phase, 'admitted');
        assert.equal(actual.requestId, options.requestId);
      } finally { peer.close(); }
      return options.issue(() => {
        appendFileSync(sink, options.requestId + '\n');
        return { confirmed:true, dispatchId:run.dispatchId };
      });
    }
  });
  controller.start();
  try {
    const snapshot = store.get(id);
    await Promise.all([controller.observe(snapshot), controller.observe(snapshot)]);
    await controller.observe(store.get(id));
    assert.equal(calls().length, writesAfter);
    assert.equal(store.history(id, 20, 'stop_requested').length, requests);
    const keys = store.history(id, 20, 'stop_requested').map(e => e.payload.requestId);
    assert.equal(new Set(keys).size, 1);
    if (requestId) assert.equal(keys[0], requestId);
    assert.ok(calls().every(key => key === keys[0]));
    if (visible === 'admitted') {
      assert.equal(store.get(id).state, 'cancel_pending');
      assert.equal(store.get(id).stopRequest.requestId, requestId);
      await controller.observeCancellation(store.get(id), { ...proof, dispatchId:'foreign' });
      await controller.observeCancellation(store.get(id), { ...live, state:'exited' });
      assert.equal(store.get(id).state, 'cancel_pending');
      await controller.observeCancellation(store.get(id), proof);
    }
    assert.equal(store.get(id).state, 'cancelled');
    assert.equal(store.history(id, 20, 'stop_confirmed').length, 1);
    assert.equal(store.history(id, 20, 'worker_reassign').length, 0);
    assert.equal(store.history(id, 20, 'launched').length, 0);
    t.diagnostic(JSON.stringify({ barrier, writer:barrier === 'transport' ? 73 : 72,
      visible, requests, keys, writesBefore, writesAfter:calls().length, final:store.get(id).state }));
  } finally { controller.close(); }
});

test('S4 pending intent requires original target, receipt, recorded preparation and current grant', async t => {
  const f = fixture(t);
  const { store, id } = f;
  crash(f, 'prepared-post');
  const prepared = store.get(id);
  const old = prepared.stopRequest;
  const sends = [];
  const adapter = {
    stopReceiptProtocol: () => protocol,
    async stop(run, { issue, requestId }) {
      return issue(() => { sends.push(requestId); return { confirmed:true, dispatchId:run.dispatchId }; });
    }
  };
  const controller = new Controller({}, store, adapter);
  controller.start();
  try {
    for (const patch of [
      { phase:undefined }, { phase:'admitted' }, { phase:'unknown' }, { targetKey:undefined },
      { targetKey:'other' }, { frozen:true }, { requestId:undefined }, { requestId:'changed' },
      { protocol:'unknown' }, { count:2 },
    ]) {
      store.change(id, { stopRequest:{ ...old, ...patch } });
      await controller.observeCancellation(store.get(id), live);
      assert.deepEqual(sends, [], JSON.stringify(patch));
    }
    store.change(id, { stopRequest:old });
    for (const patch of [
      { dispatchId:undefined }, { sessionId:undefined }, { sessionId:'other' }, { dispatchId:'other' },
      { state:'unknown' }, { state:'exited' }, { state:'idle' }, { workerId:'other' },
    ]) {
      await controller.observeCancellation(store.get(id), { ...live,...patch });
      assert.deepEqual(sends, [], JSON.stringify(patch));
    }
    for (const patch of [
      { launchToken:'replacement' }, { worktreeId:'other' }, { workerId:'other' },
      { cancelTarget:null }, { stopAttempted:true }, { run:{ ...prepared.run, quotaStop:{ requestId:'Q' } } }
    ]) {
      const row = { ...prepared, ...patch };
      store.put(row);
      await controller.observeCancellation(row, live);
      assert.deepEqual(sends, [], JSON.stringify(patch));
    }
    store.put(prepared);
    controller.close();
    await new Controller({}, store, adapter).observeCancellation(store.get(id), live);
    assert.deepEqual(sends, []);
    controller.start();
    const prior = store.history(id, 1, 'stop_requested')[0];
    store.statement("UPDATE events SET payload='{}' WHERE seq=?").run(prior.seq);
    await controller.observeCancellation(store.get(id), live);
    assert.deepEqual(sends, []);
    store.statement('UPDATE events SET payload=? WHERE seq=?').run(JSON.stringify(prior.payload), prior.seq);
    await controller.observeCancellation(store.get(id), live);
    assert.deepEqual(sends, [old.requestId]);
  } finally { controller.close(); }
});

test('S4 an admitted stop guard is single-use and protocol cannot be downgraded on handoff', async t => {
  const { store, id } = fixture(t);
  let writes = 0;
  let duplicateDenied = false;
  const controller = new Controller({}, store, {
    stopReceiptProtocol: () => protocol,
    async stop(run, { issue }) {
      issue(() => { writes++; });
      try { issue(() => { writes++; }); } catch { duplicateDenied = true; }
      throw Error('synthetic lost reply');
    }
  });
  controller.start();
  await controller.observeCancellation(store.get(id), live);
  controller.close();
  assert.equal(writes, 1);
  assert.equal(duplicateDenied, true);
  const pinned = store.get(id).stopRequest;
  const next = new Controller({}, store, { stop:async () => { writes++; return true; } });
  next.start();
  try {
    await next.observeCancellation(store.get(id), { ...live, state:'exited' });
    assert.equal(store.get(id).state, 'cancel_pending');
    assert.deepEqual(store.get(id).stopRequest, pinned);
    assert.equal(writes, 1);
  } finally { next.close(); }
});
