export function isQuotaError(value) {
  return typeof value === 'string' &&
    /RESOURCE_EXHAUSTED|insufficient[_ -]quota|(?:quota|credits?|usage limit).{0,45}(?:exceed|exhaust|reach|deplet|limit|0 remaining)|(?:exceed|exhaust|deplet).{0,25}(?:quota|credits?)|额度不足|额度已用完|额度耗尽|超出.{0,12}配额|配额不足/i.test(value);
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
  return budget;
}

export function budgetQuote(store, budget, taskId, worker, effort, date = new Date()) {
  if (!budget) return null;
  const { daily, task } = store.statement(`
    SELECT COALESCE(SUM(CASE WHEN substr(at,1,10) = ? THEN json_extract(payload,'$.units') END), 0) AS daily,
           COALESCE(SUM(CASE WHEN task_id = ? THEN json_extract(payload,'$.units') END), 0) AS task
    FROM events WHERE kind = 'budget_reserved'
  `).get(date.toISOString().slice(0, 10), taskId);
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
  const units = Math.min(Number.MAX_SAFE_INTEGER, projectedMinutes * rate);
  return { units, samples: minutes.length, daily, task,
    blocked: units > budget.dailyUnits - daily || units > budget.taskUnits - task };
}
