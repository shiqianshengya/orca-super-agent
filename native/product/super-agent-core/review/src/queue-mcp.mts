import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { loadConfig,type AgentTask,type AgentStore } from './agent.mjs';
import { Store } from './controller.mjs';
import { taskCommand } from './task-commands.mjs';
import { taskQuestion } from './worker-report.mjs';

const target = process.argv[2];
const taskIdPattern = /^A-[0-9]+(?:\.[0-9]+)?$/i;
const taskId = { type: 'string', pattern: taskIdPattern.source };
const brief = { type: 'string', minLength: 1, maxLength: 12000 };
const requiresGitHub = { type: 'boolean', description: '仅在当前用户请求规划了需要 GitHub 仓库的具体交付时设为 true，例如要求建仓或交付 PR。仅提到 GitHub 或纯本地工作时省略。' };
const tool = (operation:string, description:string, properties:Record<string,{type:string;pattern?:string;minLength?:number;maxLength?:number;minimum?:number;description?:string}>, { required = Object.keys(properties), raw = false }:{required?:string[];raw?:boolean} = {}) => ({
  operation, raw, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
});
const commands = {
  submit_task: tool('submit', '提交任务。多子任务时 goal 使用 SUPER_AGENT_PLAN 加换行及 JSON。重试沿用同一个 requestId 和原内容。',
    { goal: brief, requiresGitHub, requestId: { type: 'string', pattern: '^[A-Za-z0-9:_-]{8,100}$' } }, { required: ['goal'] }),
  task_status: tool('status', '查看一个已有任务或列出近期任务。', { taskId }, { required: [] }),
  task_handoff: tool('handoff', '读取任务当前版本的交接记录、成果引用和项目决定。', { taskId }, { raw: true }),
  project_memory: tool('memory', '读取项目决定及其来源记录。', {}, { raw: true }),
  update_task: tool('update', '修改已有任务的要求并生成新版本。回答 Worker 的现有问题请用 answer_task。',
    { taskId, instruction: brief, requiresGitHub }, { required: ['taskId', 'instruction'] }),
  answer_task: tool('answer', '提交用户对当前问题的答复。先查 task_status 获取问题编号和任务版本。保留原工作区与验收条件。',
    { taskId, version: { type: 'integer', minimum: 1 }, questionId: { type: 'string', pattern: '^v[0-9]+-r[0-9]+$' },
      answer: { ...brief, maxLength: 1200 } }, { raw: true }),
  cancel_task: tool('cancel', '请求取消现有任务。可能仍在等待实际停止确认。', { taskId }),
  pause_task: tool('pause', '暂停任务及其子任务的新派工。已启动的当前轮仍会结束并保存回执。', { taskId }),
  resume_task: tool('unpause', '解除用户暂停。已暂停子任务的独立暂停和前置依赖仍有效。', { taskId }),
};
const tools = Object.entries(commands).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema }));

function summary(task:AgentTask, store:AgentStore, includeChildren = true):Record<string,unknown> {
  return {
    id: task.id, goal: task.goal, version: task.version, state: task.state, phase: task.phase, pausedBy: store.pausedBy(task),
    worker: task.workerId, detail: task.detail, result: task.result, githubRepo: task.githubRepo,
    workerReceipt: task.workerReceipt, question: taskQuestion(task) ?? undefined,
    model: task.run?.effectiveModel ?? task.model, effort: task.run?.effectiveEffort ?? task.effort,
    session: task.run?.sessionId, worktree: task.worktreePath,
    preview: task.preview?.url,
    dependencies: task.dependencies, acceptance: task.acceptance,
    waitingFor: task.state === 'queued' && task.dependencies
      ? task.dependencies.filter((id) => store.get(id).state !== 'completed') : undefined,
    children: includeChildren && task.childIds ? task.childIds.map((id) => summary(store.get(id), store, false)) : undefined,
  };
}

function call(name:unknown, args:Record<string,unknown>) {
  const spec = typeof name === 'string' && Object.hasOwn(commands, name) && commands[name as keyof typeof commands];
  if (!spec || !args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some((key) => !Object.hasOwn(spec.inputSchema.properties, key)) ||
      spec.inputSchema.required.some((key) => key === 'version' ? !Number.isSafeInteger(args[key]) || (args[key] as number) < 1 :
        typeof args[key] !== 'string' || !(args[key] as string).trim()) ||
      (args.requiresGitHub !== undefined && typeof args.requiresGitHub !== 'boolean') ||
      (args.taskId !== undefined && (typeof args.taskId !== 'string' || !taskIdPattern.test(args.taskId)))) {
    throw new Error('工具参数无效。');
  }
  const config = loadConfig(readFileSync(target!, 'utf8').replace(/^\uFEFF/, '').trim());
  return Store.using(config, (store:AgentStore) => {
    const result:unknown = taskCommand(store, config, spec.operation, { ...args, id: args.taskId as string|undefined, recentRoots: true,
      text: (args.goal ?? args.instruction ?? args.answer) as string|undefined });
    if (spec.operation === 'status') return { project: config.projectPath,
      tasks: (args.taskId ? [result as AgentTask] : result as AgentTask[]).map((task) => summary(task, store)) };
    return spec.raw ? result : summary(result as AgentTask, store);
  });
}

type Message={id?:unknown;method?:string;params?:{protocolVersion?:string;name?:unknown;arguments?:Record<string,unknown>}};
async function handle(message:Message) {
  switch (message.method) {
    case 'initialize':
      return { protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18'].includes(message.params?.protocolVersion!)
        ? message.params!.protocolVersion : '2025-03-26', capabilities: { tools: {} },
      serverInfo: { name: 'super-agent-queue', version: '1.0.0' } };
    case 'ping': return {};
    case 'tools/list': return { tools };
    case 'tools/call': {
      const reply = (text:string, isError?:boolean) => ({ isError, content: [{ type: 'text', text }] });
      try { return reply(JSON.stringify(await call(message.params?.name, message.params?.arguments ?? {}))); }
      catch (error) { return reply(String((error as {message:unknown}).message).slice(0, 500), true); }
    }
    default: throw new Error('Method not found');
  }
}

const input = createInterface({ input: process.stdin });
for await (const line of input) {
  let message:Message;
  try { message = JSON.parse(line); }
  catch { continue; }
  if (!message || message.id === undefined) continue;
  let reply;
  try { reply = { result: await handle(message) }; }
  catch { reply = { error: { code: -32601, message: 'Method not found' } }; }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply }) + '\n');
}
