import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Orca } from './orca.mjs';
import { parseWorkerReport } from './worker-report.mjs';

test('both executors share receipt identity checks while retaining direct Codex attempt compatibility', () => {
  const run = { taskId: 'A-001', version: 1, attempt: 2 };
  const report = { ...run, outcome: 'success', summary: 'original receipt' };
  const message = (value) => `fixture\r\nSUPER_AGENT_REPORT\r\n${JSON.stringify(value)}`;
  assert.deepEqual(parseWorkerReport(message(report), run), report);
  assert.equal(parseWorkerReport(message({ ...report, version: 2 }), run), undefined);
  assert.equal(parseWorkerReport(message({ ...report, attempt: '2' }), run), undefined);
  assert.equal(parseWorkerReport(message({ ...report, attempt: '2' }), run, { legacy: true }).attempt, '2');
});

const config = { projectPath: process.cwd(), repoId: 'fixture', orcaRunId: 'run_fixture',
  orcaCoordinatorHandle: 'term_previous' };
const remoteError = (code, message, data) => ({ ok: false, error: { code, message, data } });
const fakeCli = (respond) => (_exe, args, _options, callback) => {
  try {
    const response = respond(args);
    callback(null, JSON.stringify(response?.ok === false ? response :
      { ok: true, result: response, _meta: { runtimeId: 'fresh-runtime' } }));
  } catch (error) { callback(error, ''); }
};

test('installer recovers the initial Run without creating a second terminal or Run', async () => {
  const installation = { projectPath: config.projectPath, repoId: config.repoId, managedSupervision: true };
  let pending;
  const store = { transaction: (run) => run(), coordinatorRecovery: () => pending,
    setCoordinatorRecovery: (_id, value) => { pending = value; } };
  const calls = [];
  const execute = fakeCli((args) => {
    calls.push(args.slice(0, 2).join(' '));
    switch (args[1]) {
      case 'show': return args[0] === 'repo' ? { repo: { id: 'fixture', path: config.projectPath } }
        : { worktree: { id: `fixture::${config.projectPath}` } };
      case 'create': return { terminal: { handle: 'term_new' } };
      case 'run-create': throw new Error('Lost the creation receipt after Orca accepted the Run');
      case 'run-current': return { runId: 'run_created' };
      default: throw new Error('Unexpected CLI request');
    }
  });
  await assert.rejects(new Orca(installation, { execute }).ensureCoordinator(store), { code: 'orca_run_unconfirmed' });
  await assert.rejects(new Orca(installation, { execute }).setupCoordinator(undefined, store), { uncertain: true });
  const recovered = await new Orca(installation, { execute }).setupCoordinator(undefined, store);
  assert.deepEqual(recovered, { orcaRunId: 'run_created', orcaCoordinatorHandle: 'term_new' });
  assert.deepEqual(await new Orca(installation, { execute }).setupCoordinator(undefined, store), recovered);
  assert.equal(calls.filter((call) => call === 'orchestration run-create').length, 1);
  assert.equal(calls.filter((call) => call === 'terminal create').length, 1);
});

test('a stale coordinator is replaced on the original Run and reused by another controller instance', async () => {
  let bound = 'term_previous';
  let creates = 0;
  let pending;
  const store = {
    coordinatorRecovery: () => pending,
    setCoordinatorRecovery: (_id, value) => { pending = value; },
    event: () => {},
  };
  const execute = fakeCli((args) => {
    switch (args[1]) {
      case 'run-show': return { run: { id: config.orcaRunId, coordinator_handle: bound } };
      case 'run-current': return args.includes('term_previous')
        ? remoteError('stable_pane_required', 'Stale terminal') : { runId: config.orcaRunId };
      case 'show': return args[0] === 'repo' ? { repo: { id: 'fixture', path: config.projectPath } }
        : { worktree: { id: `fixture::${config.projectPath}` } };
      case 'create': creates++; return { terminal: { handle: 'term_replacement' } };
      case 'run-use':
        assert.ok(args.includes(config.orcaRunId));
        bound = 'term_replacement';
        throw new Error('Lost binding response');
      default: throw new Error('Unexpected CLI call');
    }
  });
  await new Orca(config, { execute }).ensureCoordinator(store);
  await new Orca(config, { execute }).ensureCoordinator(store);
  assert.equal(creates, 1);
  assert.equal(pending, null);
});

test('the Orca adapter distinguishes coordinator refusal from a lost launch response', async () => {
  const launch = (response) => new Orca(config, { execute: fakeCli((args) => {
    if (args[0] === 'repo') return { repo: { id: 'fixture', path: config.projectPath } };
    assert.equal(args[1], 'worker-start');
    return response();
  }) }).launch({ task: { id: 'A-001' }, worker: { id: 'test', agent: 'dsh' }, attempt: 1, prompt: '只读核对' });
  await assert.rejects(launch(() => remoteError('permission_denied',
    'worker-start needs the coordinator bound to the Run, or a worker on an active Dispatch in it.',
    { orchestrationRequestId: 'fixture-refusal' })), { uncertain: false, bindingRejected: true });
  await assert.rejects(launch(() => { throw new Error('No output after timeout'); }), { uncertain: true });
});

test('launch replays only the original recoverable mutation and retains its correlation ID', async () => {
  const task = { id: 'A-001', version: 1, worktreeId: `fixture::${config.projectPath}` };
  const worker = { id: 'test', agent: 'dsh' };
  const prompt = 'Run a read-only fixture';
  const repo = { repo: { id: 'fixture', path: config.projectPath } };
  const directCalls = [];
  const direct = new Orca({ projectPath: config.projectPath, repoId: config.repoId }, { execute: fakeCli((args) => {
    if (args[0] === 'repo') return repo;
    assert.deepEqual(args.slice(0, 2), ['agent', 'launch']);
    directCalls.push(args);
    if (!args.includes('--retry-launch')) {
      return remoteError('unknown', 'Lost response', { operationId: 'op-original', retrySafe: true });
    }
    return remoteError('unknown', 'Replay had no acknowledgement');
  }) });
  await assert.rejects(direct.launch({ task, worker, attempt: 2, prompt }),
    { operationId: 'op-original', uncertain: true });
  const [attempted, retried] = directCalls.map((args) => args.slice(0, -3));
  assert.deepEqual(retried, [...attempted, '--retry-launch', 'op-original']);

  const supervisedCalls = [];
  let spec;
  const supervised = new Orca(config, { execute: fakeCli((args) => {
    if (args[0] === 'repo') return repo;
    assert.deepEqual(args.slice(0, 2), ['orchestration', 'worker-start']);
    spec = args[args.indexOf('--spec-file') + 1];
    assert.equal(readFileSync(spec, 'utf8'), prompt);
    supervisedCalls.push(args.slice(0, -3));
    if (!args.includes('--retry-request')) {
      return remoteError('unknown', 'Lost response', { orchestrationRequestId: 'req-original' });
    }
    return { dispatchId: 'ctx-original', runId: config.orcaRunId, worktreeId: task.worktreeId };
  }) });
  assert.equal((await supervised.launch({ task, worker, attempt: 2, prompt })).dispatchId, 'ctx-original');
  assert.deepEqual(supervisedCalls[1], [...supervisedCalls[0], '--retry-request', 'req-original']);
  assert.equal(existsSync(spec), false);
});

test('a launch refusal or explicit veto wins over a recoverable quota request ID', async () => {
  for (const supervised of [false, true]) for (const [message, fields] of [
    ['user sensitive words detected: quota exceeded', {}],
    ['quota exceeded', { executionStarted: true }], ['quota exceeded', { retrySafe: false }],
    ['quota exceeded', { quota: false }],
  ]) {
    const task = { id: 'A-001', version: 1, worktreeId: `fixture::${config.projectPath}` };
    let calls = 0;
    const adapter = new Orca(supervised ? config : { projectPath: config.projectPath, repoId: config.repoId }, {
      execute: fakeCli(args => {
        if (args[0] === 'repo') return { repo: { id: 'fixture', path: config.projectPath } };
        calls++;
        return remoteError('insufficient_quota', message, { retrySafe: true, operationId: 'op',
          orchestrationRequestId: 'req', ...fields });
      }),
    });
    await assert.rejects(adapter.launch({ task, worker: { id: 'test', agent: 'dsh' }, attempt: 1, prompt: 'fixture' }),
      { message, replayDenied: true });
    assert.equal(calls, 1);
  }
});

test('parallel dispatches share one live repository lookup and the next batch validates it again', async () => {
  let registeredPath = config.projectPath;
  const calls = [];
  const adapter = new Orca(config, { execute: fakeCli((args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'repo') return { repo: { id: 'fixture', path: registeredPath } };
    assert.equal(args[1], 'worker-start');
    const taskLabel = args[args.indexOf('--task-title') + 1];
    return { dispatchId: `ctx_${taskLabel}`, runId: config.orcaRunId, worktreeId: `fixture::${registeredPath}` };
  }) });
  const launch = (id) => adapter.launch({ task: { id, version: 1 }, worker: { id: 'test', agent: 'dsh' },
    attempt: 1, prompt: '只读核对' });
  const results = await Promise.all([launch('A-001'), launch('A-002'), launch('A-003')]);
  assert.equal(new Set(results.map((result) => result.dispatchId)).size, 3);
  assert.deepEqual(calls, ['repo show', 'orchestration worker-start', 'orchestration worker-start', 'orchestration worker-start']);
  registeredPath += '-replaced';
  await assert.rejects(launch('A-004'), { code: 'project_mismatch' });
  assert.equal(calls.at(-1), 'repo show');
  assert.equal(calls.length, 5);
});

test('an unknown coordinator creation result is not repeated after restart', async () => {
  let creates = 0;
  let pending;
  const store = {
    coordinatorRecovery: () => pending,
    setCoordinatorRecovery: (_id, value) => { pending = value; },
  };
  const execute = fakeCli((args) => {
    switch (args[1]) {
      case 'run-show': return { run: { id: config.orcaRunId } };
      case 'show': return args[0] === 'repo' ? { repo: { id: 'fixture', path: config.projectPath } }
        : { worktree: { id: `fixture::${config.projectPath}` } };
      case 'create': creates++; throw new Error('No creation receipt');
      default: throw new Error('Unexpected CLI call');
    }
  });
  await assert.rejects(new Orca(config, { execute }).ensureCoordinator(store), { uncertain: true });
  await assert.rejects(new Orca(config, { execute }).ensureCoordinator(store), { code: 'orca_terminal_unconfirmed' });
  assert.equal(creates, 1);
});

test('supervised completion uses the original dispatch and worker when reading completion mail', async () => {
  const run = { kind: 'supervised', orcaRunId: config.orcaRunId, dispatchId: 'ctx_fixture',
    handle: 'structworker_fixture', version: 2, attempt: 5, taskId: 'A-001' };
  const message = { type: 'worker_done', run_id: config.orcaRunId, from_handle: run.handle, id: 'msg_original',
    payload: JSON.stringify({ dispatchId: run.dispatchId, taskId: 'task_fixture', outcome: 'succeeded', reportPath: 'report.md' }) };
  const execute = fakeCli((args) => {
    switch (args[1]) {
      case 'worker-show': return { dispatch: { id: run.dispatchId, taskId: 'task_fixture', status: 'completed' },
        projection: { outcome: 'succeeded', stage: { activity: 'done' } } };
      case 'worker-read': return { dispatchId: run.dispatchId, source: 'transcript', sourceIdentity: 'source', transcript: { messages: [] } };
      case 'inbox': return { messages: [{ ...message, id: 'msg_mismatch', from_handle: 'structworker_other' }, message] };
      default: throw new Error('Unexpected CLI call');
    }
  });
  const observed = await new Orca(config, { execute }).inspect(run);
  assert.equal(observed.state, 'idle');
  assert.equal(observed.completion.messageId, 'msg_original');
  assert.equal(observed.completion.reportPath, 'report.md');
});

test('A-005.1: each successful dispatch spelling waits for its missing report even with a live preview', async () => {
  const run = { kind: 'supervised', orcaRunId: config.orcaRunId, dispatchId: 'ctx_fixture',
    handle: 'structworker_fixture', version: 2, attempt: 5, taskId: 'A-001' };
  for (const status of ['succeeded', 'completed']) for (const activity of ['working', 'done', 'idle']) {
    const execute = fakeCli((args) => args[1] === 'worker-show'
      ? { dispatch: { id: run.dispatchId, status }, projection: { stage: { activity } } } : {});
    assert.equal((await new Orca(config, { execute }).inspect(run)).completion?.dispatchId, run.dispatchId);
  }
});

test('direct reads reject a different chat session even when report identity matches', async () => {
  const run = { kind: 'chat', sessionId: 'orca_session_id:this', taskId: 'A-001', version: 1, attempt: 3 };
  for (const settled of [false, true]) for (const session of ['this', 'other']) {
    const execute = fakeCli((args) => args[1] === 'show' ? {} : {
      orcaSessionId: 'orca_session_id:' + session, state: 'done', entries: [{ kind: 'message', role: 'assistant',
        text: 'SUPER_AGENT_REPORT\n' + JSON.stringify({ ...run, outcome: 'success', summary: 'done' }) }],
    });
    const actual = await new Orca(config, { execute }).inspect(run, { settled });
    assert.equal(Boolean(actual.report), session === 'this');
  }
});

test('a completed dispatch reads the matching chat report even when a background command remains working', async () => {
  const run = { kind: 'supervised', orcaRunId: config.orcaRunId, dispatchId: 'ctx_fixture',
    handle: 'structworker_fixture', sessionId: 'orca_session_id:fixture', version: 3, attempt: 2, taskId: 'A-001' };
  const report = { taskId: run.taskId, version: run.version, attempt: run.attempt, outcome: 'success', summary: 'Preview HTTP 200' };
  let dispatchStatus = 'completed';
  const execute = fakeCli((args) => {
    if (args[0] === 'agent') {
      if (args[1] === 'show') return { places: [{ state: 'working' }] };
      return { orcaSessionId: run.sessionId, state: 'working', entries: [
        { kind: 'message', role: 'assistant', text: `SUPER_AGENT_REPORT\n${JSON.stringify(report)}` },
      ] };
    }
    if (args[1] === 'worker-show') {
      return { dispatch: { id: run.dispatchId, runId: run.orcaRunId, status: dispatchStatus },
        observation: { agentWait: true }, projection: { liveness: { verdict: 'live' }, stage: { activity: 'working' } } };
    }
    assert.fail(`Unexpected call ${args.join(' ')}`);
  });
  const adapter = new Orca(config, { execute });
  assert.deepEqual((await adapter.inspect(run)).report, report);
  assert.equal((await adapter.inspect(run)).state, 'idle');
  dispatchStatus = 'dispatched';
  assert.equal((await adapter.inspect(run)).state, 'running');
});

test('supervised polling avoids transcripts while location is active and checks the exact session on completion', async () => {
  const run = { kind: 'supervised', orcaRunId: config.orcaRunId, dispatchId: 'ctx_fixture',
    handle: 'structworker_fixture', sessionId: 'orca_session_id:fixture', version: 1, attempt: 1, taskId: 'A-001' };
  const calls = [];
  let dispatchStatus = 'dispatched';
  let locationState = 'working';
  let sessionId = run.sessionId;
  const execute = fakeCli((args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'agent') {
      if (args[1] === 'show') return { places: [{ state: locationState }] };
      return { state: 'done', orcaSessionId: sessionId, entries: [{ kind: 'message', role: 'assistant',
        text: `SUPER_AGENT_REPORT\n${JSON.stringify({ version: run.version, attempt: run.attempt, taskId: run.taskId,
          outcome: 'success', summary: 'Fixture report' })}` }] };
    }
    switch (args[1]) {
      case 'worker-show': return { dispatch: { id: run.dispatchId, runId: run.orcaRunId, status: dispatchStatus },
        projection: { liveness: { verdict: 'live' }, stage: { activity: 'working' } } };
      case 'worker-read': return { dispatchId: run.dispatchId, source: 'transcript', transcript: { messages: [] } };
      default: throw new Error('Unexpected CLI call');
    }
  });
  const adapter = new Orca(config, { execute });
  assert.equal((await adapter.inspect(run)).state, 'running');
  assert.deepEqual(calls.splice(0), ['orchestration worker-show', 'agent show']);
  locationState = 'waiting';
  assert.match((await adapter.inspect(run)).detail, /等待/);
  assert.deepEqual(calls.splice(0), ['orchestration worker-show', 'agent show']);
  dispatchStatus = 'completed';
  assert.equal((await adapter.inspect(run)).report.summary, 'Fixture report');
  assert.deepEqual(calls.splice(0), ['orchestration worker-show', 'agent read']);
  sessionId = 'orca_session_id:another';
  assert.equal((await adapter.inspect(run)).report, undefined);
  assert.ok(calls.includes('orchestration worker-read'));
});

test('terminal discovery retains the verified handle for the exit poll', async () => {
  const run = { kind: 'terminal', worktreeId: `fixture::${config.projectPath}`,
    handle: 'term_fixture', runtimeId: 'fresh-runtime' };
  const calls = [];
  const execute = fakeCli((args) => {
    const command = args.slice(0, 2).join(' ');
    calls.push(command);
    switch (command) {
      case 'terminal show': return { terminal: { handle: run.handle, worktreeId: run.worktreeId, paneKey: 'pane-original' } };
      case 'agent list': return { agents: [{ kind: 'terminal', paneKey: 'pane-original', orcaSessionId: 'session-fixture' }] };
      case 'agent show': return { places: [] };
      case 'agent read': return { state: 'done' };
      case 'terminal wait':
        assert.ok(args.includes(run.handle));
        return { wait: { handle: run.handle, condition: 'exit', satisfied: true } };
      default: assert.fail(`Unexpected command ${command}`);
    }
  });
  const observed = await new Orca(config, { execute }).inspect(run);
  assert.equal(observed.state, 'exited');
  assert.equal(observed.sessionId, 'orca_session_id:session-fixture');
  assert.deepEqual(calls, ['terminal show', 'agent list', 'agent show', 'agent read', 'terminal wait']);
});

test('preview creation keeps a separate terminal and ignores stdout for another token', async () => {
  const worktreeId = `fixture::${config.projectPath}`;
  let token;
  const execute = fakeCli((args) => {
    switch (args.slice(0, 2).join(' ')) {
      case 'repo show': return { repo: { id: 'fixture', path: config.projectPath } };
      case 'terminal create':
        assert.ok(args.includes('--keep-open'));
        assert.ok(args.includes(`id:${worktreeId}`));
        token = args[args.indexOf('--command') + 1].match(/'([a-f0-9-]{36})'$/)?.[1];
        assert.ok(token);
        return { terminal: { handle: 'term_preview' } };
      case 'terminal read':
        assert.ok(args.includes('term_preview'));
        return { terminal: { tail: ['ORCA_PREVIEW another http://127.0.0.1:1/', `ORCA_PREVIEW ${token} http://127.0.0.1:9494/`] } };
      default: assert.fail(`Unexpected command ${args.join(' ')}`);
    }
  });
  const preview = await new Orca(config, { execute }).startPreview(worktreeId, config.projectPath, 0);
  assert.deepEqual(preview, { url: 'http://127.0.0.1:9494/', token, terminal: 'term_preview',
    directory: config.projectPath, worktreeId, port: 9494 });
});
