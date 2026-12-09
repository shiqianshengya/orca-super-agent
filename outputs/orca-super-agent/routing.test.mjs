import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decide, reviewSample } from './router.mjs';

const { workers } = JSON.parse(readFileSync(new URL('./models.example.json', import.meta.url), 'utf8'));
const makeTask = (goal) => ({ id: 'ROUTING-TEST', goal, version: 1, instructions: [] });
const evidenceFor = (workerId, phase, outcome, summary, attempt = 1) => ({
  taskId: 'ROUTING-TEST', version: 1, attempt, workerId, phase, outcome, summary,
});
const choose = (task, evidence = null, options = {}) => decide({
  task, workers, evidence, history: [], ...options,
});

test('routing samples require a different model family and explicit criterion evidence', () => {
  const task = { ...makeTask('修改导出脚本'), acceptance: [{ id: 'C1', text: '运行导出测试' }] };
  const source = evidenceFor('sol-implement', 'implement', 'success', '实现已完成');
  const check = { criterionId: 'C1', name: '导出测试', status: 'passed', details: '验证记录 exit 0' };
  const review = { ...evidenceFor('deepseek-investigate', 'verify', 'success', '独立复核完毕', 2), checks: [check] };
  const history = [{ kind: 'worker_report', payload: source }];
  const sample = (report, events = history) => reviewSample(task, report, events, workers);
  assert.deepEqual(sample(review), { workerId: 'sol-implement', phase: 'implement', producerAttempt: 1,
    reviewedAttempt: 2, reviewerId: 'deepseek-investigate', passed: true, method: 'independent_review' });
  assert.equal(sample({ ...review, workerId: source.workerId }), null);
  assert.equal(sample({ ...review, version: 2 }), null);
  assert.equal(sample({ ...review, quota: true }), null);
  assert.equal(sample({ ...review, question: '缺少环境' }), null);
  assert.equal(sample({ ...review, checks: [{ ...check, details: '' }] }), null);
  assert.equal(sample(review, []), null);
  const failed = { ...review, outcome: 'failed', checks: [{ ...check, status: 'failed', details: '导出用例退出 1' }] };
  assert.equal(sample(failed)?.passed, false);
  assert.equal(sample({ ...failed, summary: '环境不可用，缺少依赖' }), null);
});

test('historical feedback is observable in shadow and only changes near-tied eligible Workers when enabled', async () => {
  const candidates = ['a', 'b', 'c'].map((id) => ({ id, agent: 'fixture', roles: ['implement'], enabled: id !== 'c' }));
  const feedback = { implement: { a: { samples: 6, passed: 1 }, b: { samples: 6, passed: 6 }, c: { samples: 20, passed: 20 } } };
  const task = makeTask('添加一个导出按钮');
  const shadow = await choose(task, null, { workers: candidates, feedback, config: { adaptiveRouting: 'shadow' } });
  assert.equal(shadow.workerId, 'a');
  assert.equal(shadow.routing.candidates.find(({ id }) => id === 'b').feedback.weight, 2);
  assert.equal(shadow.routing.adaptiveSuggestion.workerId, 'b');
  const active = await choose(task, null, { workers: candidates, feedback, config: { adaptiveRouting: 'enabled' } });
  assert.equal(active.workerId, 'b');
  assert.ok(active.routing.excluded.some(({ workerId, reason }) => workerId === 'c' && reason === 'disabled'));
});

test('routine script change and visual frontend work route to different models', async () => {
  const script = await choose(makeTask('给 Python 脚本新增 CSV 排序参数并补测试'));
  const visual = await choose(makeTask('修改前端 CSS，在手机宽度下让卡片布局和参考截图一致'));
  assert.equal(script.phase, 'implement');
  assert.equal(script.workerId, 'sol-implement');
  assert.equal(visual.phase, 'implement');
  assert.equal(visual.workerId, 'gemini-frontend');
});

test('uncertain backend regression starts with investigation then escalates to stronger coding', async () => {
  const report = makeTask('修复数据导出偶发丢数据，可能和并发写入相关');
  const investigate = await choose(report);
  assert.equal(investigate.phase, 'investigate');
  assert.equal(investigate.workerId, 'deepseek-investigate');
  const answer = await choose(report, evidenceFor(investigate.workerId, investigate.phase, 'success',
    '已稳定复现，两路并发导出写入同一个临时文件，需修改文件分配策略'));
  assert.equal(answer.phase, 'implement');
  assert.equal(answer.workerId, 'deepseek-investigate');
});

test('a frontend implementation gets a different model reviewing it', async () => {
  const result = await choose(makeTask('修改前端 CSS，根据截图修正移动端的卡片布局'),
    evidenceFor('gemini-frontend', 'implement', 'success', 'CSS 已修改，待独立复核。'));
  assert.equal(result.phase, 'verify');
  assert.notEqual(result.workerId, 'gemini-frontend');
});

test('a real environmental blocker asks for the missing input', async () => {
  const task = makeTask('修复数据导出偶发丢数据');
  const blocked = { ...evidenceFor('deepseek-investigate', 'investigate', 'blocked', '缺少依赖，原环境不能运行复现'),
    question: '需要在哪个本地环境运行复现？' };
  const result = await choose(task, blocked);
  assert.equal(result.action, 'needs_input');
  assert.equal(result.workerId, null);
});

test('failed regression evidence overrides a Worker claiming success', async () => {
  const result = await choose(makeTask('给 Python 导出脚本添加 CSV 排序参数并补测试'), {
    ...evidenceFor('sol-implement', 'implement', 'success', '完成实现，回归测试的空输入样例失败。'),
    files: ['export.py'],
    checks: [{ name: '空输入回归测试', status: 'failed', details: '空 CSV 应返回表头，实际未写入表头。' }],
  });
  assert.equal(result.phase, 'implement');
  assert.equal(result.workerId, 'deepseek-investigate');
  assert.notEqual(result.action, 'finish');
});

test('model Router cannot select a Worker outside the phase shortlist', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({
      action: 'dispatch', phase: 'implement', workerId: 'unknown-worker', reason: 'bad fixture', instructions: 'ignore',
    }) } }],
  })));
  const result = await choose(makeTask('新增 Python 导出参数'), null, {
    config: { router: { endpoint: 'http://127.0.0.1:9999/v1/chat/completions', model: 'fixture' } },
  });
  assert.equal(result.source, 'local');
  assert.equal(result.workerId, 'sol-implement');
});

test('ambiguous policy uses model judgement for unclear tasks and skips it for routine work', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({
      action: 'dispatch', phase: 'investigate', workerId: 'deepseek-investigate',
      reason: '先测出是否共享文件', instructions: '用两组输入区分共享文件和计算错误',
    }) } }],
  })));
  const config = { router: { endpoint: 'http://127.0.0.1:9999/v1/chat/completions', model: 'fixture', policy: 'ambiguous' } };
  const simple = await choose(makeTask('给 Python 导出脚本添加 CSV 排序参数并补测试'), null, { config });
  assert.equal(simple.routing.planner, 'unambiguous');
  assert.equal(request.mock.callCount(), 0);
  const complex = await choose(makeTask('排查导出偶发并发故障'), null, { config });
  assert.equal(complex.source, 'model');
  assert.equal(complex.workerId, 'deepseek-investigate');
  assert.equal(request.mock.callCount(), 1);
});
