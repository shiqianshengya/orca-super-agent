export function isProviderRejection(value) {
  return typeof value === 'string' && /^(?:Internal error: turn failed: )?(?:user sensitive words detected:|请求触发内容安全策略（[^）\r\n]+），已被拦截。)/i.test(value);
}

export function isStandaloneQuota(value) {
  return typeof value === 'string' && /^(?:RESOURCE_EXHAUSTED|insufficient_quota|quota exceeded|模型额度不足)[.。]?$/i.test(value.trim());
}

// Free-text matching is for provider errors, never task reports or progress notes.
export function isQuotaError(value) {
  return typeof value === 'string' && !isProviderRejection(value) &&
    /usage[_ -]?limit[_ -]?reached|hit (?:its|your|the) usage limit|RESOURCE_EXHAUSTED|insufficient[_ -]quota|(?:quota|credits?|usage limit).{0,45}(?:exceed|exhaust|reach|deplet|limit|0 remaining)|(?:exceed|exhaust|deplet).{0,25}(?:quota|credits?)|额度不足|额度已用完|额度耗尽|超出.{0,12}配额|配额不足/i.test(value);
}

export function providerFor(worker) {
  return worker?.family || (worker?.agent === 'antigravity' ? 'gemini' : worker?.agent);
}

export function normalizeBudget(budget) {
  if (budget == null) return null;
  if (!['dailyUnits', 'taskUnits', 'defaultUnits'].every((key) =>
    Number.isSafeInteger(budget[key]) && budget[key] > 0) ||
    (budget.workerUnits != null && (typeof budget.workerUnits !== 'object' ||
      Array.isArray(budget.workerUnits) || Object.values(budget.workerUnits).some((value) =>
        !Number.isSafeInteger(value) || value <= 0)))) {
    throw new Error('modelBudget requires positive integer dailyUnits, taskUnits, defaultUnits and worker rates.');
  }
  if ((budget.mode != null && !['shadow','enforce'].includes(budget.mode)) ||
      (budget.rootUnits != null && (!Number.isSafeInteger(budget.rootUnits) || budget.rootUnits < 1)) ||
      (budget.reviewPercent != null && (!Number.isInteger(budget.reviewPercent) || budget.reviewPercent < 0 || budget.reviewPercent >= 100)) ||
      (budget.routerUnits != null && (!Number.isSafeInteger(budget.routerUnits) || budget.routerUnits < 1))) throw Error('Invalid budget limits');
  return budget;
}

export function budgetQuote(store, budget, taskId, worker, effort, date = new Date(), phase) {
  if (!budget) return null;
  const rootId = taskId.split('.')[0];
  const { daily, task, root } = store.statement(`
    WITH charges AS (SELECT task_id,at,json_extract(payload,'$.units') AS units
       FROM events WHERE kind='budget_reserved')
    SELECT coalesce(sum(units) FILTER(WHERE substr(at,1,10)=?),0) daily,
      coalesce(sum(units) FILTER(WHERE task_id=?),0) task,
      coalesce(sum(units) FILTER(WHERE task_id=? OR task_id GLOB ?),0) root FROM charges
  `).get(date.toISOString().slice(0,10),taskId,rootId,rootId+'.*');
  const rows = store.statement(`
    SELECT report.task_id, report.at, report.payload FROM events report
    WHERE kind = 'worker_report' AND json_extract(payload,'$.workerId') = ?
      AND json_extract(payload,'$.effort') IS ? AND json_extract(payload,'$.model') IS ?
      AND NOT COALESCE(json_extract(payload,'$.quota'), 0)
      AND NOT COALESCE(json_extract(payload,'$.late'), 0)
    ORDER BY seq DESC LIMIT 20
  `).all(worker.id, effort ?? null, worker.model ?? null);
  const minutes = [];
  const attempts = new Set();
  const launch = store.statement(`
    SELECT at FROM events WHERE kind = 'launched' AND task_id = ?
      AND json_extract(payload,'$.attempt') = ? AND json_extract(payload,'$.version') = ?
    ORDER BY seq DESC LIMIT 1
  `);
  for (const row of rows) {
    const { attempt, version } = JSON.parse(row.payload);
    const key = JSON.stringify([row.task_id, version, attempt]);
    if (attempts.has(key) || !Number.isSafeInteger(attempt) || !Number.isSafeInteger(version)) continue;
    attempts.add(key);
    const start = launch.get(row.task_id, attempt, version);
    const duration = Date.parse(row.at) - Date.parse(start?.at);
    if (duration >= 0) minutes.push(Math.max(1, Math.ceil(duration / 60000)));
  }
  const rate = budget.workerUnits && Object.hasOwn(budget.workerUnits, worker.id)
    ? budget.workerUnits[worker.id] : budget.defaultUnits;
  const projectedMinutes = minutes.length ? Math.ceil(minutes.reduce((sum, value) => sum + value, 0) / minutes.length) : 1;
  const units = phase === 'router' ? budget.routerUnits : Math.min(Number.MAX_SAFE_INTEGER, projectedMinutes * rate);
  const reserve = phase === 'verify' ? 0 : Math.ceil((budget.rootUnits ?? 0)*(budget.reviewPercent ?? 20)/100);
  const wouldBlock = units > budget.dailyUnits-daily || units > budget.taskUnits-task ||
    (budget.rootUnits != null && units > budget.rootUnits-root-reserve);
  return { units, samples: minutes.length, daily, task, root, rootId, reserve, phase, wouldBlock,
    blocked: budget.mode !== 'shadow' && wouldBlock };
}

export function providerUsage(usage) {
  const values = {};
  for (const name of ['inputTokens','outputTokens','cachedTokens','costMicros']) {
    if (Number.isSafeInteger(usage?.[name]) && usage[name]>=0) values[name]=usage[name];
  }
  return Object.keys(values).length ? values : undefined;
}
