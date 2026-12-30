/// <reference lib="es2023.array" />
import {requestLaunch,ensureBound,setupBound,receiverHelpersStopped,receiverIdentityAgrees,providerRefusalText,type CoordinatorOps} from './control-flow.mjs';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { workerMarker } from './dsh-continuity.mjs';
import { isProviderRejection, isQuotaError, isStandaloneQuota } from './quota.mjs';
import { hasReportMarker, parseWorkerReport,type Run as ReportRun } from './worker-report.mjs';
import { quotaFromError, vetoesReplay, refused, retryableProviderLimit, quotaFromTranscript, sessionAddress, digest } from './policy-decisions.mjs';
import { launchEnvelopeDigest,versionedFailure,type LaunchAdmission,type LaunchRecoveryPin } from './execution-fence.mjs';
import { CONTRACT,identifier,canonicalHash,validIntent,canonical,type Principal,type Decision,type Intent } from './contract-v2.mjs';
import {originalOperation} from './operation-journal.mjs';
import { boundRun,channel,conditional,readPeer,recoverRun,runTarget,usableTarget,validateNativeRun,observeBound,stopBound,statusOnly,type NativeRun,type Peer,type StopFence,type Task } from './native-v2.mjs';





import type {DesktopStorage} from './controller-types.mjs';
type Wire=Record<string,unknown>;
type Verified=Extract<Decision,{state:'applied'}>;
type NativeBound=NativeRun&{contract:typeof CONTRACT;receiverIntent:Intent;receiverProof:Verified};
type Issue=<T>(send:()=>T)=>T;
type FaultFields={runtimeUnconfirmed?:boolean|undefined;receiverRuntimeId?:string|undefined;code?:string|undefined;message?:string|undefined};
type ErrorWire=Error&FaultFields;
type Exec=(binary:string,args:string[],options:ExecFileOptions&{encoding:'utf8'},cb:(err:NodeJS.ErrnoException|null,stdout:string|Buffer)=>void)=>unknown;
interface Worker extends Wire {id:string;agent:string;model?:string|undefined;effort?:string|undefined;surface?:string|undefined;family?:string|undefined;modelVersion?:string|undefined;endpointSHA256?:string|undefined}
interface OrcaConfig {
  contract?:string|undefined; repoId?:string|undefined; projectPath?:string|undefined; dataDir?:string|undefined;
  orcaCoordinatorHandle?:string|undefined; orcaRunId?:string|undefined; orcaPath?:string|undefined; baseRef?:string|undefined;
  managedSupervision?:boolean|undefined; previewTtlMs?:number|undefined; workers?:Worker[]; modelBudget?:unknown;
}
interface LocalTask extends Wire,Task {
  worktreePath?:string|undefined;state?:string|undefined;phase?:string|undefined;preview?:Preview;
  run?:NativeBound;launchUncertain?:boolean|undefined;launchRequestId?:string|undefined;
  recoveryPin?:LaunchRecoveryPin;intent?:{operationId?:string|undefined;dispatchKey?:string|undefined};
}
interface LocalRun extends Wire,ReportRun {
  kind:string;runtimeId?:string|undefined;handle?:string|undefined;worktreeId:string;worktreePath?:string|undefined;
  orcaRunId?:string|undefined;dispatchId?:string|undefined;sessionId?:string|undefined;orcaTaskId?:string|undefined;workerId?:string|undefined;
  contract?:string|undefined;receiverIntent?:Intent;receiverProof?:Verified;launchToken?:string|undefined;
  quotaStop?:{requestId?:string|undefined;retryAt?:number|undefined};quotaOutcomeUnknown?:unknown;
}
type Report=NonNullable<ReturnType<typeof parseWorkerReport>>;
interface Observation extends Wire {
  state:string;detail?:string|undefined;sessionId?:string|undefined;dispatchId?:string|undefined;report?:Report|null|undefined;
  quota?:unknown;quotaStop?:unknown;quotaUnconfirmed?:unknown;quotaReplayVeto?:unknown;providerRejected?:unknown;
  replayDenied?:unknown;invalidReport?:unknown;quotaSource?:unknown;cancelProof?:unknown;runtimeUnconfirmed?:unknown;
}
interface Preview { token:string;terminal:string;worktreeId:string;directory:string;port:number }
type DB=Parameters<typeof conditional>[0]['db'];
type Store=DB&CoordinatorOps['db']&Pick<DesktopStorage,'acquiredOwner'|'get'|'pausedBy'>;
interface Context {store?:Store;grant?:string|undefined;operationId?:string|undefined;taskId?:string|undefined;version?:number|undefined}
interface RequestOptions {timeout?:number|undefined;mutation?:boolean|undefined}
interface LaunchContext {task:LocalTask;worker:Worker;attempt:number;promptText:string;projectRepoId:string;previousWorktreeId?:string|undefined;projectRuntimeId:string}
interface LaunchInput extends LaunchContext {name:string;launchFlags:string[];issue?:LaunchAdmission|undefined}
interface Entry {kind?:string|undefined;role?:string|undefined;text?:string|undefined;shortened?:boolean|undefined;failure?:unknown}
interface Effect {kind?:string|undefined;role?:string|undefined;id?:string|undefined;sessionId?:string|undefined}
interface Failure extends Wire {code?:string|undefined;message?:string|undefined;data?:FailureData;retryAfterMs?:number|undefined}
interface FailureData extends Wire {operationId?:string|undefined;orchestrationRequestId?:string|undefined;executionStarted?:boolean|undefined;retrySafe?:boolean|undefined}
interface Repository extends Wire {id:string;kind?:string|undefined;sshConnectionId?:unknown;hostId?:string|undefined;path?:string|undefined}
interface Workspace {id?:string|undefined;name?:string|undefined;path?:string|undefined}
interface Dispatch extends Wire {id:string;dispatchId?:string|undefined;runId?:string|undefined;orcaRunId?:string|undefined;worktreeId?:string|undefined;taskId?:string|undefined;status?:string|undefined;lastFailure?:Failure;usage?:unknown}
interface WorkerRow extends Wire {dispatchId:string;runId?:string|undefined;orcaRunId?:string|undefined;worktreeId?:string|undefined;taskId?:string|undefined;state?:string|undefined;
  agentTerminalHandle?:string|undefined;orcaSessionId?:string|undefined;effects?:Effect[];lastError?:Failure;stage?:string|undefined;usage?:unknown;
  helperStopError?:unknown;helpers?:unknown;terminalState?:string|undefined;resource?:{ownerDispatchId?:string|undefined;retainedReason?:string|undefined};workerState?:string|undefined}
interface Terminal {handle:string;worktreeId?:string|undefined;worktreePath?:string|undefined;tail?:string[];paneKey?:string|undefined;tabId?:string|undefined;leafId?:string|undefined}
interface Place {kind?:string|undefined;terminalHandle?:string|undefined;handle?:string|undefined;paneKey?:string|undefined;state?:string|undefined;orcaSessionId?:string|undefined}
interface SessionMessage {type?:string|undefined;run_id?:string|undefined;from_handle?:string|undefined;id?:string|undefined;body?:string|undefined;payload?:string|MailPayload}
interface MailPayload {taskId?:string|undefined;dispatchId?:string|undefined;sessionId?:string|undefined;handle?:string|undefined;turnOutcome?:string|undefined;failureKind?:string|undefined;resetsAt?:string|undefined;continuesAt?:string|undefined;outcome?:string|undefined;reportPath?:string|undefined}
interface ResultWire extends Wire {
  repo:Repository;runtime?:{reachable?:boolean|undefined};agents?:Place[];
  run?:{id?:string|undefined;coordinator_handle?:string|undefined;objective?:string|undefined};runId?:string|undefined;worktree?:Workspace;
  terminal?:Terminal;worker?:WorkerRow;dispatch?:Dispatch;projection?:{workspace?:Workspace;liveness?:{verdict?:string|undefined};stage?:{activity?:string|undefined};taskId?:string|undefined;outcome?:string|undefined};
  observation?:{agentWait?:unknown};terminalResource?:{terminalHandle?:string|undefined};
  workers?:WorkerRow[];nextCursor?:string|undefined;launch?:ResultWire&{effective?:{model?:string|undefined;effort?:string|undefined}};
  outcome?:{handle?:string|undefined;kind?:string|undefined;sessionId?:string|undefined};agentTerminalHandle?:string|undefined;
  worktreeId?:string|undefined;operationId?:string|undefined;prompt?:{outcome?:string|undefined};dispatchId?:string|undefined;
  orcaRunId?:string|undefined;orchestrationRequestId?:string|undefined;effects?:Effect[];state?:string|undefined;
  sourceExact?:boolean|undefined;sourceIdentity?:unknown;fallbackReason?:unknown;source?:string|undefined;
  transcript?:{messages?:{role?:string|undefined;blocks?:{type?:string|undefined;text?:string|undefined}[]}[]};
  messages?:SessionMessage[];tasks?:{id:string;title?:string|undefined}[];truncated?:boolean|undefined;
  orcaSessionId?:string|undefined;places?:Place[];entries?:Entry[];error?:Failure;
  wait?:{handle?:string|undefined;condition?:string|undefined;satisfied?:boolean|undefined};status?:string|undefined;
  receipt?:{requestId?:string|undefined};message?:{id?:string|undefined};messageId?:string|undefined;id?:string|undefined;
  close?:{ptyKilled?:boolean|undefined;ptyStopVerdict?:string|undefined};lastError?:Failure;processAction?:string|undefined;
}
interface Response {ok?:boolean|undefined;result:ResultWire;error?:Failure;_meta?:{runtimeId?:string|undefined;revision?:number|undefined}}
// The legacy CLI supports many response shapes; caller-specific original
// identity and nonexecution checks still run on declared wire data.
const windows =process.platform === 'win32';
const installedOrca = windows
  ? [process.env.LOCALAPPDATA, path.join(homedir(), 'AppData', 'Local')]
    .filter(Boolean)
    .map((directory) => path.join(directory!, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
    .find(existsSync)
  : undefined;
const defaultOrca = installedOrca || (windows ? 'orca.exe' : 'orca');
const safeLaunchRefusals = new Set([
  'invalid_argument', 'incompatible_runtime', 'selector_ambiguous', 'selector_not_found',
  'LINEAGE_PARENT_AMBIGUOUS', 'agent_launch_model_unsupported', 'agent_launch_effort_unsupported',
  'no_active_sender_terminal',
]);
const staleCoordinatorErrors = new Set(['terminal_handle_stale', 'stable_pane_required']);
const coordinatorRefusal = /^worker-start needs the coordinator bound to the Run, or a worker on an active Dispatch in it\./;

function fault(code:string, detail:string, properties:Wire = {}) {
  return Object.assign(new Error(detail), { code, uncertain: false, ...properties });
}

function pinnedRuntime(id:unknown):id is string {
  return typeof id==='string'&&!!id.trim()&&!/[\x00-\x1f\x7f]/.test(id);
}
function assertRuntime(expected:unknown, actual:unknown) {
  if(!pinnedRuntime(expected)||actual!==expected)
    throw fault('orca_runtime_unconfirmed','原 Orca 运行时代际缺失或不一致，保留原记录并仅作人工核对。',{uncertain:true,runtimeUnconfirmed:true});
}
const optionalRead=(error:ErrorWire)=>{if(error?.runtimeUnconfirmed)throw error;return null};

function runTitle(task:LocalTask, attempt:number) {
  return `Super-agent ${task.id} #${attempt}${task.launchToken ? ' ' + task.launchToken : ''}`;
}

function commandArgument(label:string, value:unknown) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw fault('invalid_argument', `${label}不能为空，也不能包含空字符。`);
  }
  return value;
}

function workerPrompt(value:unknown, extra = '') {
  const prompt = commandArgument('Worker 指令', value);
  if (prompt.length > 24_000) throw fault('invalid_argument', `Worker 指令超过本地 CLI 长度上限${extra}。`);
  return prompt;
}

function repoSelector(config:OrcaConfig) {
  if (config.repoId) return `id:${config.repoId.replace(/^id:/, '')}`;
  if (config.projectPath) return `path:${path.resolve(config.projectPath)}`;
  throw fault('project_required', '请在配置中填写本地 Git 仓库的 projectPath 或 Orca repoId。');
}

function worktreeSelector(id:string) {
  return id.startsWith('id:') ? id : `id:${id}`;
}

function belongsToRepo(worktreeId:string|undefined, selector:string) {
  return worktreeId && worktreeSelector(worktreeId!).startsWith(`${selector}::`);
}


function decodeJson<T>(value:string|undefined):T|undefined {
  try { return JSON.parse(value!); } catch { return undefined; }
}

function lastAssistantReply(entries:Entry[]|undefined):Entry|undefined {
  return (Array.isArray(entries) ? entries : []).findLast(
    (entry) => entry.kind === 'message' && entry.role === 'assistant' && typeof entry.text === 'string' && entry.text.trim(),
  );
}

function matchingReport(entries:Entry[]|undefined, run:ReportRun) {
  const lastReply = lastAssistantReply(entries);
  if (lastReply && !lastReply.shortened) return parseWorkerReport(lastReply.text!, run);
}

function sameLocalPath(a:unknown, b:unknown) {
  const normalize = (value:string) => {
    const absolute = path.resolve(value);
    return windows ? absolute.toLowerCase() : absolute;
  };
  return typeof a === 'string' && typeof b === 'string' && normalize(a) === normalize(b);
}

function agentLaunchFlags(worker:Worker) {
  const flags = [`--agent=${commandArgument('Agent', worker.agent)}`];
  if (worker.model) flags.push(`--model=${commandArgument('模型', worker.model)}`);
  if (worker.effort && !worker.model) throw fault('invalid_argument', '显式推理档位需要对应的模型 ID。');
  if (worker.effort) flags.push(`--effort=${commandArgument('推理档位', worker.effort)}`);
  return flags;
}

function workspaceDetail(worktreeId:string|undefined) {
  return worktreeId?.includes('::') ? worktreeId.slice(worktreeId.indexOf('::') + 2) : undefined;
}

function agentTerminal(effects:Effect[]|undefined) {
  return effects?.find(({ kind, role }) => kind === 'terminal' && role === 'agent');
}

function launchReceipt<T extends Wire&{worktreeId:string;worktreePath?:string|undefined}>(task:LocalTask, worker:Worker, attempt:number, { worktreePath, ...fields }:T) {
  return { taskId: task.id, version: task.version, attempt, workerId: worker.id,
    worktreePath: worktreePath || workspaceDetail(fields.worktreeId as string), requestedModel: worker.model || null,
    requestedEffort: worker.effort || null, ...fields };
}

export class Orca {
  #projectLookup:Promise<Repository&{runtimeId:string|null}>|undefined;
  declare config:OrcaConfig;
  declare contract:string;
  declare receiver:Peer|undefined;
  declare receiverPin:Principal|null;
  declare execute:Exec;
  declare coordinatorHandle:string|undefined;
  declare executable:string;

  constructor(config:OrcaConfig = {}, { execute,receiver }:{execute?:Exec;receiver?:Peer} = {}) {
    this.config = config;
    // A caller-supplied legacy adapter remains its own integration. The
    // built-in CLI never learns write authority from a status or _meta field.
    if(config.contract!==undefined&&config.contract!==CONTRACT)throw Error('未知执行协议，停止外部写入。');
    this.contract=receiver||config.contract||!execute?CONTRACT:'legacy/adapter';
    this.receiver=receiver;
    this.receiverPin=receiver?Object.freeze({receiverId:receiver.principal?.receiverId,
      queueScope:receiver.principal?.queueScope,runtimeId:receiver.principal?.runtimeId}):null;
    this.execute = execute??execFile;
    this.coordinatorHandle = config.orcaCoordinatorHandle;
    this.executable = config.orcaPath || defaultOrca;
    if (windows && /\.(cmd|bat)$/i.test(this.executable)) {
      throw fault('invalid_argument', '请使用 Orca 自带的 orca.exe。批处理包装器无法安全传递 Worker 指令。');
    }
  }

  #request(args:string[], { timeout = 12_000, mutation = false }:RequestOptions = {}):Promise<Response> {
    const argv = [...args, '--environment', 'local', '--json'];
    if(mutation&&this.contract===CONTRACT)return versionedFailure('missing-conditional-transport');
    if(this.receiver){
      return readPeer(this.receiver,{type:'native-read',argv},this.receiverPin!).then(({result,runtimeId,revision})=>({
        ok:true,result:result as ResultWire,_meta:{runtimeId,revision}
      }));
    }
    const windowsCommandLength = [this.executable, ...argv].reduce((total, value) => {
      // Reserve for libuv quoting of spaces, embedded quotes and backslashes.
      return total + value.length + (value.match(/["\\]/g)?.length || 0) + 3;
    }, 0);
    if (windows && windowsCommandLength > 30_000) {
      throw fault('invalid_argument', 'Worker 指令超过 Windows 进程参数长度，请缩短证据和指令。');
    }
    return new Promise<Response>((resolve, reject) => {
      this.execute(this.executable, argv, {
        windowsHide: true,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
      }, (processError, stdout) => {
        // A mutation with no receipt may already have taken effect.
        const response = decodeJson<Response>(typeof stdout === 'string' ? stdout.replace(/^\uFEFF/, '') : undefined);
        if (response?.ok === true && 'result' in response) return resolve(response);
        const error = response?.error;
        const code = error?.code || processError?.code || 'orca_bad_response';
        const data = response?.ok === false ? error?.data : undefined;
        const didNotStart = !response && ['ENOENT', 'EACCES', 'EPERM'].includes(processError?.code!);
        const safetyRefusal=refused(error);
        const replayDenied = safetyRefusal || vetoesReplay(error) ||
          (data?.executionStarted !== undefined && data.executionStarted !== false);
        const bindingCandidate=args[0]==='orchestration'&&args[1]==='worker-start'&&
          response?.ok===false&&(staleCoordinatorErrors.has(code)||coordinatorRefusal.test(error?.message??''));
        const receiverKey=args[0]==='orchestration'&&args[1]==='worker-start'?data?.orchestrationRequestId:data?.operationId;
        const receiverRuntimeId=response?._meta?.runtimeId;
        const nonexecutionProof=response?.ok===false&&!replayDenied&&data?.executionStarted===false&&data?.retrySafe===true&&
          typeof receiverRuntimeId==='string'&&!!receiverRuntimeId.trim()&&
          typeof receiverKey==='string'&&!!receiverKey&&!receiverKey.startsWith('-')&&!/[\s\x00-\x1f\x7f]/.test(receiverKey);
        const bindingRejected=bindingCandidate&&nonexecutionProof;
        const knownRefusal=nonexecutionProof&&(bindingRejected||safeLaunchRefusals.has(code));
        const detail=safetyRefusal
          ? (providerRefusalText(error?.message,true)||'提供方已明确拒绝当前请求；原内容无法安全显示。')
          : error?.message||`Orca CLI 无法完成 ${args.slice(0,2).join(' ')}（${code}）。`;
        reject(fault(code, detail, {
          uncertain: mutation&&!didNotStart&&!knownRefusal,
          nativeMutation:mutation, localDidNotStart:didNotStart,nativeNonexecution:nonexecutionProof,receiverRuntimeId,
          bindingRejected, replayDenied,
          operationId: data?.operationId,
          requestId: data?.orchestrationRequestId,
          retrySafe: data?.retrySafe === true,
          executionStarted: data?.executionStarted,
        }));
      });
    });
  }

  async #result(args:string[], options?:RequestOptions) {
    return (await this.#request(args, options)).result;
  }

  async #atRuntime(args:string[], runtimeId:string|undefined|null, options?:RequestOptions) {
    assertRuntime(runtimeId,runtimeId);
    let response;
    try {response=await this.#request(args,options)}
    catch(error){assertRuntime(runtimeId,(error as ErrorWire).receiverRuntimeId);throw error}
    assertRuntime(runtimeId,response!._meta?.runtimeId);
    return response;
  }

  async #resultAt(args:string[],runtimeId:string|undefined,options?:RequestOptions) {
    return (await this.#atRuntime(args,runtimeId,options)).result;
  }

  async #dispatchAt(command:string,dispatchId:string|undefined,runtimeId:string|undefined,extra:string[]=[],options?:RequestOptions) {
    return this.#atRuntime(['orchestration',command,'--dispatch',dispatchId!,...extra,'--full'],runtimeId,options);
  }

  async retiredWorkers(deadline = Infinity) {
    const run = this.config.orcaRunId;
    if (!run) throw new Error('巡检缺少 Run。');
    const pages = await Promise.all(['reclaimable', 'retained'].map(async state => {
      const rows:string[] = [], seen = new Set<string|undefined>();
      let cursor:string|undefined;
      do {
        if (Date.now() >= deadline) throw new Error('巡检分页超时。');
        const page = await this.#result(['orchestration', 'worker-list', '--run', run,
          '--terminal-state', state, '--full', ...(cursor ? ['--cursor', cursor] : [])]);
        if (!Array.isArray(page.workers)) throw new Error('Orca 未返回终端列表。');
        for (const row of page.workers) {
          if (row.runId === run && row.terminalState === state && row.resource?.ownerDispatchId === row.dispatchId &&
              row.resource?.retainedReason !== 'user_requested' && ['succeeded','failed','stopped'].includes(row.workerState!)) {
            rows.push(row.dispatchId);
          }
        }
        cursor = page.nextCursor;
        if (cursor && (typeof cursor !== 'string' || seen.has(cursor))) throw new Error('终端列表分页异常。');
        seen.add(cursor);
      } while (cursor);
      return rows;
    }));
    return new Set(pages.flat());
  }

  async #requestLaunch(args:string[],retryFlag:string,requestIdField:'operationId'|'requestId',condition:string,admission:LaunchAdmission|undefined,context:LaunchContext):Promise<{response:Response;replayId?:string|undefined;run?:never}|{run:Wire;response?:never;replayId?:never}> {
    const {task,worker,attempt,promptText,projectRepoId,previousWorktreeId,projectRuntimeId}=context;
    const fingerprint=()=>{
      const index=args.indexOf('--spec-file');
      let bytes=Buffer.from(promptText,'utf8');
      if(index!==-1){
        const file=args[index+1]!,stat=lstatSync(file);
        if(!stat.isFile()||stat.isSymbolicLink()||!sameLocalPath(realpathSync(file),file)||stat.size>4*1024*1024)
          throw fault('orca_request_content_unverified','原派工说明文件身份不完整。',{uncertain:true,replayDenied:true});
        const actual=readFileSync(file);
        if(!actual.equals(bytes))throw fault('orca_request_content_changed','原派工说明内容已经变化，禁止重放。',{uncertain:true,replayDenied:true});
        bytes=actual;
      }
      const argumentsSHA256=digest([...args,'--environment','local','--json']);
      const contentSHA256=createHash('sha256').update(bytes).digest('hex');
      const runtimeId=projectRuntimeId??null;
      const contextSHA256=digest([this.executable,process.cwd(),this.config.orcaPath,this.config.projectPath,
        this.config.repoId,this.config.orcaRunId,this.config.baseRef,this.coordinatorHandle,projectRepoId,previousWorktreeId,
        task.id,task.version,task.runVersion,attempt,task.launchToken,task.worktreeId,task.intent?.operationId,task.intent?.dispatchKey,
        worker.id,worker.agent,worker.model,worker.effort,worker.surface,
        ...(this.contract===CONTRACT?[worker.family,worker.modelVersion,worker.endpointSHA256,
          this.config.workers?.find(w=>w.id===worker.id),this.config.modelBudget]:[])]);
      return {field:requestIdField,argumentsSHA256,contentSHA256,contextSHA256,runtimeId,
        requestSHA256:launchEnvelopeDigest(requestIdField,argumentsSHA256,contentSHA256,contextSHA256,runtimeId)};
    };
    if(this.contract===CONTRACT){
      if(!this.receiver||!admission?.native)return versionedFailure('missing-original-admission');
      const supervised=requestIdField==='requestId',kind=supervised?'worker.start':'agent.launch';
      const target=runTarget(task,worker,projectRepoId,this.config.orcaRunId,this.coordinatorHandle);
      if(!usableTarget(target)||task.workerId!==worker.id||task.attempt!==attempt||task.version!==task.runVersion||
          (supervised&&(!identifier(target.runId)||!identifier(target.coordinator))))return versionedFailure('unverified-route');
      const port=channel(this.receiver,[...args,'--environment','local','--json'],Buffer.from(promptText),target);
      const run=await admission.native({port,pin:this.receiverPin!,kind,target,snapshot:fingerprint,
        resource:['launch',projectRepoId,previousWorktreeId??task.id],
        validate:(r,proof)=>validateNativeRun(task,kind,projectRuntimeId,target,r,proof)});
      return {run};
    }
    return requestLaunch(args,retryFlag,requestIdField,condition,admission,
      argv=>this.#request(argv,{timeout:55000,mutation:true}),fingerprint,async runtime=>{
        const repo=await this.#project();return repo.runtimeId===runtime&&'id:'+repo.id===projectRepoId;
      });
  }

  #dispatchRequest(command:string, dispatchId:string, extra:string[] = [], options?:RequestOptions) {
    return this.#request(['orchestration', command, '--dispatch', dispatchId, ...extra, '--full'], options);
  }

  #project() {
    // Share only an in-flight lookup. Later dispatch batches still verify the live repo.
    this.#projectLookup ??= this.#verifyProject().finally(() => { this.#projectLookup = undefined; });
    return this.#projectLookup;
  }

  async #verifyProject() {
    const selector = repoSelector(this.config);
    const shown=await this.#request(['repo','show','--repo',selector]);
    const {repo}=shown.result;
    if (!repo?.id) throw fault('orca_repo_unknown', 'Orca 未返回目标项目的身份。');
    if (repo.kind === 'folder') throw fault('project_not_git', '当前版本为每项写任务建立 Git worktree，需要 Git 仓库。');
    if (repo.sshConnectionId || (repo.hostId && repo.hostId !== 'local')) {
      throw fault('project_not_local', '当前版本仅派工到本地 Orca Git 仓库。');
    }
    if (this.config.projectPath && !sameLocalPath(repo.path, this.config.projectPath)) {
      throw fault('project_mismatch', 'projectPath 与 Orca 解析出的仓库路径不一致。请填写仓库根目录。');
    }
    const runtimeId=shown._meta?.runtimeId;
    return {...repo,runtimeId:typeof runtimeId==='string'&&runtimeId.trim()?runtimeId:null};
  }

  async doctor() {
    try {
      const status = await this.#result(['status']);
      if (status.runtime?.reachable !== true) {
        return { ok: false, status, agents: [], code: 'runtime_unavailable', detail: 'Orca 本地运行时未就绪。打开 Orca 后再运行 doctor。' };
      }
      const [{ agents }, project] = await Promise.all([
        this.#result(['agent', 'installed']),
        this.config.repoId || this.config.projectPath ? this.#project() : Promise.resolve(null),
      ]);
      return {
        ok: Boolean(project && agents?.length), status, project, agents: agents || [],
        detail: !project ? 'Orca 已连接，尚未配置项目。'
          : !agents?.length ? 'Orca 已连接，未发现已启用的 Agent。' : '可访问 Orca 本地运行时、项目和 Agent。',
      };
    } catch (error) {
      return { ok: false, agents: [], code: (error as ErrorWire).code, detail: (error as ErrorWire).message };
    }
  }

  #coordinatorOps(store:Store|undefined,workspacePath=this.config.projectPath,admission?:Issue):CoordinatorOps {
    if(!store)throw fault('orca_store_required','协调者写操作需要独立的持久队列，以便结果未知时不重复创建。');
    const runId=this.config.orcaRunId;
    const grant=store.acquiredOwner??null;
    const peer=this.receiver,pin=this.receiverPin,scope=runId??'initial-supervision';
    const send=async(kind:Parameters<typeof conditional>[0]["kind"],op:string,argv:string[],target:Wire,validate:Parameters<typeof conditional>[0]["validate"])=>{
      // The caller's transaction has already committed the original pending row.
      await Promise.resolve();
      const current=()=>{
        const row=store.coordinatorRecovery(scope);
        return row?.op===op&&row.runtimeId===peer!.principal.runtimeId&&
          (kind==='terminal.create'?row.phase==='terminal-pending'&&!row.handle:
            row.phase==='bind-pending'&&row.handle===target.handle);
      };
      return conditional({db:store,owner:grant,peer:peer!,pin:pin!,kind,key:op+'-'+kind,argv,target,
        resource:['coordinator',scope],content:Buffer.from(JSON.stringify(argv)),
        eligible:current,validate});
    };
    const binding=(id:string|undefined,handle:string,op:string,initial:boolean)=>(r:Wire)=>r.runId===id&&r.handle===handle&&r.operationId===op&&
      (!initial||r.objective==='Local Super-agent durable worker management [orca-supervision:'+op+']');
    const proof=peer?{
      verifyBinding:async(key:string,op:string,id:string,handle:string)=>{
        const initial=key==='initial-supervision',kind=initial?'run.create':'run.bind';
        const terminal=await statusOnly(store,grant,peer,'terminal.create',op+'-terminal.create',r=>r.handle===handle&&r.operationId===op);
        return Boolean(terminal&&await statusOnly(store,grant,peer,kind,op+'-'+kind,binding(id,handle,op,initial)));
      },
      terminal:async(workspace:string,op:string)=>{
        const argv=['terminal','create','--worktree',workspace,'--title','Super-agent coordinator','--keep-open'];
        const r=await send('terminal.create',op,argv,{scope,workspace,operationId:op},
          value=>value.operationId===op&&value.workspace===workspace&&typeof value.handle==='string'&&/^term_[a-z\d-]+$/i.test(value.handle));
        return {handle:r.handle as string,runtimeId:peer.principal.runtimeId};
      },
      bind:(id:string,handle:string,op:string)=>send('run.bind',op,['orchestration','run-use','--id',id,'--from',handle],
        {scope,runId:id,handle,operationId:op},binding(id,handle,op,false)),
      createRun:async(handle:string,op:string)=>{
        const objective='Local Super-agent durable worker management [orca-supervision:'+op+']';
        const argv=['orchestration','run-create','--from',handle,'--objective',objective];
        const r=await send('run.create',op,argv,{scope,handle,objective,operationId:op},
          value=>identifier(value.runId)&&binding(value.runId,handle,op,true)(value));
        return {runId:r.runId as string,runtimeId:peer.principal.runtimeId};
      }
    }:{};
    return { db:store, fault, admission, stale:error=>staleCoordinatorErrors.has((error as ErrorWire).code!),
      lookup:async()=>{const r=await this.#request(['orchestration','run-show','--id',runId!,'--full']);return {runId:r.result.run?.id,bound:r.result.run?.coordinator_handle,runtimeId:r._meta?.runtimeId}},
      current:async handle=>{const r=await this.#request(['orchestration','run-current','--from',handle]);return {runId:r.result.runId,runtimeId:r._meta?.runtimeId}},
      prepare:async()=>{if(this.contract===CONTRACT&&!peer)return versionedFailure('coordinator-read-only');const repo=await this.#project();const r=await this.#atRuntime(['worktree','show','--worktree','path:'+path.resolve(workspacePath!)],repo.runtimeId);const id=r.result.worktree?.id;
        if(!belongsToRepo(id,'id:'+repo.id))throw fault('project_mismatch','总控终端必须建立在配置的 Orca 项目内。');
        return {workspace:worktreeSelector(id!),runtimeId:r._meta?.runtimeId}},
      terminal:async workspace=>{const r=await this.#request(['terminal','create','--worktree',workspace,'--title','Super-agent coordinator','--keep-open'],{mutation:true});return {handle:r.result.terminal?.handle,runtimeId:r._meta?.runtimeId}},
      bind:(id,handle)=>this.#request(['orchestration','run-use','--id',id,'--from',handle],{mutation:true}),
      bindingFor:async id=>{const r=await this.#request(['orchestration','run-show','--id',id,'--full']);return {id:r.result.run?.id,handle:r.result.run?.coordinator_handle,objective:r.result.run?.objective,runtimeId:r._meta?.runtimeId}},
      createRun:async (handle,op)=>{const r=await this.#request(['orchestration','run-create','--from',handle,'--objective','Local Super-agent durable worker management [orca-supervision:'+op+']'],{mutation:true});return {runId:r.result.runId,runtimeId:r._meta?.runtimeId}},
      ...proof,
    };
  }

  async #createPersistentTerminal(workspace:string, title:string, ...args:string[]) {
    const { terminal } = await this.#result(['terminal', 'create', '--worktree', workspace, '--title', title,
      '--keep-open', ...args], { mutation: true });
    return terminal?.handle;
  }

  #currentRun(handle:string|undefined) {
    return this.#result(['orchestration', 'run-current', '--from', handle!]);
  }

  async ensureCoordinator(store:Store|undefined,admission?:Issue) {
    const runId = this.config.orcaRunId;
    if (this.config.managedSupervision && !runId) {
      throw fault('orca_run_unconfirmed', '此队列等待初始化监督 Run。重新运行试用安装程序继续配置。');
    }
    if (!runId && !this.coordinatorHandle) return;
    if (!runId) {
      const { runId: active } = await this.#currentRun(this.coordinatorHandle);
      if (active) return;
      throw fault('orca_run_unconfirmed', '请为受监督模式配置原 Orca Run ID。');
    }
    this.coordinatorHandle=await ensureBound(this.#coordinatorOps(store,this.config.projectPath,admission),runId);
  }
  async setupCoordinator(workspacePath=this.config.projectPath,store?:Store) {
    return setupBound(this.#coordinatorOps(store,workspacePath));
  }

  async startPreview(worktreeId:string, directory:string, port:number, context?:Context) {
    if(this.contract===CONTRACT){
      const {store:db,grant:owner,operationId:key,taskId,version}=context??{},peer=this.receiver;
      if(!peer||!db||!owner||!identifier(key)||!identifier(taskId)||!Number.isSafeInteger(version)||
         !Number.isSafeInteger(port)||port<0||port>65535)return versionedFailure('unproven-preview');
      const allowed=()=>{
        const task=db.get(taskId),root=task.worktreePath&&realpathSync(task.worktreePath);
        if(!root||task.version!==version||task.worktreeId!==worktreeId||db.pausedBy(task)||task.state!=='completed')return false;
        const relative=path.relative(root,realpathSync(directory));
        return !path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);
      };
      if(!allowed())return versionedFailure('preview-target');
      const {id}=await this.#project();
      if(!belongsToRepo(worktreeId,'id:'+id))return versionedFailure('preview-project');
      const target={worktreeId,directory:realpathSync(directory),port,taskId,version,host:'127.0.0.1'};
      return conditional({db,owner,peer,pin:this.receiverPin!,kind:'preview.open',key,target,resource:['preview',worktreeId],argv:['preview','open'],
        subject:{taskId,runVersion:version!,attempt:1,launchToken:key},content:Buffer.from(JSON.stringify(target)),
        eligible:()=>allowed()&&target.directory===realpathSync(directory),validate:r=>r.worktreeId===worktreeId&&
          r.directory===target.directory&&r.token===key&&identifier(r.terminal)&&Number.isSafeInteger(r.port)&&
          (r.port as number)>0&&(r.port as number)<=65535&&(!port||port===r.port)&&r.url==='http://127.0.0.1:'+r.port+'/'});
    }
    const repo = await this.#project();
    if (!belongsToRepo(worktreeId, `id:${repo.id}`)) {
      throw fault('project_mismatch', '预览终端必须使用当前 Orca 项目的任务工作区。');
    }
    const token = randomUUID();
    const script = fileURLToPath(new URL('./preview.mjs', import.meta.url));
    const quote = windows ? (value:string) => `'${value.replaceAll("'", "''")}'`
      : (value:string) => `'${value.replaceAll("'", "'\\''")}'`;
    const ttl = this.config.previewTtlMs;
    if (ttl != null && (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > 7*86400000)) throw Error('预览有效期无效。');
    const command = `${windows ? '& ' : ''}${[process.execPath, script, directory, String(port), token, ...(ttl ? [String(ttl)] : [])].map(quote).join(' ')}`;
    const terminal = await this.#createPersistentTerminal(worktreeSelector(worktreeId!), 'Super-agent preview', '--command', command,
      ...(windows ? ['--shell', 'powershell.exe'] : []));
    if (!terminal) throw fault('orca_preview_unconfirmed', 'Orca 未返回预览终端句柄。', { uncertain: true });
    const ready = new RegExp(`^ORCA_PREVIEW ${token} (http://127\\.0\\.0\\.1:[0-9]+/)\\s*$`);
    for (let attempt = 0; attempt < 12; attempt++) {
      const result = await this.#result(['terminal', 'read', '--terminal', terminal, '--limit', '1024']).catch(() => null);
      for (const line of result?.terminal?.tail ?? []) {
        const match = line.match(ready);
        if (match) return { url: match[1], token, terminal, directory, worktreeId, port: Number(new URL(match[1]!).port) };
        if (line.startsWith(`ORCA_PREVIEW_ERROR ${token} `)) {
          throw fault('orca_preview_start_failed', `预览启动失败：${line.split(' ').slice(2).join(' ')}`);
        }
      }
      await delay(500);
    }
    throw fault('orca_preview_unconfirmed', `预览终端 ${terminal} 已创建，请在 Orca 核对启动输出。`, { uncertain: true });
  }

  async closePreview(preview:Preview,{store:db,grant:owner,operationId:key,taskId,version}:Context={}) {
    const peer=this.receiver;
    if(!peer||!db||!owner||!identifier(key)||!identifier(taskId)||!identifier(preview?.token)||!identifier(preview?.terminal))
      return versionedFailure('unproven-preview-close');
    const check=(current:Wire|Preview|null|undefined)=>(current&&current.token===preview.token&&current.terminal===preview.terminal&&
      current.worktreeId===preview.worktreeId&&current.directory===preview.directory&&current.port===preview.port) as boolean;
    const original=originalOperation(db,'preview.open',preview.token);
    if(!original||!await statusOnly(db,owner,peer,'preview.open',preview.token,check))return versionedFailure('preview-open-unconfirmed');
    const target={worktreeId:preview.worktreeId,taskId,version,token:preview.token,terminal:preview.terminal};
    return conditional({db,owner,peer,pin:original,kind:'preview.close',key,target,resource:['preview',preview.worktreeId],
      subject:{taskId,runVersion:version!,attempt:1,launchToken:key},argv:['preview','close'],content:Buffer.from(JSON.stringify(target)),
      eligible:()=>{const task=db.get(taskId);return task.version===version&&task.worktreeId===preview.worktreeId&&check(task.preview)},
      validate:r=>r.terminal===preview.terminal&&r.token===preview.token&&r.closed===true});
  }

  async launch({ task, worker, attempt, prompt, issue }:{task:LocalTask;worker:Worker;attempt:number;prompt:string;issue?:LaunchAdmission}) {
    const { id,runtimeId:projectRuntimeId } = await this.#project();
    if(!pinnedRuntime(projectRuntimeId))throw fault('orca_runtime_unconfirmed','本地 Orca 项目缺少可信运行时代际，未发送派工请求。',{localDidNotStart:true});
    const projectRepoId = `id:${id}`;
    const resume = worker.agent === 'dsh' && task.launchToken ? workerMarker(task) + '\n' : '';
    // Validate the operator's input before adding the internal dispatch envelope.
    const promptText = resume + workerPrompt(prompt, '，请缩短证据和指令');
    const launchFlags = agentLaunchFlags(worker);
    const name = `super-agent-${String(task.id).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 56)}`;
    const previousWorktreeId = task.worktreeId && worktreeSelector(task.worktreeId);
    if (previousWorktreeId && !belongsToRepo(previousWorktreeId, projectRepoId)) {
      throw fault('project_mismatch', '待复用的 worktree 不属于当前 Orca 仓库。');
    }
    if (this.coordinatorHandle || this.config.orcaRunId) {
      return this.#launchSupervised({ task, worker, attempt, promptText, projectRepoId, name, previousWorktreeId, launchFlags, issue,projectRuntimeId });
    }
    const args = previousWorktreeId
      ? ['agent', 'launch', '--worktree', previousWorktreeId]
      : ['worktree', 'create', '--name', name, '--no-parent', '--repo', projectRepoId, '--setup', 'skip'];
    if (!previousWorktreeId && this.config.baseRef) args.push(`--base-branch=${this.config.baseRef}`);
    args.push(...launchFlags, `--prompt=${promptText}`);
    if (worker.surface) {
      if (!['chat', 'terminal'].includes(worker.surface)) throw fault('invalid_argument', 'surface 必须是 chat 或 terminal。');
      args.push(`--surface=${worker.surface}`);
    }

    const {response:result,replayId,run}=await this.#requestLaunch(args,'--retry-launch','operationId','retrySafe',issue,{task,worker,attempt,promptText,projectRepoId,previousWorktreeId,projectRuntimeId});
    if(run)return run;
    assertRuntime(projectRuntimeId,result._meta?.runtimeId);
    const envelope = result.result;
    const launch = envelope.launch || envelope;
    const outcome = launch.outcome;
    const handle = outcome?.handle || envelope.agentTerminalHandle;
    const worktreeId = launch.worktreeId || envelope.worktree?.id || task.worktreeId;
    if (!handle || !belongsToRepo(worktreeId, projectRepoId)||
        (previousWorktreeId&&worktreeSelector(worktreeId!)!==previousWorktreeId)||
        (envelope.worktree?.id&&worktreeSelector(envelope.worktree.id)!==worktreeSelector(worktreeId!))) {
      throw fault('orca_launch_unconfirmed', 'Orca 未返回可关联的 Worker 与 worktree 身份，需核对已有会话后再派工。', {
        uncertain: true, operationId: replayId??launch.operationId,
      });
    }
    if(replayId&&!previousWorktreeId){
      const shown=await this.#resultAt(['worktree','show','--worktree',worktreeSelector(worktreeId!)],projectRuntimeId).catch(optionalRead);
      if(shown?.worktree?.id!==worktreeId||shown!.worktree!.name!==name)throw fault('orca_replay_identity_unconfirmed','原新建工作区身份没有准确回读。',{uncertain:true,operationId:replayId});
    }
    const kind = outcome?.kind === 'structured' ? 'chat' : 'terminal';
    return launchReceipt(task, worker, attempt, { kind, handle, worktreeId:worktreeId!,
      worktreePath: envelope.worktree?.path,
      sessionId: sessionAddress(outcome?.sessionId || (kind === 'chat' ? handle : undefined)),
      runtimeId: result._meta?.runtimeId, operationId: launch.operationId,
      promptOutcome: launch.prompt?.outcome,
    });
  }

  async #launchSupervised({ task, worker, attempt, promptText, projectRepoId, name, previousWorktreeId, launchFlags, issue,projectRuntimeId }:LaunchInput) {
    const coordinator = commandArgument('Orca coordinator handle', this.coordinatorHandle);
    if (!/^term_[a-z\d-]+$/i.test(coordinator)) throw fault('invalid_argument', 'orcaCoordinatorHandle 必须填写专用 Orca 终端句柄。');
    if (worker.surface) throw fault('invalid_argument', 'Orca 监督模式采用 Orca 的 Agent 界面偏好，请在 Orca 内设置 Chat 或 Terminal。');
    const args = ['orchestration', 'worker-start', '--from', coordinator, '--worktree',
      previousWorktreeId || 'new-top-level', '--timeout-ms', '20000', '--full', '--keep-open',
      '--task-title', runTitle(task, attempt), ...launchFlags];
    if (this.config.orcaRunId) args.push('--run', commandArgument('Orca Run ID', this.config.orcaRunId));
    if (!previousWorktreeId) args.push('--repo', projectRepoId, '--name', name, '--setup', 'skip',
      ...(this.config.baseRef ? [`--base-branch=${this.config.baseRef}`] : []));
    const dataDir = this.config.dataDir ? path.resolve(this.config.dataDir) : tmpdir();
    await mkdir(dataDir, { recursive: true });
    const specDir = await mkdtemp(path.join(dataDir, 'orca-spec-'));
    const specFile = path.join(specDir, 'task.txt');
    let response,replayId,run;
    const expectedRunId=this.config.orcaRunId;
    try {
      await writeFile(specFile, promptText, { encoding: 'utf8', mode: 0o600, flag:'wx' });
      args.push('--spec-file', specFile);
      ({response,replayId,run}=await this.#requestLaunch(args,'--retry-request','requestId','uncertain',issue,{task,worker,attempt,promptText,projectRepoId,previousWorktreeId,projectRuntimeId}));
    } finally {
      await unlink(specFile).catch(() => {});
      await rmdir(specDir).catch(() => {});
    }
    if(run)return run;
    assertRuntime(projectRuntimeId,response!._meta?.runtimeId);
    const receipt=response!.result;
    const dispatchId=receipt.dispatchId;
    const runIds=[receipt.runId,receipt.run?.id,receipt.orcaRunId,receipt.dispatch?.runId,receipt.dispatch?.orcaRunId,receipt.worker?.runId,receipt.worker?.orcaRunId].filter(x=>x!==undefined);
    const receiptRun=runIds[0];
    const mismatchedRun=runIds.some(id=>typeof id!=='string'||!id||id!==receiptRun||(expectedRunId&&id!==expectedRunId));
    const invalidDispatch=typeof dispatchId!=='string'||!dispatchId.trim()||dispatchId.startsWith('-')||/[\x00-\x1f\x7f]/.test(dispatchId)||
      [receipt.dispatch?.id,receipt.dispatch?.dispatchId,receipt.worker?.dispatchId].some(id=>id!==undefined&&id!==dispatchId);
    const effects=Array.isArray(receipt.effects)?receipt.effects:[];
    let worktreeId=receipt.worktreeId??effects.find(effect=>effect.kind==='worktree')?.id??(previousWorktreeId?previousWorktreeId.slice(3):undefined);
    const shown=dispatchId&&!worktreeId?(await this.#dispatchAt('worker-show',dispatchId,projectRuntimeId).catch(optionalRead))?.result:null;
    worktreeId??=shown?.projection?.workspace?.id??shown?.worker?.worktreeId;
    const workspaceAliases=[receipt.worktreeId,receipt.worker?.worktreeId,receipt.dispatch?.worktreeId,receipt.projection?.workspace?.id,...effects.filter(effect=>effect.kind==='worktree').map(effect=>effect.id)];
    const brokenWorkspace=typeof worktreeId!=='string'||!belongsToRepo(worktreeId,projectRepoId)||
      (previousWorktreeId&&worktreeSelector(worktreeId!)!==previousWorktreeId)||
      workspaceAliases.some(id=>id!==undefined&&(typeof id!=='string'||!id||worktreeSelector(id)!==worktreeSelector(worktreeId!)));
    if(invalidDispatch||brokenWorkspace||mismatchedRun||(replayId&&(!expectedRunId||receiptRun!==expectedRunId))){
      throw fault('orca_worker_start_unconfirmed','Orca 未返回原项目、Run 和派工的一致回执；保留原请求。',{uncertain:true,requestId:replayId??receipt.orchestrationRequestId});
    }
    const agentEffect=agentTerminal(effects);
    let handle=agentEffect?.id??receipt.terminal??shown?.worker?.agentTerminalHandle;
    let sessionId=sessionAddress(agentEffect?.sessionId),runtimeId=response!._meta?.runtimeId;
    if(replayId){
      // Read only: locate exactly the original marked task in the original Run
      // and match the receiver-owned dispatch/worktree with the replay receipt.
      const original=await this.#recoverPinned({...task,runVersion:task.version,attempt,workerId:worker.id,launchUncertain:true,launchRequestId:replayId},projectRuntimeId).catch(()=>null);
      if(!original||original.dispatchId!==dispatchId||original.orcaRunId!==expectedRunId||
        worktreeSelector(original.worktreeId!)!==worktreeSelector(worktreeId!)||
        (handle&&original.handle&&handle!==original.handle)||(sessionId&&original.sessionId&&sessionId!==original.sessionId)||
        original.runtimeId!==projectRuntimeId||runtimeId!==projectRuntimeId)
        throw fault('orca_replay_identity_unconfirmed','重放回执无法对回原 Run、任务和派工，保留原请求。',{uncertain:true,requestId:replayId});
      handle=original.handle;sessionId=original.sessionId;runtimeId=original.runtimeId??runtimeId;
    }
    return launchReceipt(task,worker,attempt,{
      kind:'supervised',dispatchId,orcaRunId:receiptRun,worktreeId:worktreeId!,handle,runtimeId,sessionId,
      effectiveModel:receipt.launch?.effective?.model,effectiveEffort:receipt.launch?.effective?.effort,startState:receipt.state,
    });
  }

  async #inspectSupervised(run:LocalRun):Promise<Observation> {
    const shown=await this.#dispatchAt('worker-show',run.dispatchId,run.runtimeId);
    const { dispatch, worker, projection, observation, terminalResource } = shown.result;
    const dispatchId = dispatch?.id ?? worker?.dispatchId;
    if (!dispatchId || dispatchId !== run.dispatchId || (worker?.dispatchId && worker.dispatchId !== dispatchId) ||
        !receiverIdentityAgrees(run, dispatch) || !receiverIdentityAgrees(run, worker)) {
      return { state: 'unknown', detail: 'Orca 未确认监督记录属于本任务。' };
    }

    const receiverBound = dispatch?.id === run.dispatchId && worker?.dispatchId === run.dispatchId;
    const runningIdentity = receiverBound ? { dispatchId } : {};
    const agentEffect = agentTerminal(worker?.effects);
    let sessionId = sessionAddress(worker?.orcaSessionId ?? agentEffect?.sessionId ?? run.sessionId);
    if ([run.sessionId, worker?.orcaSessionId, agentEffect?.sessionId].some(id => id && sessionAddress(id) !== sessionId)) {
      return { state: 'unknown', detail: '会话身份有冲突，等待原派工的准确记录。' };
    }
    const handle = worker?.agentTerminalHandle ?? terminalResource?.terminalHandle ?? agentEffect?.id ?? run.handle;
    const live = projection?.liveness?.verdict;
    const activity = projection?.stage?.activity;
    const dispatchStatus = dispatch?.status ?? worker?.state;
    const settled = ['completed', 'failed', 'cancelled', 'stopped', 'succeeded'].includes(dispatchStatus!);
    if (!settled && observation?.agentWait) {
      return { state: 'running', sessionId, ...runningIdentity, detail: '监督 Worker 等待在 Orca 中处理交互。' };
    }
    const kind = handle?.startsWith('term_') ? 'terminal' : 'chat';
    const direct = sessionId || kind === 'terminal' ? await this.inspect({
      ...run, kind, handle, sessionId,
      runtimeId:run.runtimeId,
    }, { settled }) : null;
    if(direct?.runtimeUnconfirmed)return direct;
    if(direct?.sessionId && sessionId && sessionAddress(direct.sessionId)!==sessionAddress(sessionId))return {state:'unknown',detail:'接收端会话身份变化，保留原派工。'};
    const stopped = live === 'exited' || direct?.state === 'exited';
    // A retained terminal or background command can still look active after Orca settles the dispatch.
    if (!settled && direct?.quotaSource) return { state: 'unknown', sessionId, detail: '等待原派工确认结束。' };
    if (!settled && !stopped && (direct?.state === 'running' || direct?.report)) {
      if((run.quotaStop||run.quotaOutcomeUnknown)&&direct?.report)return {...direct,state:'unknown',sessionId,dispatchId,quota:false,quotaUnconfirmed:true,
        ...(run.quotaStop?{quotaStopEvidenceUnconfirmed:true}:{quotaOutcomeUnconfirmed:true}),detail:'原额度结果未确认，保留本轮报告和原派工。'};
      return direct.state === 'running' ? { ...direct, ...runningIdentity } : direct;
    }
    sessionId = direct?.sessionId ?? sessionId;
    if (!settled && !stopped && direct?.state !== 'idle' && !['idle', 'done'].includes(activity!)) {
      return live === 'live' || ['starting', 'ready', 'running'].includes(worker?.state!)
        ? { state: 'running', sessionId, ...runningIdentity }
        : { state: 'unknown', sessionId, detail: 'Orca 尚未确认监督 Worker 的执行状态。' };
    }
    const read = direct?.report ? null : (await this.#dispatchAt('worker-read',dispatchId,run.runtimeId,
      ['--source','transcript','--limit','16']).catch(optionalRead))?.result;
    const exact = read?.sourceExact === true ? !read.dispatchId || read.dispatchId === dispatchId
      : read?.dispatchId === dispatchId && read.sourceIdentity && !read.fallbackReason && read.sourceExact !== false;
    const entries = read?.source === 'transcript' && exact ? read.transcript?.messages?.map(({ role, blocks }) => ({
      kind: 'message', role, text: blocks?.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'),
    })) : undefined;
    const report = direct?.report ?? matchingReport(entries, run);
    const succeeded = ['completed', 'succeeded'].includes(dispatchStatus!) ||
      projection?.outcome === 'succeeded' || worker?.state === 'succeeded';
    const orcaTaskId = dispatch?.taskId ?? projection?.taskId ?? run.orcaTaskId;
    // Projection liveness and an idle turn are not receiver termination evidence.
    // Require the original receiver record AND explicit helper closure before
    // using a stop or naturally completed report to reconcile an unknown stop.
    const helperProof = receiverHelpersStopped(worker);
    const stopConfirmed = worker?.state === 'stopped' && worker.stage === 'process_stopped' && !worker.lastError;
    const nativeStopProof = receiverBound && settled && stopConfirmed && helperProof;
    const nativeEnd = receiverBound && helperProof && ['completed','succeeded','failed'].includes(dispatch!.status!);
    const exactEndReport = report && (direct?.report
      ? run.sessionId && sessionAddress(direct.sessionId) === sessionAddress(run.sessionId)
      : read?.dispatchId === dispatchId && exact);
    const cancelProof = nativeStopProof ? { cancelProof: 'process_stopped' }
      : nativeEnd && exactEndReport ? { cancelProof: 'ended_report' } : {};
    // A pending quota withdrawal is the same unknown external stop. Do not
    // let generic idle/quota/completion projection become permission to replay.
    const failures=[worker?.lastError,dispatch?.lastFailure];
    // An unstarted provider turn may be safely closed only with the native
    // dispatch/session-bound proof and no affirmative helper uncertainty.
    const noHelperConflict=!worker?.helperStopError&&(worker?.helpers===undefined||receiverHelpersStopped(worker));
    const noRefusalConflict=!failures.some(error=>refused(error)||vetoesReplay(error))&&!direct?.providerRejected&&!direct?.quotaUnconfirmed&&!direct?.replayDenied;
    const nativeNotStarted=receiverBound&&dispatchStatus==='failed'&&noHelperConflict&&noRefusalConflict&&
      Boolean(run.sessionId)&&sessionAddress(run.sessionId)===sessionId&&
      (failures.some(error=>retryableProviderLimit(run,error))||direct?.quotaSource==='session_error');
    const exactFailedQuotaEnd=noRefusalConflict&&(nativeStopProof||nativeEnd)&&exactEndReport&&report?.quota===true&&report.outcome==='failed'&&
      !report.question&&!report.collaboration&&(!report.files||Array.isArray(report.files)&&report.files.length===0)&&
      (!report.checks||Array.isArray(report.checks)&&report.checks.length===0);
    const quotaProof=nativeNotStarted?'not_started':exactFailedQuotaEnd?'ended_report':undefined;
    const finalize=(value:Observation):Observation=>{
      if(run.quotaStop&&!value.cancelProof)return {...value,state:'unknown',quota:false,quotaStop:false,quotaStopped:false,
        quotaUnconfirmed:true,quotaStopEvidenceUnconfirmed:true,detail:'原额度停止或附属进程仍未确认，保留原派工和可核对报告。'};
      const signal=value.quota===true||value.report?.quota===true||value.quotaUnconfirmed===true||
        (!value.providerRejected&&!value.invalidReport&&(isStandaloneQuota(value.detail)||isStandaloneQuota(value.report?.summary)));
      if(!run.quotaStop&&((signal&&!value.quotaStop&&!quotaProof)||
          (run.quotaOutcomeUnknown&&!value.cancelProof&&!quotaProof))){
        return {...value,state:'unknown',quota:false,quotaStop:false,quotaStopped:false,
          quotaUnconfirmed:true,quotaOutcomeUnconfirmed:true,detail:'原额度结果缺少未执行或终结回执，保留原派工，仅核对。'};
      }
      return {...value,...(quotaProof&&signal&&!value.quotaStop&&{quotaProof})};
    };
    const rejected = direct?.providerRejected || failures.some(refused);
    if (!report && !succeeded && rejected) {
      return finalize({ state: stopped ? 'exited' : 'idle', sessionId, providerRejected: true, dispatchId, ...cancelProof,
        usage: dispatch?.usage ?? worker?.usage });
    }
    // The transcript fallback must not discard a malformed receipt observed on either path.
    if (!report && !succeeded && (direct?.invalidReport || hasReportMarker(lastAssistantReply(entries)?.text))) {
      if (!settled && !stopped) return { state: 'unknown', sessionId, detail: '等待原派工结束并核对报告。' };
      return finalize({ state: stopped ? 'exited' : 'idle', sessionId, dispatchId, invalidReport: true, ...cancelProof });
    }
    // A quota-stop receipt proves process state only. It cannot override newer evidence.
    const stoppedForQuota = !report && !succeeded && run.quotaStop && nativeStopProof;
    const providerLimit = direct?.quota || failures.some(quotaFromError) || quotaFromTranscript(entries);
    const quotaCandidate = report ? report.quota : providerLimit || stoppedForQuota;
    if (direct?.quotaUnconfirmed || (quotaCandidate && (rejected || direct?.replayDenied || failures.some(vetoesReplay)))) {
      const quotaReplayVeto=Boolean(rejected||direct?.replayDenied||direct?.quotaReplayVeto||failures.some(vetoesReplay));
      if (!settled && !stopped) return { state:'unknown',sessionId,dispatchId,quotaUnconfirmed:true,
        ...(receiverBound&&quotaReplayVeto&&{quotaOutcomeUnconfirmed:true,quotaReplayVeto}),detail:'正在核对原派工的额度及执行状态。' };
      return finalize({state:stopped?'exited':'idle',sessionId,dispatchId,report,quotaUnconfirmed:true,quotaReplayVeto,...cancelProof});
    }
    if (stoppedForQuota) {
      return { state: 'exited', quota: true, quotaStopped: true, dispatchId, sessionId, retryAt: run.quotaStop!.retryAt, ...cancelProof };
    }
    const bare = report ? isStandaloneQuota(report.summary)
      : direct?.quotaSource || (!direct?.quota && isStandaloneQuota(direct?.detail));
    if (bare && !succeeded && !report?.quota) {
      if (!settled && !stopped) return { state: 'unknown', sessionId, detail: '等待原派工确认结束。' };
      const safe = Boolean(nativeNotStarted&&report?.quota!==false);
      return finalize({ state: stopped ? 'exited' : 'idle', sessionId: run.sessionId ?? sessionId, dispatchId,
        report, detail: direct?.detail, usage: dispatch?.usage ?? worker?.usage, ...cancelProof,
        ...(safe && { quota: true, quotaSource: 'dispatch_failure' }) });
    }
    const quota = !report && !succeeded && providerLimit;
    if (quota && !settled && !stopped) {
      if (!direct?.quota || !direct.sessionId || direct.state !== 'idle') {
        return { state: 'unknown', sessionId, detail: '正在核对当前会话的额度状态。' };
      }
      const notice = await this.#dispatchMail(run,orcaTaskId,sessionId).catch(optionalRead);
      return finalize({ state: 'idle', quota: true, quotaStop: true, dispatchId, sessionId,
        retryAt: notice?.retryAt, usage: dispatch?.usage ?? worker?.usage });
    }
    const state = stopped ? 'exited' : 'idle';
    if (!report && succeeded) {
      const receipt = await this.#dispatchMail(run,orcaTaskId).catch(optionalRead);
      const doneProof = nativeEnd && run.orcaRunId && run.handle && orcaTaskId && receipt?.messageId
        && ['succeeded','completed','success'].includes(receipt.outcome!);
      return finalize({ state, sessionId, dispatchId, completion: receipt ?? { dispatchId, outcome: 'succeeded' },
        ...cancelProof, ...(doneProof && { cancelProof: 'worker_done' }) });
    }
    const detail = stopped ? 'Orca 确认监督 Worker 已退出。'
      : quota && !['working', 'running', 'starting'].includes(activity!) ? '模型额度不足。' : direct?.detail;
    const usage = dispatch?.usage ?? worker?.usage;
    const retryAfterMs = dispatch?.lastFailure?.retryAfterMs ?? worker?.lastError?.retryAfterMs;
    return finalize({ state, report, ...(!report && { quota }), sessionId, dispatchId, detail, ...cancelProof, ...(nativeStopProof && { stopped: true }),
      ...((usage as Record<string,unknown>) && {usage}), ...(quota && retryAfterMs && {retryAfterMs}) });
  }

  async #dispatchMail(run:LocalRun, orcaTaskId:string|undefined, quotaSession?:string) {
    if (!run.orcaRunId || !orcaTaskId || !run.handle) return null;
    const type = quotaSession ? 'escalation' : 'worker_done';
    const {messages}=await this.#resultAt(['orchestration','inbox','--terminal',`run:${run.orcaRunId}`,
      '--limit','50','--full'],run.runtimeId);
    for (const message of messages ?? []) {
      if (message.type !== type || message.run_id !== run.orcaRunId || message.from_handle !== run.handle) continue;
      const payload = typeof message.payload === 'string' ? decodeJson<MailPayload>(message.payload) : message.payload;
      if (payload?.taskId === orcaTaskId && payload.dispatchId === run.dispatchId) {
        if (quotaSession) {
          if (sessionAddress(payload.sessionId) !== quotaSession || payload.handle !== run.handle ||
              payload.turnOutcome !== 'failure' || payload.failureKind !== 'usageLimitReached') continue;
          const retryAt = Date.parse((payload.resetsAt ?? payload.continuesAt)!);
          const delay = retryAt - Date.now();
          if (delay > 0 && delay <= 7 * 86400000) return { retryAt };
          continue;
        }
        return { dispatchId: run.dispatchId, messageId: message.id, outcome: payload.outcome,
          reportPath: typeof payload.reportPath === 'string' ? payload.reportPath.slice(0, 500) : undefined,
          summary: typeof message.body === 'string' ? message.body.slice(0, 4000) : undefined };
      }
    }
    return null;
  }

  async recover(task:LocalTask,{store,grant}:{store?:Store;grant?:string|undefined}={}) {
    // Crash recovery is read-only evidence for the original admitted request.
    // A legacy task or arbitrary current runtime is not a generation pin.
    const pin=task.recoveryPin;
    if(this.contract===CONTRACT||pin?.contract||pin?.receiverIntent){
      if(!this.receiver||!store||!grant||pin?.contract!==CONTRACT||!validIntent(pin.receiverIntent))return null;
      const worker=this.config.workers?.find(w=>w.id===task.workerId);
      if(!worker)return null;
      const repo=await this.#project();
      if(repo.runtimeId!==pin.receiverIntent.runtimeId)return null;
      const target=runTarget(task,worker,'id:'+repo.id,this.config.orcaRunId,this.coordinatorHandle);
      return recoverRun(store,grant,task,this.receiver,pin.receiverIntent,target);
    }
    if(!pin||pin.taskId!==task.id||pin.version!==task.runVersion||pin.attempt!==task.attempt||pin.launchToken!==task.launchToken||
       pin.field!=='requestId'||!pinnedRuntime(pin.runtimeId)||!pin.operationId||!pin.dispatchKey)return null;
    return this.#recoverPinned(task,pin.runtimeId);
  }

  async #recoverPinned(task:LocalTask,expectedRuntime:string) {
    const runId=this.config.orcaRunId;
    if(!runId||!task.launchToken||!task.launchUncertain||!pinnedRuntime(expectedRuntime))return null;
    const listedResponse=await this.#atRuntime(['orchestration','task-list','--run',runId],expectedRuntime);
    const listed=listedResponse.result;
    if(listed.truncated)return null;
    const matches = (listed.tasks ?? []).filter((row) => row.title === runTitle(task, task.attempt));
    if (matches.length !== 1) {
      if (task.launchRequestId) {
        const receipt=await this.#resultAt(['orchestration','request-show','--request',task.launchRequestId],expectedRuntime).catch(optionalRead);
        if (receipt?.state === 'pending') throw fault('orca_request_pending', '原派工请求仍待 Orca 确认。');
      }
      return null;
    }
    const ownedResponse=await this.#atRuntime(['orchestration','worker-list','--run',runId,'--limit','100','--full'],expectedRuntime);
    const owned=ownedResponse.result;
    if(owned.truncated)return null;
    const rows = (owned.workers ?? []).filter((row) => row.taskId === matches[0]!.id && row.runId === runId);
    if (rows.length !== 1) return null;
    const dispatchId = rows[0]!.dispatchId;
    const shown=await this.#dispatchAt('worker-show',dispatchId,expectedRuntime);
    const detail=shown.result;
    const workspace = detail.worker?.worktreeId;
    const repo = await this.#project();
    assertRuntime(expectedRuntime,repo.runtimeId);
    if(detail.dispatch?.id!==dispatchId||detail.dispatch?.runId!==runId||detail.dispatch?.taskId!==matches[0]!.id||
       typeof workspace!=='string'||!belongsToRepo(workspace,'id:'+repo.id)||(task.worktreeId&&worktreeSelector(task.worktreeId)!==worktreeSelector(workspace))||
       (detail.worker?.dispatchId!==undefined&&detail.worker.dispatchId!==dispatchId)||
       !receiverIdentityAgrees({orcaRunId:runId},detail.dispatch)||!receiverIdentityAgrees({orcaRunId:runId},detail.worker)||
       (detail.projection?.workspace?.id!==undefined&&
         (typeof detail.projection.workspace.id!=='string'||worktreeSelector(detail.projection.workspace.id)!==worktreeSelector(workspace))))return null;
    const effect = agentTerminal(detail.worker?.effects);
    return {
      kind: 'supervised', dispatchId, orcaRunId: runId, taskId: task.id, version: task.runVersion, attempt: task.attempt,
      workerId: task.workerId, worktreeId: workspace, worktreePath: workspaceDetail(workspace),
      sessionId: sessionAddress(effect?.sessionId), handle: detail.worker?.agentTerminalHandle ?? effect?.id,
      runtimeId: shown._meta?.runtimeId,
    };
  }

  async #verifiedTerminal(run:LocalRun, handle:string|undefined, runtimeId:string|undefined) {
    const response=await this.#atRuntime(['terminal','show','--terminal',handle!],runtimeId);
    const terminal = response.result.terminal;
    const sameWorktree = terminal?.worktreeId
      ? worktreeSelector(terminal.worktreeId) === worktreeSelector(run.worktreeId)
      : sameLocalPath(terminal?.worktreePath, run.worktreePath);
    if(terminal?.handle!==handle||!sameWorktree){
      throw fault('terminal_identity_unverified', 'Orca 未证实此终端属于本任务。');
    }
    return terminal!;
  }

  async #terminal(run:LocalRun) {
    try {
      return await this.#verifiedTerminal(run, run.handle, run.runtimeId);
    } catch (originalError) {
      if((originalError as ErrorWire)?.runtimeUnconfirmed)throw originalError;
      const address = sessionAddress(run.sessionId);
      if (!address) throw originalError;
      const shown=await this.#atRuntime(['agent','show',address],run.runtimeId);
      if (sessionAddress(shown.result.orcaSessionId) !== address) throw originalError;
      const handles = new Set((shown.result.places || []).filter((place) => place.kind === 'terminal')
        .map((place) => place.terminalHandle || place.handle).filter((handle) => handle?.startsWith('term_')));
      if (handles.size !== 1) throw originalError;
      return this.#verifiedTerminal(run,[...handles][0],run.runtimeId);
    }
  }

  async inspect(run:LocalRun,{settled=false,store,grant,requestId}:{settled?:boolean|undefined;store?:Store;grant?:string|undefined;requestId?:string|undefined}={}):Promise<Observation> {
    try {
      if(run?.contract||run?.receiverIntent||this.contract===CONTRACT){
        if(!store||!grant||run.contract!==CONTRACT||!this.receiver)return {state:'unknown',detail:'缺少原代际对账通道。'};
        return await observeBound(store,grant,this.receiver,run as NativeBound,requestId??run.quotaStop?.requestId) as Observation;
      }
      assertRuntime(run.runtimeId,run.runtimeId);
      if (run.kind === 'supervised') return await this.#inspectSupervised(run);
      let terminal;
      let address = sessionAddress(run.sessionId);
      if (!address && run.kind === 'terminal') {
        terminal = await this.#terminal(run);
        const paneKey = terminal.paneKey || (terminal.tabId && terminal.leafId ? `${terminal.tabId}:${terminal.leafId}` : null);
        const {agents,truncated}=await this.#resultAt(['agent','list','--worktree',worktreeSelector(run.worktreeId)],run.runtimeId);
        if (!truncated) address = sessionAddress(agents?.find((agent) => agent.kind === 'terminal'
          && (agent.terminalHandle === run.handle || agent.handle === run.handle || (paneKey && agent.paneKey === paneKey)))?.orcaSessionId);
      }
      if (!address) return { state: 'unknown', detail: '等待 Orca 报告此 Worker 的会话 ID。' };
      const location=settled?null:await this.#resultAt(['agent','show',address],run.runtimeId).catch(optionalRead);
      const places = location?.places;
      const needsPerson = places?.some((place) => place.state === 'waiting' || place.state === 'blocked');
      if (needsPerson || places?.some((place) => place.state === 'working')) {
        return { state: 'running', sessionId: address, detail: needsPerson ? 'Worker 等待在 Orca 中处理交互。' : undefined };
      }
      let readError:ErrorWire|undefined;
      const read=await this.#resultAt(['agent','read',address,'--limit','12'],run.runtimeId).catch(error=>{
        readError=error;
        return optionalRead(error);
      });
      if ((settled || read?.orcaSessionId) && sessionAddress(read?.orcaSessionId) !== address) {
        return { state: 'unknown', sessionId: address, detail: readError?.message };
      }
      const report = read && (settled || read.state === 'done') ? matchingReport(read.entries, run) : undefined;
      const last = (Array.isArray(read?.entries) && read.entries.at(-1)) as Entry|undefined;
      const status = last && !last.shortened && (last.kind === 'error' || last.kind === 'status' || last.role === 'system');
      const failures = [read?.error, ...(status ? [last, last.failure] : [])];
      const rejected = failures.some(refused) || (status && isProviderRejection(last.text));
      const quota = (run.kind !== 'chat' || !run.dispatchId || sessionAddress(read?.orcaSessionId) === address) &&
        (quotaFromError(read?.error) || quotaFromTranscript(read?.entries));
      const ended = settled || read?.state === 'done' ||
        (read?.state == null && run.kind === 'chat' && (run.dispatchId || places?.length) &&
          sessionAddress(read?.orcaSessionId) === address);
      if (ended && !report && rejected) return { state: 'idle', sessionId: address, providerRejected: true };
      if (ended && !report && hasReportMarker(lastAssistantReply(read?.entries)?.text)) {
        return { state: 'idle', sessionId: address, invalidReport: true };
      }
      const replayDenied = failures.some(vetoesReplay);
      if (ended && (report ? report.quota : quota) && (rejected || replayDenied)) {
        return { state: 'idle', sessionId: address, report, quotaUnconfirmed: true, quotaReplayVeto:true };
      }
      const bare = isStandaloneQuota(report?.summary) || (!report && last?.role === 'assistant' &&
        !last.shortened && isStandaloneQuota(last.text));
      if (bare && report?.quota !== false && (settled || read?.state === 'done') && read?.orcaSessionId && run.sessionId &&
          last === lastAssistantReply(read.entries) && retryableProviderLimit(run, read.error)) {
        return { state: 'idle', report, sessionId: run.sessionId, quota: true, quotaSource: 'session_error',
          ...(!report && { detail: last!.text }) };
      }
      if (report) return { state: 'idle', report, sessionId: address };
      if (settled || read?.state === 'done') {
        if (last?.role === 'assistant' && !last.shortened && isStandaloneQuota(last.text) &&
            (!quotaFromError(read?.error) || vetoesReplay(read!.error) ||
              read!.error!.data?.retrySafe !== undefined || read!.error!.data?.executionStarted !== undefined ||
              refused(read!.error))) {
          return { state: 'idle', sessionId: address, detail: last!.text };
        }
      }
      if (settled) return { state: 'idle', quota, sessionId: address, ...(replayDenied && { replayDenied }) };
      if (run.kind === 'terminal') {
        terminal??=await this.#terminal({...run,sessionId:address}).catch(optionalRead);
        if (terminal) {
          const wait=await this.#resultAt(['terminal','wait','--terminal',terminal.handle,'--for','exit','--timeout-ms','100'],run.runtimeId,{timeout:4000}).catch(optionalRead);
          if (wait?.wait?.handle === terminal.handle && wait.wait.condition === 'exit' && wait.wait.satisfied === true) {
            return { state: 'exited', quota, sessionId: address, detail: 'Orca 确认此终端已退出。' };
          }
        }
      }
      if (read?.state === 'working') return { state: 'running', sessionId: address };
      // A failed chat can have a final error entry and no state. Only success is marked done.
      if (read?.state === 'done' || (quota && read?.state == null && run.kind === 'chat' &&
          (run.dispatchId ? sessionAddress(read?.orcaSessionId) === address : places?.length))) {
        return { state: 'idle', quota, sessionId: address, detail: quota ? '模型额度不足。' : '当前 Worker 回合已结束，尚无可匹配的任务报告。' };
      }
      return { state: 'unknown', sessionId: address, detail: readError?.message || 'Orca 未返回可确认的执行状态。' };
    } catch(error){
      return {state:'unknown',detail:(error as ErrorWire).message,...((error as ErrorWire).runtimeUnconfirmed&&{runtimeUnconfirmed:true})};
    }
  }

  async send(run:LocalRun, prompt:string, context?:Context) {
    const message=workerPrompt(prompt);
    if(this.contract===CONTRACT||run?.contract){
      const {store:db,grant:owner,operationId:key}=context??{},peer=this.receiver;
      if(!peer||!db||!owner||!identifier(key)||!boundRun(db,run as NativeBound))return versionedFailure('unproven-message');
      const target={sessionId:run.sessionId,dispatchId:run.dispatchId,handle:run.handle,runId:run.orcaRunId,
        receiptId:run.receiverProof!.receiptId,workerId:run.workerId};
      const eligible=()=>{
        const task=db.get(run.taskId);
        return task.state==='running'&&!db.pausedBy(task)&&boundRun(db,task.run as NativeBound)&&
          task.run!.receiverIntent!.requestSHA256===run.receiverIntent!.requestSHA256&&!task.run!.quotaStop&&!task.run!.quotaOutcomeUnknown;
      };
      const state=await observeBound(db,owner,peer,run as NativeBound) as Observation;
      if(state.state!=='running'||state.quotaStop)return versionedFailure('message-target-not-running');
      return conditional({db,owner,peer,pin:run.receiverIntent!,kind:'message.send',key,target,resource:['message',run.dispatchId],
        subject:{taskId:run.taskId,runVersion:run.version,attempt:run.attempt,launchToken:run.launchToken!},
        argv:['message','send',run.dispatchId!],content:Buffer.from(message),eligible,
        validate:(r,p)=>r.accepted===true&&r.requestId===p.requestId&&r.sessionId===run.sessionId&&r.dispatchId===run.dispatchId});
    }
    assertRuntime(run.runtimeId,run.runtimeId);
    if(run.kind==='chat'){
      const address = sessionAddress(run.sessionId);
      if (!address) throw fault('session_required', '无法确定 Orca 聊天会话。');
      const shown=await this.#resultAt(['agent','show',address],run.runtimeId);
      if(sessionAddress(shown.orcaSessionId)!==address)throw fault('orca_session_unconfirmed','原聊天会话身份不明。');
      const result=await this.#resultAt(['agent','send','--id',address,`--text=${message}`,'--now'],run.runtimeId,{mutation:true});
      return { accepted: result.status === 'accepted', requestId: result.receipt?.requestId, detail: result.status };
    }
    if(run.kind==='supervised')await this.#originalWorker(run);
    const recipient=run.kind==='supervised'?`dispatch:${run.dispatchId}`:(await this.#terminal(run)).handle;
    const result=await this.#resultAt([
      'orchestration', 'send', '--to', recipient, '--type', 'dispatch',
      '--subject', `Super-agent ${run.taskId}`, `--body=${message}`,
    ],run.runtimeId,{mutation:true});
    const messageId = result.message?.id || result.messageId || result.id;
    return { accepted: Boolean(messageId), requestId: messageId, detail: '终端收到邮件回执后仍需 Worker 确认。' };
  }

  async #originalWorker(run:LocalRun){
    const {result:{dispatch,worker}}=await this.#dispatchAt('worker-show',run.dispatchId,run.runtimeId);
    if(dispatch?.id!==run.dispatchId||worker?.dispatchId!==run.dispatchId||!receiverIdentityAgrees(run,dispatch)||!receiverIdentityAgrees(run,worker))
      throw fault('orca_worker_identity_unconfirmed','原派工身份未核实。',{uncertain:true});
    return worker;
  }

  stopReceiptProtocol(run:LocalRun) { return run.contract===CONTRACT?'dispatch-v2':run.kind === 'supervised' ? 'dispatch-v1' : undefined; }

  async stop(run:LocalRun, { quotaSession, issue = send => send(),requestId,quotaEvidence }:{quotaSession?:string|undefined;issue?:Issue&{fence?:StopFence};requestId?:string|undefined;quotaEvidence?:unknown} = {}) {
    try {
      if(run?.contract||run?.receiverIntent||this.contract===CONTRACT){
        if(run?.contract!==CONTRACT||!this.receiver||!issue.fence||!requestId||
           (quotaSession&&(quotaSession!==run.sessionId||!quotaEvidence))||(!quotaSession&&quotaEvidence))return {confirmed:false,detail:'缺少原停止操作的授权或身份。'};
        await stopBound(issue.fence,this.receiver,run as NativeBound,requestId,quotaEvidence);
        // Even a complete transport ACK must survive the later worker and
        // helper readback. Observation is the sole V2 settlement path.
        return {confirmed:false,detail:'已收到原停止操作回执，等待原派工终止证明。'};
      }
      assertRuntime(run.runtimeId,run.runtimeId);
      if(run.kind==='supervised'){
        await this.#originalWorker(run);
        if (quotaSession) {
          const latest = await this.inspect({ ...run, kind: 'chat', sessionId: quotaSession });
          if (latest.state !== 'idle' || !latest.quota || latest.report || latest.sessionId !== quotaSession) {
            return { confirmed: false, changed: true, notIssued: true };
          }
        }
        const {result:receipt}=await issue(()=>this.#dispatchAt('worker-stop',run.dispatchId,run.runtimeId,[],{timeout:35000,mutation:true}));
        const confirmed=receipt.dispatchId===run.dispatchId && receiverIdentityAgrees(run, receipt) &&
          receiverHelpersStopped(receipt) && !receipt.lastError
          && ['stopped', 'already_stopped'].includes(receipt.state!)
          && ['closed_agent_terminal', 'closed_agent_chat', 'closed_agent_session', 'already_stopped'].includes(receipt.processAction!);
        return { confirmed, ...(confirmed && {dispatchId:receipt.dispatchId}), detail: confirmed ? 'Orca 确认此监督 Worker 已停止。'
          : receipt.lastError || 'Orca 尚未确认监督 Worker 和附属进程停止。' };
      }
      const current=await this.inspect(run);
      if(current.runtimeUnconfirmed)return {confirmed:false,detail:current.detail};
      if (run.kind === 'chat') {
        return ['idle', 'exited'].includes(current.state)
          ? { confirmed: true, detail: 'Orca 确认已到达回合边界。' }
          : { confirmed: false, detail: '此版本的直接聊天 CLI 没有停止命令，请在对应 Orca 会话中停止，或等待回合结束。' };
      }
      if (current.state === 'exited') return { confirmed: true, detail: current.detail };
      const terminal = await this.#terminal(run);
      const {close}=await issue(()=>this.#resultAt(['terminal','close','--terminal',terminal.handle],run.runtimeId,{mutation:true}));
      return close?.ptyKilled === true || close?.ptyStopVerdict === 'stopped'
        ? { confirmed: true, detail: 'Orca 确认已停止此 Worker 的终端进程。' }
        : { confirmed: false, detail: 'Orca 未证实此 Worker 的终端进程已停止。' };
    } catch (error) {
      return { confirmed: false, detail: (error as ErrorWire).message };
    }
  }
}
