import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from '../outputs/orca-super-agent/router.mjs';

const identity = ({ id, version }) => JSON.stringify([id, version]);
const roles = ['investigate', 'implement', 'verify'];

export async function replayRouting({ workers, training, cases }) {
  if (!Array.isArray(workers) || !workers.length || !Array.isArray(training) || !Array.isArray(cases) ||
      !cases.length || cases.some(({ task }) => !task?.id || !Number.isSafeInteger(task.version) ||
        !task.acceptance?.length || task.acceptance.some(({ id, text }) => !id || !text) ||
        new Set(task.acceptance.map(({ id }) => id)).size !== task.acceptance.length)) {
    throw new Error('回放需要模型池、训练样本和带固定验收项的独立验证任务。');
  }
  const heldOut = new Set(cases.map(({ task }) => identity(task)));
  if (heldOut.size !== cases.length) throw new Error('同一任务版本只允许进入验证集一次。');
  const feedback = Object.fromEntries(roles.map((phase) => [phase, Object.create(null)]));
  const seen = new Set();
  for (const sample of training) {
    const key = JSON.stringify([sample.taskId, sample.version, sample.attempt]);
    if (!sample.taskId || !Number.isSafeInteger(sample.version) || !Number.isSafeInteger(sample.attempt) ||
        !roles.includes(sample.phase) || !workers.some(({ id }) => id === sample.workerId) ||
        !['independent_review', 'human_acceptance'].includes(sample.method) ||
        !sample.evidenceRef || typeof sample.passed !== 'boolean' || seen.has(key) ||
        heldOut.has(identity({ id: sample.taskId, version: sample.version }))) {
      throw new Error('训练样本需要唯一的任务轮次和独立核验出处，并与验证集分开。');
    }
    seen.add(key);
    const score = feedback[sample.phase][sample.workerId] ??= { samples: 0, passed: 0 };
    score.samples++;
    score.passed += Number(sample.passed);
  }

  function evaluate(task, outcomes, decision) {
    const rows = outcomes.filter(({ workerId, phase, version }) =>
      workerId === decision.workerId && phase === decision.phase && version === task.version);
    const [row] = rows;
    if (!decision.workerId || rows.length !== 1 || !row.evidenceRef || !Number.isFinite(row.ms) || row.ms < 0 ||
        !['independent_review', 'human_acceptance'].includes(row.method) ||
        JSON.stringify(row.acceptance) !== JSON.stringify(task.acceptance) ||
        !Array.isArray(row.checks) || row.checks.length !== task.acceptance.length) return null;
    const checks = new Map(row.checks.map(({ id, status }) => [id, status]));
    if (!task.acceptance.every(({ id }) => ['passed', 'failed'].includes(checks.get(id)))) return null;
    return { passed: task.acceptance.every(({ id }) => checks.get(id) === 'passed'), ms: row.ms };
  }

  const comparisons = [];
  for (const { task, history = [], evidence, outcomes = [] } of cases) {
    const input = { task, workers, history, evidence, feedback };
    const baseline = await decide({ ...input, config: { adaptiveRouting: 'disabled' } });
    const candidate = await decide({ ...input, config: { adaptiveRouting: 'enabled' } });
    comparisons.push({
      taskId: task.id, version: task.version, phase: baseline.phase,
      baseline: { worker: baseline.workerId, result: evaluate(task, outcomes, baseline) },
      candidate: { worker: candidate.workerId, result: evaluate(task, outcomes, candidate) },
    });
  }
  const unverified = comparisons.filter(({ baseline, candidate }) => !baseline.result || !candidate.result).length;
  const regressions = comparisons.filter(({ baseline, candidate }) => baseline.result?.passed && candidate.result?.passed === false).length;
  const gained = comparisons.filter(({ baseline, candidate }) => baseline.result?.passed === false && candidate.result?.passed).length;
  const paired = comparisons.filter(({ baseline, candidate }) => baseline.result?.passed && candidate.result?.passed);
  const deltaMs = paired.reduce((delta, { baseline, candidate }) => delta + candidate.result.ms - baseline.result.ms, 0);
  const verdict = unverified ? 'insufficient-evidence' : regressions ? 'regressed' :
    (gained || deltaMs < 0) ? 'improved' : 'no-improvement';
  return { trainingSamples: training.length, cases: comparisons.length, unverified, regressions, gained, deltaMs, verdict, comparisons };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('用法：node distribution/replay-routing.mjs <隔离观察记录.json>');
  console.log(JSON.stringify(await replayRouting(JSON.parse(readFileSync(process.argv[2], 'utf8'))), null, 2));
}
