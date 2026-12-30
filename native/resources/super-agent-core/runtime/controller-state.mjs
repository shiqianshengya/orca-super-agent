import { randomUUID } from 'node:crypto';
import { digest } from './policy-decisions.mjs';
import { activeStates } from './controller-read.mjs';
export const fact = (message) => String(message?.message ?? message).slice(0, 2000);
export const acceptsPlan = (task) => !(task.parentId || task.childIds || task.attempt || task.requiresGitHub || task.instructions?.length);
export const sameVersion = (task, version, state) => task.version === version && task.state === state;
export function track(operations, key, run) {
    if (operations.has(key))
        return;
    const observed = (async () => run())(); // Synchronous no-op/throw after revocation is a settled promise too.
    operations.set(key, observed.catch((error) => console.error(fact(error))).finally(() => operations.delete(key)));
}
export function hasStartedDependent(task) {
    if (task.state === 'cancelled')
        return false;
    if (activeStates.includes(task.state) || task.run || task.launchUncertain)
        return true;
    // Rework keeps the old dispatch history, even while the new version is still waiting.
    if (task.state === 'queued' && task.attemptsThisVersion === 0 && task.runVersion !== task.version)
        return false;
    return task.attempt > 0;
}
export function revise(task, instruction, requiresGitHub) {
    // An old parked quota-stop intent cannot disappear on a revision.
    if (!task.run && pendingQuota(task.lateReport?.run)) {
        task.run = task.lateReport.run;
        task.state = 'running';
    }
    if (pendingQuota(task.run) && !activeStates.includes(task.state))
        task.state = 'running';
    task.version++;
    if (typeof requiresGitHub === 'boolean')
        task.requiresGitHub = requiresGitHub;
    task.instructions.push({ version: task.version, text: instruction });
    delete task.healing;
    delete task.nodeLease;
    delete task.nodeProof;
    task.evidence = null;
    task.result = null;
    // A new instruction changes the task version, not the identity or outcome
    // of its outstanding dispatch. Keep strictly its negative safety evidence,
    // never a success/report body or unrelated attempt's decision.
    const prior = task.workerReceipt, run = task.run;
    const marker = pendingQuota(run);
    const pinned = !!run && run.taskId === task.id && marker?.replayVeto === true &&
        typeof marker.requestId === 'string' && marker.requestId.trim().length > 0 &&
        Number.isSafeInteger(task.runVersion) && (task.runVersion ?? 0) > 0 && run.version === task.runVersion &&
        Number.isSafeInteger(task.attempt) && task.attempt > 0 && run.attempt === task.attempt &&
        prior?.version === task.runVersion && prior?.attempt === task.attempt &&
        prior?.unconfirmed === true && prior.replayBlocked === true;
    task.workerReceipt = pinned && prior ? { version: prior.version, attempt: prior.attempt, unconfirmed: true, replayBlocked: true,
        ...(prior.providerRejected === true && typeof prior.refusal === 'string' &&
            { providerRejected: true, refusal: prior.refusal }) } : null;
    delete task.answers;
    delete task.probeAttempt;
    delete task.lateReport;
    delete task.quotaRetryAt;
    task.attemptsThisVersion = 0;
    task.retryPhase = null;
    task.failedWorkerIds = [];
    task.blockedMergeTarget = null;
    if (!activeStates.includes(task.state) && task.state !== 'attention')
        task.state = 'queued';
}
export function holdQuota(store, task, decision) {
    task.state = 'needs_input';
    task.retryPhase = null;
    task.detail = '执行器的额度信息无法确认来源。请核对本轮报告和工作区已有改动，再决定是否继续。';
    store.event(task.id, 'quota_unconfirmed', { version: task.runVersion, attempt: task.attempt,
        workerId: task.workerId, conflictingFlags: decision.denied && decision.signaled,
        progressReported: decision.progressReported });
}
// Only the original normalized report content identifies the receipt.
// Local verification/phase/model fields and later conflict classification are not part of its identity.
function canonicalReportValue(value) {
    if (Array.isArray(value))
        return value.map(canonicalReportValue);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalReportValue(value[key])]));
    return value;
}
export const pendingQuota = (run) => run?.quotaStop ?? run?.quotaOutcomeUnknown;
export function quotaStopReportKey(task, report, run = task.run ?? task.lateReport?.run) {
    if (!pendingQuota(run) || !report)
        return null;
    const original = Object.fromEntries(['taskId', 'version', 'attempt', 'outcome', 'summary', 'checks', 'files', 'question', 'quota', 'collaboration'].map(key => [key, report[key]]));
    return 'quota-stop-report:' + digest([task.id, run.dispatchId, run.version ?? task.runVersion, run.attempt ?? task.attempt, canonicalReportValue(original)]);
}
export function markQuotaOutcomeUnknown(store, current) {
    if (pendingQuota(current.run))
        return false;
    current.run.quotaOutcomeUnknown = { at: Date.now(), requestId: randomUUID() };
    store.event(current.id, 'quota_outcome_unknown', { dispatchId: current.run.dispatchId, attempt: current.attempt,
        requestId: current.run.quotaOutcomeUnknown.requestId }, 'quota-outcome-unknown:' + current.id + ':' + current.runVersion + ':' + current.attempt);
    return true;
}
export function retainQuotaStopReport(store, current, report) {
    const detail = current.workerReceipt?.refusal ?? '原额度停止或结果仍待核对，保留原派工和可核对报告。';
    const marker = pendingQuota(current.run), key = quotaStopReportKey(current, report);
    if (report && key !== marker.lastReportKey) {
        recordReport(store, current, report, current.run.dispatchId, { late: true, quota: report.quota === true, dedupe: key });
        marker.lastReportKey = key;
    }
    else if (current.detail === detail)
        return false;
    current.detail = detail;
}
export function recordReport(store, current, report, dispatchId, { quota, late, conflict, dedupe } = {}) {
    if (!report)
        return;
    if (conflict) {
        delete report.quota;
        report.quotaUnconfirmed = true;
    }
    if (!quota && current.version === report.version)
        current.evidence = report;
    store.event(current.id, 'worker_report', { ...report, ...(quota && { quota: true }),
        ...(dispatchId && { dispatchId }), ...(late && { late: true }) }, dedupe);
}
