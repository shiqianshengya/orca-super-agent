import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Orca } from './orca.mjs';
import { Store } from './controller.mjs';
import { apply, diagnosticHistory, outputBudget, pendingMail, workerMarker } from './dsh-continuity.mjs';
import { continuityProfile } from '../../distribution/configure-continuity.mjs';

const inbox = messages => JSON.stringify({ ok: true, result: { messages, cursor: 'next' } });

test('an explicit pool failure may switch only an untouched request, preserving the turn and budget', async () => {
  const quotaRoute = { provider: 'backup', model: 'deepseek/deepseek-v4.1-flash-1017' };
  const failure = { code: 'RATE_LIMIT', status: 429, message: 'upstream rate limit reached for this model; retry in 59s' };
  const finish = { type: 'finish', reason: { kind: 'error', failure } };
  const denied = { type: 'finish', reason: { kind: 'error', failure: {
    code: 'SERVER', status: 503, message: 'user sensitive words detected: fixture' } } };
  const partial = { type: 'text-delta', text: 'partial' };
  for (const route of [undefined, { ...quotaRoute, model: 'different' }, quotaRoute]) {
    const hooks = {}, received = [];
    apply({ logger: { info() {} }, on: (key, handler) => { hooks[key] = handler; },
      llm: { stream(request) { received.push(request); return [denied]; } } }, { quotaRoute: route });
    const req = { provider: 'deepseek-official', model: 'deepseek-v4.1-flash', sessionId: randomUUID(),
      messages: [{ role: 'user', content: 'unchanged' }], maxTokens: 65536, reasoningEffort: 'high' };
    async function run(chunks, override = {}) {
      const request = { ...req, signal: new AbortController().signal, ...override };
      const result = [];
      for await (const chunk of hooks['llm/stream']?.(request, () => chunks) ?? chunks) result.push(chunk);
      return result;
    }
    for (const chunks of [[denied], [partial, finish], [partial], []]) assert.deepEqual(await run(chunks), chunks);
    for (const override of [{ signal: AbortSignal.abort() }, { purpose: 'summary' }, { provider: 'other' },
      { model: 'other' }, { sessionId: undefined }]) assert.deepEqual(await run([finish], override), [finish]);
    assert.equal(received.length, 0);
    const { signal } = new AbortController();
    if (route !== quotaRoute) {
      assert.deepEqual(await run([finish], { signal }), [finish]);
      assert.equal(received.length, 0);
      continue;
    }
    assert.deepEqual(await run([finish], { signal }), [denied]);
    assert.deepEqual(received, [{ ...req, ...quotaRoute, signal }]);
    assert.equal(await hooks['agent/request-error']({ failure: denied.reason.failure, signal }, assert.fail), undefined);
  }
});

test('only a verified historical error from another chat becomes an audit reference in diagnostic output', t => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-diagnostic-'));
  const db = new DatabaseSync(join(profile, 'agent-session-domain.db'));
  t.after(() => { db.close(); rmSync(profile, { recursive: true, force: true }); });
  db.exec(`
    CREATE TABLE journal_chat_state(session_id,epoch);
    CREATE TABLE agent_session_records(session_id,record_json);
    CREATE TABLE journal_items(session_id,epoch,item_id,turn_item_id,sequence,hidden,kind,turn_completed_at,payload_json);
  `);
  const chat = randomUUID(), current = randomUUID(), source = randomUUID();
  const error = 'user sensitive words detected: original-fixture (request id: historical-fixture)';
  const item = { itemId: 'legacy:dsh:' + chat + ':error', body: { kind: 'status', tone: 'error', text: error } };
  const journal = '  payload_json ' + JSON.stringify(item);
  const reason = { kind: 'error', error: { message: error } };
  const end = 'turn/end ' + JSON.stringify({ turn: 2, reason });
  const attempt = 'assistant/attempt ' + JSON.stringify({ stream: [{ chunk: { reason } }] });
  db.prepare('INSERT INTO agent_session_records VALUES (?,?)').run(chat,
    JSON.stringify({ provider: 'dsh', providerHandleChain: [{ handle: { nativeId: source } }] }));
  db.prepare('INSERT INTO journal_chat_state VALUES (?,1)').run(chat);
  const add = db.prepare('INSERT INTO journal_items VALUES (?,1,?,?,?,?,?,?,?)');
  add.run(chat, 'turn', null, 5, 0, 'turn', 50, JSON.stringify({ body: { outcome: 'failure' } }));
  add.run(chat, item.itemId, 'turn', 6, 0, 'status', null, JSON.stringify(item));
  const payload = JSON.stringify(item);
  const lines = ['  payload_json ', 'payload_json = ', 'payload_json: ', '  payload_json\t=\t', 'payload_json=', ''];
  for (const [line, path] of [...lines.map(prefix => [prefix + payload, 'journal']), [end, source], [attempt, source]]) {
    const text = 'prefix\r\n' + line + '\r\ncurrent refusal: ' + error;
    const projected = diagnosticHistory(text, path, 51, current, profile);
    assert.equal(projected, text.replace(line, '[Orca: prior request failed. Original error in journal status #6.]'));
    assert.equal(diagnosticHistory(projected, path, 51, current, profile), projected);
    for (const candidate of [text.slice(0, line.length), text.replace('original-fixture', 'different'),
      text.replace('historical-fixture', 'current'), text.replace(line, 'business: ' + line)]) {
      assert.equal(diagnosticHistory(candidate, path, 51, current, profile), candidate);
    }
    for (const [origin, at, session] of [[path, 49, current], [path, 50, current], [path, 51, source],
      [randomUUID(), 51, current], [path, 51, null]]) {
      assert.equal(diagnosticHistory(text, origin, at, session, profile), text);
    }
  }
  const row = JSON.stringify({ sequence: 6, payload_json: payload, current: error });
  const ref = '[Orca: prior request failed. Original error in journal status #6.]';
  const output = 'sequence = 6\r\npayload_json = ' + payload + '\r\n' + row + '\r\n' + journal;
  const projected = 'sequence = 6\r\n' + ref + '\r\n' + row.replace(JSON.stringify(payload), JSON.stringify(ref)) + '\r\n' + ref;
  assert.equal(diagnosticHistory(output, 'journal', 51, current, profile), projected);
  for (const invalid of [row.slice(0, -1), row.replace('payload_json', 'note'), row.replace('original-fixture', 'altered'),
    'business: ' + row, 'payload_json = ' + payload + ' unverified', JSON.stringify({ payload_json: row })]) {
    assert.equal(diagnosticHistory(invalid, 'journal', 51, current, profile), invalid);
  }
  db.exec("UPDATE journal_items SET turn_completed_at=NULL WHERE kind='turn'");
  assert.equal(diagnosticHistory(end, source, 51, current, profile), end);
});

test('inbox projection preserves current refusals, unacknowledged rows, outer fields and incomplete tails', () => {
  for (let mask = 0; mask < 64; mask++) {
    const rows = Array.from({ length: 6 }, (_, id) => ({ id, handled: Boolean(mask & (1 << id)),
      body: `user sensitive words detected: fixture ${id} },{ "\\`, payload: [{ nested: [1, 2] }] }));
    const expected = rows.filter(row => !row.handled);
    const projected = pendingMail(inbox(rows));
    assert.equal(projected, inbox(expected));
    assert.equal(pendingMail(projected), projected);
    const tail = { body: 'current refusal must stay visible', handled: false };
    for (let cut = 1; cut <= 24; cut++) {
      assert.equal(pendingMail(inbox([...rows, tail]).slice(0, -cut)), inbox([...expected, tail]).slice(0, -cut));
    }
  }
  for (const handled of [false, 'true', 1, undefined, null]) {
    const source = inbox([{ handled, body: 'current refusal' }]);
    assert.equal(pendingMail(source), source);
  }
});

test('ACP overlay is repeatable and edits only the designated model', () => {
  const row = '      - id: deepseek-v4.1-flash\n        maxTokens: 24576\n        contextWindow: 240000';
  const other = row.replace('deepseek-v4.1-flash', 'another-model');
  const source = `- id: llm-deepseek\n  config:\n    models:\n${row}\n${other}\n- id: another\n`;
  const update = s => continuityProfile(s, 'path with spaces/plugin.mjs', ['test/project.json']);
  for (const text of [source, source.replaceAll('\n', '\r\n')]) {
    const out = update(text);
    assert.ok(out.startsWith(text.replace('24576', '393216').replace('240000', '1048576')));
    assert.equal(update(out), out);
    assert.match(out, /- insert:\r?\n    - id: orca-continuity/);
  }
  assert.throws(() => update(source.replace('24576', 'unknown')));
  assert.throws(() => update(source + source));
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-continuity-'));
  const db = new Store(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const seed = db.create('synthetic task');
  const project = join(dir, 'project.json');
  const config = { dataDir: '.', workers: [{ id: 'w', agent: 'dsh' }],
    modelBudget: { dailyUnits: 10, taskUnits: 10, defaultUnits: 1 } };
  writeFileSync(project, JSON.stringify(config));
  const run = { taskId: seed.id, version: 1, attempt: 1, workerId: 'w', sessionId: 'orca_session_id:fixture',
    dispatchId: 'ctx_fixture', kind: 'supervised' };
  const task = db.change(seed.id, { state: 'running', run, workerId: 'w', phase: 'implement',
    launchToken: randomUUID(), runVersion: 1, attempt: 1, worktreePath: dir });
  const injections = [];
  async function observe({ kind = 'max-tokens', cwd = dir, content = [], marker = workerMarker(task), aborted = false, flush = () => true } = {}) {
    const hooks = {};
    apply({ sessions: { flush }, on: (key, fn) => { hooks[key] = fn; }, logger: { warn: assert.fail } }, { projects: [project] });
    const event = { type: 'assistant/message', data: { turn: 1, step: 2, message: { content },
      stream: [{ chunk: { type: 'finish', reason: { kind } } }] } };
    const session = { id: 'synthetic', header: { cwd }, surface: { nodes: [0] }, eventAt: () => event };
    const agent = { session, inject: message => injections.push(message) };
    const text = `Your Orca session ID is: ${run.sessionId}\n${marker}\nSUPER_AGENT_REPORT`;
    const context = { agent, turn: 1, signal: { aborted }, messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }] };
    await hooks['agent/pre-step'](context, () => ({}));
    await hooks['agent/turn-stopping'](context);
  }
  return { db, task, run, dir, observe, injections };
}

test('three same-process hook invocations continue a truncated step once without dispatch', async t => {
  const { db, task, observe, injections } = fixture(t);
  await Promise.all([observe(), observe()]);
  await observe();
  assert.equal(injections.length, 1);
  assert.equal(db.history(task.id, 20, 'worker_continuation').length, 1);
  assert.equal(db.history(task.id, 20, 'budget_reserved').length, 1);
  assert.deepEqual(db.get(task.id), task);
  assert.equal(db.history(task.id, 20, 'launched').length, 0);
});

test('a refusal, stale receipt, valid report, pause or exhausted budget forbids continuation', async t => {
  const { db, task, run, dir, observe, injections } = fixture(t);
  for (const kind of ['stop', 'error', 'content-filter', 'cancelled', 'refusal', 'tool-calls']) await observe({ kind });
  await observe({ flush: () => false });
  assert.equal(db.history(task.id, 10, 'worker_continuation_pending').length, 0);
  await observe({ aborted: true });
  await observe({ cwd: join(dir, 'different') });
  await observe({ marker: workerMarker({ ...task, version: 2 }) });
  await observe({ content: [{ type: 'tool-call' }] });
  await observe({ content: [{ type: 'text', text: 'SUPER_AGENT_REPORT\n' + JSON.stringify({ ...run, outcome: 'success', summary: 'OK' }) }] });
  for (const patch of [{ pausedAt: 'now' }, { launchUncertain: true }, { cancelRequested: true }, { state: 'report_pending' },
    { run: { ...run, sessionId: 'other' } }, { run: { ...run, attempt: 2 } }, { run: { ...run, quotaStop: {} } }]) {
    db.change(task.id, patch);
    await observe();
    db.change(task.id, current => { for (const key of Object.keys(patch)) current[key] = task[key]; });
  }
  db.event(task.id, 'budget_reserved', { units: 10 });
  await observe();
  assert.equal(injections.length, 0);
  assert.equal(db.history(task.id, 20, 'worker_continuation').length, 0);
});

test('both launch paths accept the full DSH input before adding the dispatch marker', async t => {
  const { task, dir } = fixture(t);
  const prefix = workerMarker(task) + '\n';
  for (const supervised of [false, true]) {
    const seen = [];
    const config = { repoId: 'fixture', dataDir: dir, ...(supervised && { orcaCoordinatorHandle: 'term_fixture' }) };
    const adapter = new Orca(config, { execute: (_exe, args, _opts, reply) => {
      const envelope = result => reply(null, JSON.stringify({ ok: true, result }));
      if (args[0] === 'repo') return envelope({ repo: { id: 'fixture' } });
      if (supervised) seen.push(readFileSync(args[args.indexOf('--spec-file') + 1], 'utf8'));
      else seen.push(args.find(a => a.startsWith('--prompt=')).slice(9));
      envelope({ worktreeId: 'fixture::' + dir, dispatchId: 'ctx_fixture', outcome: { kind: 'structured', handle: 'fixture' } });
    } });
    const launch = prompt => adapter.launch({ task, attempt: 1, worker: { agent: 'dsh', id: 'w' }, prompt });
    const edge = 24000 - prefix.length;
    for (const size of [edge - 1, edge, edge + 1, 23999, 24000]) {
      const prompt = 'x'.repeat(size);
      await launch(prompt);
      assert.equal(seen.at(-1), prefix + prompt);
    }
    await assert.rejects(launch('x'.repeat(24001)), { code: 'invalid_argument' });
    assert.equal(seen.length, 5);
  }
});

// A real child process owns the SQLite transaction. The inbox here is a synthetic
// file, separate from the actual DSH process and journal tested by check-acp.mjs.
async function childProcess(module, dir, marker, mode) {
  const { apply } = await import(module);
  const { readFileSync, writeFileSync } = await import('node:fs');
  const hooks = {};
  const signal = new AbortController();
  const file = dir + '/inbox.json';
  let pending;
  const sessions = { flush() {
    if (!pending) return true;
    if (mode === 'before-flush') process.exit(43);
    writeFileSync(file, JSON.stringify(pending));
    if (mode === 'after-flush') process.exit(44);
    if (mode === 'flush-throws') throw Error('synthetic flush failure');
    return mode !== 'no-listener';
  } };
  apply({ on: (key, cb) => { hooks[key] = cb; }, sessions, logger: { warn: message => {
    if (mode !== 'flush-throws' || !message.includes('flush')) throw Error(message);
  } } },
    { projects: [dir + '/project.json'] });
  const event = { type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [] },
    stream: [{ chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }] } };
  const agent = { session: { id: 'synthetic', header: { cwd: dir }, surface: { nodes: [0] }, eventAt: () => event }, inject(message) {
    if (mode === 'before-inject') process.exit(42);
    if (mode === 'cancel') signal.abort();
    pending = message;
  } };
  const restored = mode === 'restore';
  const messages = restored ? [JSON.parse(readFileSync(file, 'utf8'))] : [{ source: { kind: 'user' },
    content: [{ type: 'text', text: marker + '\nSUPER_AGENT_REPORT' }] }];
  const ctx = { agent, signal: signal.signal, turn: 1, messages };
  const result = await hooks['agent/pre-step'](ctx, () => ({ kind: 'enter', messages }));
  if (restored) return console.log(result.kind);
  await hooks['agent/turn-stopping'](ctx);
  console.log(pending ? 'sent' : 'skipped');
}

for (const [mode, code] of [['before-inject', 42], ['before-flush', 43], ['after-flush', 44], ['cancel', 0], ['no-listener', 0], ['flush-throws', 0]]) {
  test(`separate process interruption at ${mode} preserves budget and permits only one admission`, async t => {
    const { db, task, dir } = fixture(t);
    const child = async operation => {
      const args = [new URL('./dsh-continuity.mjs', import.meta.url).href, dir, workerMarker(task), operation];
      const script = `await (${childProcess.toString()})(...${JSON.stringify(args)})`;
      const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', '--input-type=module', '-e', script],
        { windowsHide: true, timeout: 20000 });
      return stdout.trim();
    };
    if (code) await assert.rejects(child(mode), { code });
    else await child(mode);
    const count = kind => db.history(task.id, 20, kind).length;
    assert.equal(count('budget_reserved'), 0);
    assert.equal(count('worker_continuation'), 0);
    assert.equal(count('worker_continuation_pending'), 1);
    if (['cancel', 'no-listener', 'flush-throws'].includes(mode)) {
      const [stop] = db.history(task.id, 1, 'worker_output_limit');
      assert.equal(stop.payload.reason, mode === 'cancel' ? 'cancelled' : 'persistence');
      assert.equal(await child('restore'), 'reject');
      db.change(task.id, { cancelRequested: true });
      assert.equal(await child('restore'), 'reject');
      assert.equal(count('budget_reserved'), 0);
      return;
    }
    if (mode !== 'after-flush') {
      const sent = await Promise.all([child('observe'), child('observe')]);
      assert.deepEqual(sent.sort(), ['sent', 'skipped']);
    }
    const claims = await Promise.all([child('restore'), child('restore')]);
    assert.deepEqual(claims.sort(), ['enter', 'reject']);
    assert.equal(await child('restore'), 'reject');
    assert.equal(await child('observe'), 'skipped');
    for (const kind of ['worker_continuation', 'worker_continuation_started', 'budget_reserved']) assert.equal(count(kind), 1);
    assert.equal(count('launched'), 0);
    assert.deepEqual(db.get(task.id), task);
  });
}

test('bounded output steps increase only to the configured ceiling', () => {
  for (const [effort, initial] of [['low', 32768], ['high', 65536], ['max', 131072]]) {
    for (const ceiling of [1, 8192, 24576, initial, initial + 1, 393216, 1048576]) {
      assert.deepEqual([0, 1, 2].map(slot => outputBudget(effort, slot, ceiling)),
        [initial, 2 * initial, 393216].map(value => Math.min(value, ceiling)));
    }
  }
});

test('an intervening human instruction supersedes the pending continuation without dropping the instruction', async t => {
  const { observe, dir, injections, db, task } = fixture(t);
  await observe();
  const hooks = {};
  apply({ on: (key, cb) => { hooks[key] = cb; } }, { projects: [join(dir, 'project.json')] });
  const human = { source: { kind: 'user' }, content: [{ type: 'text', text: 'Pause. I need to check this.' }] };
  const messages = [...injections, human];
  const agent = { session: { surface: { nodes: [] } } };
  const result = await hooks['agent/pre-step']({ agent, turn: 2, signal: {}, messages }, () => ({ kind: 'enter', messages }));
  assert.deepEqual(result.messages, [human]);
  assert.equal(db.history(task.id, 20, 'worker_continuation_started').length, 0);
});
