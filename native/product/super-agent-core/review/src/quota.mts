type Worker = {id:string;family?:string|undefined;agent?:string|undefined;model?:string|null|undefined};
export type Budget = {dailyUnits:number;taskUnits:number;defaultUnits:number;workerUnits?:Record<string,number>|null;mode?:string|null;rootUnits?:number|null;reviewPercent?:number|null;routerUnits?:number|null};
type Args = (string|number|null)[];
type LedgerStatement = {get(...args:Args):unknown;all(...args:Args):unknown[]};
type BudgetStore = {statement(query:string):LedgerStatement};
type UsageField = 'inputTokens'|'outputTokens'|'cachedTokens'|'costMicros';
export { isProviderRejection, isStandaloneQuota, isQuotaError } from './policy-decisions.mjs';
export function providerFor(worker:Partial<Worker>|null|undefined) {
  return worker?.family || (worker?.agent === 'antigravity' ? 'gemini' : worker?.agent);
}

export function normalizeBudget<T extends Budget>(budget:T|null|undefined):T|null {
  if (budget == null) return null;
  if (!(['dailyUnits', 'taskUnits', 'defaultUnits'] as const).every((key) =>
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

export function budgetQuote(store:BudgetStore, budget:Budget|null|undefined, taskId:string, worker:Worker, effort:string|null|undefined, date = new Date(), phase?:string) {
  if (!budget) return null;
  const rootId = taskId.split('.')[0]!;
  const { daily, task, root } = store.statement(`
    WITH charges AS (SELECT task_id,at,json_extract(payload,'$.units') AS units
       FROM events WHERE kind='budget_reserved')
    SELECT coalesce(sum(units) FILTER(WHERE substr(at,1,10)=?),0) daily,
      coalesce(sum(units) FILTER(WHERE task_id=?),0) task,
      coalesce(sum(units) FILTER(WHERE task_id=? OR task_id GLOB ?),0) root FROM charges
  `).get(date.toISOString().slice(0,10),taskId,rootId,rootId+'.*') as {daily:number;task:number;root:number};
  const rows = store.statement(`
    SELECT report.task_id, report.at, report.payload FROM events report
    WHERE kind = 'worker_report' AND json_extract(payload,'$.workerId') = ?
      AND json_extract(payload,'$.effort') IS ? AND json_extract(payload,'$.model') IS ?
      AND NOT COALESCE(json_extract(payload,'$.quota'), 0)
      AND NOT COALESCE(json_extract(payload,'$.late'), 0)
    ORDER BY seq DESC LIMIT 20
  `).all(worker.id, effort ?? null, worker.model ?? null) as {task_id:string;at:string;payload:string}[];
  const minutes:number[] = [];
  const attempts = new Set();
  const launch = store.statement(`
    SELECT at FROM events WHERE kind = 'launched' AND task_id = ?
      AND json_extract(payload,'$.attempt') = ? AND json_extract(payload,'$.version') = ?
    ORDER BY seq DESC LIMIT 1
  `);
  for (const row of rows) {
    const { attempt, version } = JSON.parse(row.payload) as {attempt:number;version:number};
    const key = JSON.stringify([row.task_id, version, attempt]);
    if (attempts.has(key) || !Number.isSafeInteger(attempt) || !Number.isSafeInteger(version)) continue;
    attempts.add(key);
    const start = launch.get(row.task_id, attempt, version) as {at:string}|undefined;
    const duration = Date.parse(row.at) - Date.parse(start?.at as string);
    if (duration >= 0) minutes.push(Math.max(1, Math.ceil(duration / 60000)));
  }
  const rate = budget.workerUnits && Object.hasOwn(budget.workerUnits, worker.id)
    ? budget.workerUnits[worker.id]! : budget.defaultUnits;
  const projectedMinutes = minutes.length ? Math.ceil(minutes.reduce((sum, value) => sum + value, 0) / minutes.length) : 1;
  const units = phase === 'router' ? budget.routerUnits! : Math.min(Number.MAX_SAFE_INTEGER, projectedMinutes * rate);
  const reserve = phase === 'verify' ? 0 : Math.ceil((budget.rootUnits ?? 0)*(budget.reviewPercent ?? 20)/100);
  const wouldBlock = units > budget.dailyUnits-daily || units > budget.taskUnits-task ||
    (budget.rootUnits != null && units > budget.rootUnits-root-reserve);
  return { units, samples: minutes.length, daily, task, root, rootId, reserve, phase, wouldBlock,
    blocked: budget.mode !== 'shadow' && wouldBlock };
}

export function providerUsage(usage:unknown) {
  const values:Partial<Record<UsageField,number>> = {};
  for (const name of ['inputTokens','outputTokens','cachedTokens','costMicros'] as const) {
    if (Number.isSafeInteger((usage as Partial<Record<UsageField,number>>|null|undefined)?.[name]) && (usage as Partial<Record<UsageField,number>>)[name]!>=0) values[name]=(usage as Partial<Record<UsageField,number>>)[name]!;
  }
  return Object.keys(values).length ? values : undefined;
}
