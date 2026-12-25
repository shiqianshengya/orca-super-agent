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
let scenario;
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/messages')) return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  const body = JSON.parse(raw);
  calls.push({ output: body.max_tokens, old: raw.includes('archived-fixture'), current: raw.includes('refusal-fixture'),
    continued: raw.includes('达到输出限制') });
  if (calls.length > 4) return res.writeHead(400).end();
  const limited = scenario === 'resume' && calls.length === 1;
  const text = scenario === 'resume' ? 'SUPER_AGENT_REPORT\n' + JSON.stringify({ taskId: 'A-001', attempt: 1,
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

async function prompt(text, sessionId) {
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
      if(msg.error) console.error(msg.error,stderr.slice(-1400));
      assert.ok(!msg.error, `${method} failed ${msg.error?.message}`);
      if (msg.id === id && !msg.method) return msg.result;
      const update = msg.params?.update;
      if (update?.sessionUpdate === 'agent_message_chunk') report += update.content.text;
    }
  }
  const deadline = setTimeout(() => proc.kill(), 35000);
  try {
    await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const params = { cwd: work, mcpServers: [] };
    if (sessionId) await rpc('session/resume', { ...params, sessionId });
    else sessionId = (await rpc('session/new', params)).sessionId;
    report = '';
    const result = await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    assert.doesNotMatch(stderr, /did not activate|failed to import/i);
    return { sessionId, stop: result.stopReason, report };
  } finally {
    proc.stdin.end();
    if (proc.exitCode === null) await once(proc, 'exit');
    clearTimeout(deadline);
  }
}

async function testReport() {
  scenario = 'resume';
  calls.length = 0;
  const db = new Store(root);
  const seed = db.create('Synthetic investigation');
  const run = { kind: 'supervised', workerId: worker.id, taskId: seed.id, dispatchId: 'ctx_fixture',
    sessionId: 'orca_session_id:fixture', version: 1, attempt: 1, orcaRunId: settings.orcaRunId };
  const task = db.change(seed.id, { phase: 'investigate', workerId: worker.id, runVersion: 1, attempt: 1, effort: 'high',
    launchToken: randomUUID(), state: 'running', worktreePath: work, run });
  db.close();
  const { report, stop } = await prompt(`Your Orca session ID is: ${run.sessionId}\n${workerMarker(task)}\nFixture SUPER_AGENT_REPORT`);
  assert.equal(stop, 'max_tokens');
  assert.match(report, /^SUPER_AGENT_REPORT/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].continued, true);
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
    const after = reopened.get(task.id);
    assert.equal(after.state, 'queued');
    assert.equal(after.evidence.summary, 'fixture complete');
    assert.equal(after.attempt, task.attempt);
    assert.deepEqual(after.acceptance, task.acceptance);
    assert.equal(after.run, null);
    for (const [kind, count] of Object.entries({ worker_continuation: 1, worker_report: 1, worker_reassign: 0, launched: 0 })) {
      assert.equal(reopened.history(task.id, 20, kind).length, count, kind);
    }
    console.log('PASS ACP stop', stop, 'outputs', calls.map(c => c.output), 'controller', after.state, 'reports 1 reassign 0 new dispatch 0');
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
  await testReport();
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
