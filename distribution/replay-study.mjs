import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { replayRouting } from './replay-routing.mjs';

const implementations = {
  'array-search': (rows) => rows.filter((value, i) => rows.findIndex((item) => String(item) === String(value)) === i).length,
  'typed-set': (rows) => new Set(rows).size,
};
const workers = Object.keys(implementations).map((id) => ({ id, agent: 'fixture', roles: ['implement'] }));
const acceptance = [{ id: 'C1', text: '统计唯一编号，数字和同名文本保持各自身份。' }];

function execute(workerId, size, mixed, version = 1) {
  const rows = Array.from({ length: size * 2 }, (_, index) =>
    mixed && index >= size ? String(index % size) : index % size);
  const before = performance.now();
  const count = implementations[workerId](rows);
  const ms = performance.now() - before;
  // The fixture generator determines the answer independently of either implementation.
  const expected = mixed ? 2 * size : size;
  const status = count === expected ? 'passed' : 'failed';
  const evidenceRef = createHash('sha256').update(JSON.stringify({ rows, expected, count })).digest('hex');
  return { workerId, phase: 'implement', version, acceptance, evidenceRef, method: 'independent_review', ms,
    checks: [{ id: 'C1', status }] };
}

const training = [];
for (const id of Object.keys(implementations)) {
  for (let i = 0; i < 6; i++) {
    const result = execute(id, 50 + i * 13, true);
    training.push({ taskId: `training-${id}-${i}`, attempt: 1, passed: result.checks[0].status === 'passed', ...result });
  }
}
const cases = Array.from({ length: 6 }, (_, i) => ({
  task: { id: `validation-${i}`, version: 1, goal: '实现导出数据的编号去重统计', instructions: [], acceptance },
  outcomes: Object.keys(implementations).map((id) => execute(id, 1500 + i * 211, false)),
}));
console.log(JSON.stringify({ scope: 'isolated-deterministic-workers', ...await replayRouting({ workers, training, cases }) }, null, 2));
