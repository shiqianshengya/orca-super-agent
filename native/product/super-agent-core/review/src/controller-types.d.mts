// Persisted desktop queue rows. Optional fields represent real pre-dispatch,
// historical and group states; no defaults or additional facts are synthesized.
import type {DatabaseSync,StatementSync} from 'node:sqlite';
import type {Intent} from './contract-v2.mjs';
import type {RoutingWorker,RoutingConfig,Phase} from './router.mjs';
import type {Budget} from './quota.mjs';
import type {runSelfHeal} from './self-heal.mjs';
import type {EvolutionSettings} from './evolution.mjs';
import type {ensureGitHubRepo} from './github-repo.mjs';
export type Wire=Record<string,unknown>;
export type Check={criterionId?:string|undefined;name?:string|undefined;status?:string|undefined;details?:string|undefined};
export type Criterion={id:string;text:string};
export type Report=Wire&{
  taskId:string;version:number;attempt:number|string;outcome:'success'|'blocked'|'failed';summary:string;
  question?:string|null|undefined;phase?:Phase|null|undefined;workerId?:string|undefined;model?:string|undefined;effort?:string|undefined;
  verifiedCommit?:string|undefined;dispatchId?:string|undefined;checks?:Check[]|undefined;files?:string[]|undefined;
  quota?:boolean|undefined;quotaUnconfirmed?:boolean|undefined;collaboration?:{taskId?:string|undefined;criterionId?:string|undefined;reason:string}|undefined;
};
export type Result=Wire&Partial<Report>&{
  version:number;attempt?:number|string|undefined;summary?:string|undefined;children?:{id:string;summary?:string|undefined;worktreePath?:string|undefined}[]|undefined;
};
export type QuotaMarker=Wire&{providerEvidence?:Wire|undefined;replayVeto?:boolean|undefined;at?:number|undefined;requestId?:string|undefined;lastReportKey?:string|null|undefined};
export type Run=Wire&{
  taskId?:string|undefined;version?:number|undefined;attempt?:number|undefined;kind?:string|undefined;
  dispatchId?:string|undefined;sessionId?:string|undefined;operationId?:string|undefined;runtimeId?:string|undefined;
  workerId?:string|undefined;worktreeId?:string|undefined;worktreePath?:string|undefined;contract?:string|undefined;
  receiverIntent?:Intent|undefined;provider?:string|undefined;effectiveModel?:string|undefined;effectiveEffort?:string|undefined;
  quotaStop?:QuotaMarker|null|undefined;quotaOutcomeUnknown?:QuotaMarker|null|undefined;
};
export type WorkerReceipt=Wire&{
  version?:number|undefined;attempt?:number|undefined;reportPath?:string|undefined;summary?:string|undefined;receivedAt?:string|undefined;
  refusal?:string|undefined;providerRejected?:boolean|undefined;replayBlocked?:boolean|undefined;unconfirmed?:boolean|undefined;
};
export type Answer={questionId:string;question?:string|undefined;text:string;workerId?:string|undefined;by?:string|undefined;topic?:string|undefined};
export type RouterIntent=Wire&{key:string;version:number;criteria:string;contract?:string|undefined;provider?:string|undefined;model?:string|null|undefined;endpoint?:string|undefined};
export type RepositoryIntent=Wire&{key:string;version:number;target:string;only:boolean;contract?:string|undefined};
export type Task=Wire&{
  id:string;goal:string;state:string;version:number;attempt:number;instructions:{version:number;text:string}[];
  runVersion?:number|undefined;attemptsThisVersion?:number|undefined;phase?:Phase|null|undefined;retryPhase?:Phase|null|undefined;
  workerId?:string|undefined;readOnly?:boolean|undefined;requiresGitHub?:boolean|undefined;
  worktreeId?:string|undefined;worktreePath?:string|undefined;workspaceFrom?:string|undefined;
  parentId?:string|null|undefined;childIds?:string[]|undefined;dependencies?:string[]|undefined;
  acceptance?:Criterion[]|undefined;constraints?:string|undefined;intensity?:string|undefined;assists?:string|undefined;criterion?:string|undefined;replans?:number|undefined;
  pausedAt?:string|null|undefined;cancelRequested?:boolean|undefined;launchUncertain?:boolean|undefined;launchToken?:string|undefined;
  run?:Run|null|undefined;lateReport?:{run:Run;checkAfter?:number|undefined;until?:number|undefined}|null|undefined;
  stopRequest?:Wire&{protocol?:string|undefined;requestId?:string|undefined;phase?:string|undefined;targetKey?:string|undefined;frozen?:boolean|undefined;count:number;retryAt?:number|undefined}|null|undefined;stopAttempted?:boolean|undefined;cancelTarget?:string|undefined;
  evidence?:Report|null|undefined;result?:Result|null|undefined;workerReceipt?:WorkerReceipt|null|undefined;
  answers?:Answer[]|undefined;lastSignal?:{source:string;text:string;at:string}|null|undefined;autoReviewThread?:string|undefined;
  model?:string|undefined;effort?:string|undefined;detail?:string|undefined;updatedAt?:string|undefined;createdAt?:string|undefined;updatedRunAt?:string|undefined;
  githubRepo?:{url:string}|null|undefined;preview?:{url:string}|null|undefined;
  healing?:Wire|undefined;nodeLease?:{until:number;epoch?:unknown}|undefined;nodeProof?:{version:number;queueScope:string}|undefined;
  probeAttempt?:number|undefined;quotaRetryAt?:number|undefined;failedWorkerIds?:string[]|undefined;blockedMergeTarget?:string|null|undefined;
  routerIntent?:RouterIntent|undefined;repositoryIntent?:RepositoryIntent|undefined;
};
export type ControllerStatus={owner:string;pid:number;heartbeat:string};
export type RoutingPolicy=Wire&{
  mode:string;revision:number;previous?:string|undefined;evidence?:string|undefined;pilot?:{percent:number;expiresAt:number;setup:string;feedback?:Record<string,Record<string,{samples:number;passed:number}>>|undefined}|null|undefined;autoRollback?:boolean|undefined;
  lineageRevision?:number|undefined;restoredRevision?:number|undefined;
};
export type Config=RoutingConfig&{
  routingTrial?:{publicKey?:string;scope?:string;percent:number}|undefined;
  contract?:string|undefined;
  projectPath:string;dataDir:string;configPath:string;mode:'orca'|'codex'|'peer';
  pollMs:number;staleMs:number;maxParallel:number;maxAttempts:number;workers:(RoutingWorker&Wire&{agent:string;roles:string[];effortLevels?:Partial<Record<'routine'|'complex'|'hard',string>>})[];
  approvals?:unknown;approvalGuard?:{enabled?:boolean|undefined;ttlMs?:number|undefined};
  routingAutoRollback?:{enabled:boolean;threshold:number}|undefined;
  actionPolicy?:{mode:string;rules:Record<string,string>;version:string}|null|undefined;
  modelBudget?:Budget|null|undefined;quotaCooldownMs?:number|undefined;teamPlanning?:{enabled?:boolean|undefined;estimateMs?:Record<string,number>;overheadMs?:number};
  computeNodes?:{queueScope?:string|undefined};github?:Wire&{repository?:string|undefined;owner?:string|undefined;contract?:string|undefined};independentReview?:boolean|undefined;selfHeal?:Parameters<typeof runSelfHeal>[0]['selfHeal'];evolution?:EvolutionSettings|undefined;
};
export type EventPayload=Wire&{
 text?:string|undefined;version?:number|undefined;reviewedAttempt?:number|undefined;workerId?:string|undefined;reviewerId?:string|undefined;
};
export type EventRow={seq:number;kind:string;at:string;payload:EventPayload};
export type DispatchIntent=Wire&{operationId?:string|undefined;attempt:number;version:number;phase:string;workerId:string;dispatchKey:string;startedAt:number;criteriaHash?:string|undefined};
export type DispatchUsage=Wire&{outcome:string;dispatchKey?:string|undefined;finishedAt:number};
export type AuditRow={seq:number;intent:DispatchIntent;receipt:{worktreeId?:string|undefined}|null;usage:DispatchUsage|null};
export type SubmissionOptions={requestId?:string|undefined;requiresGitHub?:boolean|undefined};
export type GroupSeed=Partial<Pick<Task,'parentId'|'constraints'|'intensity'|'acceptance'|'dependencies'|'workspaceFrom'|'assists'|'criterion'>>;
export type TaskSeed=SubmissionOptions&{id?:string|undefined;group?:GroupSeed|undefined};
export type UpdateExpected={version:number;state:string;withoutQuestion?:boolean|undefined};
export type UpdateOptions={requiresGitHub?:boolean|undefined;expected?:UpdateExpected|undefined};
export type AnswerInput={version:number;questionId:string;text:unknown};
export type ReworkOptions={childId?:string|undefined;all?:boolean|undefined;isAccepted(id:string,version:number):boolean};
export type PauseExpected={version:number;pausedAt?:string|null|undefined};
export type Signal={id:string;thread:string;text:string;source:string};
export type Change=(task:Task)=>void|boolean;
export type ChangeArgs=[id:string,apply:Change|Partial<Task>,kind?:string|undefined,payload?:unknown];
export interface DesktopStorage {
 db:DatabaseSync;
 acquiredOwner?:string|undefined;
 verifyMobileBinding?:()=>void;
 statement(sql:string):StatementSync;
 queueIdentity():string;
 transaction<T>(run:()=>T,options?:{deferred?:boolean}):T;
 get(id:string):Task;
 find(id:string):Task|undefined;
 put(task:Task,kind?:string,payload?:unknown):void;
 event(id:string|null,kind:string,payload?:unknown,dedupe?:string|null):number|bigint;
 history(id:string|null,limit?:number,kind?:string):EventRow[];
 audit(id:string,limit?:number):AuditRow[];
 controller():ControllerStatus|undefined;
 pausedBy(task:Task):string|null;
 list(options?:{recentRoots?:boolean|undefined;states?:string[]|undefined;groups?:boolean|undefined;requestingApproval?:boolean|undefined}):Task[];
 create(goal:string,options?:SubmissionOptions):Task;
 update(id:string,instruction:string,options?:UpdateOptions):Task|null;
 cancel(id:string):Task|null;
 answer(id:string,input:AnswerInput):{id:string;version:number;questionId:string;duplicate:boolean};
 rework(id:string,version:number,instruction:string,options:ReworkOptions):{id:string;waiting:string[];reopened?:string[]};
 setPaused(id:string,paused:boolean,expected?:PauseExpected):Task;
}
