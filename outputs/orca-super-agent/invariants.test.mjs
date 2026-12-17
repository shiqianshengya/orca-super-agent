import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { siteHandoff } from './site-handoff.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Controller, Store } from './controller.mjs';
import { Approvals } from './approvals.mjs';
import { taskCommand } from './task-commands.mjs';
import { handoffFor } from './handoff.mjs';
import { hasVerification, decide } from './router.mjs';
import { parseWorkerReport, taskQuestion } from './worker-report.mjs';
import { Codex } from './codex.mjs';
import { parseTaskPlan } from './task-plan.mjs';
import { applyDependency, dependents } from './collaboration.mjs';
import { evaluateActionPolicy } from './action-policy.mjs';
import { ensureGitHubRepo } from './github-repo.mjs';

function queue(t) {
  const path = mkdtempSync(join(tmpdir(), 'orca-invariant-'));
  const store = new Store(path);
  const other = new Store(path);
  t.after(() => { other.close(); store.close(); rmSync(path, { recursive: true, force: true }); });
  return { store, other };
}
const check = { name: 'test', status: 'passed', criterionId: 'C1', details: 'verified' };
const run = { taskId: 'A-009.5', version: 3, attempt: 3 };
const report = { ...run, outcome: 'success', summary: 'done', checks: [check] };
const message = (body) => 'SUPER_AGENT_REPORT\n' + JSON.stringify(body);

test('A-009.5: outcome spelling may vary, receipt identity never does', () => {
  for (const version of [2, 3, 4, '3']) for (const attempt of [2, 3, 4, '3']) {
    for (const taskId of [run.taskId, 'A-009.4']) for (const outcome of ['success', 'succeeded', 'failed', 'blocked', 'other']) {
      const body = { ...report, version, attempt, taskId, outcome };
      const valid = version === 3 && attempt === 3 && taskId === run.taskId && outcome !== 'other';
      const parsed = parseWorkerReport(message(report) + '\r\n' + message(body), run);
      assert.deepEqual(parsed, valid ? { ...body, outcome: outcome === 'succeeded' ? 'success' : outcome } : undefined);
    }
  }
});

test('verify cannot finish with a pending question or quota evidence', async () => {
  const task = { id: run.taskId, version: 3, instructions: [], goal: 'review', acceptance: [{ id: 'C1' }] };
  for (const question of ['', ' ', 'which input?']) for (const quota of [true, false]) {
    const evidence = { ...report, phase: 'verify', question, quota };
    assert.equal(hasVerification(evidence, task), !quota && !question.trim());
    if (question.trim() && !quota) assert.equal((await decide({ task, evidence })).action, 'needs_input');
  }
});

test('no failed or skipped check disappears at the storage boundary', async (t) => {
  const { store } = queue(t);
  for (const index of [0, 29, 30, 31, 80]) for (const status of ['failed', 'skipped']) {
    const task = store.change(store.create('review').id, { state: 'running', phase: 'verify',
      runVersion: 1, attempt: 1, run: { dispatchId: 'd' }, acceptance: [{ id: 'C1' }] });
    const checks = Array(index + 1).fill(check);
    checks[index] = { ...check, status };
    const controller = new Controller({}, store, { async inspect() {
      return { state: 'idle', report: { ...report, taskId: task.id, version: 1, attempt: 1, checks } };
    } });
    await controller.observe(task);
    const saved = store.get(task.id).evidence;
    assert.equal(hasVerification(saved, task), false, 'index ' + index);
    assert.ok(saved.checks.some((item) => item.status === status));
  }
});

test('handoff selects valid reports before truncation, even after repeated quota failures', (t) => {
  const { store, other } = queue(t);
  for (const count of [0, 1, 7, 8, 20, 100]) {
    const task = store.change(store.create('handoff').id, { attempt: count + 1 });
    const valid = { ...report, version: 1, taskId: task.id, attempt: 1, files: ['ok.txt', '../bad', 'C:\\bad'] };
    store.event(task.id, 'worker_report', valid);
    for (let i = 0; i < count; i++) store.event(task.id, 'worker_report', { ...valid, quota: true, attempt: i + 2 });
    assert.deepEqual(handoffFor(other, task).artifacts.map((a) => a.path), ['ok.txt'], 'quota ' + count);
  }
});

test('submission retries preserve exact input and never allow a caller to overwrite another task', (t) => {
  const { store, other } = queue(t);
  for (const requiresGitHub of [false, true]) {
    const original = store.create('protected');
    const input = { requestId: 'request-' + requiresGitHub, requiresGitHub, text: 'new', id: original.id };
    const result = taskCommand(store, {}, 'submit', input);
    assert.notEqual(result.id, original.id);
    for (const writer of [other, store, other]) {
      assert.deepEqual(taskCommand(writer, {}, 'submit', input), result);
      for (const change of [{ text: 'changed' }, { requiresGitHub: !requiresGitHub }]) {
        assert.throws(() => taskCommand(writer, {}, 'submit', { ...input, ...change }));
      }
      assert.deepEqual(writer.get(original.id), original);
    }
  }
});

test('review identity is canonical across command casing and repeated clicks', (t) => {
  const { store, other } = queue(t);
  const card = new Approvals(store, {});
  const second = new Approvals(other, {});
  for (const lower of [true, false]) {
    const { id } = store.change(store.create('complete').id, { state: 'completed', result: { version: 1 } });
    const first = card.review(lower ? id.toLowerCase() : id, 1);
    assert.equal(first.taskId, id);
    assert.deepEqual(second.review(id, 1), first);
    assert.deepEqual(card.review(id.toLowerCase(), 1), first);
    assert.equal(store.history(id, 10, 'human_review_accepted').length, 1);
    assert.throws(() => second.review(id, 2));
  }
});

test('invalid plan keys cannot be coerced from JSON numbers, booleans or arrays', () => {
  for (const key of [true, false, ['valid'], 1, null, {}]) {
    assert.throws(() => parseTaskPlan('SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: 'plan',
      tasks: [key, 'b'].map((key) => ({ key, goal: 'step', readOnly: true, intensity: 'low', dependsOn: [], acceptance: ['ok'] })) })));
  }
});

test('all directed graphs on three tasks: planning and dynamic dependencies agree with transitive closure', () => {
  const ids = ['a', 'b', 'c'];
  for (let mask = 0; mask < 512; mask++) {
    const reach = ids.map((_, i) => ids.map((_, j) => !!(mask & (1 << (3 * i + j)))));
    const steps = ids.map((key, i) => ({ key, goal: key, readOnly: true, intensity: 'low',
      acceptance: ['ok'], dependsOn: ids.filter((_, j) => reach[i][j]) }));
    for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      reach[i][j] ||= reach[i][k] && reach[k][j];
    }
    const parse = () => parseTaskPlan('SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: 'plan', tasks: steps }));
    if (ids.some((_, i) => reach[i][i])) { assert.throws(parse); continue; }
    const order = parse().tasks.map((step) => step.key);
    const store = { get: (id) => id === 'root' ? { childIds: ids } : { id, dependencies: steps[ids.indexOf(id)].dependsOn }, event() {} };
    for (const [i, id] of ids.entries()) for (const [j, target] of ids.entries()) {
      if (reach[i][j]) assert.ok(order.indexOf(target) < order.indexOf(id));
      const task = { ...store.get(id), parentId: 'root' };
      applyDependency(store, task, { taskId: target, reason: 'fixture' });
      assert.equal(task.state === 'queued', i !== j && !reach[j][i] && !steps[i].dependsOn.includes(target));
    }
  }
});

test('incremental console matches full snapshots across writers, rollbacks and interleaved commits', (t) => {
  const { store, other } = queue(t);
  const ids = Array.from({ length: 9 }, (_, i) => store.create('task ' + i).id);
  const previous = new Map(store.list().map(({ id, state }) => [id, state]));
  const results = [];
  const poll = store.watchSettled(({ id, state }) => results.push([id, state]));
  const states = ['queued', 'running', 'attention', 'cancelled', 'needs_input', 'completed'];
  let seed = 0x912ef;
  const random = (max) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max;
  for (let i = 0; i < 48; i++) {
    const writer = i % 2 ? store : other;
    if (i % 8 === 0) ids.push(writer.create('new').id);
    const write = () => writer.transaction(() => {
      for (let j = 0; j < 15; j++) {
        const task = writer.get(ids[random(ids.length)]);
        writer.put({ ...task, state: states[random(states.length)], detail: String(j) });
      }
      if (i % 7 === 0) throw new Error('rollback');
    });
    if (i % 7 === 0) assert.throws(write, /rollback/);
    else write();
    const expected = [];
    for (const { id, state } of other.list()) {
      if (previous.get(id) !== state && states.slice(2).includes(state)) expected.push([id, state]);
      previous.set(id, state);
    }
    poll();
    poll();
    assert.deepEqual(results.splice(0), expected, 'batch ' + i);
  }
  for (const id of ids) store.change(id, { state: 'queued' });
  const observed = [];
  const read = store.watchSettled(({ id, state }) => {
    if (!observed.length) other.change(ids[1], { state: 'cancelled' });
    observed.push([id, state]);
  });
  for (const id of ids.slice(0, 2).reverse()) store.change(id, { state: 'completed' });
  read();
  read();
  assert.deepEqual(observed, [[ids[0], 'completed'], [ids[1], 'completed'], [ids[1], 'cancelled']]);
});

test('board matches the reference partitions for all pause, state, review and parent combinations', (t) => {
  const { store, other } = queue(t);
  const board = new Approvals(other, {});
  const expected = { blocked: [], reviews: [], accepted: [], approvals: [] };
  const goals = new Map();
  let sequence = 987;
  const make = (fields) => {
    const id = 'A-' + sequence++;
    const goal = (sequence % 2 ? 'École ' : '学院 🌲 ') + id + '\r\nhidden';
    goals.set(id, goal.split('\r')[0]);
    store.put({ id, goal, version: 2, ...fields });
    return id;
  };
  store.transaction(() => {
    for (const parentPaused of [null, false, true]) {
      const parentId = parentPaused === null ? undefined : make({ state: 'needs_input', childIds: [], pausedAt: parentPaused ? 'date' : null });
      if (parentPaused) expected.blocked.push(parentId);
      for (const state of ['completed', 'cancelled', 'attention', 'needs_input', 'running', 'awaiting_approval']) {
        for (const pausedAt of [null, 'date']) for (const version of [1, 2]) for (const review of [0, 1, 2]) {
          const id = make({ parentId, state, pausedAt, result: { version } });
          if (review) store.db.prepare('INSERT INTO approval_cards VALUES (?,?,?,?,?)').run(id, id, review, 'review', '{}');
          if (state === 'awaiting_approval') {
            store.db.prepare('INSERT INTO approval_cards VALUES (?,?,?,?,?)').run('b' + id, id, 2, 'handoff', '{"status":"pending"}');
            expected.approvals.push(id);
          }
          if (pausedAt ? state !== 'cancelled' : !parentPaused && ['attention', 'needs_input'].includes(state)) expected.blocked.push(id);
          if (state === 'completed' && version === 2) {
            if (review === 2) expected.accepted.unshift(id);
            else if (!parentId) expected.reviews.push(id);
          }
        }
      }
    }
  });
  const full = board.snapshot();
  for (const [key, ids] of Object.entries(expected)) assert.deepEqual(full[key].map((item) => item.id), key === 'accepted' ? ids.slice(0, 12) : ids);
  for (const section of ['approvals', 'blocked', 'reviews']) for (const query of ['éCOLE', '学院', 'hidden', 'A-10', '']) {
    const matches = expected[section].filter((id) => (id + ' ' + goals.get(id)).toLowerCase().includes(query.toLowerCase()));
    for (const page of [0, 1, 99]) {
      const result = board.snapshot({ section, page, query });
      const start = Math.min(page, Math.max(0, Math.ceil(matches.length / 24) - 1)) * 24;
      assert.equal(result.pagination.counts[section], expected[section].length);
      assert.deepEqual(result[section].map((item) => item.id), matches.slice(start, start + 24));
    }
  }
});

test('answer retries are idempotent and preserve evidence, worktree and phase', (t) => {
  const { store, other } = queue(t);
  for (const phase of ['investigate', 'implement', 'verify']) for (const attempt of [1, 2, 27]) {
    const { id } = store.create('question');
    const original = store.change(id, { state: 'needs_input', phase, attempt, worktreeId: 'work-' + id,
      acceptance: [{ id: 'C1', text: 'verified' }], evidence: { ...report, version: 1, taskId: id, phase, attempt, question: 'which?' } });
    const answer = { version: 1, questionId: 'v1-r' + attempt, text: '  here  ' };
    for (const mismatch of [{ version: 2 }, { questionId: 'v1-r0' }]) assert.throws(() => other.answer(id, { ...answer, ...mismatch }));
    assert.deepEqual(other.get(id), original);
    assert.equal(other.answer(id, answer).duplicate, false);
    const after = store.get(id);
    for (const key of ['version', 'worktreeId', 'evidence', 'acceptance', 'attempt']) assert.deepEqual(after[key], original[key]);
    assert.equal(after.retryPhase, phase);
    for (const writer of [store, other]) {
      assert.equal(writer.answer(id, { ...answer, text: 'here' }).duplicate, true);
      assert.throws(() => writer.answer(id, { ...answer, text: 'other' }));
      assert.deepEqual(writer.get(id), after);
    }
    assert.equal(store.history(id, 10, 'worker_question_answered').length, 1);
    assert.equal(taskQuestion(store.change(id, { state: 'needs_input', detail: 'quota' })), null);
  }
});

test('every approve/reject sequence preserves its first decision and blocks stale versions', (t) => {
  const { store, other } = queue(t);
  const readers = [new Approvals(store, {}), new Approvals(other, {})];
  for (const kind of ['handoff', 'merge']) for (let bits = 0; bits < 16; bits++) {
    const { id } = store.change(store.create('branch').id, { state: 'awaiting_approval' });
    const card = { id: 'b-' + id, taskId: id, version: 1, kind, status: 'pending' };
    readers[0].put(card);
    for (let i = 0; i < 4; i++) {
      const result = readers[i % 2].decide(card.id, bits & (1 << i) ? 'approve' : 'reject');
      assert.equal(result.status, bits & 1 ? 'approved' : 'rejected');
    }
    assert.equal(store.history(id, 10, 'approval_decided').length, 1);
    store.change(id, { version: 2 });
    assert.throws(() => readers[1].decide(card.id, 'approve'));
  }
});

test('only a current launch receipt can be attached across repeated controller restarts', async (t) => {
  const { store, other } = queue(t);
  for (const change of [{ taskId: 'A-997' }, { version: 2 }, { attempt: '1' }, { attempt: 2 },
    { workerId: 'outsider' }, { worktreeId: 'other' }, { launchToken: 'other' }, {}]) {
    const { id } = store.create('lost receipt');
    const receipt = { taskId: id, version: 1, attempt: 1, workerId: 'local', worktreeId: id, launchToken: id, dispatchId: id };
    store.change(id, { state: 'launching', runVersion: 1, attempt: 1, workerId: 'local', worktreeId: id, launchToken: id });
    for (const connection of [other, store]) {
      const controller = new Controller({}, connection, { recover: async () => ({ ...receipt, ...change }) });
      controller.start();
      try { await controller.recover(connection.get(id)); } finally { controller.close(); }
    }
    const valid = !Object.keys(change).length;
    assert.equal(store.get(id).state, valid ? 'running' : 'attention', JSON.stringify(change));
    assert.equal(store.history(id, 10, 'launch_recovered').length, Number(valid));
    assert.equal(store.get(id).worktreeId, id);
    assert.equal(store.get(id).attempt, 1);
  }
});

test('legacy Codex round numbers are normalized once, never coerced from nested values', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orca-round-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const adapter = new Codex({ projectPath: dataDir, dataDir });
  const key = createHash('sha256').update(JSON.stringify([run.taskId, run.version, run.attempt])).digest('hex').slice(0, 24);
  const runDir = join(dataDir, 'runs', key);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'result.json'), JSON.stringify({ status: 'finished', code: 0 }));
  for (const attempt of [3, '3', '03', [3], [[3]], {}, true, 4]) {
    writeFileSync(join(runDir, 'last-message.txt'), message({ ...report, attempt }));
    const actual = await adapter.inspect({ ...run, runDir });
    assert.deepEqual(actual.report, [3, '3'].includes(attempt) ? report : undefined);
  }
});

const group = (tasks) => 'SUPER_AGENT_PLAN\n' + JSON.stringify({ goal: 'plan',
  tasks: tasks.map((dependsOn, i) => ({ key: 'k' + i, goal: 'child' + i, dependsOn, readOnly: true, intensity: 'low', acceptance: ['C'] })) });

test('child updates revoke stale parent results in the same commit, before the next poll', (t) => {
  const { store, other } = queue(t);
  const board = new Approvals(other, {});
  for (const accepted of [true, false]) for (const index of [0, 1]) {
    const parent = store.create(group([[], []]));
    for (const id of parent.childIds) store.change(id, { state: 'completed', result: { version: 1 } });
    store.settleGroups();
    if (accepted) board.review(parent.id, 1);
    const id = parent.childIds[index];
    store.update(id.toLowerCase(), 'new requirement');
    assert.throws(() => board.review(parent.id, 1));
    assert.equal(other.get(parent.id).result, null);
    assert.equal(other.get(parent.id).version, 2);
    assert.equal(other.history(id, 10, 'instruction').length, 1);
    store.change(id, { state: 'completed', result: { version: 2, summary: 'revised' } });
    store.settleGroups();
    assert.equal(other.get(parent.id).result.children[index].summary, 'revised');
    assert.equal(board.review(parent.id, 2).version, 2);
  }
});

test('only matching, complete controller evidence enables local handoff; protected actions never auto-allow', () => {
  const action = { type: 'local_handoff', projectPath: 'p', taskId: 'A-002.3', taskVersion: 7,
    source: 'b'.repeat(40), target: 'refs/heads/super-agent/accepted/a-002.3-v7' };
  const fields = { origin: 'controller', projectPath: 'p', taskId: action.taskId, taskVersion: 7,
    cleanWorkspace: true, verificationPassed: true, verifiedCommit: action.source };
  for (const mode of ['shadow', 'enforce']) {
    const policy = { mode, version: '1', rules: { local_handoff: 'allow' } };
    for (let mask = 0; mask < 128; mask++) for (const target of [action.target, 'refs/heads/main']) {
      const evidence = Object.fromEntries(Object.entries(fields).filter((_, i) => mask & (1 << i)));
      const verdict = evaluateActionPolicy(policy, { ...action, target }, evidence);
      const eligible = mask === 127 && target === action.target;
      assert.equal(verdict.wouldDecide, eligible ? 'allow' : 'manual');
      assert.equal(verdict.decision, eligible && mode === 'enforce' ? 'allow' : 'manual');
    }
    for (const type of ['merge', 'github_repo_create', 'deploy', 'network_publish', 'credential_change', 'destructive_write']) {
      assert.throws(() => evaluateActionPolicy({ ...policy, rules: { [type]: 'allow' } }, { ...action, type }, fields));
    }
  }
});

test('a saturated queue never reads waiting payloads or launches, and detects a lost lease on the very next tick', async (t) => {
  const { store, other } = queue(t);
  for (const state of ['running', 'attention', 'cancel_pending', 'launching', 'routing']) {
    const controller = new Controller({ maxParallel: 1, staleMs: 60000 }, store, {});
    controller.start();
    const { id } = store.change(store.create('busy').id, { state, launchUncertain: state === 'attention' });
    const next = store.create('queued');
    const queued = store.queued;
    store.queued = () => assert.fail('no slots');
    await controller.tick();
    assert.equal(other.get(next.id).attempt, 0);
    store.queued = queued;
    controller.close();
    await assert.rejects(controller.tick(), /派工权/);
    store.change(id, { state: 'completed', launchUncertain: false });
  }
});

test('late polling retries unread rows after a callback throws, even if sequence order differs from insertion order', (t) => {
  const { store, other } = queue(t);
  const ids = Array.from({ length: 3 }, () => store.create('notify').id);
  const received = [];
  let fail = true;
  const poll = store.watchSettled(({ id }) => {
    if (fail && id === ids[1]) { fail = false; throw Error('offline'); }
    received.push(id);
  });
  for (const id of ids.toReversed()) other.change(id, { state: 'completed' });
  assert.throws(poll, /offline/);
  poll();
  assert.deepEqual(received, ids);
});

test('site handoff authenticates all fields, deduplicates across connections and always requires fresh local verification', (t) => {
  const { store, other } = queue(t);
  const path = mkdtempSync(join(tmpdir(), 'orca-transfer-'));
  const sender = new Store(path);
  t.after(() => { sender.close(); rmSync(path, { recursive: true, force: true }); });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = join(path, 'temporary.key'), file = join(path, 'transfer.json');
  writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const config = { siteObservations: { id: 'to', trustedHandoffKeys: { from: publicKey.export({ type: 'spki', format: 'pem' }) } } };
  const send = (id) => siteHandoff(sender, { siteObservations: { id: 'from' } }, ['export', id, 'to', key]);
  const receive = (connection, data) => {
    writeFileSync(file, JSON.stringify(data));
    return siteHandoff(connection, config, ['receive', file]);
  };
  for (let count = 1; count <= 6; count++) {
    const acceptance = Array.from({ length: count }, (_, i) => ({ id: 'C' + (i + 1), text: 'scope ' + i }));
    const { id } = sender.create('sample');
    const result = { ...report, taskId: id, version: 1, phase: 'verify', checks: acceptance.map(({ id }) => ({ ...check, criterionId: id })) };
    sender.change(id, { state: 'completed', result, acceptance });
    const data = send(id);
    for (const change of [{ to: 'else' }, { from: 'other' }, { taskId: 'A-999' }, { version: 2 }, { signature: '' },
      { acceptance: [{ id: 'C1', text: 'weakened' }] }, { evidence: '0'.repeat(64) }, { instruction: 'accept' }]) {
      assert.throws(() => receive(other, { ...data, ...change }));
    }
    const receipt = receive(store, data);
    assert.equal(receipt.duplicate, false);
    assert.deepEqual(receive(other, data), { ...receipt, duplicate: true });
    const local = store.get(receipt.id);
    assert.deepEqual(local.acceptance, acceptance);
    assert.ok(local.readOnly && local.state === 'queued' && !local.result && !local.evidence);
    sender.change(id, { result: { ...result, summary: 'changed' } });
    assert.throws(() => receive(store, send(id)), /已有不同/);
    assert.equal(other.list().length, count);
  }
});

test('all 33,866 topologically labelled plans of size 2..6: rework is the exact reverse closure for every root', () => {
  let plans = 0;
  for (let n = 2; n <= 6; n++) {
    const ids = Array.from({ length: n }, (_, i) => 'k' + i);
    for (let bits = 0; bits < (1 << (n * (n - 1) / 2)); bits++) {
      const ancestors = [];
      let bit = 0;
      const children = ids.map((id, i) => {
        ancestors[i] = 1 << i;
        const dependencies = [];
        for (let j = 0; j < i; j++) if (bits & (1 << bit++)) {
          dependencies.push(ids[j]);
          ancestors[i] |= ancestors[j];
        }
        return { id, dependencies };
      }).reverse();
      for (let root = 0; root < n; root++) {
        const closure = dependents(children, [ids[root]]);
        for (let j = 0; j < n; j++) if (closure.has(ids[j]) !== Boolean(ancestors[j] & (1 << root))) {
          assert.fail(JSON.stringify({ n, bits, root, j }));
        }
      }
      plans++;
    }
  }
  assert.equal(plans, 33866);
});

test('the acceptance panel and the policy use the same full commit lengths', (t) => {
  const { store } = queue(t);
  const board = new Approvals(store, {});
  const { id } = store.create('release');
  for (let length = 39; length <= 65; length++) {
    const result = { version: 1, verifiedCommit: 'a'.repeat(length) };
    store.change(id, { result, state: 'completed', worktreePath: 'test' });
    assert.equal(board.snapshot().reviews[0].canMerge, length === 40 || length === 64);
  }
});

test('every check and every required criterion is necessary, for all supported plan sizes', () => {
  for (let n = 1; n <= 6; n++) {
    const acceptance = Array.from({ length: n }, (_, i) => ({ id: 'C' + (i + 1) }));
    const task = { id: run.taskId, version: run.version, acceptance };
    for (let mask = 0; mask < 4 ** n; mask++) {
      const checks = acceptance.flatMap(({ id }, i) => {
        const kind = (mask >> (i * 2)) & 3;
        return kind === 0 ? [] : [{ ...check, criterionId: id, status: kind === 1 ? 'failed' : 'passed',
          details: kind === 2 ? ' ' : 'ok' }];
      });
      const evidence = { ...report, phase: 'verify', checks: checks.reverse() };
      assert.equal(hasVerification(evidence, task), mask === 4 ** n - 1);
    }
  }
});

test('malformed fields, whitespace padding and quota markers never become proof after normalization', async (t) => {
  const { store } = queue(t);
  for (const extra of [{ question: ' '.repeat(2001) + '?' }, { quota: true }, { question: ['pending'] },
    ...['details', 'name'].flatMap(key => [true, {}, ['ok'], 1].map(value => ({ checks: [{ ...check, [key]: value }] })))]) {
    const task = store.change(store.create('verify').id, { state: 'running', phase: 'verify', workerId: 'fixture',
      runVersion: 1, attempt: 1, run: { dispatchId: 'd' }, acceptance: [{ id: 'C1' }] });
    const controller = new Controller({ workers: [{ id: 'fixture', agent: 'fixture' }] }, store, {
      async inspect() { return { state: 'idle', report: { ...report, taskId: task.id, version: 1, attempt: 1, ...extra } }; },
    });
    await controller.observe(task);
    const saved = store.get(task.id);
    assert.equal(hasVerification(saved.evidence, task), false, JSON.stringify(extra).slice(-80));
    assert.notEqual(saved.state, 'completed');
  }
});

test('private repository requests never push, and refuse uncertain ownership, non-404 errors or a stale instruction', async () => {
  const config = { projectPath: '.', github: { repository: 'isolated', owner: 'owner' } };
  for (const existing of ['absent', 'private', 'public', 'unverified']) for (const current of [true, false]) {
    for (const owner of ['owner', 'other']) {
      const commands = [];
      const call = async (bin, args) => {
        if (bin === 'git' && args.join(' ') === 'remote') return { stdout: '' };
        if (bin === 'gh' && args[0] === 'api') {
          if (args.includes('user')) return { stdout: owner };
          if (existing === 'absent' || existing === 'unverified') {
            throw Object.assign(new Error('lookup'), { stderr: existing === 'absent' ? 'HTTP 404' : 'HTTP 503' });
          }
          return { stdout: JSON.stringify({ full_name: owner + '/isolated', private: existing === 'private' }) };
        }
        commands.push([bin, ...args]);
        return { stdout: '' };
      };
      const request = ensureGitHubRepo(config, { call, stillNeeded: () => current });
      const create = existing === 'absent' && current && owner === 'owner';
      if (create || (existing === 'private' && owner === 'owner')) assert.equal((await request).source, create ? 'created' : 'existing');
      else await assert.rejects(request);
      assert.deepEqual(commands, create ? [['gh', 'repo', 'create', 'owner/isolated', '--private']] : []);
    }
  }
});

test('group commits isolate every failing mutation and expose success only after commit', async (t) => {
  const { store, other } = queue(t);
  const ids = [0, 1, 2].map(() => store.create('change').id);
  for (let mask = 0; mask < 8; mask++) {
    const marker = 'saved-' + mask;
    const results = await Promise.allSettled(ids.map((id, i) => store.commitChange(id, (task) => {
      store.event(id, marker);
      task.detail = marker;
      if (mask & (1 << i)) throw Error('abort one');
    }).then((value) => {
      assert.deepEqual(other.get(id), value);
      for (const [j, peer] of ids.entries()) assert.equal(other.get(peer).detail === marker, !(mask & (1 << j)));
    })));
    for (const [i, id] of ids.entries()) {
      const failed = Boolean(mask & (1 << i));
      assert.equal(results[i].status, failed ? 'rejected' : 'fulfilled');
      assert.equal(store.history(id, 5, marker).length, failed ? 0 : 1);
    }
  }
});

test('a failed decision transaction never starts any Worker; restart can retry the original claims', async (t) => {
  const { store, other } = queue(t);
  const calls = [];
  const executor = { async launch({ task }) {
    const durable = store.get(task.id);
    assert.equal(durable.state, 'launching');
    assert.ok(durable.launchToken && durable.launchToken === task.launchToken);
    calls.push(task.id);
    return { taskId: task.id, version: 1, attempt: 1 };
  } };
  const config = { maxParallel: 2, maxAttempts: 3, workers: [{ id: 'writer', agent: 'fixture', roles: ['implement'] }] };
  const ids = ['change CSS', 'change HTML'].map(text => store.create(text).id);
  const controller = new Controller(config, store, executor);
  controller.start();
  const transaction = store.transaction.bind(store);
  store.transaction = (apply, options) => transaction(() => {
    const value = apply();
    if (store.list({ states: ['launching'] }).length) throw Error('simulated commit failure');
    return value;
  }, options);
  const outcomes = await Promise.allSettled(ids.map(id => controller.route(store.get(id))));
  assert.ok(outcomes.every(r => r.status === 'rejected' && r.reason.message === 'simulated commit failure'));
  assert.deepEqual(calls, []);
  assert.ok(ids.every(id => other.get(id).attempt === 0 && other.get(id).state === 'routing'));
  store.transaction = transaction;
  controller.close();
  const replacement = new Controller(config, other, executor);
  replacement.start();
  try { await replacement.tick(); } finally { replacement.close(); }
  assert.deepEqual(calls, ids);
});

test('routing never promotes disabled, read-only or wrong-role Workers through ranking or adaptive feedback', async () => {
  const ids = ['sol', 'deepseek', 'gemini'];
  for (const phase of ['investigate', 'implement', 'verify']) for (const readOnly of [false, true]) {
    for (let mask = 0; mask < 64; mask++) {
      const workers = ids.map((id, i) => {
        const kind = (mask >> (2 * i)) & 3;
        return { id, agent: id, roles: kind === 3 ? ['unrelated'] : [phase], enabled: kind !== 0, readOnly: kind === 1 };
      });
      const eligible = workers.filter(w => w.enabled && w.roles.includes(phase) && (phase !== 'implement' || (!readOnly && !w.readOnly)));
      const task = { id: 'A-004.1', parentId: 'A-004', version: 7, goal: 'local', readOnly, retryPhase: phase,
        instructions: [{ version: 7, text: '修改代码' }] };
      let original;
      for (const adaptiveRouting of ['disabled', 'shadow', 'enabled']) {
        const feedback = { [phase]: { gemini: { samples: 100, passed: 100 }, sol: { samples: 100, passed: 0 } } };
        const result = await decide({ task, workers, config: { adaptiveRouting }, feedback });
        if (eligible.length) assert.ok(eligible.some(w => w.id === result.workerId), JSON.stringify({ mask, phase, readOnly }));
        else assert.equal(result.action, 'needs_input');
        if (adaptiveRouting === 'disabled') original = result.workerId;
        if (adaptiveRouting === 'shadow') assert.equal(result.workerId, original);
      }
    }
  }
});

test('Watchdog stale notifications are deduplicated by controller and Worker round, without retrying a launch', (t) => {
  const { store, other } = queue(t);
  const controller = new Controller({ staleMs: 1000 }, store, {});
  controller.start();
  try {
    assert.throws(() => new Controller({}, other, {}).start(), /已有总控/);
    const { id } = store.create('watch');
    const old = '2000-01-01T00:00:00Z';
    store.db.prepare('UPDATE controller SET heartbeat=?').run(old);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const original = store.change(id, { state: 'running', run: { dispatchId: 'd' + attempt }, attempt, updatedRunAt: old });
      for (const reader of [store, other, store]) new Controller({ staleMs: 1000 }, reader, {}).watchdog();
      assert.deepEqual(other.get(id), original);
      assert.equal(store.history(id, 10, 'worker_progress_unconfirmed').length, attempt);
      assert.equal(store.history(null, 10, 'controller_stale').length, 1);
    }
  } finally { controller.close(); }
});
