import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Approvals } from './approvals.mjs';
import { Controller, Store } from './controller.mjs';

test('verified handoff policy audits in shadow, auto-applies only when enabled, and expires after a rule change', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'super-agent-policy-'));
  const project = join(root, 'project');
  const workspace = join(root, 'workspace');
  mkdirSync(project);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(project, 'init', '-b', 'main');
  git(project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'base');
  git(project, 'worktree', 'add', '-b', 'fixture-work', workspace);
  const head = git(workspace, 'rev-parse', 'HEAD');
  const store = new Store(join(root, 'state'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const ready = (verifiedCommit = head) => {
    const task = store.create('完成后创建本地交接分支');
    return store.change(task.id, (row) => {
      row.state = 'completed';
      row.worktreePath = workspace;
      row.result = { taskId: row.id, version: row.version, phase: 'verify', outcome: 'success', verifiedCommit,
        checks: [{ name: 'Fixture verification', status: 'passed' }] };
    });
  };
  const options = (mode, version = 'pilot-1') => ({ projectPath: project,
    actionPolicy: { mode, version, rules: { local_handoff: 'allow' } } });
  const shadow = new Approvals(store, options('shadow'));
  const manual = ready();
  const recommendation = await shadow.prepare(manual.id, 1);
  assert.deepEqual([recommendation.status, recommendation.policy.wouldDecide], ['pending', 'allow']);
  const enabled = new Approvals(store, options('enforce'));
  const stale = ready();
  const beforeChange = await enabled.prepare(stale.id, 1);
  await new Approvals(store, options('enforce', 'pilot-2')).execute();
  assert.equal(enabled.get(beforeChange.id).status, 'stale');
  assert.throws(() => git(project, 'show-ref', '--verify', beforeChange.target));
  const unverified = ready('f'.repeat(40));
  assert.equal((await enabled.prepare(unverified.id, 1)).status, 'pending');
  const automatic = ready();
  const approved = await enabled.prepare(automatic.id, 1);
  assert.equal(approved.decidedBy, 'project-policy');
  await enabled.execute();
  await enabled.execute();
  assert.equal(git(project, 'rev-parse', approved.target), head);
  assert.equal(store.history(automatic.id).filter(({ kind }) => kind === 'approval_applied').length, 1);
});

test('approval survives restart, sibling runs, and repeated approval applies exactly one Git change', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'super-agent-approval-'));
  const project = join(root, 'project');
  const workspace = join(root, 'workspace');
  mkdirSync(project);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(project, 'init', '-b', 'main');
  writeFileSync(join(project, 'fixture.txt'), 'base\n');
  git(project, 'add', 'fixture.txt');
  git(project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'base');
  git(project, 'worktree', 'add', '-b', 'fixture-work', workspace);
  writeFileSync(join(workspace, 'fixture.txt'), 'verified work\n');
  git(workspace, 'add', 'fixture.txt');
  git(workspace, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'approved result');
  const data = join(root, 'state');
  const config = { projectPath: project, approvals: true, maxParallel: 2, maxAttempts: 5,
    workers: [{ id: 'fixture', agent: 'fixture', roles: ['any'] }] };
  let store = new Store(data);
  let controller;
  t.after(() => {
    controller?.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const task = store.create('完成后创建本地交接分支');
  store.change(task.id, (row) => {
    row.state = 'completed';
    row.worktreePath = workspace;
    row.result = { version: 1, summary: 'Fixture passed', checks: [{ name: 'fixture', status: 'passed' }] };
  });
  const peer = store.create('添加一个独立文件');
  controller = new Controller(config, store, { async launch() { return { sessionId: 'fixture' }; } });
  controller.start();
  await controller.tick();
  const pending = new Approvals(store, config).snapshot().approvals[0].card;
  assert.equal(store.get(task.id).state, 'awaiting_approval');
  assert.equal(store.get(peer.id).state, 'running');
  assert.throws(() => git(project, 'show-ref', '--verify', pending.target));
  controller.close();
  controller = null;
  store.close();
  store = new Store(data);
  const approvals = new Approvals(store, config);
  assert.equal(approvals.get(pending.id).status, 'pending');
  approvals.decide(pending.id, 'approve');
  approvals.decide(pending.id, 'approve');
  await approvals.execute();
  await approvals.execute();
  assert.equal(git(project, 'rev-parse', pending.target), pending.source);
  assert.equal(git(project, 'branch', '--show-current'), 'main');
  assert.equal(store.history(task.id).filter((e) => e.kind === 'approval_applied').length, 1);
  assert.equal(store.get(task.id).state, 'completed');
  assert.ok(approvals.snapshot().reviews.some(({ id }) => id === task.id));
  approvals.review(task.id, 1);
  assert.equal(approvals.snapshot().reviews.some(({ id }) => id === task.id), false);
});
