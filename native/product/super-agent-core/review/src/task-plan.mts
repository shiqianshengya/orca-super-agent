type Intensity='low'|'medium'|'high';
type Acceptance={id:string;text:string};
type RawChild={key?:unknown;goal?:unknown;readOnly?:unknown;intensity?:unknown;workspaceFrom?:unknown;dependsOn?:unknown;acceptance?:unknown};
type RawPlan={goal?:unknown;constraints?:unknown;tasks?:unknown};
type ChildPlan={key:string;goal:string;readOnly:boolean;intensity:Intensity;workspaceFrom:string|undefined;dependsOn:string[];acceptance:Acceptance[]};
type Plan={goal:string;constraints:string;tasks:ChildPlan[]};
type EffortWorker={effort?:string|undefined;effortLevels?:Partial<Record<'hard'|'complex'|'routine',string>>|undefined};
type EffortTask={version:number;intensity?:string|undefined};
type EffortDecision={routing?:{signals?:{signal:string}[]}};
type EffortPayload={version?:number|undefined;quota?:unknown;checks?:{status?:string|undefined;details?:string|undefined}[]|undefined;question?:unknown;outcome?:string|undefined;files?:unknown[]|undefined;effort?:string|undefined};
type History={kind:string;payload:EffortPayload};
type Job={durationMs:number;writes?:string[]};
const prefix = 'SUPER_AGENT_PLAN\n';
const keyPattern = /^[a-z][a-z0-9-]{0,23}$/;

function bounded(value:unknown, max:number, label:string):string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`无效的${label}。`);
  return value.trim();
}

export function parseTaskPlan(input:string):Plan|null {
  const normalized = input.replace(/^SUPER_AGENT_PLAN\r\n/, prefix);
  return normalized.startsWith(prefix) ? normalizeTaskPlan(JSON.parse(normalized.slice(prefix.length))) : null;
}

function normalizeTaskPlan(value:RawPlan):Plan {
  const goal = bounded(value?.goal, 5000, '总任务目标');
  const constraints = value.constraints === undefined || value.constraints === ''
    ? '' : bounded(value.constraints, 1800, '共同约束');
  if (!Array.isArray(value.tasks) || value.tasks.length < 2 || value.tasks.length > 6) {
    throw new Error('计划需要 2 到 6 个子任务。');
  }
  const tasks = value.tasks.map((child:RawChild|undefined|null):ChildPlan => {
    const { key, goal, readOnly, intensity, workspaceFrom, dependsOn, acceptance } = child ?? {};
    if (typeof key !== 'string' || !keyPattern.test(key) || typeof readOnly !== 'boolean' || !([ 'low', 'medium', 'high' ] as readonly unknown[]).includes(intensity) ||
        !Array.isArray(acceptance) || !acceptance.length || acceptance.length > 6 ||
        !Array.isArray(dependsOn) || dependsOn.some((key) => typeof key !== 'string') ||
        (workspaceFrom !== undefined && !dependsOn.includes(workspaceFrom))) {
      throw new Error('子任务需要有效的编号、读写范围、强度、前置项和验收条件。');
    }
    return {
      key, goal: bounded(goal, 2500, '子任务目标'), readOnly, intensity:intensity as Intensity, workspaceFrom:workspaceFrom as string|undefined,
      dependsOn: [...new Set<string>(dependsOn)],
      acceptance: acceptance.map((check, index) => ({ id: `C${index + 1}`, text: bounded(check, 450, '验收条件') })),
    };
  });
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  if (byKey.size !== tasks.length) throw new Error('子任务编号不能重复。');
  const ordered = new Set<string>();
  const visit = (key:string, seen:Set<string>):void => {
    if (ordered.has(key)) return;
    if (!byKey.has(key) || seen.has(key)) throw new Error('子任务存在无效依赖或循环依赖。');
    const path = new Set(seen).add(key);
    for (const dependency of byKey.get(key)!.dependsOn) visit(dependency, path);
    ordered.add(key);
  };
  for (const { key } of tasks) visit(key, new Set());
  return { goal, constraints, tasks: [...ordered].map((key) => byKey.get(key)!) };
}

export function inferTaskPlan(input:string):Plan|null {
  const sections = /目标与范围[^\n]*[：:]\s*\r?\n([\s\S]+?)\r?\n\s*约束[：:]\s*\r?\n([\s\S]+?)\r?\n\s*验收标准[：:]\s*\r?\n([\s\S]+)$/u.exec(input);
  if (!sections || /\b(?:SSH|scp|rsync|token|GitHub|https?:)\b|凭据|云助手|上传到|发布到/i.test(input)) return null;
  const items = [...sections[1]!.matchAll(/^\s*\d+[.)、]\s*(.+)$/gm)].map((item) => item[1]!.trim());
  const checks = [...sections[3]!.matchAll(/^\s*[-*]\s+(.+)$/gm)].map((item) => item[1]!.trim());
  if (items.length < 2 || items.length > 6 || items.length !== checks.length ||
      items.some((item) => item.length > 900) || checks.some((check) => check.length > 450) || sections[2]!.length > 1800) return null;
  const tasks = items.map((goal, i) => {
    const readOnly = /^(?:最终|给出|检查|核对|核实|查验|确认|读取|审查|验证|在.*(?:中找到|读取))/.test(goal) &&
      !/新增|写入|修改|实现|删除|提交代码/.test(goal);
    const dependsOn = /^(?:最终|汇总|随后|再根据|根据前|依赖前|在.{0,20}完成后)/.test(goal)
      ? Array.from({ length: i }, (_, earlier) => `step-${earlier + 1}`) : [];
    return { key: `step-${i + 1}`, goal, readOnly, intensity: 'low', acceptance: [checks[i]], dependsOn };
  });
  if (tasks.filter((item) => !item.readOnly).length > 1) return null;
  // Only independently scoped steps and an optional final report are inferred here.
  return normalizeTaskPlan({ goal: input.split(/\r?\n/, 1)[0], constraints: sections[2]!.trim(), tasks });
}

export function effortFor(worker:EffortWorker, task:EffortTask, decision:EffortDecision, history:History[]) {
  if (!worker.effortLevels) return { effort: worker.effort, reason: '使用该 Worker 的固定档位' };
  const reports = history.filter(({ kind, payload }) => kind === 'worker_report' && payload.version === task.version && !payload.quota);
  const latest = reports.at(-1)?.payload;
  const failedChecks = latest?.checks?.some((check) => check.status === 'failed' && check.details?.trim());
  const difficult = task.intensity === 'high' || decision.routing?.signals?.some(({ signal }) => signal === 'complexity');
  const failedWithEvidence = latest && !latest.question &&
    (failedChecks || (latest.outcome === 'failed' && latest.files?.length! > 0));
  const level = failedWithEvidence && (difficult || latest.effort === 'high' || reports.filter(({ payload }) => payload.outcome === 'failed').length >= 2)
    ? 'hard' : difficult || failedWithEvidence ? 'complex' : 'routine';
  return {
    effort: worker.effortLevels[level] ?? worker.effort,
    reason: { hard: '已有可定位的失败证据且任务难度较高', complex: '任务较复杂或已有失败证据', routine: '常规任务或先做低成本调查' }[level],
  };
}

// A narrow grammar keeps the original clauses as acceptance. No guessed writes or budgets.
export function independentChecks(input:string):Plan|null {
  const match = /^(?:请)?(?:分别|并行)(?:只读)?[：:\s]*(.+)$/us.exec(input.trim());
  if (!match || /然后|再根据|之后|先|依赖|仅限|不得|禁止|不要|修改|删除|写入|凭据|密钥|部署|上传|下载|执行|安装|提交|https?:|ssh|github|token/i.test(input)) return null;
  const parts = match[1]!.split(/[；;\n]/u).map(x => x.trim());
  if (parts.length < 2 || parts.length > 6 || parts.some(x => x.length > 450 ||
      !/^(核对|验证|检查|审查|查验|比对|分析)/.test(x))) return null;
  const paths = parts.map(part => part.match(/[\w./-]+\.[a-z0-9]+/gi)?.map(x => x.toLowerCase()) ?? []);
  if (paths.some(list => list.length !== 1) || new Set(paths.flat()).size !== parts.length) return null;
  return normalizeTaskPlan({goal:input, constraints:'只读核对指定文件，不修改源文件。', tasks: parts.map((goal,i) =>
    ({key:'check-'+i,readOnly:true,goal,acceptance:[goal],intensity:'low',dependsOn:[]}))});
}

// Estimate savings on a two-seat schedule; sharing a write target forces serial execution.
export function teamSize(jobs:Job[], overheadMs:number):number {
  if (!Number.isFinite(overheadMs) || overheadMs < 0 || jobs.length < 2 ||
      jobs.some(job => !Number.isFinite(job.durationMs) || job.durationMs <= 0)) return 1;
  const slots:[number,number] = [0,0], writes = new Set<string>();
  for (const job of [...jobs].sort((a,b) => b.durationMs-a.durationMs)) {
    for (const path of job.writes ?? []) {
      const key = path.replaceAll('\\','/').toLowerCase();
      if (writes.has(key)) return 1;
      writes.add(key);
    }
    slots[slots[0] <= slots[1] ? 0 : 1] += job.durationMs;
  }
  return Math.min(...slots) > overheadMs ? 2 : 1;
}
