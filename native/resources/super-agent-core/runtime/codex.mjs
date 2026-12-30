import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { parseWorkerReport } from './worker-report.mjs';
// Persisted JSON has an expected schema; original owner/identity checks remain
// in their original control-flow positions. A type cast does not confer proof.
const exec = promisify(execFile);
const moduleFile = fileURLToPath(import.meta.url);
const windows = process.platform === 'win32';
const defaultCodex = windows ? 'codex.exe' : 'codex';
const gitNullConfig = windows ? 'NUL' : '/dev/null';
const defaultTimeoutMs = 30 * 60 * 1000;
const directReceiptProtocol = 'orca-direct-launch/v2';
const formatRecordFile = 'receipt-format-v2.json';
const workerStartGraceMs = 30_000; // Same original helper-start window used by inspect.
const launchUnconfirmed = (detail) => Object.assign(new Error(detail), { uncertain: true, replayDenied: true });
const topLevelArgs = ['rev-parse', '--show-toplevel'];
const reportLimit = 128 * 1024;
function key(value) {
    return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}
const runKey = (id, version, attempt) => key(JSON.stringify([id, version, attempt]));
function readJson(path) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    }
}
function writeJson(path, value, flush = false) {
    const pending = path + '.pending';
    writeFileSync(pending, JSON.stringify(value), { flag: 'wx', flush });
    renameSync(pending, path);
}
function samePath(a, b) {
    const normalize = (value) => windows ? value.toLowerCase() : value;
    return normalize(realpathSync(a)) === normalize(realpathSync(b));
}
async function git(args, cwd, timeout = 20_000) {
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
        if (/^git_/i.test(name))
            delete env[name];
    }
    env.GIT_CONFIG_NOSYSTEM = '1';
    env.GIT_CONFIG_GLOBAL = gitNullConfig;
    env.GIT_TERMINAL_PROMPT = '0';
    const trustedPath = realpathSync(cwd).replaceAll('\\', '/');
    const { stdout } = await exec('git', [
        '-c', 'safe.directory=' + trustedPath,
        '-c', 'core.hooksPath=' + gitNullConfig,
        '-c', 'gc.auto=0', ...args,
    ], { cwd, env, timeout, maxBuffer: 64 * 1024, windowsHide: true });
    return stdout.trim();
}
function loadReport(path, run) {
    try {
        const { size } = statSync(path);
        if (size === 0)
            return { emptyOutput: true };
        if (size > reportLimit)
            return { invalidReport: true };
        const report = parseWorkerReport(readFileSync(path, 'utf8'), run, { legacy: true, limit: reportLimit });
        if (report)
            return { report: { ...report, attempt: run.attempt } };
    }
    catch { }
    return { invalidReport: true };
}
export class Codex {
    constructor(config) {
        this.project = resolve(config.projectPath);
        this.data = resolve(config.dataDir);
        this.peer = config.mode === 'peer';
        this.binary = this.peer ? config.peerPath : config.codexPath || defaultCodex;
        this.peerArgs = config.peerArgs ?? [];
        const timeout = config.codexTimeoutMs ?? defaultTimeoutMs;
        if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 24 * 60 * 60 * 1000) {
            throw new Error('codexTimeoutMs must be a whole number between 1000 and 86400000');
        }
        this.timeout = timeout;
        if (windows && !this.binary.toLowerCase().endsWith('.exe')) {
            throw new Error('On Windows, the configured worker must be a native .exe.');
        }
    }
    async projectRoot() {
        const root = await git(topLevelArgs, this.project);
        if (!samePath(root, this.project))
            throw new Error('projectPath must be the root of the Git checkout');
        return root;
    }
    async doctor() {
        await this.projectRoot();
        if (this.peer) {
            if (!statSync(this.binary).isFile())
                throw new Error('peerPath is not a local executable file.');
            return { ok: true, available: true, mode: 'peer', project: this.project };
        }
        const { stdout } = await exec(this.binary, ['--version'], {
            timeout: 10_000, maxBuffer: 32 * 1024, windowsHide: true,
        });
        return {
            ok: true, available: true, mode: 'codex', version: stdout.trim(),
            project: this.project, agents: [{ id: 'codex', installed: true, default: true }],
            capabilities: { steerActiveTurn: false, stopConfirmsProcessTree: false },
            detail: 'Codex executable and Git checkout verified. Model access requires a successful turn.',
        };
    }
    async workspaceFor(task, issue = send => send()) {
        const project = await this.projectRoot();
        const workspaces = join(this.data, 'workspaces');
        const directory = task.workspaceFrom ? task.worktreePath : join(workspaces, key(task.id));
        if (!directory || !/^[a-f0-9]{24}$/.test(relative(workspaces, directory))) {
            throw new Error('Shared checkout identity could not be verified.');
        }
        const workspaceKey = basename(directory);
        const ready = join(workspaces, workspaceKey + '.json');
        const existing = readJson(ready);
        if (existing) {
            if (existing.project !== this.project || !existing.taskId || key(existing.taskId) !== workspaceKey ||
                (!task.workspaceFrom && existing.taskId !== task.id) ||
                !existsSync(join(directory, '.git')) || !samePath(directory, await git(topLevelArgs, directory))) {
                throw new Error('Existing task checkout identity could not be verified');
            }
            return { directory, base: existing.base };
        }
        if (task.workspaceFrom)
            throw new Error('The shared checkout has no confirmed owner.');
        const base = await git(['rev-parse', '--verify', 'HEAD^{commit}'], project);
        if (task.baseCommit && task.baseCommit !== base)
            throw new Error('Project HEAD changed after task submission');
        if (existsSync(directory))
            throw new Error('Previous checkout preparation is incomplete, inspect the task directory before retrying');
        issue(() => mkdirSync(workspaces, { recursive: true }));
        // A local bundle pins committed Git data without retaining shared objects
        // or invoking the source repository's upload-pack shell on Windows.
        const bundle = join(workspaces, randomUUID() + '.bundle');
        try {
            await issue(() => git(['bundle', 'create', bundle, 'HEAD'], project, 120_000));
            await issue(() => git(['clone', '--no-checkout', '--', bundle, directory], project, 120_000));
        }
        finally {
            if (existsSync(bundle))
                unlinkSync(bundle);
        }
        await issue(() => git(['checkout', '--detach', base, '--'], directory, 120_000));
        await issue(() => git(['remote', 'remove', 'origin'], directory));
        issue(() => writeJson(ready, { project: this.project, taskId: task.id, base }));
        return { directory, base };
    }
    async launch({ task, worker, attempt, prompt, issue = send => send() }) {
        if (!this.peer && worker.agent !== 'codex')
            throw new Error('Direct Codex mode only supports the codex executor');
        if (worker.effort && !/^[a-z][a-z0-9_-]*$/i.test(worker.effort)) {
            throw new Error('Invalid Codex effort setting');
        }
        const identity = { id: task.id, runVersion: task.version, attempt };
        const runDir = this.#runDir(identity);
        const previous = await this.recover(identity);
        if (previous)
            return previous;
        const { directory, base } = await this.workspaceFor(task, issue).catch((error) => {
            error.uncertain = false;
            throw error;
        });
        const receipt = {
            receiptProtocol: directReceiptProtocol,
            kind: this.peer ? 'direct-peer' : 'direct-codex', taskId: task.id, version: task.version, attempt,
            runDir, path: directory, worktreePath: directory, worktreeId: directory, baseCommit: base,
            sessionId: 'direct-codex:' + basename(runDir),
        };
        try {
            issue(() => {
                mkdirSync(join(this.data, 'runs'), { recursive: true });
                mkdirSync(runDir);
            });
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
            const matched = await this.recover(identity);
            if (matched)
                return matched;
            throw launchUnconfirmed('Existing invocation has no complete launch record; refusing to launch a duplicate');
        }
        const args = this.peer ? this.peerArgs : this.codexArgs(worker, runDir);
        const input = this.peer ? JSON.stringify({
            protocol: 'orca-worker-v1', taskId: task.id, version: task.version, attempt,
            worker: worker.id, readOnly: Boolean(task.readOnly || task.phase !== 'implement'),
            acceptance: task.acceptance ?? [], prompt,
        }) : prompt;
        const request = { receiptProtocol: directReceiptProtocol, receipt, binary: this.binary, args, prompt: input, directory, timeout: this.timeout, time: Date.now() };
        const expected = receiptHash(request);
        const deadline = performance.now() + workerStartGraceMs;
        const child = issue(() => {
            // Preserve the canonical runDir admission key shared with old helpers.
            // The independent format record precedes the request; an interrupted
            // format write or a later missing version field cannot become legacy.
            writeJson(join(runDir, formatRecordFile), { receiptProtocol: directReceiptProtocol, requestSHA256: expected }, true);
            writeJson(join(runDir, 'request.json'), request, true);
            return spawn(process.execPath, [moduleFile, '--run', runDir], {
                stdio: 'ignore', detached: true, windowsHide: true,
            });
        });
        let helperExited = false;
        child.once('exit', () => { helperExited = true; });
        try {
            await new Promise((resolveSpawn, rejectSpawn) => {
                child.once('spawn', resolveSpawn);
                child.once('error', rejectSpawn);
            });
        }
        catch (error) {
            throw launchUnconfirmed('The original helper spawn is unconfirmed: ' + String(error?.message ?? error));
        }
        finally {
            child.unref();
        }
        // An OS spawn event belongs to the helper, not to the actual Worker. The
        // original request is already durable; failure to see its worker marker
        // neither verifies launch nor permits a second invocation. An exact final
        // receipt also covers a very fast worker or cancellation before start.
        while (true) {
            const evidence = directEvidence(runDir, receipt);
            if (!evidence.strict || !evidence.request || receiptHash(evidence.request) !== expected)
                throw launchUnconfirmed('The original Worker launch request cannot be matched; do not retry.');
            if (evidence.started || evidence.finished)
                return receipt;
            if (helperExited || performance.now() >= deadline)
                throw launchUnconfirmed('The original helper lacks a complete Worker start or final receipt; do not retry.');
            await delay(25);
        }
    }
    codexArgs(worker, runDir) {
        const sqlite = join(this.data, 'codex-sqlite');
        mkdirSync(sqlite, { recursive: true });
        return ['-a', 'never', 'exec', '-c', 'sqlite_home=' + JSON.stringify(sqlite),
            '--sandbox', 'workspace-write', '--ephemeral', '--json', '--color', 'never',
            '--output-last-message', join(runDir, 'last-message.txt'),
            ...(worker.model ? ['--model', worker.model] : []),
            ...(worker.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(worker.effort)] : []), '-'];
    }
    #runDir({ id, runVersion, attempt }) {
        return join(this.data, 'runs', runKey(id, runVersion, attempt));
    }
    async recover(identity) {
        const { id, runVersion, attempt } = identity;
        const runDir = this.#runDir(identity);
        const { request, started, finished, strict, legacyConflict } = directEvidence(runDir);
        if (!request || legacyConflict)
            return null;
        const receipt = request.receipt;
        if (receipt?.taskId !== id || receipt.version !== runVersion || receipt.attempt !== attempt ||
            this.ownedRun(receipt) !== runDir) {
            throw new Error('Persisted Codex launch receipt could not be matched to this task');
        }
        // A recognized new-format record can never take the historical hashless
        // branch. directEvidence checks the same admission and receipts as launch.
        if (strict)
            return started || finished ? receipt : null;
        // Only genuinely historical records may have a valid hashless final.
        return started?.receiptHash === receiptHash(request) || finished ? receipt : null;
    }
    async inspect(run) {
        const runDir = this.ownedRun(run);
        let evidence;
        try {
            evidence = directEvidence(runDir, run);
        }
        catch (error) {
            return { state: 'unknown', detail: error.message };
        }
        if (evidence.legacyConflict)
            return { state: 'unknown', detail: 'The historical Worker evidence conflicts with its original request; do not retry.' };
        const { finished, admitted: started, request } = evidence;
        if (finished?.status === 'terminated-unconfirmed')
            return { state: 'unknown', detail: finished.detail };
        if (finished?.status === 'cancelled-before-start') {
            return { state: 'exited', stopped: true, detail: finished.detail };
        }
        if (finished?.status === 'finished') {
            const reportFile = run.kind === 'direct-peer' ? 'events.jsonl' : 'last-message.txt';
            // A failing process can already have written files and emitted a receipt.
            // Keep that output for inspection without accepting it as success or replaying it.
            const hasOutput = (name) => (statSync(join(runDir, name), { throwIfNoEntry: false })?.size ?? 0) > 0;
            const output = finished.code === 0 ? loadReport(join(runDir, reportFile), run)
                : { invalidReport: hasOutput(reportFile) || (reportFile !== 'events.jsonl' && hasOutput('events.jsonl')) };
            return {
                state: output.report ? 'idle' : 'exited', ...output,
                detail: finished.code !== 0 ? 'Codex exited without a successful run. See stderr.log.'
                    : output.report ? 'Codex turn complete.' : 'Codex turn ended without a valid task report.',
            };
        }
        if (started && request && Date.now() < started.time + request.timeout + 30_000) {
            return { state: 'running', detail: 'Waiting for the direct Codex turn.' };
        }
        return request && Date.now() < request.time + workerStartGraceMs
            ? { state: 'running', detail: 'Waiting for the direct Codex helper to start.' }
            : { state: 'unknown', detail: 'There is no final process receipt. Inspect the run before continuing.' };
    }
    async send() {
        return { accepted: false, supported: false,
            detail: 'Direct Codex exec cannot steer a live turn. Apply the new version after the turn ends.' };
    }
    async stop(run, { issue = send => send() } = {}) {
        const runDir = this.ownedRun(run);
        let finished;
        try {
            const evidence = directEvidence(runDir, run);
            if (evidence.legacyConflict)
                return { stopped: false, confirmed: false, detail: 'The historical Worker evidence conflicts with its original request; do not retry.' };
            finished = evidence.finished;
        }
        catch (error) {
            return { stopped: false, confirmed: false, detail: error.message };
        }
        if (finished?.status === 'cancelled-before-start' || finished?.status === 'finished') {
            return { stopped: true, confirmed: true, detail: 'The direct Codex turn is no longer executing.' };
        }
        if (finished)
            return { stopped: false, confirmed: false, detail: finished.detail };
        issue(() => writeFileSync(join(runDir, 'cancel'), '', { flag: 'a' }));
        return { stopped: false, confirmed: false,
            detail: 'Cancellation requested. The process tree is unverified until the helper confirms its state.' };
    }
    ownedRun(run) {
        const directory = resolve(run.runDir);
        const expected = runKey(run.taskId, run.version, run.attempt);
        if (relative(join(this.data, 'runs'), directory) !== expected || !isAbsolute(run.runDir)) {
            throw new Error('Run directory does not belong to this coordinator');
        }
        return directory;
    }
}
const receiptHash = (request) => {
    const original = [request.receipt ?? null, request.binary, request.args, request.directory, request.prompt, request.time, request.timeout];
    return createHash('sha256').update(JSON.stringify(request.receiptProtocol === directReceiptProtocol ? [directReceiptProtocol, ...original] : original)).digest('hex');
};
const ownField = (value, key) => !!value && typeof value === 'object' && Object.hasOwn(value, key);
const terminalStatus = (value) => ['finished', 'cancelled-before-start', 'terminated-unconfirmed'].includes(value.status);
function directEvidence(runDir, expectedReceipt) {
    try {
        // Read each write-once record by ENOENT, not truthiness: present JSON
        // null/false/arrays/partial records are corrupt, not absent evidence.
        const readRecord = (path) => {
            try {
                const value = JSON.parse(readFileSync(path, 'utf8'));
                const object = !!value && typeof value === 'object' && !Array.isArray(value);
                return { present: true, malformed: !object, value: object ? value : null };
            }
            catch (error) {
                if (error.code === 'ENOENT')
                    return { present: false, malformed: false, value: null };
                return { present: true, malformed: true, value: null };
            }
        };
        const requestRead = readRecord(join(runDir, 'request.json'));
        const startedRead = readRecord(join(runDir, 'worker-started.json'));
        const finishedRead = readRecord(join(runDir, 'result.json'));
        // Read the write-once admission after its possible later receipts: a
        // concurrent helper may create the admission and start between reads.
        const admittedRead = readRecord(join(runDir, 'started.json'));
        const formatPath = join(runDir, formatRecordFile);
        const formatRead = readRecord(formatPath);
        const { value: request } = requestRead, { value: started } = startedRead, { value: finished } = finishedRead, { value: admitted } = admittedRead;
        const formatPresent = formatRead.present, pendingFormat = existsSync(formatPath + '.pending');
        const malformed = [requestRead, startedRead, finishedRead, admittedRead, formatRead].some(v => v.malformed);
        const impossible = !!started && finished?.status === 'cancelled-before-start';
        const strict = formatPresent || pendingFormat ||
            [request, request?.receipt, admitted, started, finished, expectedReceipt].some(v => ownField(v, 'receiptProtocol'));
        let legacyConflict = false;
        if (strict) {
            const format = formatRead.value;
            const expected = request && receiptHash(request);
            const reject = () => { throw launchUnconfirmed('The original Worker receipt format or evidence does not match; do not retry.'); };
            // The independent format record, request and returned receipt must all
            // agree. In particular a crash with only a partial format file, a
            // deleted format field, or a hashless final on a marked run is unknown.
            if (malformed || impossible || pendingFormat || !formatPresent || !format || Object.keys(format).length !== 2 ||
                !request || request.receiptProtocol !== directReceiptProtocol ||
                request.receipt?.receiptProtocol !== directReceiptProtocol || request.receipt.runDir !== runDir ||
                format.receiptProtocol !== directReceiptProtocol || format.requestSHA256 !== expected)
                reject();
            if (expectedReceipt && !['receiptProtocol', 'kind', 'taskId', 'version', 'attempt', 'runDir', 'sessionId', 'worktreeId', 'worktreePath', 'baseCommit']
                .every(k => expectedReceipt[k] === request.receipt[k]))
                reject();
            const valid = (marker) => marker.receiptProtocol === directReceiptProtocol && marker.receiptHash === expected &&
                Number.isSafeInteger(marker.time) && marker.time > 0;
            if (admitted && !valid(admitted) || started && !valid(started) || finished && (!valid(finished) || !terminalStatus(finished) ||
                finished.status === 'finished' && finished.code !== null && !Number.isSafeInteger(finished.code)) ||
                (started || finished) && !admitted)
                reject();
        }
        else {
            // Old versions wrote hashless final records. Preserve their legitimate
            // terminal compatibility, including inspect/stop on a persisted run
            // whose old request is no longer available. Explicit hash evidence is
            // different: it is a contradiction unless the original request exists
            // and matches, and must not authorize success or cancellation.
            const expected = request && receiptHash(request);
            const wrongHash = (marker) => !!marker && ownField(marker, 'receiptHash') && (!expected || marker.receiptHash !== expected);
            const invalidStart = (marker) => !!marker && (!Number.isSafeInteger(marker.time) || marker.time <= 0);
            legacyConflict = malformed || impossible || invalidStart(admitted) || invalidStart(started) || wrongHash(admitted) || wrongHash(started) || wrongHash(finished) ||
                Boolean(finished && !terminalStatus(finished)) ||
                Boolean(request?.receipt && expectedReceipt && ['kind', 'taskId', 'version', 'attempt', 'runDir', 'sessionId']
                    .some(k => request.receipt[k] != null && expectedReceipt[k] != null && request.receipt[k] !== expectedReceipt[k]));
        }
        return { request, admitted, started, finished, strict, legacyConflict };
    }
    catch (error) {
        if (error?.uncertain === true)
            throw error;
        throw launchUnconfirmed('The original Worker launch evidence cannot be read; do not retry.');
    }
}
async function runHelper(runDir) {
    const { request, strict, legacyConflict } = directEvidence(runDir);
    const result = join(runDir, 'result.json');
    if (!request)
        throw new Error('Missing launch request');
    if (legacyConflict)
        return; // ambiguous history never authorizes another helper
    const identity = receiptHash(request);
    const stamp = () => ({ ...strict && { receiptProtocol: directReceiptProtocol }, receiptHash: identity, time: Date.now() });
    if (existsSync(result) || existsSync(join(runDir, 'started.json')))
        return; // including legacy unconfirmed starts
    try {
        writeFileSync(join(runDir, 'started.json'), JSON.stringify(stamp()), { flag: 'wx', flush: true });
    }
    catch (error) {
        if (error?.code === 'EEXIST')
            return;
        throw error;
    }
    const finish = (value) => writeJson(result, { ...value, ...stamp() }, strict);
    const cancel = join(runDir, 'cancel');
    if (existsSync(cancel))
        return finish({ status: 'cancelled-before-start', detail: 'Cancelled before Codex started.' });
    const logs = ['events.jsonl', 'stderr.log'].map(name => openSync(join(runDir, name), 'a'));
    let worker;
    try {
        worker = spawn(request.binary, request.args, {
            cwd: request.directory, stdio: ['pipe', ...logs], windowsHide: true,
        });
    }
    finally {
        logs.forEach(closeSync);
    }
    worker.once('spawn', () => writeJson(join(runDir, 'worker-started.json'), stamp(), strict));
    worker.stdin.on('error', () => { });
    worker.stdin.end(request.prompt);
    let termination;
    const timer = setInterval(() => {
        if (termination)
            return;
        if (existsSync(cancel))
            termination = 'Cancellation requested';
        else if (Date.now() >= request.time + request.timeout)
            termination = 'Codex exceeded its time limit';
        if (!termination)
            return;
        // Only act on the live child this helper created, never a stored PID.
        // Terminating the CLI does not establish that tool descendants exited.
        worker.kill();
    }, 500);
    const code = await new Promise(resolveExit => {
        worker.once('error', () => resolveExit(null));
        worker.once('close', resolveExit);
    });
    clearInterval(timer);
    finish(termination ? {
        status: 'terminated-unconfirmed',
        detail: termination + '. The CLI exited but its tool subprocesses could not be confirmed stopped.',
    } : { status: 'finished', code });
}
if (process.argv[1] && resolve(process.argv[1]) === moduleFile && process.argv[2] === '--run') {
    await runHelper(resolve(process.argv[3]));
}
