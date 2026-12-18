import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { commitPattern, evaluateActionPolicy } from './action-policy.mjs';

const exec = promisify(execFile);
const options = (cwd) => ({ cwd, timeout: 120_000, maxBuffer: 1024 * 1024, windowsHide: true });
const git = (cwd, ...args) => exec('git', ['-c', 'core.hooksPath=' +
  (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args], options(cwd));

function testCommand(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.some((path) =>
    typeof path !== 'string' || !/^[\w-][\w./*?-]+\.mjs$/.test(path) || path.split('/').includes('..'))) {
    throw new Error('Expected repository-relative Node test paths.');
  }
  return [process.execPath, '--test-reporter=tap', '--test', ...paths];
}

async function runTest([file, ...args], cwd) {
  try {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const { stdout, stderr } = await exec(file, args, { ...options(cwd), env });
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (!Number.isInteger(error.code)) throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

// Only owner-controlled profiles provide executable inputs.
export async function runSelfHeal(config, failure) {
  const settings = config.selfHeal;
  if (settings?.enabled !== true || !['test', 'ci'].includes(failure.kind) ||
      !Object.hasOwn(settings.profiles ?? {}, failure.profile)) return null;
  const profile = settings.profiles[failure.profile];
  const repro = testCommand([profile.test]);
  const regression = testCommand(profile.regression);
  const family = (role) => settings[role]?.family?.trim().toLowerCase();
  if (!commitPattern.test(failure.commit ?? '') || !['low', 'high'].includes(profile.risk) ||
      !family('review') || !family('repair') || family('review') === family('repair') ||
      !Array.isArray(profile.sourcePaths) || !profile.sourcePaths.length ||
      profile.sourcePaths.some((path) => typeof path !== 'string' ||
        !/^(?:[\w-]+\/)*[\w-][\w.-]*\.[cm]?js$/.test(path) ||
        /test|spec|fixture|acceptance|config|policy|lock/i.test(path)) ||
      !profile.regression.includes(profile.test)) {
    throw new Error('Invalid self-heal commit, risk, model families, source allowlist or regression profile.');
  }

  const root = await realpath(config.projectPath);
  const work = join(root, 'work');
  await mkdir(work, { recursive: true });
  if (await realpath(work) !== work) throw new Error('Self-heal work directory must be inside the repository.');
  const directory = await mkdtemp(join(work, 'self-heal-'));
  const workspace = join(directory, 'checkout');
  const save = (name, value) => writeFile(join(directory, name), JSON.stringify(value, null, 2) + '\n');
  await save('failure.json', failure);
  await save('reproduce.json', { commit: failure.commit, argv: repro });
  const result = { directory, status: 'blocked' };
  let added = false;
  try {
    await git(root, 'worktree', 'add', '--detach', '--', workspace, failure.commit);
    added = true;
    const baseline = await runTest(repro, workspace);
    await save('baseline.json', baseline);
    if (!baseline.code || !baseline.stdout.includes('not ok')) throw new Error('The test failure did not reproduce.');

    const adapterPath = resolve(dirname(config.configPath ?? join(root, 'config.json')), settings.adapter);
    const { repair, review } = await import(pathToFileURL(adapterPath).href);
    const patch = await repair({ workspace, failure, baseline, model: settings.repair });
    if (typeof patch !== 'string' || !patch.trim() || Buffer.byteLength(patch) > 256 * 1024) {
      throw new Error('Invalid repair patch.');
    }
    const { stdout: status } = await git(workspace, 'status', '--porcelain', '--untracked-files=all', '--ignored');
    const { stdout: head } = await git(workspace, 'rev-parse', 'HEAD');
    if (status || head.trim() !== failure.commit) throw new Error('Repair adapter modified the checkout.');
    const patchPath = join(directory, 'repair.patch');
    await writeFile(patchPath, patch);
    await git(workspace, 'apply', '--index', '--whitespace=nowarn', '--', patchPath);
    const { stdout: staged } = await git(workspace, 'diff', '--cached', '--raw', '--no-renames', '-z', failure.commit);
    const records = staged.split('\0').slice(0, -1);
    if (!records.length || records.some((entry, index) => index % 2
      ? !profile.sourcePaths.includes(entry)
      : !/^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/.test(entry))) {
      throw new Error('Patch must modify only existing allowlisted source files.');
    }
    const patchHash = createHash('sha256').update(patch).digest('hex');
    const verdict = await review({ failure, baseline, patch, patchHash, model: settings.review });
    await save('review.json', { family: family('review'), patchHash, verdict });
    if (verdict?.approved !== true || typeof verdict.details !== 'string' || !verdict.details.trim()) {
      throw new Error('Independent review did not approve the patch.');
    }
    const targeted = await runTest(repro, workspace);
    const full = await runTest(regression, workspace);
    await save('regression.json', { argv: regression, targeted, full });
    if (targeted.code || full.code) throw new Error('Repair regression failed.');

    const policy = evaluateActionPolicy(config.actionPolicy, { type: 'self_heal_apply' });
    const card = { kind: 'self_heal_apply', status: policy.decision === 'deny' ? 'denied' : 'pending',
      risk: profile.risk, approver: profile.risk === 'high' ? 'owner' : 'maintainer',
      policy, commit: failure.commit, patchHash, taskId: failure.taskId ?? null };
    await save('approval-card.json', card);
    await save('experience.json', { profile: failure.profile, ...card, result: 'validated_candidate' });
    result.status = card.status;
  } catch (error) {
    result.reason = error.message.split('\n', 1)[0];
  } finally {
    if (added) {
      try { await git(root, 'worktree', 'remove', '--force', '--', workspace); }
      catch { result.cleanupRequired = workspace; }
    }
    await save('result.json', result);
  }
  return result;
}
