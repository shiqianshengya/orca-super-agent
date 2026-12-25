// DSH ACP plugin. Only an existing, verified Orca dispatch may receive a continuation.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseWorkerReport } from './worker-report.mjs';
import { budgetQuote, normalizeBudget } from './quota.mjs';

export const name = 'orca-continuity';
export const inject = ['tokenMeter', 'sessions'];

function inboxCommand(block) {
  if (block.type !== 'tool-call' || !['pwsh', 'bash', 'powershell'].includes(block.name)) return false;
  let args = block.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return false; }
  }
  return /^\s*orca(?:\.exe)?\s+orchestration\s+inbox\b[^\r\n;]*--json\b/i.test(args?.command);
}

// Only project complete rows with an explicit acknowledgement. Keep the original
// bytes of pending mail and any incomplete tail, including current refusals.
export function pendingMail(text) {
  const header = /^\s*\{\s*"ok"\s*:\s*true\s*,\s*"result"\s*:\s*\{\s*"messages"\s*:\s*\[/.exec(text);
  if (!header) return text;
  let start = header[0].length;
  let depth = 0;
  let quoted = false;
  let handled = 0;
  const pending = [];
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '\\') { i++; continue; }
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === '{' || ch === '[') depth++;
    if (ch === '}' || ch === ']') depth--;
    if (depth !== -1 && !(depth === 0 && ch === ',')) continue;
    const row = text.slice(start, i);
    if (row.trim()) {
      try {
        if (JSON.parse(row)?.handled === true) handled++;
        else pending.push(row);
      } catch { return text; }
    }
    start = i + 1;
    if (depth === -1) {
      if (!handled) return text;
      return header[0] + pending.join(',') + text.slice(i);
    }
  }
  if (!handled) return text;
  // The CLI can truncate a row. Its status is unknown, so show it verbatim.
  return header[0] + [...pending, text.slice(start)].join(',');
}

function projectInbox(session, meter, state) {
  const nodes = session.surface.nodes;
  const start = state.through == null ? 0 : nodes.lastIndexOf(state.through) + 1;
  const calls = state.calls ??= new Set();
  for (const seq of nodes.slice(start)) {
    const event = session.eventAt(seq);
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) if (inboxCommand(block)) calls.add(block.id);
    }
    if (event.type !== 'tool/result' || !calls.delete(event.data.message.toolCallId)) continue;
    const original = session.deriveEventMessage(event);
    if (!original) continue;
    const content = original.content.map(block => {
      if (block.type !== 'text') return block;
      const text = pendingMail(block.text);
      return text === block.text ? block : { ...block, text };
    });
    if (content.every((block, i) => block === original.content[i])) continue;
    session.append([
      ['compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq],
        shadowedTokenCount: meter.estimateMessage(original) }],
      ['tool/result', { ...event.data, message: { ...original, content } },
        { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }],
    ]);
  }
  state.through = session.surface.nodes.at(-1);
}

export function workerMarker(task) {
  const signature = createHash('sha256').update(JSON.stringify([task.launchToken, task.id, task.version, task.attempt])).digest('hex');
  return `ORCA_RESUME ${task.id} ${signature}`;
}

function dispatchMarker(messages) {
  for (const message of messages) {
    if (message.source?.kind !== 'user') continue;
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const match = /^ORCA_RESUME (A-\d+(?:\.\d+)*) [a-f0-9]{64}\r?$/m.exec(text);
    if (match && text.includes('SUPER_AGENT_REPORT')) {
      const sessionId = /Your Orca session ID is:\s*(orca_session_id:[\w-]+)/i.exec(text)?.[1];
      return { id: match[1], marker: match[0].trim(), sessionId };
    }
  }
}

function activeWorker(db, config, binding, cwd) {
  const read = id => JSON.parse(db.prepare('SELECT data FROM tasks WHERE id=?').get(id)?.data ?? 'null');
  const task = read(binding.id);
  if (!task?.launchToken || workerMarker(task) !== binding.marker || task.state !== 'running' || !task.run ||
      task.runVersion !== task.version || task.run.quotaStop || task.pausedAt || task.cancelRequested ||
      task.launchUncertain || !task.worktreePath || resolve(task.worktreePath) !== resolve(cwd)) return;
  const run = task.run;
  if (run.taskId !== task.id || run.attempt !== task.attempt || run.version !== task.version ||
      run.workerId !== task.workerId || !run.sessionId || (run.kind === 'supervised' && !run.dispatchId) ||
      (binding.sessionId && binding.sessionId !== run.sessionId)) return;
  if (task.parentId) {
    const parent = read(task.parentId);
    if (!parent || parent.pausedAt || parent.cancelRequested) return;
  }
  const worker = config.workers.find(item => item.id === task.workerId && item.agent === 'dsh' && item.enabled !== false);
  if (worker) return { task, worker };
}

// The dispatch and its budget share a transaction. Persist the DSH inbox before
// committing the reservation. A restored inbox can finish a torn transaction,
// but only a single pre-step can claim the model request.
async function continuation(file, ctx, agent, source, signal, reply, restoredId) {
  const config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const database = resolve(dirname(file), config.dataDir, 'tasks.sqlite');
  if (!existsSync(database)) return false;
  const db = new DatabaseSync(database);
  try {
    db.exec('PRAGMA busy_timeout=300; BEGIN IMMEDIATE');
    const { binding, turn, step } = source;
    const active = activeWorker(db, config, binding, agent.session.header.cwd);
    if (!active || signal.aborted) return false;
    const { task, worker } = active;
    if (reply && parseWorkerReport(reply, task.run)) return false;
    const dedupe = `continuation:${task.launchToken}:1`;
    const prior = db.prepare('SELECT payload FROM events WHERE dedupe=?').get(dedupe);
    const messageId = restoredId ?? randomUUID();
    const event = db.prepare('INSERT INTO events(task_id,kind,at,payload,dedupe) VALUES(?,?,?,?,?) ON CONFLICT(dedupe) DO NOTHING');
    const at = new Date().toISOString();
    const fact = { version: task.version, attempt: task.attempt, phase: task.phase, workerId: worker.id, turn, step, messageId };
    const add = (kind, key, payload = fact) => event.run(task.id, kind, at, JSON.stringify(payload), key).changes;
    if (prior) {
      if (!restoredId || JSON.parse(prior.payload).messageId !== restoredId) return false;
    } else {
      const quote = budgetQuote({ statement: sql => db.prepare(sql) }, normalizeBudget(config.modelBudget),
        task.id, worker, task.effort, new Date(), task.phase);
      if (quote?.blocked || !add('worker_continuation', dedupe)) return false;
      if (quote) add('budget_reserved', dedupe + ':budget', { ...quote, ...fact });
    }
    if (restoredId) {
      if (!add('worker_continuation_started', dedupe + ':started')) return false;
    } else {
      const text = `任务 ${task.id} v${task.version} 第 ${task.attempt} 轮达到输出限制。沿用本轮与原工作区，先核对已有成果和验收证据。只完成缺项，禁止重复执行已做的操作。请简洁收尾，按原格式提交 SUPER_AGENT_REPORT。证据不足时如实报告 blocked。`;
      agent.inject({ id: messageId, role: 'user', source, content: [{ type: 'text', text }] });
      await ctx.sessions.flush(agent.session);
    }
    if (signal.aborted) return false;
    db.exec('COMMIT');
    return true;
  } finally { db.close(); }
}

// Avoid synchronously waiting for our own SQLite writer during an async flush.
const pendingWrites = new Set();

export function apply(ctx, config = {}) {
  const states = new WeakMap();
  async function admit(agent, source, signal, reply, restoredId) {
    for (const file of config.projects ?? []) {
      const key = file + source.binding.marker;
      if (pendingWrites.has(key)) return false;
      pendingWrites.add(key);
      try {
        if (await continuation(file, ctx, agent, source, signal, reply, restoredId)) return true;
      } catch {
        ctx.logger.warn('Orca could not persist or verify the continuation.');
        return false;
      } finally { pendingWrites.delete(key); }
    }
    return false;
  }
  ctx.on('agent/pre-step', async ({ agent, messages, turn, signal }, next) => {
    if (signal.aborted) return next();
    const state = states.get(agent) ?? {};
    if (state.turn !== turn) {
      state.turn = turn;
      state.binding = dispatchMarker(messages);
    }
    const pending = messages.find(message => message.source?.kind === name);
    if (pending) {
      if (!pending.id || !await admit(agent, pending.source, signal, '', pending.id)) return { kind: 'reject' };
      state.binding = pending.source.binding;
    }
    states.set(agent, state);
    projectInbox(agent.session, ctx.tokenMeter, state);
    return next();
  }, true);
  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    const state = states.get(agent);
    if (!state?.binding || state.turn !== turn || signal.aborted || !agent.session.header.cwd) return;
    const session = agent.session;
    const last = session.eventAt(session.surface.nodes.at(-1));
    if (last?.type !== 'assistant/message' || last.data.turn !== turn ||
        last.data.stream?.at(-1)?.chunk?.reason?.kind !== 'max-tokens' ||
        last.data.message.content.some(part => part.type === 'tool-call')) return;
    const reply = last.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    await admit(agent, { kind: name, binding: state.binding, turn, step: last.data.step }, signal, reply);
  });
}
