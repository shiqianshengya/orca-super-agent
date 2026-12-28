// Frozen S2 policy implementation, extracted unchanged from 008fe3cb for behavior differential.
import { createHash } from 'node:crypto';
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = () => new Date().toISOString();

export function isProviderRejection(value) {
  return typeof value === 'string' && /^(?:Internal error: turn failed: )?(?:user sensitive words detected:|请求触发内容安全策略（[^）\r\n]+），已被拦截。)/i.test(value);
}

export function isStandaloneQuota(value) {
  return typeof value === 'string' && /^(?:RESOURCE_EXHAUSTED|insufficient_quota|quota exceeded|模型额度不足)[.。]?$/i.test(value.trim());
}

export function isQuotaError(value) {
  return typeof value === 'string' && !isProviderRejection(value) &&
    /usage[_ -]?limit[_ -]?reached|hit (?:its|your|the) usage limit|RESOURCE_EXHAUSTED|insufficient[_ -]quota|(?:quota|credits?|usage limit).{0,45}(?:exceed|exhaust|reach|deplet|limit|0 remaining)|(?:exceed|exhaust|deplet).{0,25}(?:quota|credits?)|额度不足|额度已用完|额度耗尽|超出.{0,12}配额|配额不足/i.test(value);
}

export function quotaFromError(error) {
  return [error, error?.kind, error?.code, error?.message].some(isQuotaError);
}

export function vetoesReplay(error) {
  return error?.quota === false || error?.data?.quota === false ||
    error?.data?.retrySafe === false || error?.data?.executionStarted === true;
}

export function refused(error) {
  return isProviderRejection(error?.message ?? error);
}

export function retryableProviderLimit(run, error) {
  const data = error?.data;
  if (!['insufficient_quota', 'RESOURCE_EXHAUSTED', 'usageLimitReached'].includes(error?.code) ||
      data?.retrySafe !== true || data.executionStarted !== false ||
      vetoesReplay(error) || refused(error)) return false;
  const key = run.dispatchId ? 'dispatchId' : 'operationId';
  return typeof run[key] === 'string' && run[key].trim() !== '' && data[key] === run[key] &&
    (data.operationId === undefined || data.operationId === run.operationId) &&
    (data.dispatchId === undefined || data.dispatchId === run.dispatchId) &&
    Boolean(sessionAddress(run.sessionId)) &&
    (data.sessionId === undefined || sessionAddress(data.sessionId) === sessionAddress(run.sessionId));
}

export function quotaFromTranscript(entries) {
  // Status rows are provider output. Quoted errors in prompts, tools and replies are not.
  const last = Array.isArray(entries) && entries.at(-1);
  if (!last || last.shortened) return false;
  if (last.kind === 'error' || last.kind === 'status' || last.role === 'system') {
    const text = last.text ?? last.message;
    return quotaFromError(last.failure) || isQuotaError(text) || /^Codex hit its session limit\.?$/i.test(text);
  }
  return false;
}

export function sessionAddress(id) {
  if (!id || typeof id !== 'string' || id.startsWith('term_')) return undefined;
  return id.startsWith('orca_session_id:') ? id : `orca_session_id:${id}`;
}

export function cancellationKey(task) {
  return digest([task.id, task.version, task.runVersion, task.attempt, task.workerId,
    task.launchToken, task.worktreeId, task.worktreePath, task.run]);
}

export function attachRun(task, run, recovered = false) {
  const expected = { taskId: task.id, version: task.runVersion, attempt: task.attempt, workerId: task.workerId,
    launchToken: task.launchToken, worktreeId: task.worktreeId };
  const legacy = !run?.kind && run?.sessionId === task.id + ':' + task.attempt &&
    run.workerId === task.workerId && run.worktreeId;
  if (!run || (recovered && !legacy && (run.version !== task.runVersion || run.attempt !== task.attempt ||
      !(run.dispatchId || run.sessionId) || (!run.taskId && !run.worktreeId && !run.launchToken))) ||
      Object.entries(expected).some(([key, value]) => value != null && key in run && run[key] !== value)) {
    throw new Error('派工回执与原任务或工作区不符，保留原现场。');
  }
  task.run = run;
  task.worktreeId = run.worktreeId ?? task.worktreeId;
  task.worktreePath = run.worktreePath ?? task.worktreePath;
  if (task.state === 'cancel_pending') task.cancelTarget = cancellationKey(task);
  task.updatedRunAt = now();
}

export function replayBlocked(task) {
  const receipt = task.workerReceipt;
  return receipt && receipt.attempt === task.attempt && receipt.version === task.runVersion &&
    (!receipt.unconfirmed || receipt.providerRejected || receipt.replayBlocked);
}

export function quotaDecision(task, observed, report) {
  const raw = observed.report;
  const flags = [observed.quota, raw?.quota];
  const signaled = flags.includes(true);
  const denied = flags.includes(false);
  const invalidReport = !report && (observed.invalidReport === true || raw != null ||
    (observed.emptyOutput === true && observed.quota !== true));
  const emptyList = value => value === undefined || (Array.isArray(value) && value.length === 0);
  const simpleFailure = report?.outcome === 'failed' && !report.question && raw.collaboration == null &&
    emptyList(raw.files) && emptyList(raw.checks);
  const bareFailure = raw ? !task.run?.kind && simpleFailure && isStandaloneQuota(report.summary)
    : isStandaloneQuota(observed.detail);
  const conflict = observed.quotaUnconfirmed === true || (signaled && (denied ||
    flags.some(flag => flag !== undefined && typeof flag !== 'boolean') ||
    observed.invalidReport === true || observed.providerRejected === true || Boolean(observed.completion) ||
    replayBlocked(task) || Boolean(report && !simpleFailure)));
  return { signaled, denied, invalidReport, bareFailure, conflict, progressReported: Boolean(report && !simpleFailure),
    quota: signaled && !conflict && !invalidReport };
}

export function cancellationConflicts(target, value) { return Object.entries(target).some(([key, expected]) => expected != null && value?.[key] != null && value[key] !== expected); }
export function canReplayLaunch(error, requestId, condition, admission) { return !(error.replayDenied || !requestId || !error[condition] || (admission && !error.retrySafe)); }
