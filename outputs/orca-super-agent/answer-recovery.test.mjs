import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './agent.mjs';
import { Controller, Store } from './controller.mjs';
import { hasVerification } from './router.mjs';

test('A-002.3 keeps verification evidence through cross-entry answers, restart and quota failover', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-answer-recovery-'));
  const configPath = join(root, 'project.json');
  const target = join(root, 'queue-target.txt');
  writeFileSync(configPath, JSON.stringify({ projectPath: root, dataDir: './state', approvals: true, workers: [
    { id: 'gemini', agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'low', roles: ['verify'], priority: 5 },
    { id: 'deepseek', agent: 'dsh', model: 'deepseek-v4.1-flash', effort: 'low', roles: ['verify'], priority: -5 },
    { id: 'sol', agent: 'codex', model: 'gpt-6.2-sol', effort: 'low', roles: ['investigate', 'implement'] },
  ] }));
  writeFileSync(target, configPath);
  const config = loadConfig(configPath);
  const subprocess = (file, args, input) => JSON.parse(execFileSync(process.execPath, ['--no-warnings',
    fileURLToPath(new URL(file, import.meta.url)), ...args], { encoding: 'utf8', input }));
  const panel = (operation, input = {}) => subprocess('./approval-panel-api.mjs', [configPath, operation, JSON.stringify(input)]);
  const mcp = (name, args) => {
    const { result } = subprocess('./queue-mcp.mjs', [target], JSON.stringify({ jsonrpc: '2.0', id: 1,
      method: 'tools/call', params: { name, arguments: args } }) + '\n');
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const cli = (...args) => subprocess('./agent.mjs', [...args, '--config', configPath, '--json']);
  const id = 'A-002.3';
  const workspace = join(root, 'review-workspace');
  mkdirSync(workspace);
  const proof = join(workspace, 'static-check.txt');
  writeFileSync(proof, 'Fixture ingress and resources verified.');
  const prior = { criterionId: 'C1', name: '静态检查', status: 'passed', details: '静态检查证据 static-check.txt' };
  const questionText = '隔离审核服务的启动入口是什么？';
  const answerText = '隔离审核服务使用 fixture://moderation-sidecar。';
  const calls = [];
  const recovered = [];
  const runs = new Map();
  let store, controller, canReadReport = false;
  const executor = {
    async launch({ task, worker, attempt, prompt }) {
      const run = { kind: 'supervised', dispatchId: `${task.id}:${attempt}`, worktreeId: task.worktreeId,
        worktreePath: task.worktreePath, version: task.version, attempt };
      calls.push({ id: task.id, worker: worker.id, attempt, prompt });
      assert.equal(runs.has(run.dispatchId), false, 'same attempt dispatched twice');
      runs.set(run.dispatchId, run);
      if (task.id === id && attempt === 2) throw Object.assign(new Error('Lost Orca launch reply'), { requestId: 'original-request' });
      return run;
    },
    async recover(task) {
      const run = runs.get(`${task.id}:${task.attempt}`);
      if (run) recovered.push(run.dispatchId);
      return run;
    },
    async inspect(run) {
      if (run.dispatchId === `${id}:2`) {
        if (!canReadReport) return { state: 'idle', completion: { dispatchId: run.dispatchId, messageId: 'original-completion' } };
        return { state: 'idle', report: { taskId: id, version: 1, attempt: 2, outcome: 'blocked', summary: '静态已通过，待审核入口。',
          question: questionText, checks: [prior], files: ['static-check.txt'] } };
      }
      if (run.dispatchId === `${id}:3`) return { state: 'exited', quota: true, detail: 'Gemini quota exceeded' };
      if (run.dispatchId === `${id}:4`) return { state: 'idle', report: { taskId: id, version: 1, attempt: 4, outcome: 'success',
        summary: '已核验原静态证据，并实测隔离审核。', checks: [prior, { criterionId: 'C2', name: '审核', status: 'passed',
          details: '隔离审核请求返回 200。' }] } };
      return { state: 'running' };
    },
  };
  function restart() {
    controller?.close();
    store?.close();
    store = new Store(config.dataDir);
    controller = new Controller(config, store, executor);
    controller.start();
  }
  restart();
  t.after(() => { controller.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const filler = store.create('占用 A-001 编号');
  store.change(filler.id, (task) => { task.state = 'completed'; });
  const plan = store.create('SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: '隔离复现审核验收', tasks: [
    { key: 'style', goal: '归档静态检查', dependsOn: [], readOnly: true, acceptance: ['静态资源可访问'] },
    { key: 'layout', goal: '核对布局', dependsOn: [], readOnly: true, acceptance: ['布局通过'] },
    { key: 'moderation', goal: '核对隔离审核', dependsOn: ['style', 'layout'], readOnly: true,
      acceptance: ['静态资源通过', '真实审核接口通过'] },
    { key: 'handoff', goal: '整理验收摘要', dependsOn: ['moderation'], readOnly: true, acceptance: ['验收摘要完整'] },
  ].map((task) => ({ ...task, intensity: 'low' })) }));
  const [style, layout, review, downstream] = plan.childIds;
  assert.equal(review, id);
  for (const child of [style, layout]) store.change(child, (task) => {
    task.state = 'completed'; task.result = { version: 1, summary: '已独立验收' };
  });
  const unaffected = [store.get(style), store.get(layout)];
  store.change(id, (task) => {
    task.attempt = 1; task.runVersion = 1; task.attemptsThisVersion = 1;
    task.retryPhase = 'verify'; task.worktreePath = workspace; task.worktreeId = 'fixture::review';
  });
  store.event(id, 'worker_report', { taskId: id, version: 1, attempt: 1, phase: 'investigate',
    workerId: 'sol', outcome: 'success', summary: '已整理静态验证结果。', checks: [prior] });
  assert.deepEqual(store.routingFeedback(), {}, 'worker self-reports do not train the routing score');
  const standard = store.get(id).acceptance;
  await controller.tick();
  assert.equal(store.get(id).launchRequestId, 'original-request');
  restart();
  await controller.tick();
  assert.deepEqual(recovered, [`${id}:2`]);
  assert.equal(store.get(id).state, 'report_pending');
  assert.equal(store.get(id).workerReceipt.messageId, 'original-completion');
  assert.equal(calls.length, 1);
  restart();
  canReadReport = true;
  await controller.tick();
  const blocked = store.get(id);
  const question = mcp('task_status', { taskId: id }).tasks[0].question;
  assert.deepEqual(question, { id: 'v1-r2', text: questionText, phase: 'verify' });
  assert.deepEqual(panel('list').result.blocked.find((item) => item.id === id).question, question);
  const handoff = mcp('task_handoff', { taskId: id });
  assert.deepEqual(cli('handoff', id), handoff);
  assert.deepEqual(panel('handoff', { id, version: 1 }).result, handoff);
  assert.deepEqual(handoff.artifacts.map(({ path, attempt }) => [path, attempt]), [['static-check.txt', 2]]);
  assert.deepEqual(handoff.acceptance, standard);
  assert.equal(panel('handoff', { id, version: 2 }).ok, false);
  assert.equal(panel('resume', { id, version: 1, text: answerText }).ok, false);
  const payload = { id, version: 1, questionId: question.id, text: answerText };
  assert.deepEqual(panel('answer', payload), { ok: true, result: { id, version: 1, questionId: question.id, duplicate: false } });
  assert.equal(mcp('answer_task', { taskId: id, version: 1, questionId: question.id, answer: answerText }).duplicate, true);
  assert.equal(cli('answer', id, '1', question.id, answerText).duplicate, true);
  assert.equal(panel('answer', { ...payload, text: '另一条答复' }).ok, false);
  assert.deepEqual(store.get(id).evidence, blocked.evidence);
  assert.deepEqual(store.get(id).workerReceipt, blocked.workerReceipt);
  restart();
  await controller.tick();
  await controller.tick();
  assert.equal(store.quotaPaused('gemini'), true);
  assert.equal(store.get(downstream).state, 'queued');
  assert.equal(store.get(id).version, 1);
  assert.deepEqual(store.get(id).acceptance, standard);
  assert.equal(store.get(id).worktreePath, workspace);
  assert.deepEqual(calls.map(({ id, worker, attempt }) => [id, worker, attempt]),
    [[id, 'gemini', 2], [id, 'gemini', 3], [id, 'deepseek', 4]]);
  assert.ok(calls.slice(1).every(({ prompt }) => prompt.includes(answerText) && prompt.includes('static-check.txt')));
  await controller.tick();
  const done = store.get(id);
  assert.equal(done.state, 'completed');
  assert.equal(hasVerification(done.result, done), true);
  assert.equal(hasVerification({ ...done.result, checks: done.result.checks.slice(1) }, done), false);
  await controller.tick();
  assert.equal(calls.at(-1).id, downstream);
  assert.deepEqual([store.get(style), store.get(layout)], unaffected);
  assert.equal(readFileSync(proof, 'utf8'), 'Fixture ingress and resources verified.');
  const audit = store.history(id);
  assert.equal(audit.filter(({ kind }) => kind === 'worker_question_answered').length, 1);
  assert.equal(audit.filter(({ kind }) => kind === 'worker_completion_received').length, 1);
  assert.equal(audit.filter(({ kind }) => kind === 'worker_reassign').length, 1);
  const sample = audit.find(({ kind, payload }) => kind === 'routing_sample' && payload.method === 'independent_review');
  assert.equal(sample.payload.reviewerId, 'deepseek');
  assert.deepEqual({ ...store.routingFeedback().investigate }, { sol: { samples: 1, passed: 1 } });
  const accepted = panel('review', { id, version: 1 });
  assert.equal(accepted.ok, true);
  assert.deepEqual(panel('review', { id, version: 1 }), accepted);
  assert.deepEqual({ ...store.routingFeedback().verify }, { deepseek: { samples: 1, passed: 1 } });
});
