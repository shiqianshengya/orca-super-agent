import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { Controller, Store } from '../outputs/orca-super-agent/controller.mjs';
import { handoffFor } from '../outputs/orca-super-agent/handoff.mjs';
import { Orca } from '../outputs/orca-super-agent/orca.mjs';
import { historicalNotice, pendingMail, workerMarker } from '../outputs/orca-super-agent/dsh-continuity.mjs';
import { continuityProfile } from './configure-continuity.mjs';

// Real DSH ACP process. Both the Messages endpoint and the Orca CLI boundary are fixtures.
const bin = resolve(process.argv[2]);
const plugin = fileURLToPath(new URL('../outputs/orca-super-agent/dsh-continuity.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'orca-acp-'));
const project = join(root, 'project.json');
const patch = join(root, 'profiles/acp/cordis.patch.yml');
const work = join(root, 'repo');
mkdirSync(work);
mkdirSync(join(root, 'profiles/acp'), { recursive: true });
const worker = { id: 'reader', agent: 'dsh' };
const settings = { dataDir: root, projectPath: work, workers: [worker], orcaRunId: 'run_fixture', orcaCoordinatorHandle: 'term_fixture' };
writeFileSync(project, JSON.stringify(settings));
const calls = [];
const refusal = 'user sensitive words detected: synthetic-fixture (request id: local-fixture)';
const policyRefusal = '请求触发内容安全策略（合成测试），已被拦截。';
const rejection = mode => mode.startsWith('refusal-zh-') ? policyRefusal : refusal;
let scenario;
let taskId;
const server = createServer(async (req, res) => {
  if (scenario === 'quota' && req.url.endsWith('/chat/completions')) {
    const parts = [];
    for await (const part of req) parts.push(part);
    const payload = JSON.parse(Buffer.concat(parts));
    calls.push({ alternate: payload.model, effort: payload.reasoning_effort,
      prompt: JSON.stringify(payload.messages).includes('Synthetic quota test') });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason) => res.write('data: ' + JSON.stringify({ id: 'fixture',
      model: payload.model, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    send({ role: 'assistant', content: 'OK' }, null);
    send({}, 'stop');
    return res.end('data: [DONE]\n\n');
  }
  if (!req.url.endsWith('/messages')) return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  const body = JSON.parse(raw);
  calls.push({ output: body.max_tokens, receipt: raw.includes('prior-failure-fixture'),
    retained: raw.includes('retained-prefix') && raw.includes('retained-suffix'),
    archived: raw.includes('Original status in audit msg_fixture'), old: raw.includes('archived-fixture'), current: raw.includes('refusal-fixture'),
    continued: raw.includes('达到输出限制'), replan: raw.includes('重新规划') });
  if (scenario === 'quota') {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: 'api_error',
      message: "no usable account for realm 'cn': every candidate is disabled, cooling down, expired, out of upstream quota or parked by a local limit" } }));
  }
  if (scenario === 'in-flight' && calls.length === 2) {
    writeFileSync(join(work, 'request-received'), '2');
    return; // Lose the response after receiving the entire request.
  }
  if (scenario?.startsWith('refusal-') || (scenario === 'transient' && calls.length === 1)) {
    const status = scenario.endsWith('-400') ? 400 : 500;
    const message = scenario === 'transient' ? 'temporary service failure' : rejection(scenario);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: status === 400 ? 'invalid_request_error' : 'api_error', message } }));
  }
  if (calls.length > 4) return res.writeHead(400).end();
  const limited = calls.length <= ({ crash: 1, 'pre-inject': 1, 'unflushed': 1, 'consumed': 1, 'admitted': 1, 'in-flight': 1, resume: 1, replan: 2, exhausted: 3, budget: 2 }[scenario] ?? 0);
  const text = scenario ? 'SUPER_AGENT_REPORT\n' + JSON.stringify({ taskId, attempt: 1,
    version: 1, outcome: 'success', summary: 'fixture complete' }) : 'OK';
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: body.model,
    content: [], usage: { input_tokens: 100, output_tokens: 0 } } });
  send('content_block_start', { index: 0, content_block: limited ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: limited ? { type: 'thinking_delta', thinking: 'fixture' } : { type: 'text_delta', text } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: limited ? 'max_tokens' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: limited ? body.max_tokens : 16 } });
  send('message_stop');
  res.end();
});

// Append a synthetic completed tool step without executing any shell command.
const mailPlugin = join(root, 'mail.mjs');
function appendMail(ctx) {
  ctx.on('agent/turn-stopping', ({ agent, turn }) => {
    if (turn !== 1) return;
    const session = agent.session;
    const callId = 'fixture-call';
    const message = { role: 'assistant', id: crypto.randomUUID(), source: session.eventAt(session.surface.nodes.at(-1)).data.message.source, content: [
      { type: 'tool-call', id: callId, name: 'pwsh', arguments: JSON.stringify({ command: 'orca orchestration inbox --json | Out-String' }) },
    ] };
    const { usage } = session.eventAt(session.surface.nodes.at(-1)).data;
    session.append('step/start', { turn, step: 2 });
    session.append('assistant/message', { turn, step: 2, message, usage, stream: [] }, { surfaceOp: 'append' });
    session.append('tool/call', { turn, step: 2, callId, name: 'pwsh', arguments: message.content[0].arguments });
    const text = JSON.stringify({ ok: true, result: { messages: [
      { handled: true, body: 'archived-fixture' }, { handled: false, body: 'refusal-fixture' }, { body: 'cut here' },
    ] } }).slice(0, -7);
    const tool = { role: 'tool', source: { kind: 'tool', callId, name: 'pwsh' }, id: crypto.randomUUID(),
      toolCallId: callId, content: [{ type: 'text', text }], isError: false };
    session.append('tool/result', { turn, step: 2, message: tool }, { surfaceOp: 'append', sourceEventSeqs: [session.surface.nodes.at(-1)] });
    session.append('step/end', { turn, step: 2 });
  });
}
writeFileSync(mailPlugin, `export const name='fixture-mail'; export const apply=${appendMail.toString()};`);

const crashPlugin = join(root, 'crash.mjs');
writeFileSync(crashPlugin, `import { existsSync } from 'node:fs';
export const name = 'fixture-crash';
export const inject = ['sessions'];
export function apply(ctx, { point }) {
  ctx.on('agent/request', ({ agent, step }, next) => {
    if (point === 'in-flight' && step === 2) {
      const timer = setInterval(async () => {
        if (!existsSync('request-received')) return;
        clearInterval(timer);
        if (!await ctx.sessions.flush(agent.session)) process.exit(75);
        process.exit(74);
      }, 10);
    }
    if (point === 'admitted' && step === 2) process.exit(74);
    return next();
  });
  ctx.on('agent/inbox/claimed', ({ message }) => {
    if (point === 'crash' && message.source?.kind === 'orca-continuity') process.exit(74);
  });
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    if (point === 'consumed' && messages.some(message => message.source?.kind === 'orca-continuity')) {
      if (!await ctx.sessions.flush(agent.session)) process.exit(75);
      process.exit(74);
    }
    if (point === 'pre-inject' || point === 'unflushed') {
      const inject = agent.inject.bind(agent);
      agent.inject = message => {
        if (point === 'pre-inject') process.exit(74);
        inject(message);
        process.exit(74);
      };
    }
    return next();
  });
}`);

async function prompt(text, sessionId, crash = false, followUp) {
  const proc = spawn(process.execPath, [bin, '--profile', 'acp'], { cwd: work, windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, HOME: root, USERPROFILE: root,
      APPDATA: root, DSH_HOME: root, DEEPSEEK_API_KEY: 'local-fixture', NO_PROXY: 'localhost,127.0.0.1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let id = 0;
  let report = '';
  const sizes = [];
  const previousCalls = calls.length;
  let stderr = '';
  proc.stderr.on('data', data => { stderr += data; });
  const input = createInterface({ input: proc.stdout });
  const responses = input[Symbol.asyncIterator]();
  async function rpc(method, params) {
    proc.stdin.write(JSON.stringify({ id: ++id, jsonrpc: '2.0', method, params }) + '\n');
    while (true) {
      const line = await responses.next();
      assert.ok(!line.done, `ACP exited during ${method}`);
      const msg = JSON.parse(line.value);
      if (msg.error && scenario?.startsWith('refusal-')) throw Error(msg.error.data?.details ?? msg.error.message);
      assert.ok(!msg.error, `${method} failed ${msg.error?.message}`);
      if (msg.id === id && !msg.method) return msg.result;
      const update = msg.params?.update;
      if (update?.sessionUpdate === 'usage_update') sizes.push(update.size);
      if (update?.sessionUpdate === 'agent_message_chunk') report += update.content.text;
    }
  }
  const deadline = setTimeout(() => proc.kill(), 35000);
  try {
    const info = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.ok(info.agentCapabilities.sessionCapabilities.resume);
    const params = { cwd: work, mcpServers: [] };
    if (sessionId) await rpc('session/resume', { ...params, sessionId });
    else sessionId = (await rpc('session/new', params)).sessionId;
    report = '';
    const request = rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    if (crash) {
      await assert.rejects(request, /ACP exited during session\/prompt/);
      if (proc.exitCode === null) await once(proc, 'exit');
      assert.equal(proc.exitCode, 74);
      return { sessionId };
    }
    const result = await request;
    if (followUp) await followUp(sessionId, value => rpc('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: value }],
    }));
    assert.doesNotMatch(stderr, /did not activate|failed to import/i);
    // An already admitted continuation must produce no request or usage after restart.
    assert.equal(sizes.length > 0, calls.length > previousCalls);
    assert.ok(sizes.every(n => n === (readFileSync(patch, 'utf8').includes('contextWindow: 1048576') ? 1048576 : 240000)));
    return { sessionId, stop: result.stopReason, report };
  } finally {
    proc.stdin.end();
    if (proc.exitCode === null) await once(proc, 'exit');
    clearTimeout(deadline);
  }
}

// Orca's mail-notice arrives via user/message. Only a completed, acknowledged
// status belonging to this native session is eligible on a later turn.
async function testStatusHistory() {
  calls.length = 0;
  const folder = join(root, 'Orca');
  mkdirSync(folder);
  const body = "Coordinator's turn failed: prior-failure-fixture It ended without answering your handoff, so check the item.";
  const subject = 'Fixture status';
  const original = '──── From: coordinator (status) ────\nSubject: ' + subject + '\n' + body +
    "\n[Reply: orca orchestration reply --id msg_fixture --body '...']\nretained-suffix";
  const text = 'retained-prefix' + original;
  const first = await prompt(text);
  assert.ok(calls.at(-1).receipt && !calls.at(-1).archived);
  const sessionPath = readdirSync(join(root, 'sessions'), { recursive: true })
    .find(path => path.endsWith('.zstd') && path.includes(first.sessionId));
  const readRows = () => zstdDecompressSync(readFileSync(join(root, 'sessions', sessionPath)))
    .toString().trim().split('\n').map(line => JSON.parse(line));
  const event = readRows().find(row => row.type === 'user/message' && row.data.content[0]?.text === text);
  assert.ok(event);
  const mail = new DatabaseSync(join(folder, 'orchestration.db'));
  const chats = new DatabaseSync(join(folder, 'agent-session-domain.db'));
  const range = part => [original.indexOf(part), original.indexOf(part) + part.length];
  const entry = { messageId: 'msg_fixture', runId: 'run_test', from: 'agent', content: { subject: range(subject), body: range(body) } };
  const from = { kind: 'agent', orchestration: { message: 'mail-notice', mailbox: 'box', messages: [entry] } };
  const payload = { observedAt: event.time - 10, body: { from, blocks: [{ type: 'text', text: original }] } };
  const binding = { provider: 'dsh', providerHandleChain: [{ handle: { nativeId: first.sessionId } }] };
  try {
    mail.exec('CREATE TABLE messages(id, type, read, delivered_at, run_id, from_handle, to_handle, subject, body)');
    mail.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('msg_fixture', 'status', 1, 1, 'run_test', 'agent', 'box', subject, body);
    chats.exec('CREATE TABLE agent_session_records(session_id,record_json); CREATE TABLE journal_items(session_id,kind,message_role,item_id,payload_json,ordinal,turn_completed_at)');
    chats.prepare('INSERT INTO agent_session_records VALUES (?,?)').run('chat', JSON.stringify(binding));
    const add = chats.prepare('INSERT INTO journal_items VALUES (?,?,?,?,?,?,?)');
    add.run('chat', 'message', 'user', 'item', JSON.stringify(payload), 1, null);
    add.run('chat', 'turn', null, 'end', JSON.stringify({ body: { userItemId: 'item' } }), 2, event.time + 11);
    const candidate = () => historicalNotice(event, first.sessionId, folder);
    assert.ok(candidate()?.includes('Original status in audit msg_fixture'));
    const status = { id: 'msg_fixture', type: 'status', read: 1, subject, body,
      run_id: 'run_test', from_handle: 'agent', to_handle: 'box' };
    const summary = '[Orca: prior delivery failed. No answer received. Original status in audit msg_fixture.]';
    const table = 'msg_fixture 12-27T01:08:22 read status | ' + subject + ' | ' + body;
    const render = (input, at = event.time + 12) => pendingMail(input, first.sessionId, folder, at);
    const raw = row => JSON.stringify({ ok: true, result: { messages: [row, { body, read: 0, type: 'question' }] } });
    const mixed = table + '\r\ncurrent refusal: ' + body;
    assert.equal(render(mixed), mixed.replace(body, summary));
    assert.equal(render(raw(status)), raw({ ...status, body: summary }));
    for (const input of [raw(status), table]) {
      assert.equal(render(input, event.time + 11), input);
      assert.equal(pendingMail(input, 'wrong-session', folder, event.time + 12), input);
      const partial = input.slice(0, input.indexOf(body) + body.length - 1);
      assert.equal(render(partial), partial);
      assert.equal(render(render(input)), render(input));
    }
    for (const input of [table.replace('read', 'UNREAD'), table + ' extra', table.replace(subject, 'edited'),
      table.replace('msg_fixture','msg_fake'), raw({ ...status, read: 0 }), raw({ ...status, handled: false }),
      raw({ ...status, to_handle: 'unknown' }), raw({ ...status, type: 'question' }), raw({ ...status, body: 'other' })]) {
      assert.equal(render(input), input);
    }
    for (const [source, sql] of [
      [mail, 'UPDATE messages SET read=0'], [mail, 'UPDATE messages SET delivered_at=NULL'],
      [mail, "UPDATE messages SET type='question'"], [mail, "UPDATE messages SET body='other'"],
      [mail, "UPDATE messages SET from_handle='other'"], [mail, "UPDATE messages SET to_handle='other'"],
      [chats, 'UPDATE journal_items SET turn_completed_at=NULL'], [chats, 'DELETE FROM agent_session_records'],
      [chats, "UPDATE journal_items SET payload_json=json_set(payload_json,'$.body.from.kind','human')"],
    ]) {
      source.exec(sql);
      assert.equal(candidate(), undefined, sql);
      assert.equal(render(table), table, sql);
      assert.equal(render(raw(status)), raw(status), sql);
      if (source === mail) mail.prepare('UPDATE messages SET read=1, delivered_at=1, type=?, body=?, from_handle=?, to_handle=?').run('status', body, 'agent', 'box');
      else {
        chats.exec('DELETE FROM agent_session_records');
        chats.prepare('INSERT INTO agent_session_records VALUES (?,?)').run('chat', JSON.stringify(binding));
        chats.prepare("UPDATE journal_items SET payload_json=? WHERE kind='message'").run(JSON.stringify(payload));
        chats.prepare("UPDATE journal_items SET turn_completed_at=? WHERE kind='turn'").run(event.time + 11);
      }
    }
    assert.equal(historicalNotice(event, 'different-session', folder), undefined);
    assert.equal(historicalNotice({ ...event, time: event.time + 60000 }, first.sessionId, folder), undefined);
  } finally { mail.close(); chats.close(); }
  console.log('PASS native read status in raw and formatted inbox matches only an earlier verified delivery in this session');
  for (let i = 0; i < 2; i++) {
    await prompt('New independent input.', first.sessionId);
    assert.ok(!calls.at(-1).receipt && calls.at(-1).archived && calls.at(-1).retained);
  }
  const rows = readRows();
  assert.equal(rows.filter(row => row.type === 'compaction/prune').length, 1);
  assert.equal(rows.filter(row => row.type === 'user/message' && row.data.content[0]?.text === text).length, 1);
  console.log('PASS completed status only, current and unverified inputs preserved, two ACP restarts, one projection, original audit intact');
  calls.length = 0;
  const journal = new DatabaseSync(join(folder, 'agent-session-domain.db'));
  try {
    journal.exec("UPDATE journal_items SET turn_completed_at=NULL WHERE kind='turn'");
    const observedAt = Date.now();
    await prompt(text, undefined, false, async (nativeId, send) => {
      assert.ok(calls.at(-1).receipt && !calls.at(-1).archived);
      journal.prepare('UPDATE agent_session_records SET record_json=?').run(
        JSON.stringify({ provider: 'dsh', providerHandleChain: [{ handle: { nativeId } }] }));
      journal.prepare("UPDATE journal_items SET payload_json=? WHERE kind='message'").run(
        JSON.stringify({ ...payload, observedAt }));
      await send('New input before the previous receipt was committed.');
      assert.ok(calls.at(-1).receipt && !calls.at(-1).archived);
      journal.prepare("UPDATE journal_items SET turn_completed_at=? WHERE kind='turn'").run(Date.now());
      await send('Independent input after the previous receipt was committed.');
      assert.ok(!calls.at(-1).receipt && calls.at(-1).archived && calls.at(-1).retained);
      assert.equal(calls.length, 3);
    });
  } finally { journal.close(); }
  console.log('PASS same ACP process, old status preserved until receipt commits, then archived on next turn');
}

async function testReport(mode) {
  scenario = mode;
  const admitted = mode === 'admitted' || mode === 'in-flight';
  const blocked = admitted || mode === 'exhausted' || mode === 'budget';
  const slots = mode === 'replan' || mode === 'exhausted' ? 2 : 1;
  settings.modelBudget = { dailyUnits: 100, taskUnits: mode === 'budget' ? 1 : 2, defaultUnits: 1 };
  writeFileSync(project, JSON.stringify(settings));
  calls.length = 0;
  const db = new Store(root);
  const seed = db.create('Synthetic investigation');
  taskId = seed.id;
  const run = { kind: 'supervised', workerId: worker.id, taskId: seed.id, dispatchId: 'ctx_fixture',
    sessionId: 'orca_session_id:fixture', version: 1, attempt: 1, orcaRunId: settings.orcaRunId };
  const task = db.change(seed.id, { phase: 'investigate', workerId: worker.id, runVersion: 1, attempt: 1, effort: 'high',
    launchToken: randomUUID(), state: 'running', worktreeId: 'test::fixture', worktreePath: work, run });
  db.close();
  const initial = `Your Orca session ID is: ${run.sessionId}\n${workerMarker(task)}\nFixture SUPER_AGENT_REPORT`;
  if (mode.startsWith('refusal-')) {
    await assert.rejects(prompt(initial), error => {
      assert.equal(error.message, 'Internal error: turn failed: ' + rejection(mode));
      console.log('PASS synthetic', mode, JSON.stringify({ providerMessage: rejection(mode), acpMessage: error.message }));
      return true;
    });
    assert.equal(calls.length, 1);
    const reopened = new Store(root);
    try {
      for (const kind of ['worker_continuation_pending', 'worker_continuation', 'budget_reserved', 'worker_reassign']) {
        assert.equal(reopened.history(task.id, 10, kind).length, 0, kind);
      }
    } finally { reopened.close(); }
    console.log('PASS ACP current refusal surfaced, one request, no retry, no continuation');
    return;
  }
  if (mode === 'transient') {
    const recovered = await prompt(initial);
    assert.equal(recovered.stop, 'end_turn');
    assert.match(recovered.report, /^SUPER_AGENT_REPORT/);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].continued, false);
    console.log('PASS ordinary HTTP 500 retried once and recovered');
    return;
  }
  let result;
  if (['crash', 'pre-inject', 'unflushed', 'consumed', 'admitted', 'in-flight'].includes(mode)) {
    const config = readFileSync(patch, 'utf8');
    writeFileSync(patch, config + `- insert:\n    - id: fixture-crash\n      name: ${JSON.stringify(pathToFileURL(crashPlugin).href)}\n      config: { point: ${mode} }\n`);
    const crashed = await prompt(initial, undefined, true);
    writeFileSync(patch, config);
    assert.equal(calls.length, mode === 'in-flight' ? 2 : 1);
    const stopped = new Store(root);
    try {
      const charged = ['consumed', 'crash', 'admitted', 'in-flight'].includes(mode) ? 1 : 0;
      assert.equal(stopped.history(task.id, 10, 'worker_continuation_pending').length, 1);
      assert.equal(stopped.history(task.id, 10, 'worker_continuation').length, charged);
      assert.equal(stopped.history(task.id, 10, 'budget_reserved').length, charged);
      assert.equal(stopped.history(task.id, 10, 'worker_continuation_started').length, Number(admitted));
      console.log('PASS ACP exit 74 at', mode, 'before restart: reservations', charged, 'admissions', Number(admitted));
    } finally { stopped.close(); }
    result = await prompt('Continue', crashed.sessionId);
    assert.equal(result.stop, 'end_turn');
  } else {
    result = await prompt(initial);
    assert.equal(result.stop, 'max_tokens');
  }
  const { stop, report } = result;
  if (blocked) assert.equal(report, '');
  else assert.match(report, /^SUPER_AGENT_REPORT/);
  assert.deepEqual(calls.map(c => c.output), [65536, 131072, 393216].slice(0, mode === 'admitted' ? 1 : slots + 1));
  if (slots === 2) assert.equal(calls[2].replan, true);
  if (mode !== 'admitted') assert.equal(calls[1].continued, true);
  const executor = new Orca(settings, { execute: (_exe, [, command], _opts, reply) => {
    const results = {
      'worker-show': { dispatch: { id: run.dispatchId, runId: run.orcaRunId, status: 'failed' },
        worker: { dispatchId: run.dispatchId, orcaSessionId: 'fixture' } },
      read: { orcaSessionId: run.sessionId, state: 'done', entries: [
        { kind: 'message', role: 'assistant', text: report }, { kind: 'error', text: stop },
      ] },
    };
    assert.ok(Object.hasOwn(results, command), command);
    reply(null, JSON.stringify({ ok: true, result: results[command] }));
  } });
  const reopened = new Store(root);
  try {
    const controller = new Controller(settings, reopened, executor);
    await Promise.all([controller.observe(task), controller.observe(task)]);
    if (blocked) {
      assert.equal(reopened.get(task.id).state, 'report_pending');
      reopened.change(task.id, current => { current.workerReceipt.receivedAt = new Date(Date.now() - 60000).toISOString(); });
      await controller.observe(reopened.get(task.id));
    }
    const after = reopened.get(task.id);
    assert.equal(after.state, blocked ? 'needs_input' : 'queued');
    if (blocked) {
      if (admitted) {
        assert.match(after.detail, /续作.*发送状态/);
        assert.equal(reopened.history(task.id, 10, 'worker_output_limit').length, 0);
      } else {
        assert.match(after.detail, mode === 'budget' ? /预算不足/ : /两次续作/);
        assert.equal(reopened.history(task.id, 10, 'worker_output_limit')[0].payload.reason, mode);
      }
    } else assert.equal(after.evidence.summary, 'fixture complete');
    assert.equal(after.attempt, task.attempt);
    assert.deepEqual(after.acceptance, task.acceptance);
    assert.equal(after.run, null);
    const pack = handoffFor(reopened, after);
    if (blocked) {
      assert.equal(pack.checkpoint.attempt, 1);
      assert.equal(pack.checkpoint.status, admitted ? 'worker_continuation_started' : 'worker_output_limit');
      assert.equal(pack.reports.length, 0);
      assert.equal(pack.checkpoint.reason, admitted ? undefined : mode);
    } else assert.equal(pack.checkpoint, undefined);
    for (const [kind, count] of Object.entries({ worker_continuation: slots, worker_continuation_started: slots, budget_reserved: slots,
      worker_report: blocked ? 0 : 1, worker_reassign: 0, launched: 0 })) {
      assert.equal(reopened.history(task.id, 20, kind).length, count, kind);
    }
    console.log('PASS ACP', mode, 'stop', stop, 'outputs', calls.map(c => c.output), 'controller', after.state,
      'reports', blocked ? 0 : 1, 'reservations', slots, 'reassign 0 new dispatch 0');
  } finally { reopened.close(); }
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `- id: llm-deepseek
  name: "@deepseek-ai/dsh-llm-deepseek-api-key"
  config:
    baseURL: "http://127.0.0.1:${server.address().port}/v1"
    models:
      - id: deepseek-v4.1-flash
        name: deepseek-v4.1-flash
        inputModalities: [text, image]
        maxTokens: 24576
        contextWindow: 240000
- id: agent-default-model
  config:
    provider: deepseek-official
    model: deepseek-v4.1-flash
    reasoningEffort: high
- id: acp
  config:
    provider: deepseek-official
    model: deepseek-v4.1-flash
- id: llm-deepseek-account
  disabled: true
- id: session-log-deepseek
  config:
    enabled: false
`;
  const mail = base + `- insert:\n    - id: fixture-mail\n      name: ${JSON.stringify(pathToFileURL(mailPlugin).href)}\n`;
  writeFileSync(patch, mail);
  const { sessionId } = await prompt('Generate the inbox fixture.');
  await prompt('Control.', sessionId);
  assert.ok(calls.at(-1).old && calls.at(-1).current);
  console.log('PASS control on restart, old and current visible');
  writeFileSync(patch, continuityProfile(base, plugin, [project]));
  for (let i = 0; i < 2; i++) {
    await prompt('Read pending mail.', sessionId);
    assert.ok(!calls.at(-1).old && calls.at(-1).current);
  }
  const path = readdirSync(join(root, 'sessions'), { recursive: true }).find(name => name.endsWith('.zstd'));
  const rows = zstdDecompressSync(readFileSync(join(root, 'sessions', path))).toString().trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.filter(row => row.type === 'compaction/prune').length, 1);
  assert.equal(rows.filter(row => row.type === 'tool/result' && JSON.stringify(row).includes('archived-fixture')).length, 1);
  console.log('PASS two restarts, old excluded, current visible, original audit row retained, projection once');
  await testStatusHistory();
  console.log('PASS ACP window 240000 -> 1048576 on resumed session');
  const model = 'deepseek/deepseek-v4.1-flash-1017';
  const route = JSON.stringify({ provider: 'fixture', model });
  const withRoute = continuityProfile(base, plugin, [project]).replace('# Orca continuity end',
    '        quotaRoute: ' + route + '\n# Orca continuity end');
  assert.equal(continuityProfile(withRoute, plugin, [project]), withRoute);
  writeFileSync(patch, withRoute + `- id: llm-pi-ai
  config:
    providers:
      fixture:
        api: openai-completions
        baseURL: "http://127.0.0.1:${server.address().port}/v1"
        apiKeyEnv: DEEPSEEK_API_KEY
        models:
          - id: ${model}
            contextWindow: 1048576
            maxTokens: 393216
            reasoningEfforts: { high: high, max: max }
`);
  scenario = 'quota';
  calls.length = 0;
  const result = await prompt('Synthetic quota test');
  assert.equal(result.report, 'OK');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].alternate, model);
  assert.equal(calls[1].prompt, true);
  console.log('PASS quota: one primary 503, one backup completion, same ACP turn');
  for (const mode of ['refusal-400', 'refusal-500', 'refusal-zh-400', 'refusal-zh-500',
      'transient', 'resume', 'replan', 'exhausted', 'budget',
      'crash', 'pre-inject', 'unflushed', 'consumed', 'admitted', 'in-flight']) await testReport(mode);
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
