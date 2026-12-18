import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runSelfHeal } from './self-heal.mjs';

test('local CI failure yields a reproduced, reviewed and regression-tested patch awaiting approval', async (t) => {
  const scratch = resolve(import.meta.dirname, '../../work');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'heal-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c',
    'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args],
  { cwd: root, encoding: 'utf8' }).trim();
  const write = (name, text) => writeFileSync(join(root, name), text);
  git('init', '-q');
  write('.gitignore', '/work/\n');
  write('answer.mjs', 'export const answer = 41;\n');
  write('answer.test.mjs', [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { answer } from './answer.mjs';",
    "test('known defect', () => assert.equal(answer, 42));",
  ].join('\n'));
  write('extra.test.mjs', "import test from 'node:test';\ntest('other regression', () => {});\n");
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  mkdirSync(join(root, 'work'));
  write('work/adapter.mjs', [
    "import { readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "import { createHash } from 'node:crypto';",
    "export function repair({ workspace, model }) {",
    "  if (model.family !== 'fixture-repair') throw Error('wrong repair family');",
    "  const old = readFileSync(join(workspace, 'answer.mjs'), 'utf8').trim();",
    "  return ['diff --git a/answer.mjs b/answer.mjs', '--- a/answer.mjs', '+++ b/answer.mjs',",
    "    '@@ -1 +1 @@', '-' + old, '+' + old.replace('41', '42'), ''].join('\\n');",
    "}",
    "export function review({ patch, patchHash, model }) {",
    "  const approved = model.family === 'fixture-review' && patch.includes('+export const answer = 42;')",
    "    && createHash('sha256').update(patch).digest('hex') === patchHash;",
    "  return { approved, details: 'Checked expected value and patch identity.' };",
    "}",
  ].join('\n'));
  const config = { projectPath: root, selfHeal: { enabled: true, adapter: 'work/adapter.mjs',
    repair: { family: 'fixture-repair' }, review: { family: 'fixture-review' },
    profiles: { answer: { test: 'answer.test.mjs', regression: ['answer.test.mjs', 'extra.test.mjs'],
      sourcePaths: ['answer.mjs'], risk: 'high' } } } };
  const failure = { kind: 'ci', profile: 'answer', commit, signalId: 'ci-1' };
  assert.equal(await runSelfHeal({ projectPath: root }, failure), null);
  assert.equal(await runSelfHeal(config, { ...failure, kind: 'build' }), null);
  await assert.rejects(runSelfHeal({ ...config, selfHeal: { ...config.selfHeal,
    review: { family: 'fixture-repair' } } }, failure), /model families/);
  write('work/config.json', JSON.stringify({ ...config, dataDir: 'state', selfHeal: { ...config.selfHeal, adapter: 'adapter.mjs' } }));
  write('work/event.json', JSON.stringify({
    source: 'local-ci', status: 'failed', id: failure.signalId, thread: 'answer', text: 'known defect', commit,
  }));
  const importSignal = () => JSON.parse(execFileSync(process.execPath, [
    '--no-warnings', join(import.meta.dirname, 'agent.mjs'), 'event',
    '--config', join(root, 'work/config.json'), join(root, 'work/event.json'), '--json',
  ], { cwd: root, encoding: 'utf8' }));
  const { selfHeal: result } = importSignal();
  assert.deepEqual(importSignal(), { inserted: false, taskId: null });
  assert.equal(result.status, 'pending', result.reason);
  const read = (name) => readFileSync(join(result.directory, name), 'utf8');
  const json = (name) => JSON.parse(read(name + '.json'));
  assert.deepEqual(json('reproduce').argv.slice(-2), ['--test', 'answer.test.mjs']);
  assert.match(json('baseline').stdout, /not ok/);
  assert.match(read('repair.patch'), /\+export const answer = 42;/);
  assert.equal(json('review').verdict.approved, true);
  assert.equal(json('regression').targeted.code, 0);
  assert.equal(json('regression').full.code, 0);
  assert.match(json('regression').full.stdout, /other regression/);
  assert.equal(json('approval-card').approver, 'owner');
  assert.equal(json('approval-card').status, 'pending');
  assert.equal(json('approval-card').patchHash, json('review').patchHash);
  assert.equal(json('experience').result, 'validated_candidate');
  if (process.env.ORCA_SELF_HEAL_KEEP_FIXTURE === '1') {
    const evidence = mkdtempSync(join(scratch, 'self-heal-fixture-evidence-'));
    cpSync(result.directory, evidence, { recursive: true });
    t.diagnostic(evidence);
  }
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD'), commit);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});
