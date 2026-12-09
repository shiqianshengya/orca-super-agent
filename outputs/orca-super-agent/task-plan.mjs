const prefix = 'SUPER_AGENT_PLAN\n';
const keyPattern = /^[a-z][a-z0-9-]{0,23}$/;

function bounded(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`无效的${label}。`);
  return value.trim();
}

export function parseTaskPlan(input) {
  const normalized = input.replace(/^SUPER_AGENT_PLAN\r\n/, prefix);
  if (!normalized.startsWith(prefix)) return null;
  const value = JSON.parse(normalized.slice(prefix.length));
  const goal = bounded(value?.goal, 5000, '总任务目标');
  const constraints = value.constraints === undefined || value.constraints === ''
    ? '' : bounded(value.constraints, 1800, '共同约束');
  if (!Array.isArray(value.tasks) || value.tasks.length < 2 || value.tasks.length > 6) {
    throw new Error('计划需要 2 到 6 个子任务。');
  }
  const tasks = value.tasks.map((child) => {
    if (!keyPattern.test(child?.key ?? '') || typeof child.readOnly !== 'boolean' ||
        !['low', 'medium', 'high'].includes(child.intensity) ||
        !Array.isArray(child.acceptance) || !child.acceptance.length || child.acceptance.length > 6 ||
        !Array.isArray(child.dependsOn) || child.dependsOn.some((key) => typeof key !== 'string') ||
        (child.workspaceFrom !== undefined && !child.dependsOn.includes(child.workspaceFrom))) {
      throw new Error('子任务需要有效的编号、读写范围、强度、前置项和验收条件。');
    }
    return {
      key: child.key,
      goal: bounded(child.goal, 2500, '子任务目标'),
      readOnly: child.readOnly,
      intensity: child.intensity,
      workspaceFrom: child.workspaceFrom,
      dependsOn: [...new Set(child.dependsOn)],
      acceptance: child.acceptance.map((check, index) => ({ id: `C${index + 1}`, text: bounded(check, 450, '验收条件') })),
    };
  });
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  if (byKey.size !== tasks.length) throw new Error('子任务编号不能重复。');
  const ordered = new Set();
  const visit = (key, seen) => {
    if (ordered.has(key)) return;
    if (!byKey.has(key) || seen.has(key)) throw new Error('子任务存在无效依赖或循环依赖。');
    const path = new Set(seen).add(key);
    for (const dependency of byKey.get(key).dependsOn) visit(dependency, path);
    ordered.add(key);
  };
  for (const { key } of tasks) visit(key, new Set());
  return { goal, constraints, tasks: [...ordered].map((key) => byKey.get(key)) };
}

export function inferTaskPlan(input) {
  const sections = /目标与范围[^\n]*[：:]\s*\r?\n([\s\S]+?)\r?\n\s*约束[：:]\s*\r?\n([\s\S]+?)\r?\n\s*验收标准[：:]\s*\r?\n([\s\S]+)$/u.exec(input);
  if (!sections || /\b(?:SSH|scp|rsync|token|GitHub|https?:)\b|凭据|云助手|上传到|发布到/i.test(input)) return null;
  const items = [...sections[1].matchAll(/^\s*\d+[.)、]\s*(.+)$/gm)].map((item) => item[1].trim());
  const checks = [...sections[3].matchAll(/^\s*[-*]\s+(.+)$/gm)].map((item) => item[1].trim());
  if (items.length < 2 || items.length > 6 || items.length !== checks.length ||
      items.some((item) => item.length > 900) || checks.some((check) => check.length > 450) || sections[2].length > 1800) return null;
  const earlier = [];
  const tasks = items.map((goal, i) => {
    const key = `step-${i + 1}`;
    const readOnly = /^(?:最终|给出|检查|核对|核实|查验|确认|读取|审查|验证|在.*(?:中找到|读取))/.test(goal) &&
      !/新增|写入|修改|实现|删除|提交代码/.test(goal);
    const dependsOn = earlier.length && /^(?:最终|汇总|随后|再根据|根据前|依赖前|在.{0,20}完成后)/.test(goal)
      ? [...earlier] : [];
    earlier.push(key);
    return { key, goal, readOnly, intensity: 'low', acceptance: [checks[i]], dependsOn };
  });
  if (tasks.filter((item) => !item.readOnly).length > 1) return null;
  // Only independently scoped steps and an optional final report are inferred here.
  return parseTaskPlan(prefix + JSON.stringify({ goal: input.split(/\r?\n/, 1)[0], constraints: sections[2].trim(), tasks }));
}

export function effortFor(worker, task, decision, history) {
  if (!worker.effortLevels) return { effort: worker.effort, reason: '使用该 Worker 的固定档位' };
  const reports = history.filter(({ kind, payload }) => kind === 'worker_report' && payload.version === task.version && !payload.quota)
    .map(({ payload }) => payload);
  const latest = reports.at(-1);
  const failedChecks = latest?.checks?.some((check) => check.status === 'failed' && check.details?.trim());
  const difficult = task.intensity === 'high' || decision.routing?.signals?.some(({ signal }) => signal === 'complexity');
  const failedWithEvidence = latest && !latest.question &&
    (failedChecks || (latest.outcome === 'failed' && latest.files?.length > 0));
  const level = failedWithEvidence && (difficult || latest.effort === 'high' || reports.filter((report) => report.outcome === 'failed').length >= 2)
    ? 'hard' : difficult || failedWithEvidence ? 'complex' : 'routine';
  return {
    effort: worker.effortLevels[level] ?? worker.effort,
    reason: { hard: '已有可定位的失败证据且任务难度较高', complex: '任务较复杂或已有失败证据', routine: '常规任务或先做低成本调查' }[level],
  };
}
