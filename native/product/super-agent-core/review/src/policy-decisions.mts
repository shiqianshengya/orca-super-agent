// Generated runtime. Edit review/src/policy-decisions.mts, then run npm --prefix review run build.
// Wire values are deliberately not coerced or normalized before policy decisions.
import { createHash } from 'node:crypto';

type Wire = Record<string, unknown>;
type MaybeWire = Wire | null | undefined;
type ErrorWire = Wire & { data?: MaybeWire };
type Task = Wire & { run?: MaybeWire; workerReceipt?: MaybeWire };
type Observed = Wire & { report?: unknown };
type Report = { outcome: string; question?: unknown; summary: string };
type TranscriptEntry = Wire;

export function isProviderRejection(value: unknown): boolean {
  return typeof value === 'string' && /^(?:Internal error: turn failed: )?(?:user sensitive words detected:|请求触发内容安全策略（[^）\r\n]+），已被拦截。)/i.test(value);
}

export function isStandaloneQuota(value: unknown): boolean {
  return typeof value === 'string' && /^(?:RESOURCE_EXHAUSTED|insufficient_quota|quota exceeded|模型额度不足)[.。]?$/i.test(value.trim());
}

// Free-text matching is for provider errors, never task reports or progress notes.
export function isQuotaError(value: unknown): boolean {
  return typeof value === 'string' && !isProviderRejection(value) &&
    /usage[_ -]?limit[_ -]?reached|hit (?:its|your|the) usage limit|RESOURCE_EXHAUSTED|insufficient[_ -]quota|(?:quota|credits?|usage limit).{0,45}(?:exceed|exhaust|reach|deplet|limit|0 remaining)|(?:exceed|exhaust|deplet).{0,25}(?:quota|credits?)|额度不足|额度已用完|额度耗尽|超出.{0,12}配额|配额不足/i.test(value);
}

export function quotaFromError(error: unknown): boolean {
  const e = error as ErrorWire | null | undefined;
  return [error, e?.kind, e?.code, e?.message].some(isQuotaError);
}

export function vetoesReplay(error: unknown): boolean {
  // Scan structured failure data only. A nested veto wins over a quota hint.
  const pending:unknown[]=[error],seen=new Set<object>();
  let remaining=512;
  while(pending.length){
    const value=pending.pop();
    if(value===null||typeof value!=='object'||seen.has(value))continue;
    seen.add(value);
    for(const [name,entry] of Object.entries(Object.getOwnPropertyDescriptors(value))){
      if(!entry.enumerable)continue;
      if(--remaining<0||!('value' in entry))return true;
      const key=name.replace(/[_-]/g,'').toLowerCase(),x=entry.value;
      if((key==='quota'||key==='retrysafe')&&x===false||key==='executionstarted'&&x===true||
         ['noreplay','replaydenied','replayveto'].includes(key)&&x!==false&&x!=null&&x!=='')return true;
      if(x&&typeof x==='object')pending.push(x);
    }
  }
  return false;
}

export function providerRefusalCode(value:unknown):boolean {
  return typeof value==='string'&&/content[_ -]?(?:filter|policy)|policy[_ -]?violation|safety|blocked|refus/i.test(value);
}
export function refused(error: unknown): boolean {
  const e=error as ErrorWire|null|undefined;
  if(isProviderRejection(e?.message??error))return true;
  const candidates:Wire[]=[];
  if(e&&typeof e==='object')candidates.push(e);
  const seen=new Set<unknown>();
  for(let i=0;i<candidates.length&&i<32;i++){
    const row=candidates[i]!;
    if(seen.has(row))continue;
    seen.add(row);
    if(['code','type','kind','reason','failureKind','errorType','errorCode','finish_reason','finishReason','blockReason','block_reason'].some(k=>providerRefusalCode(row[k]))||
       isProviderRejection(row.message)||(Object.hasOwn(row,'refusal')&&row.refusal!==null&&row.refusal!==undefined))return true;
    for(const key of ['error','data','innererror','innerError','details','failure','status','reason','response','promptFeedback']){
      const nested=row[key];
      for(const value of Array.isArray(nested)?nested.slice(0,16):[nested]){
        if(value&&typeof value==='object'&&!Array.isArray(value)&&candidates.length<32)candidates.push(value as Wire);
      }
    }
  }
  return false;
}

export function sessionAddress(id: unknown): string | undefined {
  if (!id || typeof id !== 'string' || id.startsWith('term_')) return undefined;
  return id.startsWith('orca_session_id:') ? id : 'orca_session_id:' + id;
}

// The control plane must corroborate a provider error against the original dispatch.
export function retryableProviderLimit(run: Wire, error: unknown): boolean {
  const e = error as ErrorWire | null | undefined;
  const data = e?.data;
  if (!['insufficient_quota', 'RESOURCE_EXHAUSTED', 'usageLimitReached'].includes(e?.code as string) ||
      data?.retrySafe !== true || data.executionStarted !== false ||
      vetoesReplay(error) || refused(error)) return false;
  const key = run.dispatchId ? 'dispatchId' : 'operationId';
  const id = run[key];
  return typeof id === 'string' && id.trim() !== '' && data[key] === id &&
    (data.operationId === undefined || data.operationId === run.operationId) &&
    (data.dispatchId === undefined || data.dispatchId === run.dispatchId) &&
    Boolean(sessionAddress(run.sessionId)) &&
    (data.sessionId === undefined || sessionAddress(data.sessionId) === sessionAddress(run.sessionId));
}

export function quotaFromTranscript(entries: unknown): boolean {
  const last: TranscriptEntry | false | null | undefined = Array.isArray(entries) && entries.at(-1);
  if (!last || last.shortened) return false;
  if (last.kind === 'error' || last.kind === 'status' || last.role === 'system') {
    const text = last.text ?? last.message;
    return quotaFromError(last.failure) || isQuotaError(text) || /^Codex hit its session limit\.?$/i.test(text as string);
  }
  return false;
}

export function canReplayLaunch(error: Wire, requestId: unknown, condition: string, admission: unknown): boolean {
  return !(error.replayDenied || !requestId || !error[condition] || (admission && !error.retrySafe));
}

// Preserve the original field order, undefined-to-null JSON array behavior, and hash.
export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function cancellationKey(task: Task): string {
  return digest([task.id, task.version, task.runVersion, task.attempt, task.workerId,
    task.launchToken, task.worktreeId, task.worktreePath, task.run]);
}

export function cancellationConflicts(target: Wire, value: unknown): boolean {
  return Object.entries(target).some(([key, expected]) =>
    expected != null && (value as MaybeWire)?.[key] != null && (value as Wire)[key] !== expected);
}

export function assertRunReceipt(task: Task, run: MaybeWire, recovered = false): void {
  const expected = { taskId: task.id, version: task.runVersion, attempt: task.attempt, workerId: task.workerId,
    launchToken: task.launchToken, worktreeId: task.worktreeId };
  const legacy = !run?.kind && run?.sessionId === (task.id as string) + ':' + task.attempt &&
    run.workerId === task.workerId && run.worktreeId;
  if (!run || (recovered && !legacy && (run.version !== task.runVersion || run.attempt !== task.attempt ||
      !(run.dispatchId || run.sessionId) || (!run.taskId && !run.worktreeId && !run.launchToken))) ||
      Object.entries(expected).some(([key, value]) => value != null && key in run && run[key] !== value)) {
    throw new Error('派工回执与原任务或工作区不符，保留原现场。');
  }
}

export function replayBlocked(task: Task): unknown {
  const receipt = task.workerReceipt;
  return receipt && receipt.attempt === task.attempt && receipt.version === task.runVersion &&
    (!receipt.unconfirmed || receipt.providerRejected || receipt.replayBlocked);
}

// Decide before discarding malformed fields; normalization is not evidence of no work.
export function quotaDecision(task: Task, observed: Observed, report: Report | null | undefined) {
  const raw = observed.report as MaybeWire;
  const flags = [observed.quota, raw?.quota];
  const signaled = flags.includes(true);
  const denied = flags.includes(false);
  const invalidReport = !report && (observed.invalidReport === true || raw != null ||
    (observed.emptyOutput === true && observed.quota !== true));
  const emptyList = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0);
  const simpleFailure = report?.outcome === 'failed' && !report.question && raw!.collaboration == null &&
    emptyList(raw!.files) && emptyList(raw!.checks);
  const bareFailure = raw ? !task.run?.kind && simpleFailure && isStandaloneQuota(report!.summary)
    : isStandaloneQuota(observed.detail);
  const conflict = observed.quotaUnconfirmed === true || (signaled && (denied ||
    flags.some(flag => flag !== undefined && typeof flag !== 'boolean') ||
    observed.invalidReport === true || observed.providerRejected === true || Boolean(observed.completion) ||
    replayBlocked(task) || Boolean(report && !simpleFailure)));
  return { signaled, denied, invalidReport, bareFailure, conflict, progressReported: Boolean(report && !simpleFailure),
    quota: signaled && !conflict && !invalidReport };
}
