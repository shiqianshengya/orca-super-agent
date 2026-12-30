import {randomUUID} from 'node:crypto';
import {digest} from './policy-decisions.mjs';
import {activeStates} from './controller-read.mjs';

interface RevisionMarker {
  replayVeto?:boolean|undefined;
  at?:number|undefined;
  requestId?:string|undefined;
  lastReportKey?:string|null|undefined;
}
export interface QuotaRun {
  taskId?:string|undefined;
  dispatchId?:string|undefined;
  version?:number|undefined;
  attempt?:number|undefined;
  quotaStop?:RevisionMarker|null|undefined;
  quotaOutcomeUnknown?:RevisionMarker|null|undefined;
}
interface RevisionTask {
  state:string;
  id:string;
  version:number;
  runVersion?:number|undefined;
  attempt:number;
  attemptsThisVersion?:number|undefined;
  launchUncertain?:boolean|undefined;
  run?:QuotaRun|null|undefined;
  lateReport?:{run:QuotaRun}|null|undefined;
  parentId?:string|null|undefined;
  childIds?:string[]|undefined;
  requiresGitHub?:boolean|undefined;
  instructions:{version:number;text:string}[];
  healing?:unknown;
  nodeLease?:unknown;
  nodeProof?:unknown;
  evidence?:unknown;
  result?:unknown;
  workerReceipt?:{refusal?:unknown;version?:unknown;attempt?:unknown;unconfirmed?:unknown;replayBlocked?:unknown;providerRejected?:unknown}|null|undefined;
  answers?:unknown;
  probeAttempt?:unknown;
  quotaRetryAt?:unknown;
  retryPhase?:string|null|undefined;
  failedWorkerIds?:string[]|undefined;
  blockedMergeTarget?:unknown;
  detail?:unknown;
  workerId?:string|undefined;
}
export type RunTask=RevisionTask&{run:QuotaRun};
type EventStore={event(id:string,kind:string,payload:unknown,dedupe?:string|null):unknown};
type Report=Record<string,unknown>&{version:number;quota?:unknown;quotaUnconfirmed?:boolean|undefined};
type ReportFlags={quota?:unknown;late?:unknown;conflict?:unknown;dedupe?:string|null|undefined};
type QuotaDecision={denied?:boolean;signaled?:boolean;progressReported?:boolean};
export const fact = (message:unknown) => String((message as {message?:unknown}|null|undefined)?.message ?? message).slice(0, 2000);
export const acceptsPlan = (task:Pick<RevisionTask,'parentId'|'childIds'|'attempt'|'requiresGitHub'|'instructions'>) => !(task.parentId || task.childIds || task.attempt || task.requiresGitHub || task.instructions?.length);
export const sameVersion = (task:Pick<RevisionTask,'version'|'state'>, version:number, state:string) => task.version === version && task.state === state;

export function track(operations:Map<string,Promise<unknown>>, key:string, run:()=>unknown) {
  if (operations.has(key)) return;
  const observed=(async()=>run())(); // Synchronous no-op/throw after revocation is a settled promise too.
  operations.set(key, observed.catch((error) => console.error(fact(error))).finally(() => operations.delete(key)));
}

export function hasStartedDependent(task:RevisionTask) {
  if (task.state === 'cancelled') return false;
  if (activeStates.includes(task.state) || task.run || task.launchUncertain) return true;
  // Rework keeps the old dispatch history, even while the new version is still waiting.
  if (task.state === 'queued' && task.attemptsThisVersion === 0 && task.runVersion !== task.version) return false;
  return task.attempt > 0;
}

export function revise(task:RevisionTask, instruction:string, requiresGitHub?:boolean) {
  // An old parked quota-stop intent cannot disappear on a revision.
  if(!task.run&&pendingQuota(task.lateReport?.run)){task.run=task.lateReport!.run;task.state='running'}
  if(pendingQuota(task.run)&&!activeStates.includes(task.state))task.state='running';
  task.version++;
  if (typeof requiresGitHub === 'boolean') task.requiresGitHub = requiresGitHub;
  task.instructions.push({ version: task.version, text: instruction });
  delete task.healing;
  delete task.nodeLease;
  delete task.nodeProof;
  task.evidence = null;
  task.result = null;
  // A new instruction changes the task version, not the identity or outcome
  // of its outstanding dispatch. Keep strictly its negative safety evidence,
  // never a success/report body or unrelated attempt's decision.
  const prior=task.workerReceipt, run=task.run;
  const marker=pendingQuota(run);
  const pinned=!!run&&run.taskId===task.id&&marker?.replayVeto===true&&
    typeof marker.requestId==='string'&&marker.requestId.trim().length>0&&
    Number.isSafeInteger(task.runVersion)&&(task.runVersion??0)>0&&run.version===task.runVersion&&
    Number.isSafeInteger(task.attempt)&&task.attempt>0&&run.attempt===task.attempt&&
    prior?.version===task.runVersion&&prior?.attempt===task.attempt&&
    prior?.unconfirmed===true&&prior.replayBlocked===true;
  task.workerReceipt=pinned&&prior?{version:prior.version,attempt:prior.attempt,unconfirmed:true,replayBlocked:true,
    ...(prior.providerRejected===true&&typeof prior.refusal==='string'&&
      {providerRejected:true,refusal:prior.refusal})}:null;
  delete task.answers;
  delete task.probeAttempt;
  delete task.lateReport;
  delete task.quotaRetryAt;
  task.attemptsThisVersion = 0;
  task.retryPhase = null;
  task.failedWorkerIds = [];
  task.blockedMergeTarget = null;
  if (!activeStates.includes(task.state) && task.state !== 'attention') task.state = 'queued';
}

export function holdQuota(store:EventStore, task:RevisionTask, decision:QuotaDecision) {
  task.state = 'needs_input';
  task.retryPhase = null;
  task.detail = '执行器的额度信息无法确认来源。请核对本轮报告和工作区已有改动，再决定是否继续。';
  store.event(task.id, 'quota_unconfirmed', { version: task.runVersion, attempt: task.attempt,
    workerId: task.workerId, conflictingFlags: decision.denied && decision.signaled,
    progressReported: decision.progressReported });
}

// Only the original normalized report content identifies the receipt.
// Local verification/phase/model fields and later conflict classification are not part of its identity.
function canonicalReportValue(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonicalReportValue);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalReportValue((value as Record<string,unknown>)[key])]));
  return value;
}
export const pendingQuota=(run:QuotaRun|null|undefined)=>run?.quotaStop??run?.quotaOutcomeUnknown;
export function quotaStopReportKey(task:RevisionTask,report:Report|null|undefined,run=task.run??task.lateReport?.run){
  if(!pendingQuota(run)||!report)return null;
  const original=Object.fromEntries(['taskId','version','attempt','outcome','summary','checks','files','question','quota','collaboration'].map(key=>[key,report[key]]));
  return 'quota-stop-report:'+digest([task.id,run!.dispatchId,run!.version??task.runVersion,run!.attempt??task.attempt,canonicalReportValue(original)]);
}
export function markQuotaOutcomeUnknown(store:EventStore,current:RunTask){
  if(pendingQuota(current.run))return false;
  current.run.quotaOutcomeUnknown={at:Date.now(),requestId:randomUUID()};
  store.event(current.id,'quota_outcome_unknown',{dispatchId:current.run.dispatchId,attempt:current.attempt,
    requestId:current.run.quotaOutcomeUnknown.requestId},'quota-outcome-unknown:'+current.id+':'+current.runVersion+':'+current.attempt);
  return true;
}
export function retainQuotaStopReport(store:EventStore,current:RunTask,report:Report|null|undefined){
  const detail=current.workerReceipt?.refusal??'原额度停止或结果仍待核对，保留原派工和可核对报告。';
  const marker=pendingQuota(current.run),key=quotaStopReportKey(current,report);
  if(report&&key!==marker!.lastReportKey){
    recordReport(store,current,report,current.run.dispatchId,{late:true,quota:report.quota===true,dedupe:key});
    marker!.lastReportKey=key;
  }else if(current.detail===detail)return false;
  current.detail=detail;
}
export function recordReport(store:EventStore, current:RevisionTask, report:Report|null|undefined, dispatchId:string|null|undefined, { quota, late, conflict, dedupe }:ReportFlags = {}) {
  if (!report) return;
  if (conflict) {
    delete report.quota;
    report.quotaUnconfirmed = true;
  }
  if (!quota && current.version === report.version) current.evidence = report;
  store.event(current.id, 'worker_report', { ...report, ...((quota as boolean|undefined) && { quota: true }),
    ...(dispatchId && { dispatchId }), ...((late as boolean|undefined) && { late: true }) }, dedupe);
}
