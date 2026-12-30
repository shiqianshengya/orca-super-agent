import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile, fork } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Store, Controller, controllerAlive, patrolSnapshot } from './controller.mjs';
import { bindReceiverChild, inheritReceiver } from './receiver-host.mjs';
import { SupervisorChild } from './supervision.mjs';
import { taskCommand,type TaskInput } from './task-commands.mjs';
import { taskQuestion } from './worker-report.mjs';
import { decide, summarizeRoutingReplay, inspectRoutingReplay } from './router.mjs';
import { normalizeBudget, providerFor,type Budget } from './quota.mjs';
import { cohort, promote, signals } from './study.mjs';
import {evolutionStatus} from './evolution.mjs';
import {verifyEvolutionUpgradePlan} from './evolution-upgrade.mjs';
import { previewDirectory } from './preview.mjs';
import { evaluateActionPolicy, normalizeActionPolicy } from './action-policy.mjs';

import type {Peer} from './native-v2.mjs';
import type {RoutingConfig,RoutingWorker,Phase,ReplayComparison} from './router.mjs';
import type {Task,Config as ControllerConfig,RoutingPolicy as ControllerRoutingPolicy,ControllerStatus as PersistedControllerStatus} from './controller-types.mjs';
import type {Config as ApprovalConfig} from './approval-types.mjs';
import type {Orca} from './orca.mjs';
import type {Codex} from './codex.mjs';
import type {coordinate,computeNode} from './nodes.mjs';
import type {siteHandoff} from './site-handoff.mjs';
import type {siteCommand} from './site-observations.mjs';
export type NativeReceiver=Peer;
export type FeedbackByPhase=Partial<Record<Phase,Record<string,{samples:number;passed:number}>>>;
export type WorkerConfig=RoutingWorker&Record<string,unknown>&{agent:string;roles:string[];model?:string;effortLevels?:Partial<Record<'routine'|'complex'|'hard',string>>;surface?:string};
export type ActionPolicyConfig=NonNullable<ReturnType<typeof normalizeActionPolicy>>;
type StudyConfig=Parameters<typeof promote>[1];
type SiteConfig=Parameters<typeof siteCommand>[1]&NonNullable<Parameters<typeof siteHandoff>[1]['siteObservations']>;
type NodeConfig=Parameters<typeof computeNode>[0];
type NodeTask=ReturnType<Parameters<typeof coordinate>[0]['get']>;
type NativeConfig=NonNullable<ConstructorParameters<typeof Orca>[0]>&ConstructorParameters<typeof Codex>[0];
export type AgentConfig=ControllerConfig&RoutingConfig&Omit<NativeConfig&ApprovalConfig&StudyConfig,'workers'|'actionPolicy'|'modelBudget'>&{
 mode:'orca'|'codex'|'peer';dataDir:string;pollMs:number;staleMs:number;maxParallel:number;maxAttempts:number;
 workers:WorkerConfig[];projectPath:string;configPath:string;
 peerPath?:string;peerArgs?:string[];routingAutoRollback:{enabled:boolean;threshold:number};
 modelBudget?:Budget|null;actionPolicy?:ActionPolicyConfig|null;
 watchGit?:{thread?:string;autoReview?:boolean};orcaRunId?:string;orcaCoordinatorHandle?:string;
 computeNodes?:NodeConfig;siteObservations?:SiteConfig;
};
export type PreviewReceipt={directory:string;port:number;url:string;token:string;terminal:string;worktreeId:string};
type StoredPreview=Partial<PreviewReceipt>&{url:string};
export type AgentTask=Task;
export type SignalEvent={id:string;thread:string;text:string;source:string;status?:string;commit?:string};
export type ControllerStatus=PersistedControllerStatus;
export type RoutingPolicy=ControllerRoutingPolicy;
export type TaskCommandInput=TaskInput;
export type AgentStore=Store;
type CliError={message:string;code?:unknown};
const entryPath =fileURLToPath(import.meta.url);
const exec = promisify(execFile);
const parseJson = <T=unknown,>(text:string):T => JSON.parse(text.replace(/^\uFEFF/, '')) as T;
const nonBlank = (value:unknown):value is string => typeof value === 'string' && Boolean(value.trim());
const taskVerbs:Record<string,string> = { update: '更新', pause: '暂停', resume: '继续', cancel: '取消', answer: '回答' };
const help = `本地 Orca Super-agent

  node agent.mjs init <本地 Git 项目>      生成配置
  node agent.mjs init <本地 Git 项目> --gemini
                                         使用本机验证过的三个模型配置
  node agent.mjs doctor                   核对项目、执行器和启动配置
  node agent.mjs plan "任务目标"          预览自动调度，不启动 Worker
  node agent.mjs insights                查看本项目各阶段 Worker 的历史证据统计
  node agent.mjs evolution status        Local evidence, proposals, signed-study and policy-version observations
  node agent.mjs evolution verify-upgrade <candidate-dir> <signed-envelope.json>  Offline plan only, no installation
  node agent.mjs ledger A-001             核对最近 40 轮派工意图、回执及耗用
  node agent.mjs pending-effects          只读查看当前队列尚未确认的 V2 接收端操作
  node agent.mjs site <动作>              现场状态、人工接管、能力发现或签名交接
  node agent.mjs policy                  查看当前路由策略版本
  node agent.mjs policy pilot <版本> <签名对照.json>    小范围启用候选选人策略
  node agent.mjs execution <卡ID> <状态> <证据SHA256>   登记实际执行结果
  node agent.mjs node <heartbeat|lease|receive>         协调只读计算
  node agent.mjs compute <heartbeat|run>                只读节点，无需队列
  node agent.mjs policy replay <版本> <回放结果.json>
  node agent.mjs policy <模式|rollback> <版本> [回放结果.json]
                                         变更后续派工所用策略
  node agent.mjs supervise [工作区路径]   配置专用 Orca 总控终端，启用主动停止
  node agent.mjs run                      启动交互入口和本地总控
  node agent.mjs serve                    持续派工和检查任务
  node agent.mjs console                  交互式入口，需同时运行 serve
  node agent.mjs new "任务目标"           登记任务
  node agent.mjs update A-001 "补充要求"  下轮开始前采用新版本
  node agent.mjs answer A-001 1 v1-r2 "答复"  回答当前问题，沿用任务版本
  node agent.mjs note "项目通用决定"      后续派工时提供给 Router 与 Worker
  node agent.mjs status [A-001]           查看任务、结果及工作区
  node agent.mjs handoff A-001            查看当前版本的交接记录
  node agent.mjs memory                  查看项目决定及记录时间
  node agent.mjs log [A-001]              查看决策与环境事件
  node agent.mjs audit [A-001]            查看移动控制中心操作审计记录
  node agent.mjs cancel A-001             请求取消并等待停止确认
  node agent.mjs pause A-001              暂停后续派工，保留当前轮结果
  node agent.mjs resume A-001             解除暂停，继续检查原有依赖
  node agent.mjs preview A-001 <目录>     在独立 Orca 终端启动任务静态预览，可用 --port 指定端口
  node agent.mjs bind A-001 <讨论串>      将后续环境事件关联到同一任务
  node agent.mjs event <事件.json>        从受信的本地入口导入事件
  node agent.mjs watchdog [--follow]      独立记录停滞，避免重复派工
  node agent.mjs patrol                   只读巡检当前派工和可回收终端
  node agent.mjs patrol --precheck        定时巡检，健康且空闲时以 3 退出，跳过模型
  node agent.mjs patrol --local           本机只读核对心跳，不调用 Orca
  node agent.mjs watchdog --follow --recover
                                         总控进程退出后重新启动

  选项  --config <配置路径>     --json     --once     --local
  事件格式  {"source":"local-ci","id":"run-1","thread":"test/export","text":"测试失败摘要"}`;

const templates = [
  { id: 'investigator', agent: 'codex', roles: ['investigate'], readOnly: true },
  { id: 'implementer', agent: 'codex', roles: ['implement'] },
  { id: 'reviewer', agent: 'codex', roles: ['verify', 'deep'] },
];

export function loadConfig(path:string,sourceBytes?:string|Uint8Array) {
  const file = resolve(path);
  const base = dirname(file);
  const input=parseJson<Partial<AgentConfig>>(sourceBytes===undefined?readFileSync(file,'utf8'):Buffer.from(sourceBytes).toString('utf8'));
  const config:Omit<AgentConfig,'projectPath'|'configPath'|'routingAutoRollback'>&Partial<Pick<AgentConfig,'projectPath'|'configPath'|'routingAutoRollback'>> = {
    mode: 'orca', dataDir: './state', pollMs: 2000, staleMs: 300000,
    maxParallel: 2, maxAttempts: 12, workers: templates, selfHeal: { enabled: false }, ...input,
  };
  if (!['orca', 'codex', 'peer'].includes(config.mode)) throw new Error('mode 需要为 orca、codex 或 peer。');
  if (config.adaptiveRouting !== undefined && !['disabled', 'shadow', 'enabled'].includes(config.adaptiveRouting)) {
    throw new Error('adaptiveRouting 应为 disabled、shadow 或 enabled。');
  }
  const auto = config.routingAutoRollback === undefined ? {} : config.routingAutoRollback;
  if (!auto || typeof auto !== 'object' || Array.isArray(auto)) throw new Error('Invalid routingAutoRollback config.');
  config.routingAutoRollback = { enabled: false, threshold: 3, ...auto };
  const { enabled, threshold } = config.routingAutoRollback;
  if (typeof enabled !== 'boolean' || !Number.isSafeInteger(threshold) || threshold < 1) {
    throw new Error('routingAutoRollback requires a boolean enabled and a positive integer threshold.');
  }
  config.modelBudget = normalizeBudget(config.modelBudget);
  config.actionPolicy = normalizeActionPolicy(config.actionPolicy);
  for (const key of ['projectPath', 'dataDir'] as const) {
    if (!nonBlank(config[key])) throw new Error(`请配置 ${key}。`);
    config[key] = resolve(base, config[key]);
  }
  config.configPath = file;
  if (config.mode === 'peer') {
    if (!nonBlank(config.peerPath) ||
        !Array.isArray(config.peerArgs ?? []) || (config.peerArgs ?? []).some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
      throw new Error('peer 模式需要受信任的 peerPath 和可选的 peerArgs 参数数组。');
    }
    config.peerPath = resolve(base, config.peerPath);
  }
  if (config.dataDir === config.projectPath) throw new Error('请给状态库单独指定 dataDir。');
  for (const [key, min, max] of [['pollMs', 500, 60000], ['staleMs', 1000, 86400000],
    ['maxParallel', 1, 8], ['maxAttempts', 1, 100]] as const) {
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) {
      throw new Error(`${key} 应为 ${min} 到 ${max} 之间的整数。`);
    }
  }
  if (!Array.isArray(config.workers) || !config.workers.length || config.workers.some((worker) =>
    !nonBlank(worker?.id) || !nonBlank(worker.agent) || !Array.isArray(worker.roles)) ||
    new Set(config.workers.map(({ id }) => id)).size !== config.workers.length) {
    throw new Error('workers 需要唯一 id、有效 agent 和 roles 数组。');
  }
  if (config.mode === 'codex' && config.workers.some((worker) => worker.enabled !== false && worker.agent !== 'codex')) {
    throw new Error('codex 模式只能启用 Codex Worker。混合执行器请使用 orca 模式。');
  }
  const allowedEfforts:Record<string,string[]> = {
    codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    dsh: ['off', 'low', 'high', 'max'],
    antigravity: ['low', 'medium', 'high', 'xhigh'],
  };
  for (const worker of config.workers) {
    if (!worker.effortLevels) continue;
    const available = allowedEfforts[worker.agent];
    if (!available || !(['routine', 'complex', 'hard'] as const).every((level) => available.includes(worker.effortLevels![level]!))) {
      throw new Error(`Worker ${worker.id} 的分档配置包含无效或缺失的档位。`);
    }
  }
  return config as AgentConfig;
}

async function executorFor(config:AgentConfig, receiver?:NativeReceiver) {
  const Executor = config.mode === 'orca' ? (await import('./orca.mjs')).Orca : (await import('./codex.mjs')).Codex;
  return new Executor(config, receiver ? { receiver } : undefined);
}

async function git(config:Pick<AgentConfig,'projectPath'>, ...args:string[]) {
  return (await exec('git', ['-C', config.projectPath, ...args], {
    timeout: 5000, maxBuffer: 100000, windowsHide: true,
  })).stdout.trim();
}

async function gitSignal(config:AgentConfig, store:AgentStore) {
  if (!config.watchGit) return;
  try {
    const [head, branch] = (await git(config, 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD')).split(/\r?\n/);
    const thread = config.watchGit.thread ?? 'git:head';
    const initial = store.event(null, 'git_watch_started', { thread }, `git-watch-start:${thread}`);
    store.signal({ id: `${thread}:${branch}:${head}`, source: 'local-git', thread,
      text: `本地 Git 分支 ${branch} 当前提交 ${head}` },
    { autoReview: !initial && config.watchGit.autoReview === true });
  } catch (error) {
    store.event(null, 'git_watch_error', { message: String((error as CliError).message).slice(0, 1000) },
      `git-watch-error:${String((error as CliError).code)}`);
  }
}

async function poll(tick:()=>unknown|Promise<unknown>, ms:number, signal:AbortSignal, once:boolean|undefined, shouldStop = () => false) {
  do {
    await tick();
    if (once || signal.aborted || shouldStop()) return;
    await delay(ms, undefined, { signal }).catch((error) => { if (!signal.aborted) throw error; });
  } while (!signal.aborted && !shouldStop());
}

function serve(config:AgentConfig, store:AgentStore, signal:AbortSignal, once = false, onSettled?:((task:AgentTask)=>void), ticket?:string, nativeReceiver?:NativeReceiver) {
  const registered = nativeReceiver?.principal?.queueScope===store.queueIdentity()?nativeReceiver!.registeredKinds:undefined;
  const controller = new Controller(config, store, null,{requireVerifiedEffects:true, nativeReceiver,
    modelReceiver:Array.isArray(registered)&&registered.includes('model.route')?nativeReceiver:undefined,
    repositoryReceiver:Array.isArray(registered)&&registered.includes('repository.create')?nativeReceiver:undefined});
  controller.start(ticket);
  const reportChanges = onSettled && store.watchSettled(onSettled);
  let failed = false;
  const heartbeat = setInterval(() => {
    try { store.heartbeat(controller.owner); }
    catch (error) { failed = true; console.error((error as CliError).message); }
  }, Math.min(2000, Math.floor(config.staleMs / 2)));
  return poll(async () => {
    await gitSignal(config, store);
    await controller.tick({ waitForDispatch: once });
    reportChanges?.();
  }, config.pollMs, signal, once, () => failed).finally(async () => {
    try { await controller.drain(); }
    finally { clearInterval(heartbeat); controller.close(); }
  });
}

const labels:Record<string,string> = {
  group_active: '子任务执行中',
  awaiting_approval: '等待审批',
  queued: '等待调度', routing: '正在判断', launching: '正在启动', running: 'Worker 执行中',
  report_pending: 'Worker 已完成，等待原报告',
  cancel_pending: '等待停止确认', cancelled: '已停止', completed: '已通过交付检查',
  needs_input: '需要人工查看', attention: '派工结果待核对',
};

export async function main(args = process.argv.slice(2), { nativeReceiver }:{nativeReceiver?:NativeReceiver} = {}) {
  const withReceiver = <T,>(config:AgentConfig, run:(store:AgentStore,peer:NativeReceiver|undefined)=>T|Promise<T>, enabled:boolean|undefined = true) => Store.using(config, async (store:AgentStore) => {
    const link = enabled && config.mode === 'orca' && !nativeReceiver && process.send
      ? await inheritReceiver(store.queueIdentity()) : undefined;
    try { return await run(store, nativeReceiver ?? link?.peer); }
    finally { link?.close(); }
  });
  const { values, positionals: [command, ...words] } = parseArgs({
    args, allowPositionals: true,
    options: { ticket: { type:'string' }, config: { type: 'string' }, json: { type: 'boolean' }, once: { type: 'boolean' },
      follow: { type: 'boolean' }, recover: { type: 'boolean' }, ensure: { type: 'boolean' }, help: { type: 'boolean' },
      local: { type: 'boolean' }, precheck: { type: 'boolean' }, gemini: { type: 'boolean' }, port: { type: 'string' }, 'request-id': { type: 'string' } },
  });
  if (!command || command === 'help' || values.help) { console.log(help); return; }
  const configPath = resolve(values.config ?? process.env.ORCA_SUPER_AGENT_CONFIG ?? join(dirname(entryPath), 'config.json'));
  const print = (value:unknown) => console.log(JSON.stringify(value, null, values.json ? 0 : 2));
  if (command === 'compute') return print((await import('./nodes.mjs')).computeNode(parseJson<NodeConfig>(readFileSync(configPath,'utf8')),words as [string,string?]));
  if (command === 'init') {
    if (!words[0]) throw new Error('请提供本地 Git 项目的绝对路径。');
    const projectPath = await git({ projectPath: resolve(words.join(' ')) }, 'rev-parse', '--show-toplevel');
    const preset = values.gemini ? JSON.parse(readFileSync(join(dirname(entryPath), 'models.example.json'), 'utf8')) : {};
    writeFileSync(configPath, JSON.stringify({
      mode: 'orca', dataDir: './state', maxParallel: 2, workers: templates, ...preset, projectPath,
    }, null, 2) + '\n', { flag: 'wx' });
    print({ configPath, projectPath });
    return;
  }
  if (command === 'patrol' && values.precheck) {
    // Orca skips scheduled model calls on any nonzero exit. Errors must surface.
    try {
      const config = loadConfig(configPath);
      if (config.mode !== 'orca' || !config.orcaRunId) throw new Error('Missing Orca Run');
      const executor = await executorFor(config) as import("./orca.mjs").Orca;
      const retired = await executor.retiredWorkers(Date.now() + 25000);
      const { healthy, active, candidates } = patrolSnapshot(config, retired);
      if (healthy && !active.length && !candidates.length) process.exitCode = 3;
      return print({ healthy, active: active.length, candidates: candidates.length });
    } catch { return print({ healthy: false, reason: 'patrol_unavailable' }); }
  }
  if (!existsSync(configPath)) throw new Error(`未找到配置 ${configPath}，请先运行 init。`);
  const config = loadConfig(configPath);
  // Upgrade plan verification is offline: never open Store/receiver or start a peer.
  if(command==='evolution'&&words[0]==='verify-upgrade'&&words.length===3) return print(verifyEvolutionUpgradePlan(config.evolution?.enabled===true?config.evolution.upgrade:undefined,config.actionPolicy,resolve(words[1]!),resolve(words[2]!)));
  if (command === 'pending-effects') {
    if(words.length)throw new Error('pending-effects 仅列出当前队列的未决接收端操作。');
    return print(Store.readPendingEffects(config));
  }
  if (command === 'patrol') {
    if (values.local) {
      const { healthy, active } = patrolSnapshot(config, new Set());
      return print({ healthy, active: active.length });
    }
    if (config.mode !== 'orca' || !config.orcaRunId) throw new Error('巡检需要明确的 Orca Run。');
    const executor = await executorFor(config) as import("./orca.mjs").Orca;
    return print(patrolSnapshot(config, await executor.retiredWorkers()));
  }
  if (command === 'supervise') {
    if (config.mode !== 'orca') throw new Error('监督模式需要 Orca 执行器。');
    if (values.ensure && config.orcaRunId) {
      const executor = await withReceiver(config, async (store, peer) => {
        const adapter = await executorFor(config, peer) as import("./orca.mjs").Orca;
        await adapter.ensureCoordinator(store);
        return adapter;
      });
      return print({ orcaRunId: config.orcaRunId, orcaCoordinatorHandle: executor.coordinatorHandle });
    }
    if (config.orcaCoordinatorHandle) throw new Error('此配置已有总控终端。请先确认 Orca 中该终端状态。');
    const original = readFileSync(configPath, 'utf8');
    const input = parseJson<Record<string,unknown>>(original);
    const workspace = words.length ? resolve(words.join(' ')) : config.projectPath;
    const binding = await withReceiver(config, async (store, peer) =>
      (await executorFor(config, peer) as import("./orca.mjs").Orca).setupCoordinator(workspace, store));
    if (readFileSync(configPath, 'utf8') !== original) {
      throw new Error(`配置在运行时有变，未替换。已创建总控绑定 ${JSON.stringify(binding)}。`);
    }
    const workers = config.workers.map(({ surface: _surface, ...worker }) => worker);
    const staging = `${configPath}.${randomUUID()}.tmp`;
    writeFileSync(staging, JSON.stringify({ ...input, ...binding, workers }, null, 2) + '\n', { flag: 'wx' });
    renameSync(staging, configPath);
    return print(binding);
  }
  if (command === 'doctor') {
    const failure = (error:CliError) => ({ error: error.message });
    const [project, backend] = await Promise.all([
      Promise.all([git(config, 'rev-parse', '--show-toplevel'), git(config, 'status', '--porcelain')])
        .then(([root, status]) => ({ root, dirty: Boolean(status) }), failure),
      executorFor(config).then<unknown>((executor) => executor.doctor()).catch(failure),
    ]);
    return print({ project, mode: config.mode, dataDir: config.dataDir, workers: config.workers,
      router: config.router ? 'configured-model' : 'local-policy', backend });
  }
  const planGoal = command === 'plan' ? words.join(' ').trim() : null;
  if (planGoal !== null && (!planGoal || planGoal.length > 12000)) {
    throw new Error('调度预览需要 1 到 12000 个字符的任务目标。');
  }

  return withReceiver(config, async (store, peer) => {
    const line = (task:AgentTask) => console.log(`${task.id}  v${task.version}  ${store.pausedBy(task) ? '已暂停｜' : ''}${labels[task.state]}  ${task.goal}`);
    const full = (task:AgentTask) => {
      line(task);
      if (task.detail) console.log(task.detail);
      const question = taskQuestion(task);
      if (question) console.log(`待答问题 ${question.id}  ${question.text}`);
      if (task.childIds) task.childIds.forEach((child) => line(store.get(child)));
      if (task.worktreePath) console.log(`工作区 ${task.worktreePath}`);
      if (task.result?.version === task.version) print(task.result);
      if (task.workerReceipt?.version === task.version) print(task.workerReceipt);
    };
    const display = (task:AgentTask, detailed = false) => values.json ? print(task) : (detailed ? full(task) : line(task));
    const id = () => {
      if (!words[0]) throw new Error(`${command} 需要任务编号。`);
      return words[0].toUpperCase();
    };
    const note = (text:string) => {
      const trimmed = text.trim();
      if (!trimmed || trimmed.length > 1200) throw new Error('项目决定应为 1 到 1200 个字符。');
      store.event(null, 'workspace_note', { text: trimmed });
      console.log('已保存项目决定，后续新回合可见。');
    };
    const apply = (operation:string, input?:TaskCommandInput):unknown => taskCommand(store, config, operation, input);
    const action = (verb:string, id:string|undefined, text:string[], show:(task:AgentTask,detailed?:boolean)=>void) => {
      if (verb === 'answer') {
        const [version, questionId, ...answer] = text;
        return print(apply('answer', { id, version: Number(version), questionId, text: answer.join(' ') }));
      }
      return show(apply(verb === 'resume' ? 'unpause' : verb, { id, text: text.join(' ') }) as AgentTask, verb !== 'update');
    };
    const showStatus = (id:string|undefined, details:(task:AgentTask,detailed?:boolean)=>void, list:(tasks:AgentTask[])=>void) => {
      const result = apply('status', { id });
      if (id) details(result as AgentTask, true);
      else list(result as AgentTask[]);
    };
    const lines = (tasks:AgentTask[]) => tasks.forEach(line);
    if (Object.hasOwn(taskVerbs, command)) return action(command, id(), words.slice(1), display);
    if (command === 'new') display(apply('submit', { text: words.join(' '), requestId: values['request-id'] }) as AgentTask);
    else if (command === 'node') print((await import('./nodes.mjs')).coordinate<NodeTask>(store,config.computeNodes!,words as [string,string?,string?]));
    else if (command === 'execution') print(apply('recordExecution',{id:words[0],status:words[1],evidenceHash:words[2]}));
    else if (command === 'site') {
      const result = ['capabilities', 'export', 'receive'].includes(words[0]!)
        ? (await import('./site-handoff.mjs')).siteHandoff(store, config, words)
        : (await import('./site-observations.mjs')).siteCommand(store, config.siteObservations!, words);
      print(result);
    }
    else if (command === 'ledger') print(store.audit(id()));
    else if (command === 'insights') print({ adaptiveRouting: store.routingPolicy(config.adaptiveRouting).mode,
      workers: store.routingFeedback(), study:signals(store), ...(config.evolution?.enabled===true&&{evolution:evolutionStatus(store,config.evolution)}) });
    else if(command==='evolution'&&words[0]==='status'&&words.length===1) print(evolutionStatus(store,config.evolution));
    else if (command === 'policy') {
      if (!words.length) return print(store.routingPolicy(config.adaptiveRouting));
      if (words[0] === 'pilot' && words.length===3) {
        return print(await promote(store,config,Number(words[1]),parseJson<Parameters<typeof promote>[3]>(readFileSync(words[2]!,'utf8'))));
      }
      if (config.routingTrial?.publicKey && words[0]==='enabled') throw Error('Use a signed pilot instead of global promotion');
      if (words[0] === 'replay') {
        if (words.length !== 3 || !/^\d+$/.test(words[1]!) || !Number.isSafeInteger(Number(words[1]))) {
          throw new Error('Usage: policy replay <revision> <report.json>');
        }
        const bytes = readFileSync(resolve(words[2]!));
        const result = inspectRoutingReplay(parseJson<{comparisons?:ReplayComparison[]}>(bytes.toString('utf8')));
        return print(store.recordRoutingReplay(config, Number(words[1]), {
          ...result, hash: createHash('sha256').update(bytes).digest('hex'),
        }));
      }
      const [mode, revision, path] = words;
      if (!/^\d+$/.test(revision ?? '') || words.length !== (mode === 'enabled' ? 3 : 2)) {
        throw new Error('需要指定当前版本。启用时还需要已通过的回放结果文件。');
      }
      let evidence;
      if (mode === 'enabled') {
        const bytes = readFileSync(path!);
        const report = parseJson<{comparisons?:ReplayComparison[]}>(bytes.toString('utf8'));
        if (!Array.isArray(report.comparisons) || summarizeRoutingReplay(report.comparisons).verdict !== 'improved') {
          throw new Error('回放结果缺少完整的对照证据，或未达到原验收门槛。');
        }
        evidence = createHash('sha256').update(bytes).digest('hex');
      }
      print(store.changeRoutingPolicy(config.adaptiveRouting, Number(revision), mode, evidence));
    }
    else if (command === 'plan') {
      const workers = config.workers.filter((worker) => !store.quotaPaused(providerFor(worker)));
      const policy = store.routingPolicy(config.adaptiveRouting);
      const adaptiveRouting = cohort({id:'PREVIEW'},config,policy);
      const feedback = adaptiveRouting === 'disabled' ? undefined : policy.pilot?.feedback ?? store.routingFeedback();
      const local = values.local || (config.router?.provider === 'gemini-cli' && store.quotaPaused('gemini'));
      if(!local&&config.router&&(config.router.endpoint||config.router.provider==='gemini-cli'))
        throw Error('预览不具备持久模型操作键，请使用 plan --local。');
      const decision = await decide({ task: { id: 'PREVIEW', version: 1, goal: planGoal!, instructions: [] },
        workers, feedback, config: { ...config, adaptiveRouting, ...(local && { router: null }) } });
      const worker = config.workers.find(({ id }) => id === decision.workerId);
      print({ preview: true, ...decision, worker: worker ? {
        agent: worker.agent, model: worker.model, effort: worker.effort, capabilities: worker.capabilities,
      } : null });
    }
    else if (command === 'preview') {
      const task = store.get(id());
      const port = values.port === undefined ? 0 : Number(values.port);
      if (config.mode !== 'orca' || !task.worktreeId || !task.worktreePath) throw new Error('静态预览需要已分配的本地 Orca 工作区。');
      if (!words[1] || words.length !== 2 || !Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error('用法：preview A-001 <工作区相对目录> [--port 0..65535]。');
      }
      const directory = await previewDirectory(task.worktreePath, words[1]);
      const action = { type: 'local_preview', projectPath: config.projectPath, taskId: task.id,
        taskVersion: task.version, directory };
      const policy = evaluateActionPolicy(config.actionPolicy, action,
        { ...action, origin: 'controller', loopbackOnly: true });
      if (policy.mode) store.event(task.id, 'action_policy_evaluated', policy);
      if (policy.decision === 'deny') throw new Error('Local preview denied by project action policy.');
      const previous = store.list().find((entry) => (entry.preview as StoredPreview|null|undefined)?.directory === directory && entry.worktreeId === task.worktreeId &&
        (!port || (entry.preview as StoredPreview).port === port))?.preview as StoredPreview|null|undefined;
      if(previous&&(!Number.isSafeInteger(previous.port)||previous.port!<1||previous.port!>65535||
         previous.url!=='http://127.0.0.1:'+previous.port+'/'||typeof previous.token!=='string'||!/^[a-z0-9-]+$/i.test(previous.token)))
        throw Error('原预览端口或本机地址未核实，禁止探测或新建预览。');
      const live = previous && (await fetch(new URL(`/.orca-preview/${previous.token}`, previous.url),
        { method: 'HEAD', redirect:'error', signal: AbortSignal.timeout(1500) }).catch(() => null))?.status === 204;
      const preview = live ? previous! : await (await executorFor(config) as import("./orca.mjs").Orca).startPreview(task.worktreeId, directory, port) as PreviewReceipt;
      if (!live) store.change(task.id, (current) => {
        if (current.worktreeId !== task.worktreeId) return false;
        current.preview = preview;
      }, 'preview_started', { url: preview.url, terminal: preview.terminal });
      const { token: _token, ...receipt } = preview;
      print(receipt);
    }
    else if (command === 'note') note(words.join(' '));
    else if (command === 'handoff' || command === 'memory') print(apply(command, command === 'handoff' ? { id: id() } : undefined));
    else if (command === 'status') showStatus(words[0] && id(), display, values.json ? print : lines);
    else if (command === 'log') print(store.history(words[0] ? id() : null, 200));
    else if (command === 'audit') {
      const taskId = words[0] ? id() : null;
      const rows = store.statement(`
        SELECT seq, task_id AS taskId, at, payload FROM events
        WHERE kind = 'mobile_audit' ${taskId ? 'AND task_id = ?' : ''}
        ORDER BY seq DESC LIMIT 200
      `).all(...(taskId ? [taskId] : []));
      print(rows.map((row) => ({ seq: row.seq, taskId: row.taskId, at: row.at, ...JSON.parse(row.payload as string) })));
    }
    else if (command === 'bind') {
      const taskId = id();
      store.bind(taskId, words[1]);
      print({ taskId, thread: words[1] });
    } else if (command === 'event') {
      if (!words[0]) throw new Error('请提供事件 JSON 的路径。');
      const event = parseJson<SignalEvent>(readFileSync(resolve(words.join(' ')), 'utf8'));
      const receipt:ReturnType<Store['signal']>&{selfHeal?:Awaited<ReturnType<Controller['selfHealFailure']>>} = store.signal(event);
      if (receipt.inserted && event.source === 'local-ci' && event.status === 'failed' &&
          config.selfHeal?.enabled === true) {
        const controller = new Controller(config, store, null);
        receipt.selfHeal = await controller.selfHealFailure({ kind: 'ci', profile: event.thread,
          taskId: receipt.taskId, commit: event.commit, signalId: event.id, details: event.text });
      }
      print(receipt);
    } else if (command === 'console' || command === 'run') {
      const runQueue = command === 'run';
      const input = createInterface({ input: process.stdin, output: process.stdout });
      const quit = new AbortController();
      let background:Promise<void>|undefined;
      let failure:unknown;
      console.log('直接输入新任务。用“查看”“查看 A-001”“更新 A-001 补充要求”“暂停 A-001”“继续 A-001”或“取消 A-001”跟进。输入“退出”关闭。');
      try {
        if (runQueue) {
          background = serve(config, store, quit.signal, false, (task) => {
            console.log();
            full(task);
            input.prompt(true);
          }, undefined, peer).catch((error) => {
            failure = error;
            input.close();
          });
        }
        input.setPrompt('Super-agent > ');
        input.prompt();
        for await (const raw of input) {
          const inputLine = raw.trim();
          if (inputLine === '退出') break;
          input.prompt();
          if (!inputLine) continue;
          const [verb, taskId, ...rest] = inputLine.split(/\s+/);
          const selected = Object.keys(taskVerbs).find((name) => taskVerbs[name] === verb);
          try {
            if (verb === '查看') showStatus(taskId, full, lines);
            else if (selected) action(selected, taskId, rest, full);
            else if (verb === '记住') note([taskId, ...rest].filter(Boolean).join(' '));
            else line(apply('submit', { text: inputLine }) as AgentTask);
          } catch (error) { console.error((error as CliError).message); }
        }
      } finally {
        input.close();
        quit.abort();
        await background;
      }
      if (failure) throw failure;
    } else if (command === 'serve' || command === 'watchdog') {
      const controller = command === 'watchdog' ? new Controller(config, store, null) : null;
      if (controller && !values.follow) return print({ controller: controller.watchdog(), notices: store.history(null, 15) });
      const supervisor = randomUUID();
      if (controller && !store.claimWatchdog(supervisor)) return print({alreadySupervised:true});
      const quit = new AbortController();
      const stop = () => quit.abort();
      process.on('SIGINT', stop).on('SIGTERM', stop);
      const parentMessage = (message:unknown) => { if (message === 'stop') stop(); };
      if (process.send) process.on('message', parentMessage).once('disconnect', stop);
      const slot = new SupervisorChild();
      let nextRestart = 0;
      let staleChild:(ControllerStatus&{since:number;requested?:boolean})|undefined;
      try {
        if (!controller) return await serve(config, store, quit.signal, values.once, undefined, values.ticket, peer);
        await poll(() => {
          if (!store.renewWatchdog(supervisor)) return stop();
          const status = controller.watchdog();
          const child = slot.current;
          if (child && child.pid === status?.pid && Date.now() - Date.parse(status!.heartbeat) > config.staleMs) {
            // Only request a drain from our own child, never signal a PID from the database.
            // Busy or wedged processes remain visible for operator review.
            if (staleChild?.owner !== status!.owner || staleChild!.heartbeat !== status!.heartbeat) {
              staleChild = { ...status!, since: Date.now() };
            } else if (child.connected && Date.now() - staleChild!.since >= 15000 && !staleChild!.requested &&
                       !patrolSnapshot(config, new Set()).active.length) {
              staleChild!.requested = true;
              child.send('stop', () => {});
            }
          } else staleChild = undefined;
          if (!values.recover || child || Date.now() < nextRestart || controllerAlive(status)) return;
          slot.restart(store,supervisor,controllerAlive,
            ticket => {
              const child = fork(entryPath, ['serve','--config',configPath,'--ticket',ticket],
                {stdio:['ignore','inherit','inherit','ipc']});
              if (peer) {
                try { bindReceiverChild(child, store, peer); }
                catch (error) { child.disconnect(); throw error; }
              }
              return child;
            },
            error=>console.error((error as CliError).message));
          nextRestart=Date.now()+15000;
        }, config.pollMs, quit.signal, values.once);
      } finally {
        if (slot.current?.connected) slot.current.send('stop', () => {});
        if (controller) store.releaseWatchdog(supervisor);
        process.off('SIGINT', stop).off('SIGTERM', stop);
        process.off('message', parentMessage).off('disconnect', stop);
      }
    } else { throw new Error(`不认识命令 ${command}。使用 help 查看命令。`); }
  }, command === 'serve' || command === 'run' || (command === 'watchdog' && values.follow && values.recover));
}

if (process.argv[1] && resolve(process.argv[1]) === entryPath) {
  main().catch((error) => {
    console.error((error as CliError).message);
    process.exitCode = 1;
  });
}
