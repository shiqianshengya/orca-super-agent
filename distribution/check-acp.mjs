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
import { zstdDecompressSync } from 'node:zlib';
import { Controller, Store } from '../outputs/orca-super-agent/controller.mjs';
import { handoffFor } from '../outputs/orca-super-agent/handoff.mjs';
import { Orca } from '../outputs/orca-super-agent/orca.mjs';
import { workerMarker } from '../outputs/orca-super-agent/dsh-continuity.mjs';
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
let scenario;
let taskId;
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/messages')) return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  const body = JSON.parse(raw);
  calls.push({ output: body.max_tokens, old: raw.includes('archived-fixture'), current: raw.includes('refusal-fixture'),
    continued: raw.includes('达到输出限制'), replan: raw.includes('重新规划') });
  if (scenario === 'in-flight' && calls.length === 2) {
    writeFileSync(join(work, 'request-received'), '2');
    return; // Lose the response after receiving the entire request.
  }
  if (scenario?.startsWith('refusal-') || (scenario === 'transient' && calls.length === 1)) {
    const status = scenario === 'refusal-400' ? 400 : 500;
    const message = scenario === 'transient' ? 'temporary service failure' : refusal;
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

async function prompt(text, sessionId, crash = false) {
  const proc = spawn(process.execPath, [bin, '--profile', 'acp'], { cwd: work, windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, HOME: root, USERPROFILE: root,
      DSH_HOME: root, DEEPSEEK_API_KEY: 'local-fixture', NO_PROXY: 'localhost,127.0.0.1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let id = 0;
  let report = '';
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
    assert.doesNotMatch(stderr, /did not activate|failed to import/i);
    return { sessionId, stop: result.stopReason, report };
  } finally {
    proc.stdin.end();
    if (proc.exitCode === null) await once(proc, 'exit');
    clearTimeout(deadline);
  }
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
      assert.equal(error.message, 'Internal error: turn failed: ' + refusal);
      console.log('PASS synthetic', mode, JSON.stringify({ providerMessage: refusal, acpMessage: error.message }));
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
  for (const mode of ['refusal-400', 'refusal-500', 'transient', 'resume', 'replan', 'exhausted', 'budget',
      'crash', 'pre-inject', 'unflushed', 'consumed', 'admitted', 'in-flight']) await testReport(mode);
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
