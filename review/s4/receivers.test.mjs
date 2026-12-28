import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from '../../mobile/test/fixture.mjs';
import { Orca } from '../../outputs/orca-super-agent/orca.mjs';
import { Store, Controller } from '../../outputs/orca-super-agent/controller.mjs';
import { replayAdmission } from './launch-replay-fixture.mjs';

const cfg = { repoId:'fixture', projectPath:process.cwd(), orcaRunId:'run_fixture', orcaCoordinatorHandle:'term_fixture' };
const worktreeId = 'fixture::' + cfg.projectPath;
const task = { id:'A-001', version:1, worktreeId };
const worker = { id:'w', agent:'fixture' };
const prompt = 'Synthetic operation';
function cli(handler) {
  return (_, args, options, done) => {
    try {
      const response = args[0] === 'repo' ? { repo:{ id:cfg.repoId, path:cfg.projectPath } } : handler(args);
      done(null, JSON.stringify(response.ok === false ? {...response,_meta:{runtimeId:'local'}} :
        { ok:true, result:response, _meta:{ runtimeId:'local' } }));
    } catch (e) { done(e, ''); }
  };
}
const rejected = data => ({ ok:false, error:{ code:'unknown', message:'Synthetic lost reply', data } });

test('S4 mobile cross-product keeps foreground notice, concurrent delivery and expiry with unknown outcomes', async t => {
  let sends = 0, outcome;
  const f = await fixture(t, { pushIntervalMs:0, fetchImpl:async () => {
    sends++;
    await new Promise(resolve => setImmediate(resolve));
    if (outcome === 'lost') throw Error('synthetic response lost');
    return { ok:outcome === 201, status:outcome };
  } });
  const subscription = { endpoint:'https://push.example.invalid/S4', keys:{
    p256dh:createECDH('prime256v1').generateKeys().toString('base64url'), auth:randomBytes(16).toString('base64url')
  } };
  const token = await f.pair();
  assert.equal((await f.api({ op:'push_subscribe', subscription }, token)).status, 200);
  const send = () => f.service.dispatchPush();
  const orders = [[], ['home'], ['notifications'], ['home','notifications'], ['notifications','home']];
  const counts = {};
  for (const order of orders) for (outcome of [201, 503, 'lost']) {
    const before = sends;
    const { id } = f.store.create('Synthetic foreground notice');
    f.store.change(id, { state:'completed' });
    for (const op of order) f.queue.request({ op });
    const delivered = await Promise.all([send(), send(), send()]);
    assert.equal(delivered.reduce((total, row) => total + row.sent, 0), Number(outcome === 201));
    await send();
    await send();
    assert.equal(sends, before + 1);
    assert.ok(f.queue.request({ op:'notifications' }).items.some(note => note.taskId === id));
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  }
  const states = f.store.statement('SELECT state FROM mobile_push_attempts').all().map(r => r.state);
  assert.equal(states.filter(s => s === 'unknown').length, 10);
  assert.equal(states.filter(s => s === 'provider-accepted').length, 5);
  f.advance(7*86400000 + 1);
  f.store.event(null, 'router_quota', { provider:'fixture' });
  await send();
  assert.equal(sends, 15);
  assert.equal(f.queue.pushSubscriptions().length, 0);
  t.diagnostic(JSON.stringify({ counts, sends, states, expired:true }));
});

for (const proof of ['absent','alien','bound']) test('S4 lost coordinator creation requires original tag and terminal ' + proof, async t => {
  const dir = mkdtempSync(join(tmpdir(), 's4-bind-'));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive:true, force:true, maxRetries:6 }); });
  const calls = [];
  let objective;
  const execute = cli(args => {
    calls.push(args[1]);
    if (args[1] === 'show') return { worktree:{ id:worktreeId } };
    if (args[1] === 'create') return { terminal:{ handle:'term_new' } };
    if (args[1] === 'run-create') {
      objective = args[args.indexOf('--objective') + 1];
      throw Error('synthetic lost create receipt');
    }
    if (args[1] === 'run-current') return { runId:'run_created' };
    if (args[1] === 'run-show') {
      if (proof === 'absent') throw Error('readback unsupported');
      return { run:{ id:'run_created', coordinator_handle:'term_new', objective:proof === 'bound' ? objective : 'other' } };
    }
    throw Error('unexpected request');
  });
  const setup = () => new Orca({ projectPath:cfg.projectPath, repoId:'fixture' }, { execute }).setupCoordinator(undefined, store);
  await assert.rejects(setup(), { uncertain:true });
  const original = store.coordinatorRecovery('initial-supervision');
  assert.ok(objective.endsWith('[orca-supervision:' + original.op + ']'));
  for (let n = 0; n < 2; n++) {
    if (proof === 'bound') assert.deepEqual(await setup(), { orcaRunId:'run_created', orcaCoordinatorHandle:'term_new' });
    else {
      await assert.rejects(setup(), { code:'orca_run_unconfirmed' });
      assert.deepEqual(store.coordinatorRecovery('initial-supervision'), original);
    }
  }
  assert.equal(calls.filter(c => c === 'create').length, 1);
  assert.equal(calls.filter(c => c === 'run-create').length, 1);
  t.diagnostic(JSON.stringify({ proof, calls }));
});

for (const supervised of [true, false]) {
  const name = supervised ? 'worker-start' : 'agent-launch';
  const field = supervised ? 'orchestrationRequestId' : 'operationId';
  const stored = supervised ? 'requestId' : 'operationId';
  const flag = supervised ? '--retry-request' : '--retry-launch';
  const config = supervised ? cfg : { projectPath:cfg.projectPath, repoId:cfg.repoId };
  const launch = (execute,f) => new Orca(config, { execute }).launch({ task:f.task, worker, attempt:1, prompt, issue:f.issue });
  for (const [label, metadata] of [
    ['correlation alone', { [field]:'original' }],
    ['retrySafe alone', { [field]:'original', retrySafe:true }],
    ['execution started', { [field]:'original', retrySafe:true, executionStarted:true }],
    ['ambiguous started field', { [field]:'original', retrySafe:true, executionStarted:'false' }],
    ['blank id', { [field]:'  ', retrySafe:true, executionStarted:false }],
    ['non-string id', { [field]:['original'], retrySafe:true, executionStarted:false }],
    ['option-shaped id', { [field]:'--other', retrySafe:true, executionStarted:false }],
    ['unknown safety', { [field]:'original', retrySafe:1, executionStarted:false }],
  ]) test('S4 ' + name + ' no duplicate mutation on ' + label, async t => {
    const f=replayAdmission(t,worktreeId);let sends = 0;
    await assert.rejects(launch(cli(() => { sends++; return rejected(metadata); }),f));
    assert.equal(sends, 1);
    assert.equal(f.peer.history(f.task.id,20,'launch_replay_admitted').length,0);
  });
  for (const outcome of ['idempotent','different-error-key','different-receipt-key']) {
    test('S4 ' + name + ' replay uses one receiver key and rejects drift ' + outcome, async t => {
      const f=replayAdmission(t,worktreeId);const calls = [];
      let spec,title;
      const objectKeys = new Set();
      const result = await launch(cli(args => {
        if(args[1]==='task-list')return {tasks:[{id:'internal',title}]};
        if(args[1]==='worker-list')return {workers:[{taskId:'internal',runId:cfg.orcaRunId,dispatchId:'D'}]};
        if(args[1]==='worker-show')return {dispatch:{id:'D',runId:cfg.orcaRunId,taskId:'internal'},worker:{dispatchId:'D',worktreeId}};
        if (supervised) {
          title=args[args.indexOf('--task-title')+1];
          spec = args[args.indexOf('--spec-file') + 1];
          assert.equal(readFileSync(spec, 'utf8'), prompt);
        }
        calls.push(args.slice(0, -3));
        const key = calls.length === 1 ? 'original' : args[args.indexOf(flag) + 1];
        objectKeys.add(key);
        if (calls.length === 1) return rejected({ [field]:key, retrySafe:true, executionStarted:false });
        assert.equal(f.peer.history(f.task.id,20,'launch_replay_admitted').length,1);
        if (outcome === 'different-error-key') return rejected({ [field]:'different', retrySafe:true, executionStarted:false });
        const echoed = outcome === 'different-receipt-key' ? 'different' : key;
        return supervised ? { dispatchId:'D', runId:cfg.orcaRunId, worktreeId, [field]:echoed }
          : { launch:{ worktreeId, outcome:{ kind:'structured', handle:'H' }, operationId:echoed } };
      }),f).then(value => ({ value }), error => ({ error }));
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1], [...calls[0], flag, 'original']);
      assert.deepEqual([...objectKeys], ['original']);
      if (spec) assert.equal(existsSync(spec), false);
      if (outcome === 'idempotent') assert.equal(result.value?.worktreeId, worktreeId);
      else {
        assert.equal(result.error?.uncertain, true);
        assert.equal(result.error[stored], 'original');
      }
      t.diagnostic(JSON.stringify({ name, outcome, requests:calls.length, receiverObjects:objectKeys.size }));
    });
  }
}

for (const [label, patch, expected] of [
  ['complete', {}, true], ['old receipt', { helpers:undefined }, false],
  ['wrong dispatch', { dispatchId:'foreign' }, false], ['wrong Run', { runId:'foreign' }, false],
  ['wrong session', { sessionId:'foreign' }, false],
  ['unconfirmed', { helpers:[{ outcome:'unconfirmed' }] }, false],
  ['array instead of string', { helpers:[{ outcome:['stopped'] }] }, false],
  ['helper failure', { helpers:[{ outcome:'stopped', error:'unconfirmed' }] }, false]
]) test('S4 native stop rejects conflicting receiver evidence ' + label, async () => {
  let sends=0,reads=0;
  const adapter=new Orca(cfg,{execute:cli(args=>{
    if(args[1]==='worker-show'){reads++;return {dispatch:{id:'D',runId:cfg.orcaRunId},worker:{dispatchId:'D',orcaSessionId:'S'}}}
    sends++;
    assert.equal(args[1],'worker-stop');
    return { dispatchId:'D', runId:cfg.orcaRunId, sessionId:'S', state:'stopped',
      processAction:'closed_agent_session', helpers:[], ...patch };
  }) });
  const result=await adapter.stop({kind:'supervised',dispatchId:'D',orcaRunId:cfg.orcaRunId,runtimeId:'local',sessionId:'orca_session_id:S'});
  assert.equal(sends,1);
  assert.equal(reads,1);
  assert.equal(result.confirmed, expected);
});

for (const [label, change, eligible] of [
  ['complete', {}, true], ['missing', { helpers:undefined }, false],
  ['malformed', { helpers:[{ outcome:['already_stopped'] }] }, false],
  ['helper error', { helpers:[{ outcome:'stopped', lastError:'not stopped' }] }, false],
  ['different Run', { runId:'other' }, false],
]) test('S4 quota stop recovery requires a complete receiver record ' + label, async t => {
  const dir = mkdtempSync(join(tmpdir(), 's4-quota-'));
  const store = new Store(dir);
  let writes = 0;
  const adapter = new Orca(cfg, { execute:cli(args => {
    if (args[1] === 'worker-show') return {
      dispatch:{ id:'D', runId:cfg.orcaRunId, status:'failed' },
      worker:{ dispatchId:'D', state:'stopped', stage:'process_stopped', helpers:[], ...change },
      projection:{ liveness:{ verdict:'exited' } }
    };
    if (args[1] === 'worker-read') return {};
    writes++;
    throw Error('unexpected write');
  }) });
  const controller = new Controller({ workers:[{ id:'w', family:'first', roles:['any'] },
    { id:'b', family:'backup', roles:['any'] }], maxAttempts:3 }, store, adapter);
  controller.start();
  t.after(() => { controller.close(); store.close(); rmSync(dir, { recursive:true, force:true, maxRetries:6 }); });
  const id = store.create('Synthetic quota stop').id;
  const quotaStop = { at:1, requestId:'original', retryAt:Date.now()+600000 };
  const run = { kind:'supervised', taskId:id, version:1, attempt:1, workerId:'w',
    dispatchId:'D', orcaRunId:cfg.orcaRunId, runtimeId:'local', quotaStop };
  const snapshot = store.change(id, { state:'running', phase:'implement', runVersion:1, attempt:1,
    workerId:'w', launchToken:'T', run });
  await Promise.all([controller.observe(snapshot), controller.observe(snapshot)]);
  assert.equal(writes, 0);
  assert.equal(store.history(id, 20, 'worker_reassign').length, Number(eligible));
  if (!eligible) assert.deepEqual(store.get(id).run.quotaStop, quotaStop);
});
