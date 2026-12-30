import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, writeFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { commitPattern, evaluateActionPolicy } from './action-policy.mjs';
const exec = promisify(execFile);
const options = (cwd) => ({ cwd, timeout: 120_000, maxBuffer: 1024 * 1024, windowsHide: true });
const git = (cwd, ...args) => exec('git', ['-c', 'core.hooksPath=' +
        (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args], options(cwd));
function testCommand(paths) {
    if (!Array.isArray(paths) || !paths.length || paths.some((path) => typeof path !== 'string' || !/^[\w-][\w./*?-]+\.mjs$/.test(path) || path.split('/').includes('..'))) {
        throw new Error('Expected repository-relative Node test paths.');
    }
    return [process.execPath, '--test-reporter=tap', '--test', ...paths];
}
async function runTest([file, ...args], cwd) {
    try {
        const env = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG'].filter(k => process.env[k])
            .map(k => [k, process.env[k]]));
        const { stdout, stderr } = await exec(file, args, { ...options(cwd), env });
        return { code: 0, stdout, stderr };
    }
    catch (error) {
        if (!Number.isInteger(error.code))
            throw error;
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
}
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function experienceKey(profile, failure) {
    return hash([failure.profile, profile.revision, profile.test, profile.property, profile.sourcePaths,
        failure.check?.criterionId, failure.kind, process.versions.node]);
}
export function recallRepair(store, key, commit) {
    const row = store.statement("SELECT payload,at FROM events WHERE kind='self_heal_result' AND json_extract(payload,'$.key')=? ORDER BY seq DESC LIMIT 1").get(key);
    if (!row || Date.now() - Date.parse(row.at) > 30 * 86400000)
        return null;
    const { status, patchHash, counterexample, base } = JSON.parse(row.payload);
    if (status !== 'pending' || !patchHash || !counterexample || commit !== base)
        return null;
    return { patchHash, counterexample, base };
}
// Trusted local owner supplies an oracle table. Worker messages never become test code.
async function propertyProbe(workspace, profile, save) {
    const p = profile.property;
    if (!p)
        return null;
    if (!profile.sourcePaths.includes(p.module) || !/^[a-zA-Z_$][\w$]*$/.test(p.export ?? '') ||
        !Array.isArray(p.cases) || p.cases.length < 2 || p.cases.length > 256 ||
        p.cases.some(x => !Array.isArray(x?.args) || !Object.hasOwn(x, 'expected')) ||
        JSON.stringify(p).length > 65536)
        throw Error('Invalid property domain');
    const name = 'orca-property.test.mjs';
    const probe = join(workspace, name);
    const cases = [...p.cases].sort((a, b) => JSON.stringify(a.args).length - JSON.stringify(b.args).length);
    const lines = ["import test from 'node:test';", "import assert from 'node:assert/strict';",
        "import * as target from " + JSON.stringify('./' + p.module) + ";",
        ...cases.map((x, i) => "test('case-" + i + "', async()=>assert.deepEqual(await target[" +
            JSON.stringify(p.export) + "](...JSON.parse(" + JSON.stringify(JSON.stringify(x.args)) + ")),JSON.parse(" +
            JSON.stringify(JSON.stringify(x.expected)) + ")));")];
    const code = lines.join('\n');
    const run = async () => {
        await writeFile(probe, code, { flag: 'wx' });
        try {
            return await runTest(testCommand([name]), workspace);
        }
        finally {
            await unlink(probe);
        }
    };
    const baseline = await run();
    const first = /not ok \d+ - case-(\d+)/.exec(baseline.stdout);
    if (!baseline.code || !first || !baseline.stdout.includes('ERR_ASSERTION'))
        throw Error('Property lacks a failing counterexample');
    const counterexample = hash(cases[Number(first[1])]);
    await save('property.json', { code, counterexample, caseIndex: Number(first[1]), baseline });
    return { run, counterexample };
}
// Only owner-controlled profiles provide executable inputs.
export async function runSelfHeal(config, failure) {
    const settings = config.selfHeal;
    if (settings?.enabled !== true || !['test', 'ci'].includes(failure.kind) ||
        !Object.hasOwn(settings.profiles ?? {}, failure.profile))
        return null;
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
    if (await realpath(work) !== work)
        throw new Error('Self-heal work directory must be inside the repository.');
    const directory = await mkdtemp(join(work, 'self-heal-'));
    const workspace = join(directory, 'checkout');
    const save = (name, value) => writeFile(join(directory, name), JSON.stringify(value, null, 2) + '\n');
    const { details, check, ...metadata } = failure;
    await save('failure.json', { ...metadata, criterion: check?.criterionId, inputHash: hash([details, check]) });
    await save('reproduce.json', { commit: failure.commit, argv: repro });
    const result = { directory, status: 'blocked' };
    let added = false;
    try {
        await git(root, 'worktree', 'add', '--detach', '--', workspace, failure.commit);
        added = true;
        const baseline = await runTest(repro, workspace);
        await save('baseline.json', baseline);
        if (!baseline.code || !baseline.stdout.includes('not ok'))
            throw new Error('The test failure did not reproduce.');
        const probe = await propertyProbe(workspace, profile, save);
        const adapterPath = resolve(dirname(config.configPath ?? join(root, 'config.json')), settings.adapter);
        const { repair, review } = await import(pathToFileURL(adapterPath).href);
        const patch = await repair({ workspace, failure, baseline, model: settings.repair });
        if (typeof patch !== 'string' || !patch.trim() || Buffer.byteLength(patch) > 256 * 1024) {
            throw new Error('Invalid repair patch.');
        }
        const { stdout: status } = await git(workspace, 'status', '--porcelain', '--untracked-files=all', '--ignored');
        const { stdout: head } = await git(workspace, 'rev-parse', 'HEAD');
        if (status || head.trim() !== failure.commit)
            throw new Error('Repair adapter modified the checkout.');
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
        const approvedTree = (await git(workspace, 'write-tree')).stdout.trim();
        const verdict = await review({ failure, baseline, patch, patchHash, model: settings.review });
        await save('review.json', { family: family('review'), patchHash, verdict });
        if (verdict?.approved !== true || typeof verdict.details !== 'string' || !verdict.details.trim()) {
            throw new Error('Independent review did not approve the patch.');
        }
        const targeted = await runTest(repro, workspace);
        const full = await runTest(regression, workspace);
        await save('regression.json', { argv: regression, targeted, full });
        if (targeted.code || full.code)
            throw new Error('Repair regression failed.');
        let propertyHash = null;
        if (probe) {
            const after = await probe.run();
            propertyHash = hash(after);
            await save('property-after.json', after);
            if (after.code)
                throw Error('Property still fails');
        }
        const stagedTree = (await git(workspace, 'write-tree')).stdout.trim();
        const diff = await git(workspace, 'diff', '--exit-code');
        if (diff.stdout || (await git(workspace, 'rev-parse', 'HEAD')).stdout.trim() !== failure.commit ||
            stagedTree !== approvedTree)
            throw Error('Reviewed source changed during validation');
        const policy = evaluateActionPolicy(config.actionPolicy, { type: 'self_heal_apply' });
        const card = { kind: 'self_heal_apply', status: policy.decision === 'deny' ? 'denied' : 'pending',
            risk: profile.risk, approver: profile.risk === 'high' ? 'owner' : 'maintainer',
            policy, commit: failure.commit, patchHash, taskId: failure.taskId ?? null };
        await save('approval-card.json', card);
        await save('experience.json', { profile: failure.profile, ...card, result: 'validated_candidate' });
        const validation = { base: failure.commit, tree: stagedTree, patchHash,
            baselineHash: hash(baseline), reviewHash: hash({ family: family('review'), patchHash, verdict }), targetedHash: hash(targeted), regressionHash: hash({ argv: regression, full }),
            propertyHash, counterexampleHash: probe?.counterexample ?? null, profileHash: hash(profile), repairFamilyHash: hash(family('repair')), reviewFamilyHash: hash(family('review')) };
        Object.assign(result, { ...(config.evolution?.enabled === true && config.evolution.repairLifecycle === true && { validation }), status: card.status, patchHash, base: failure.commit, risk: profile.risk,
            counterexample: probe?.counterexample, reused: Boolean(failure.prior) });
    }
    catch (error) {
        result.reason = error.message.split('\n', 1)[0];
    }
    finally {
        if (added) {
            try {
                await git(root, 'worktree', 'remove', '--force', '--', workspace);
            }
            catch {
                result.cleanupRequired = workspace;
            }
        }
        await save('result.json', result);
    }
    return result;
}
