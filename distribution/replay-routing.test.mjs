import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replayRouting } from './replay-routing.mjs';

const task = { id: 'held-out', version: 2, goal: '添加一个导出按钮', instructions: [],
  acceptance: [{ id: 'C1', text: '核对实际导出文件' }] };
const workers = ['a', 'b'].map((id) => ({ id, agent: 'fixture', roles: ['implement'] }));
const training = workers.flatMap(({ id }) => Array.from({ length: 6 }, (_, index) => ({
  taskId: id + index, version: 1, attempt: 1, phase: 'implement', workerId: id,
  evidenceRef: `isolated-${id}-${index}`, method: 'independent_review', passed: id === 'b',
})));
const outcome = (workerId, status, ms) => ({
  workerId, phase: 'implement', version: 2, acceptance: task.acceptance,
  method: 'independent_review', evidenceRef: 'isolated-' + workerId,
  checks: [{ id: 'C1', status }], ms,
});
const evaluate = (outcomes) => replayRouting({ workers, training, cases: [{ task, outcomes }] });

test('replay compares existing acceptance for the same task with verified paired outcomes', async () => {
  const data = await evaluate([outcome('a', 'passed', 50), outcome('b', 'passed', 25)]);
  assert.equal(data.verdict, 'improved');
  assert.equal(data.deltaMs, -25);
  assert.equal(data.comparisons[0].baseline.worker, 'a');
  assert.equal(data.comparisons[0].candidate.worker, 'b');
});

test('replay declines regressions, missing evidence, or changed acceptance', async () => {
  const baseline = outcome('a', 'passed', 50);
  assert.equal((await evaluate([baseline, outcome('b', 'failed', 1)])).verdict, 'regressed');
  assert.equal((await evaluate([baseline])).verdict, 'insufficient-evidence');
  assert.equal((await evaluate([baseline, { ...outcome('b', 'passed', 1), acceptance: [] }])).verdict, 'insufficient-evidence');
  await assert.rejects(() => replayRouting({ workers, cases: [{ task }],
    training: [...training, { ...training[0], taskId: task.id, version: task.version }] }), /验证集/);
});
