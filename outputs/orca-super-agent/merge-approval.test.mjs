import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Approvals } from './approvals.mjs';
import { Store } from './controller.mjs';
import { taskCommand } from './task-commands.mjs';

test('enforce leaves a main-branch ref unchanged until explicit approval', async (t) => {
  const f = fixture(t);
  f.git(f.project, 'switch', '--detach');
  const config = { projectPath: f.project, dataDir: f.data, approvals: true,
    actionPolicy: { mode: 'enforce', version: 'test', rules: {} } };
  const card = await taskCommand(f.store, config, 'prepareMerge', { id: f.task.id, version: 1, branch: 'main' });
  assert.equal(card.status, 'pending');
  const approvals = new Approvals(f.store, config);
  await approvals.execute();
  assert.equal(f.git(f.project, 'rev-parse', 'main'), f.base);
  taskCommand(f.store, config, 'decide', { id: card.id, decision: 'approve' });
  await approvals.execute();
  assert.equal(f.git(f.project, 'rev-parse', 'main'), f.source);
});

function fixture(t, diverged = false, conflict = false) {
  const folder = mkdtempSync(join(tmpdir(), 'super-agent-merge-'));
  const project = join(folder, 'project');
  const workspace = join(folder, 'workspace');
  const data = join(folder, 'state');
  mkdirSync(project);
  const git = (path, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
    { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (path, file, value) => {
    writeFileSync(join(path, file), value + '\n');
    git(path, 'add', '--', file);
    git(path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', value);
    return git(path, 'rev-parse', 'HEAD');
  };
  git(project, 'init', '-b', 'main');
  const base = commit(project, 'base.txt', 'base');
  git(project, 'branch', 'release');
  git(project, 'worktree', 'add', '-b', 'feature', workspace);
  const source = commit(workspace, conflict ? 'base.txt' : 'feature.txt', 'feature');
  const advance = (file = 'target.txt', value = 'target') => {
    const path = join(folder, 'release-temp');
    git(project, 'worktree', 'add', path, 'release');
    const head = commit(path, file, value);
    git(project, 'worktree', 'remove', path);
    return head;
  };
  const target = diverged ? advance(conflict ? 'base.txt' : 'target.txt') : base;
  const config = { projectPath: project, dataDir: data };
  let store = new Store(data);
  const task = store.create('实现并交付');
  store.change(task.id, (row) => {
    row.state = 'completed';
    row.worktreePath = workspace;
    row.result = { version: 1, summary: 'verified', verifiedCommit: source };
  });
  t.after(() => {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return {
    folder, project, workspace, data, base, source, target, task, advance, commit, git,
    get approvals() { return new Approvals(store, config); },
    get store() { return store; },
    restart() { store.close(); store = new Store(data); },
  };
}

for (const [operation, kind] of [['prepare', 'handoff'], ['prepareMerge', 'merge']]) {
  test(`Orca approval panel persists a ${kind} card after Git checks`, (t) => {
    const f = fixture(t);
    const config = join(f.folder, 'panel.json');
    writeFileSync(config, JSON.stringify({ projectPath: f.project, dataDir: f.data, approvals: true }));
    const panel = fileURLToPath(new URL('./approval-panel-api.mjs', import.meta.url));
    const raw = execFileSync(process.execPath, [panel, config, operation,
      JSON.stringify({ id: f.task.id, version: 1, branch: 'release' })], { encoding: 'utf8' });
    const response = JSON.parse(raw);
    assert.equal(response.ok, true, response.error);
    assert.equal(response.result.kind, kind);
    assert.equal(f.approvals.get(response.result.id).status, 'pending');
    assert.equal(f.git(f.project, 'rev-parse', 'release'), f.base);
  });
}

test('approval fast-forwards the selected branch once across restart and retains the main checkout', async (t) => {
  const f = fixture(t);
  const card = await f.approvals.prepareMerge(f.task.id, 1, 'release');
  assert.equal(card.method, 'fast-forward');
  assert.equal(f.git(f.project, 'rev-parse', 'release'), f.base);
  f.approvals.decide(card.id, 'approve');
  f.approvals.decide(card.id, 'approve');
  f.restart();
  await f.approvals.execute();
  await f.approvals.execute();
  assert.equal(f.git(f.project, 'rev-parse', 'release'), f.source);
  assert.equal(f.git(f.project, 'rev-parse', 'HEAD'), f.base);
  assert.equal(f.store.get(f.task.id).state, 'completed');
  assert.equal(f.store.history(f.task.id).filter((event) => event.kind === 'approval_applied').length, 1);
  assert.doesNotMatch(f.git(f.project, 'worktree', 'list', '--porcelain'), /merge-worktrees/);
});

test('moving the target invalidates the approval; a new card merges the exact diverged pair', async (t) => {
  const f = fixture(t);
  const old = await f.approvals.prepareMerge(f.task.id, 1, 'release');
  f.approvals.decide(old.id, 'approve');
  const changed = f.advance();
  await f.approvals.execute();
  assert.equal(f.approvals.get(old.id).status, 'stale');
  assert.equal(f.git(f.project, 'rev-parse', 'release'), changed);
  const fresh = await f.approvals.prepareMerge(f.task.id, 1, 'release');
  assert.notEqual(fresh.id, old.id);
  assert.equal(fresh.method, 'merge-commit');
  assert.equal(fresh.expected, changed);
  assert.equal(f.approvals.decide(old.id, 'approve').status, 'stale');
  f.approvals.decide(fresh.id, 'approve');
  await f.approvals.execute();
  const tip = f.git(f.project, 'rev-parse', 'release');
  assert.equal(f.git(f.project, 'show', '-s', '--format=%P', tip), `${changed} ${f.source}`);
  assert.equal(f.git(f.project, 'rev-parse', `${tip}^{tree}`), fresh.tree);
  assert.equal(f.git(f.project, 'show', 'release:feature.txt'), 'feature');
  assert.equal(f.git(f.project, 'show', 'release:target.txt'), 'target');
  const applied = f.approvals.get(fresh.id);
  // Emulate the durable state just after Git succeeds but before the result is recorded.
  f.approvals.put({ ...applied, status: 'applying' });
  f.store.change(f.task.id, (task) => { task.state = 'awaiting_approval'; });
  f.restart();
  await f.approvals.execute();
  assert.equal(f.git(f.project, 'rev-parse', 'release'), tip);
  assert.equal(f.approvals.get(fresh.id).status, 'applied');
});

test('changed source requires re-verification, and a checked-out target is never touched', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.approvals.prepareMerge(f.task.id, 1, 'main'), /检出/);
  const pending = await f.approvals.prepareMerge(f.task.id, 1, 'release');
  f.approvals.decide(pending.id, 'approve');
  f.commit(f.workspace, 'feature.txt', 'unverified');
  await f.approvals.execute();
  assert.equal(f.approvals.get(pending.id).status, 'stale');
  assert.equal(f.git(f.project, 'rev-parse', 'release'), f.base);
  await assert.rejects(f.approvals.prepareMerge(f.task.id, 1, 'release'), /复核/);
});

test('conflicting edits stop before an approval can change the target', async (t) => {
  const f = fixture(t, true, true);
  await assert.rejects(f.approvals.prepareMerge(f.task.id, 1, 'release'), /冲突/);
  assert.equal(f.git(f.project, 'rev-parse', 'release'), f.target);
  assert.equal(f.approvals.snapshot().approvals.length, 0);
});

test('target checked out after approval stays unchanged', async (t) => {
  const f = fixture(t);
  const pending = await f.approvals.prepareMerge(f.task.id, 1, 'release');
  f.approvals.decide(pending.id, 'approve');
  f.git(f.project, 'switch', 'release');
  await f.approvals.execute();
  assert.equal(f.approvals.get(pending.id).status, 'blocked');
  assert.equal(f.git(f.project, 'rev-parse', 'HEAD'), f.base);
  assert.equal(f.git(f.project, 'status', '--porcelain'), '');
});
