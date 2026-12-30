type Failure={message?:unknown;status?:number;code?:string};
type StreamReason={kind:string;failure?:Failure;error?:Failure};
type Chunk={type:string;reason?:StreamReason};
type Request={provider:string;model:string;signal?:AbortSignal;sessionId?:string;purpose?:unknown;maxTokens?:number;[key:string]:unknown};
type QuotaRoute={provider:string;model:string};
type Block={type:string;name?:string;arguments?:string|{command?:unknown};id?:string;text:string};
type Binding={id:string;marker:string;sessionId?:string|undefined};
type Checkpoint={tools:number;errors:number;output:number|null;ceiling:number};
type ContinuationSource={kind:string;binding:Binding;turn:number;step:number;slot?:number;sessionId:string;checkpoint:Checkpoint;version?:number;attempt?:number};
type Source={kind:string};
type Message={id:string;role:string;source:Source|ContinuationSource;content:Block[]};
type EventData=Message&{message:Message&{isError?:boolean;toolCallId?:string};turn:number;step:number;stream?:{chunk?:Chunk}[]};
type SessionEvent={type:string;data:EventData;surfaceOp?:string;time:number};
type Sequence=number;
type Session={id:string;header:{cwd:string};surface:{nodes:Sequence[]};eventAt(seq:Sequence|undefined):SessionEvent;deriveEventMessage(event:SessionEvent):Message|undefined;append(entries:unknown[]):void};
type Agent={session:Session;inject(message:unknown):void};
type State={through?:Sequence|undefined;calls?:Map<string|false|undefined,string>;deferred?:Set<Sequence>;turn?:number;checkedTurn?:number|undefined;binding?:Binding|undefined;tools:number;errors:number;slot:number;effort?:string|undefined;ceiling?:number|undefined;lastBudget?:number|null|undefined};
type Stream=AsyncIterable<Chunk>|Iterable<Chunk>;
type PreStep={kind:string;messages:Message[]};
type Context={logger:{info(message:string,...args:unknown[]):void;warn(message:string):void};llm:{stream(request:Request):Stream};sessions:{flush(session:Session):Promise<boolean>};tokenMeter:{estimateMessage(message:Message):number};
 on(name:'llm/stream',handler:(request:Request,next:()=>Stream)=>AsyncGenerator<Chunk>,priority?:boolean):void;
 on(name:'agent/request-error',handler:(event:{failure?:Failure;signal:AbortSignal},next:()=>Promise<unknown>)=>Promise<unknown>,priority?:boolean):void;
 on(name:'agent/pre-step',handler:(event:{agent:Agent;messages:Message[];turn:number;signal:AbortSignal},next:()=>Promise<PreStep>)=>Promise<PreStep|{kind:'reject'}>,priority?:boolean):void;
 on(name:'agent/request',handler:(event:{agent:Agent;turn:number},next:()=>Promise<Request>)=>Promise<Request>,priority?:boolean):void;
 on(name:'agent/turn-stopping',handler:(event:{agent:Agent;turn:number;signal:AbortSignal})=>Promise<void>,priority?:boolean):void;
};
type Notice={run_id:string;from_handle:string;to_handle:string;subject:string;body:string};
type NoticeMatch={summary:string;original:string;notice:Notice;range:[number,number]};
type MailEnvelope={message:string;mailbox:string;messages:{messageId:string;runId:string;from:string;content:{body:[number,number];subject:[number,number]}}[]};
type DiagnosticRecord={payload_json?:string;body?:{kind:string;tone:string;text?:unknown};reason?:StreamReason;stream?:{chunk?:Chunk}[];itemId?:string};
type Run={taskId:string;attempt:number;version:number;workerId:string;sessionId?:string;dispatchId?:string;kind:string;quotaStop?:unknown;effectiveEffort?:string};
type Task={id:string;launchToken:string;version:number;attempt:number;state:string;run:Run;runVersion:number;pausedAt?:unknown;cancelRequested?:unknown;launchUncertain?:unknown;worktreePath:string;workerId:string;parentId?:string;effort?:string;worktreeId:string;phase:string};
type Worker={id:string;agent:string;enabled?:boolean;family?:string;model?:string};
type Project={workers:Worker[];dataDir:string;modelBudget?:import('./quota.mjs').Budget};
type Pending={messageId:string;source:ContinuationSource;slot:number;workerId:string;worktreeId:string;phase:string;dispatchId?:string};
// DSH ACP plugin. Only an existing, verified Orca dispatch may receive a continuation.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseWorkerReport } from './worker-report.mjs';
import { budgetQuote, isProviderRejection, normalizeBudget } from './quota.mjs';

export const name = 'orca-continuity';
export const inject = ['tokenMeter', 'sessions', 'llm'];

function poolUnavailable(failure:Failure|null|undefined) {
  if (!failure || typeof failure.message !== 'string' || isProviderRejection(failure.message)) return false;
  const message = failure.message;
  if (failure.status === 503 && failure.code === 'SERVER') {
    return /^no usable account for realm '[\w-]+': every candidate is disabled, cooling down, expired, out of upstream quota or parked by a local limit/.test(message);
  }
  return failure.status === 429 && failure.code === 'RATE_LIMIT' &&
    /^upstream rate limit reached for this model; retry in \d+s/.test(message);
}

// Only an explicitly configured second route for this model can take over.
// No new agent, prompt, dispatch, tool invocation or continuation is created.
function installQuotaRoute(ctx:Context, route:QuotaRoute|undefined, routed:WeakSet<AbortSignal>) {
  if (!route || !/^[a-z][a-z0-9-]*$/.test(route.provider) || route.provider === 'deepseek-official' ||
      !/^(?:deepseek\/)?deepseek-v4\.1-flash(?:-\d{4})?$/i.test(route.model)) return;
  ctx.on('llm/stream', async function* (request, next) {
    const { provider, model, signal, sessionId, purpose } = request;
    if (provider !== 'deepseek-official' || model !== 'deepseek-v4.1-flash' || purpose || !signal || !sessionId) {
      yield* next();
      return;
    }
    if (!routed.has(signal)) {
      let started = false;
      for await (const chunk of next()) {
        if (!started && !signal.aborted && chunk.type === 'finish' &&
            chunk.reason?.kind === 'error' && poolUnavailable(chunk.reason.failure)) {
          ctx.logger.info('Orca quota fallback: %s to %s (%s)', provider, route.provider, chunk.reason.failure!.status);
          routed.add(signal);
          break;
        }
        started = true;
        yield chunk;
      }
    }
    if (!routed.has(signal) || signal.aborted) return;
    yield* ctx.llm.stream({ ...request, provider: route.provider, model: route.model });
  });
}

function mailOrHistory(block:Block) {
  if (block.type !== 'tool-call' || !['pwsh', 'bash', 'powershell'].includes(block.name!)) return;
  let args = block.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return; }
  }
  const command = (args as {command?:unknown}|undefined)?.command;
  if (typeof command !== 'string') return;
  if (/^\s*orca(?:\.exe)?\s+orchestration\s+inbox\b[^\r\n;]*--json\b/i.test(command)) return 'inbox';
  if (/agent-session-domain\.db/i.test(command) && /\bjournal_items\b/i.test(command)) return 'journal';
  return /([a-f0-9-]{36})[\\/]+session\.v4\.jsonl\.zstd/i.exec(command)?.[1];
}

// Only project complete rows with an explicit acknowledgement. Keep the original
// bytes of pending mail and any incomplete tail, including current refusals.
export function pendingMail(text:string, sessionId?:string|null, profile?:string|null, at?:number) {
  const resolveStatus = (id:string) => verifiedNotice(id, sessionId, profile, at, true);
  const header = /^\s*\{\s*"ok"\s*:\s*true\s*,\s*"result"\s*:\s*\{\s*"messages"\s*:\s*\[/.exec(text);
  if (!header) {
    // The CLI can be piped through a table formatter. A read flag, a date
    // or a body alone is insufficient. Require the complete confirmed row.
    if (!profile || !text.includes("'s turn failed: ")) return text;
    return text.replace(/^(msg_[\w-]+)[ \t]+[\dT:.Z-]+[ \t]+read status \| [^\r\n]+$/gm, (line, id) => {
      const match = resolveStatus(id);
      if (!match) return line;
      const body = match.notice.body.replace(/\s+/g, ' ');
      const fields = ' | ' + match.notice.subject.slice(0, 80) + ' | ' + body;
      if (line.slice(line.indexOf(' | ')) !== fields) return line;
      return line.slice(0, -body.length) + match.summary;
    });
  }
  let start = header[0].length;
  let depth = 0;
  let quoted = false;
  let handled = 0;
  const pending:string[] = [];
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
        const item:Record<string,unknown>|null = JSON.parse(row);
        if (item?.handled === true) handled++;
        else if (item?.type === 'status' && item.handled == null && item.read === 1 &&
            typeof item.body === 'string' && item.body.includes("'s turn failed: ")) {
          const match = resolveStatus(item.id as string);
          const notice = match?.notice;
          if (notice && ['run_id','to_handle','from_handle','subject','body'].every(k => item[k] === notice[k as keyof Notice])) {
            pending.push(JSON.stringify({ ...item, body: match!.summary }));
            handled++;
          } else pending.push(row);
        }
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

// Orca also delivers agent mail as an ACP user message. Never infer delivery
// from the text alone. Require both the acknowledged envelope and the exact
// completed native turn in this session. Older Orca schemas keep the original.
export function historicalNotice(event:SessionEvent, sessionId:string|null|undefined, profile:string|null|undefined) {
  const message = event.data;
  if (!profile || !sessionId || event.surfaceOp !== 'append' || message.source?.kind !== 'user' ||
      message.content?.length !== 1 || message.content[0]!.type !== 'text') return;
  const text = message.content[0]!.text;
  if (!text.includes(' (status) ────') || !text.includes("'s turn failed: ")) return;
  const ids = [...text.matchAll(/^\[Reply: orca orchestration reply --id (msg_[\w-]+) --body /gm)];
  if (ids.length !== 1) return;
  const match = verifiedNotice(ids[0]![1]!, sessionId, profile, event.time, false);
  if (!match || !text.endsWith(match.original)) return;
  const offset = text.length - match.original.length;
  const [start, end] = match.range;
  return text.slice(0, offset + start) + match.summary + text.slice(offset + end);
}

function verifiedNotice(id:string, sessionId:string|null|undefined, profile:string|null|undefined, time:number|undefined, fromInbox:boolean):NoticeMatch|undefined {
  if (!profile || !sessionId || !Number.isSafeInteger(time) || !/^msg_[\w-]+$/.test(id)) return;
  let mail:DatabaseSync|undefined, chats:DatabaseSync|undefined;
  try {
    mail = new DatabaseSync(resolve(profile, 'orchestration.db'), { readOnly: true });
    const notice = mail.prepare(`
      SELECT run_id, from_handle, to_handle, subject, body FROM messages
      WHERE id=? AND type='status' AND read=1 AND delivered_at IS NOT NULL`).get(id) as Notice|undefined;
    if (!notice || !/^.{1,120}'s turn failed: .+ It ended without answering your (?:handoff|question), /s.test(notice.body)) return;
    chats = new DatabaseSync(resolve(profile, 'agent-session-domain.db'), { readOnly: true });
    const bindings = chats.prepare(`
      SELECT session_id FROM agent_session_records
      WHERE json_extract(record_json,'$.providerHandleChain[#-1].handle.nativeId')=?
      AND json_extract(record_json,'$.provider')='dsh' LIMIT 2`).all(sessionId);
    if (bindings.length !== 1) return;
    const rows = fromInbox ? chats.prepare(`
      SELECT item_id, payload_json FROM journal_items
      WHERE session_id=? AND kind='message' AND message_role='user'
      AND json_extract(payload_json,'$.body.from.orchestration.messages[0].messageId')=? LIMIT 2`)
      .all(bindings[0]!.session_id!, id) : chats.prepare(`
      SELECT item_id, payload_json FROM journal_items
      WHERE session_id=? AND kind='message' AND message_role='user'
      AND json_extract(payload_json,'$.observedAt')<=? ORDER BY ordinal DESC LIMIT 1`).all(bindings[0]!.session_id!, time!);
    if (rows.length !== 1) return;
    const [row] = rows;
    const { body, observedAt } : {body:{from?:{kind:string;orchestration?:MailEnvelope};blocks:Block[]};observedAt:number} = JSON.parse(row!.payload_json as string);
    const envelope = body.from?.orchestration;
    if (!Number.isSafeInteger(observedAt) || observedAt > time! || (!fromInbox && time! - observedAt > 30000)) return;
    if (body.from?.kind !== 'agent' || envelope?.message !== 'mail-notice' ||
        envelope.mailbox !== notice.to_handle || envelope.messages?.length !== 1 || body.blocks?.length !== 1) return;
    const entry = envelope.messages[0]!;
    if (body.blocks[0]!.type !== 'text') return;
    const original = body.blocks[0]!.text;
    if (![entry.content?.body, entry.content?.subject].every(range => Array.isArray(range) && range.length === 2 &&
        range.every(Number.isSafeInteger) && range[0] >= 0 && range[0] < range[1] && range[1] <= original.length)) return;
    if (entry.messageId !== id || entry.runId !== notice.run_id || entry.from !== notice.from_handle ||
        original.slice(...entry.content.subject) !== notice.subject ||
        original.slice(...entry.content.body) !== notice.body) return;
    const ended = chats.prepare(`
      SELECT turn_completed_at FROM journal_items WHERE session_id=? AND kind='turn'
      AND turn_completed_at IS NOT NULL AND json_extract(payload_json,'$.body.userItemId')=? LIMIT 2`).all(bindings[0]!.session_id!, row!.item_id!);
    if (ended.length !== 1 || (ended[0]!.turn_completed_at as number) < observedAt || (fromInbox && (ended[0]!.turn_completed_at as number) >= time!)) return;
    const summary = '[Orca: prior delivery failed. No answer received. Original status in audit ' + id + '.]';
    return { summary, original, notice, range: entry.content.body };
  } catch {
    return;
  } finally {
    chats?.close();
    mail?.close();
  }
}

// A diagnostic tool can echo a different chat's terminal error. Reference
// only complete log records that match the original, already settled failure.
export function diagnosticHistory(text:string, source:string|false|undefined, eventTime:number, sessionId:string|null|undefined, profile:string|null|undefined) {
  if (!profile || !sessionId || !Number.isSafeInteger(eventTime) || !text.includes('error')) return text;
  const journal = source === 'journal';
  // Columns printed by a shell, plain payloads and serialized SQLite rows
  // all need the identical byte-for-byte payload check below.
  const rows = journal
    ? /^[ \t]*(?:payload_json(?:[ \t]+|[ \t]*[=:][ \t]*))?(\{[^\r\n]+\})[ \t]*$/gm
    : /^(?:assistant\/attempt |turn\/end )(\{[^\r\n]+\})$/gm;
  let db:DatabaseSync|undefined;
  try {
    return text.replace(rows, (line, json) => {
      let record:DiagnosticRecord, nested:RegExp|undefined;
      try {
        record = JSON.parse(json);
        if (journal && typeof record.payload_json === 'string') {
          nested = /"payload_json"[ \t]*:[ \t]*("(?:[^"\\]|\\.)*")/g;
          const fields = [...json.matchAll(nested)];
          if (fields.length !== 1 || JSON.parse(fields[0]![1]!) !== record.payload_json) return line;
          json = record.payload_json;
          record = JSON.parse(json);
        }
      } catch { return line; }
      let error;
      if (journal) {
        if (record.body?.kind !== 'status' || record.body.tone !== 'error') return line;
        error = record.body.text;
      } else {
        const reason = record.reason ?? record.stream?.at(-1)?.chunk?.reason;
        if (reason?.kind !== 'error') return line;
        error = (reason.error ?? reason.failure)?.message;
      }
      if (typeof error !== 'string' || !/\(request id: [\w-]+\)$/.test(error)) return line;
      db ??= new DatabaseSync(resolve(profile, 'agent-session-domain.db'), { readOnly: true });
      const handle = journal ? /^legacy:dsh:([\da-f-]{36}):/i.exec(record.itemId!)?.[1] : source;
      if (!handle) return line;
      const binding = journal ? 'a.session_id=?' : "json_extract(a.record_json,'$.providerHandleChain[#-1].handle.nativeId')=?";
      const match = db.prepare(`
        SELECT s.sequence FROM agent_session_records a
        JOIN journal_chat_state chat ON chat.session_id=a.session_id
        JOIN journal_items s ON s.session_id=chat.session_id AND s.epoch=chat.epoch
        JOIN journal_items t ON t.session_id=s.session_id AND t.epoch=s.epoch AND t.item_id=s.turn_item_id
        WHERE ${binding} AND json_extract(a.record_json,'$.provider')='dsh'
        AND json_extract(a.record_json,'$.providerHandleChain[#-1].handle.nativeId')<>?
        AND s.hidden=0 AND s.kind='status' AND t.kind='turn' AND t.turn_completed_at<?
        AND json_extract(t.payload_json,'$.body.outcome')='failure'
        AND json_extract(s.payload_json,'$.body.tone')='error' AND json_extract(s.payload_json,'$.body.text')=?
        AND (? IS NULL OR s.payload_json=?) LIMIT 2`)
        .all(handle, sessionId, eventTime, error, journal ? json : null, journal ? json : null);
      if (match.length !== 1) return line;
      const ref = '[Orca: prior request failed. Original error in journal status #' + match[0]!.sequence + '.]';
      return nested ? line.replace(nested, (field, value) => field.slice(0, -value.length) + JSON.stringify(ref)) : ref;
    });
  } catch {
    return text;
  } finally { db?.close(); }
}

function projectInbox(session:Session, meter:Context["tokenMeter"], state:State) {
  const nodes = session.surface.nodes;
  const start = state.through == null ? 0 : nodes.lastIndexOf(state.through) + 1;
  const calls = state.calls ??= new Map();
  const profile = process.env.APPDATA && resolve(process.env.APPDATA, 'Orca');
  // A receipt may commit after the cursor passed its message. Check those
  // messages once on a later turn, without re-counting tools or replaying mail.
  const deferred = state.deferred ??= new Set();
  const pending = nodes.slice(start);
  if (state.checkedTurn !== state.turn) {
    state.checkedTurn = state.turn;
    if (deferred.size) pending.unshift(...nodes.slice(0, start).filter(seq => deferred.has(seq)));
    deferred.clear();
  }
  for (const seq of pending) {
    const event = session.eventAt(seq);
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        const source = mailOrHistory(block);
        if (source) calls.set(block.id, source);
      }
    }
    if (event.type === 'tool/result' && state.binding && event.surfaceOp === 'append') {
      state.tools++;
      if (event.data.message.isError) state.errors++;
    }
    const notice = event.type === 'user/message' ? historicalNotice(event, session.id, profile) : undefined;
    if (!notice && event.type === 'user/message' && event.surfaceOp === 'append' &&
        event.data.content?.[0]?.text?.includes(' (status) ────') &&
        event.data.content[0].text.includes("'s turn failed: ")) deferred.add(seq);
    const callId = event.type === 'tool/result' && event.data.message.toolCallId;
    const source = calls.get(callId);
    if (!notice && !source) continue;
    if (source) calls.delete(callId);
    const original = session.deriveEventMessage(event);
    if (!original) continue;
    const content = original.content.map(block => {
      if (block.type !== 'text') return block;
      const text = notice ?? (source === 'inbox' ? pendingMail(block.text, session.id, profile, event.time)
        : diagnosticHistory(block.text, source, event.time, session.id, profile));
      return text === block.text ? block : { ...block, text };
    });
    if (content.every((block, i) => block === original.content[i])) continue;
    session.append([
      ['compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq],
        shadowedTokenCount: meter.estimateMessage(original) }],
      [event.type, notice ? { ...event.data, content } : { ...event.data, message: { ...original, content } },
        { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }],
    ]);
  }
  state.through = session.surface.nodes.at(-1);
}

export function workerMarker(task:Pick<Task,"launchToken"|"id"|"version"|"attempt">) {
  const signature = createHash('sha256').update(JSON.stringify([task.launchToken, task.id, task.version, task.attempt])).digest('hex');
  return `ORCA_RESUME ${task.id} ${signature}`;
}

function dispatchMarker(messages:Message[]):Binding|undefined {
  for (const message of messages) {
    if (message.source?.kind !== 'user') continue;
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const match = /^ORCA_RESUME (A-\d+(?:\.\d+)*) [a-f0-9]{64}\r?$/m.exec(text);
    if (match && text.includes('SUPER_AGENT_REPORT')) {
      const sessionId = /Your Orca session ID is:\s*(orca_session_id:[\w-]+)/i.exec(text)?.[1];
      return { id: match[1]!, marker: match[0].trim(), sessionId };
    }
  }
}

export function outputBudget(effort:string, slot:number, ceiling = 393216) {
  const initial = effort === 'max' ? 131072 : effort === 'high' ? 65536 : 32768;
  return Math.min(ceiling, 393216, slot === 2 ? 393216 : initial * (slot + 1));
}

function activeWorker(db:DatabaseSync, config:Project, binding:Binding, cwd:string) {
  const read = (id:string) => JSON.parse(db.prepare('SELECT data FROM tasks WHERE id=?').get(id)?.data as string ?? 'null') as Task|null;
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

function workerEffort(files:string[], binding:Binding, cwd:string) {
  for (const file of files) {
    let db:DatabaseSync|undefined;
    try {
      const config:Project = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      db = new DatabaseSync(resolve(dirname(file), config.dataDir, 'tasks.sqlite'), { readOnly: true });
      const active = activeWorker(db, config, binding, cwd);
      if (active) return active.task.run.effectiveEffort ?? active.task.effort ?? 'low';
    } catch {
      // An unavailable project must never affect a different ACP session.
    } finally { db?.close(); }
  }
}

function continuationMessage(id:string, source:ContinuationSource) {
  const { binding, slot, step, checkpoint } = source;
  const plan = slot === 2
    ? '连续截断，重新规划。只选一个未完成的验收项核查，优先整理已有证据。其余缺项逐条登记，不得降低验收标准。'
    : '核对已有成果和验收证据，只完成缺项。';
  const text = `任务 ${binding.id} v${source.version} 第 ${source.attempt} 轮达到输出限制。沿用本轮与原工作区。断点在步骤 ${step}，收到 ${checkpoint.tools} 个工具结果，其中 ${checkpoint.errors} 个报错。${plan}禁止重复执行已做的操作。请简洁收尾，按原格式提交 SUPER_AGENT_REPORT。证据不足时如实报告 blocked。`;
  return { id, role: 'user', source, content: [{ type: 'text', text }] };
}

function isResume(message:Message) {
  return message.source.kind === 'user' && message.content.length === 1 &&
    /^(?:继续|continue)$/i.test(message.content[0]!.text?.trim()!);
}

function checkpointKey(sessionId:string, turn:number, step:number) {
  return 'continuation-pending:' + JSON.stringify([sessionId, turn, step]);
}

// A new ACP process can find an interrupted delivery even if the inbox was
// consumed before pre-step. Only the exact last truncated response is eligible.
function interruptedMessage(files:string[], session:Session) {
  if (!session.id || !session.surface.nodes.length) return;
  // The request may have left the process before any response arrived. In
  // that case the last visible input owns the claim. Skip runtime annotations
  // and the host's optional resume prompt.
  let last:SessionEvent|undefined;
  for (let i = session.surface.nodes.length - 1; i >= 0; i--) {
    last = session.eventAt(session.surface.nodes[i]);
    if (last.type !== 'user/message') break;
    if (last.data.source.kind === name) return last.data;
    if (last.data.source.kind !== 'runtime-context' && !isResume(last.data)) return;
  }
  if (last!.type !== 'assistant/message' || last!.data.stream?.at(-1)?.chunk?.reason?.kind !== 'max-tokens') return;
  const key = checkpointKey(session.id, last!.data.turn, last!.data.step);
  for (const file of files) {
    let db:DatabaseSync|undefined;
    try {
      const config:Project = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      db = new DatabaseSync(resolve(dirname(file), config.dataDir, 'tasks.sqlite'), { readOnly: true });
      const row = db.prepare("SELECT payload FROM events WHERE dedupe=? AND kind='worker_continuation_pending'").get(key);
      if (row) {
        const { messageId, source } = JSON.parse(row.payload as string) as Pending;
        return continuationMessage(messageId, source);
      }
    } catch {
      // Another configured queue may be offline.
    } finally { db?.close(); }
  }
}

// Record an uncharged intent first. A durable inbox and a single pre-step
// admission can each be recovered, but an admitted request is never replayed.
async function continuation(file:string, ctx:Context, agent:Agent, source:ContinuationSource, signal:AbortSignal, reply:string, restoredId?:string) {
  const config:Project = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const database = resolve(dirname(file), config.dataDir, 'tasks.sqlite');
  if (!existsSync(database)) return false;
  const db = new DatabaseSync(database);
  try {
    db.exec('PRAGMA busy_timeout=300; BEGIN IMMEDIATE');
    const { binding, turn, step, slot = 1, checkpoint } = source;
    if (!Number.isInteger(slot) || slot < 1 || slot > 3) return false;
    const active = activeWorker(db, config, binding, agent.session.header.cwd);
    if (!active || signal.aborted) return false;
    const { task, worker } = active;
    if (!agent.session.id || source.sessionId !== agent.session.id) return false;
    if (reply && parseWorkerReport(reply, task.run)) return false;
    const base = `continuation:${task.launchToken}:`;
    const dedupe = base + slot;
    if (slot > 1) {
      const previous = db.prepare('SELECT payload FROM events WHERE dedupe=?').get(base + (slot - 1) + ':started');
      if (!previous) return false;
      const priorStep = JSON.parse(previous.payload as string) as {turn:number;step:number};
      if (priorStep.turn > turn || (priorStep.turn === turn && priorStep.step >= step)) return false;
    }
    const lookup = (key:string) => db.prepare('SELECT payload FROM events WHERE dedupe=?').get(key);
    const intentKey = checkpointKey(agent.session.id, turn, step);
    const intent = lookup(intentKey);
    const pending = intent && JSON.parse(intent.payload as string) as Pending;
    if (pending && (pending.source.binding.marker !== binding.marker || pending.slot !== slot ||
        pending.workerId !== task.workerId || pending.worktreeId !== task.worktreeId || pending.phase !== task.phase ||
        pending.dispatchId !== task.run.dispatchId || (restoredId && restoredId !== pending.messageId))) return false;
    const messageId = restoredId ?? pending?.messageId ?? randomUUID();
    const event = db.prepare('INSERT INTO events(task_id,kind,at,payload,dedupe) VALUES(?,?,?,?,?) ON CONFLICT(dedupe) DO NOTHING');
    const at = new Date().toISOString();
    const fact = { version: task.version, attempt: task.attempt, phase: task.phase, workerId: worker.id,
      worktreeId: task.worktreeId, dispatchId: task.run.dispatchId, turn, step, slot, messageId, checkpoint };
    const add = (kind:string, key:string, payload:unknown = fact) => event.run(task.id, kind, at, JSON.stringify(payload), key).changes;
    const stop = (reason:string) => {
      add('worker_output_limit', base + 'stop', { ...fact, reason });
      db.exec('COMMIT');
      return false;
    };
    if (slot === 3) return stop('exhausted');
    if (lookup(base + 'stop') || lookup(dedupe + ':started')) return false;
    const prior = lookup(dedupe);
    if (restoredId && !pending && !prior) return false;
    if (prior) {
      if (!restoredId || (JSON.parse(prior.payload as string) as Pending).messageId !== restoredId) return false;
    } else {
      if (!restoredId && !intent) {
        source = { ...source, version: task.version, attempt: task.attempt };
        add('worker_continuation_pending', intentKey, { ...fact, reservation: dedupe, source });
        db.exec('COMMIT; BEGIN IMMEDIATE');
        const current = activeWorker(db, config, binding, agent.session.header.cwd);
        if (!current || current.task.run.dispatchId !== fact.dispatchId || current.task.phase !== fact.phase ||
            current.task.worktreeId !== fact.worktreeId || current.task.workerId !== fact.workerId ||
            signal.aborted || lookup(base + 'stop')) return false;
      }
      const quote = budgetQuote({ statement: sql => db.prepare(sql) }, normalizeBudget(config.modelBudget),
        task.id, worker, task.run.effectiveEffort ?? task.effort, new Date(), task.phase);
      if (quote?.blocked) return stop('budget');
      db.exec('SAVEPOINT reservation');
      if (!add('worker_continuation', dedupe)) return false;
      if (quote) add('budget_reserved', dedupe + ':budget', { ...quote, ...fact });
    }
    if (restoredId) {
      if (!add('worker_continuation_started', dedupe + ':started')) return false;
    } else {
      let persisted = false;
      try {
        agent.inject(continuationMessage(messageId, pending?.source ?? source));
        persisted = await ctx.sessions.flush(agent.session);
      } catch {
        ctx.logger.warn('Orca could not flush the continuation inbox.');
      }
      if (persisted !== true || signal.aborted) {
        db.exec('ROLLBACK TO reservation');
        return stop(signal.aborted ? 'cancelled' : 'persistence');
      }
    }
    if (signal.aborted) return false;
    db.exec('COMMIT');
    return true;
  } finally { db.close(); }
}

// Avoid synchronously waiting for our own SQLite writer during an async flush.
const pendingWrites = new Set<string>();

export function apply(ctx:Context, config:{quotaRoute?:QuotaRoute;projects?:string[]} = {}) {
  const states = new WeakMap<Agent,State>();
  const routed = new WeakSet<AbortSignal>();
  installQuotaRoute(ctx, config.quotaRoute, routed);
  // A gateway can wrap a policy refusal in HTTP 500. End the retry waterfall
  // and let the agent propagate the original failure unchanged.
  ctx.on('agent/request-error', async ({ failure, signal }, next) => {
    if (routed.has(signal)) return;
    if (!isProviderRejection(failure?.message)) return next();
  }, true);
  async function admit(agent:Agent, source:ContinuationSource, signal:AbortSignal, reply:string, restoredId?:string) {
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
    const state = states.get(agent) ?? {} as State;
    if (state.turn !== turn) {
      state.turn = turn;
      state.binding = dispatchMarker(messages);
      state.slot = state.tools = state.errors = 0;
      state.effort = state.ceiling = state.lastBudget = undefined;
    } else if (messages.some(message => message.source?.kind === 'user')) {
      state.binding = undefined;
    }
    const queued = messages.find(message => message.source?.kind === name);
    const steering = messages.filter(message => message.source?.kind === 'user');
    const resume = steering.length === 1 && isResume(steering[0]!);
    const pending = queued ?? (resume && interruptedMessage(config.projects ?? [], agent.session));
    let decision;
    if (pending) {
      if (steering.length && !resume) {
        // A human takeover wins. Keep the actual user message in this step.
        state.binding = undefined;
        projectInbox(agent.session, ctx.tokenMeter, state);
        const decision = await next();
        if (decision.kind !== 'enter') return decision;
        return { ...decision, messages: decision.messages.filter(message => message.source?.kind !== name) };
      }
      decision = await next();
      if (decision.kind !== 'enter') return decision;
      if (queued && !decision.messages.some(message => message.id === queued.id)) return { kind: 'reject' };
      if (!pending.id || signal.aborted || !await admit(agent, pending.source as ContinuationSource, signal, '', pending.id)) return { kind: 'reject' };
      if (!queued) decision = { ...decision, messages: [pending, ...decision.messages] };
      state.binding = (pending.source as ContinuationSource).binding;
      state.slot = (pending.source as ContinuationSource).slot ?? 1;
      state.lastBudget = (pending.source as ContinuationSource).checkpoint?.output;
      state.ceiling = (pending.source as ContinuationSource).checkpoint?.ceiling;
      state.tools = (pending.source as ContinuationSource).checkpoint?.tools ?? 0;
      state.errors = (pending.source as ContinuationSource).checkpoint?.errors ?? 0;
    }
    states.set(agent, state);
    projectInbox(agent.session, ctx.tokenMeter, state);
    return decision ?? next();
  }, true);
  ctx.on('agent/request', async ({ agent, turn }, next) => {
    const request = await next();
    const state = states.get(agent);
    if (!state?.binding || state.turn !== turn || request.provider !== 'deepseek-official' ||
        request.model !== 'deepseek-v4.1-flash') return request;
    state.effort ??= workerEffort(config.projects ?? [], state.binding, agent.session.header.cwd);
    if (!state.effort) return request;
    // The loop carries the last override in its header. A newly supplied lower
    // operator limit still takes precedence over all escalation steps.
    if (request.maxTokens !== state.lastBudget && Number.isSafeInteger(request.maxTokens)) {
      state.ceiling = Math.min(state.ceiling ?? 393216, request.maxTokens!);
    }
    state.lastBudget = outputBudget(state.effort, state.slot, state.ceiling);
    return { ...request, maxTokens: state.lastBudget };
  });
  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    const state = states.get(agent);
    if (!state?.binding || state.turn !== turn || signal.aborted || !agent.session.header.cwd) return;
    const session = agent.session;
    const last = session.eventAt(session.surface.nodes.at(-1));
    if (last?.type !== 'assistant/message' || last!.data.turn !== turn ||
        last!.data.stream?.at(-1)?.chunk?.reason?.kind !== 'max-tokens' ||
        last.data.message.content.some(part => part.type === 'tool-call')) return;
    const reply = last.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const checkpoint = { tools: state.tools, errors: state.errors, output: state.lastBudget ?? null, ceiling: state.ceiling ?? 393216 };
    // Persist the truncated response as the recovery anchor before touching the queue.
    try {
      if (await ctx.sessions.flush(session) !== true || signal.aborted) return;
    } catch {
      ctx.logger.warn('Orca could not persist the truncated response.');
      return;
    }
    await admit(agent, { kind: name, binding: state.binding, turn, step: last!.data.step,
      slot: state.slot + 1, sessionId: session.id, checkpoint }, signal, reply);
  });
}
