import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseWorkerReport } from './worker-report.mjs';

const exec = promisify(execFile);
const moduleFile = fileURLToPath(import.meta.url);
const windows = process.platform === 'win32';
const defaultCodex = windows ? 'codex.exe' : 'codex';
const gitNullConfig = windows ? 'NUL' : '/dev/null';
const defaultTimeoutMs = 30 * 60 * 1000;
const topLevelArgs = ['rev-parse', '--show-toplevel'];
const reportLimit = 128 * 1024;

function key(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

const runKey = (id, version, attempt) => key(JSON.stringify([id, version, attempt]));

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function writeJson(path, value) {
  const pending = path + '.pending';
  writeFileSync(pending, JSON.stringify(value), { flag: 'wx' });
  renameSync(pending, path);
}

function samePath(a, b) {
  const normalize = value => windows ? value.toLowerCase() : value;
  return normalize(realpathSync(a)) === normalize(realpathSync(b));
}

async function git(args, cwd, timeout = 20_000) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^git_/i.test(name)) delete env[name];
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
    if (size === 0) return { emptyOutput: true };
    if (size > reportLimit) return { invalidReport: true };
    const report = parseWorkerReport(readFileSync(path, 'utf8'), run, { legacy: true, limit: reportLimit });
    if (report) return { report: { ...report, attempt: run.attempt } };
  } catch {}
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
    if (!samePath(root, this.project)) throw new Error('projectPath must be the root of the Git checkout');
    return root;
  }

  async doctor() {
    await this.projectRoot();
    if (this.peer) {
      if (!statSync(this.binary).isFile()) throw new Error('peerPath is not a local executable file.');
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
    if (task.workspaceFrom) throw new Error('The shared checkout has no confirmed owner.');

    const base = await git(['rev-parse', '--verify', 'HEAD^{commit}'], project);
    if (task.baseCommit && task.baseCommit !== base) throw new Error('Project HEAD changed after task submission');
    if (existsSync(directory)) throw new Error('Previous checkout preparation is incomplete, inspect the task directory before retrying');
    issue(() => mkdirSync(workspaces, { recursive: true }));
    // A local bundle pins committed Git data without retaining shared objects
    // or invoking the source repository's upload-pack shell on Windows.
    const bundle = join(workspaces, randomUUID() + '.bundle');
    try {
      await issue(() => git(['bundle', 'create', bundle, 'HEAD'], project, 120_000));
      await issue(() => git(['clone', '--no-checkout', '--', bundle, directory], project, 120_000));
    } finally {
      if (existsSync(bundle)) unlinkSync(bundle);
    }
    await issue(() => git(['checkout', '--detach', base, '--'], directory, 120_000));
    await issue(() => git(['remote', 'remove', 'origin'], directory));
    issue(() => writeJson(ready, { project: this.project, taskId: task.id, base }));
    return { directory, base };
  }

  async launch({ task, worker, attempt, prompt, issue = send => send() }) {
    if (!this.peer && worker.agent !== 'codex') throw new Error('Direct Codex mode only supports the codex executor');
    if (worker.effort && !/^[a-z][a-z0-9_-]*$/i.test(worker.effort)) {
      throw new Error('Invalid Codex effort setting');
    }
    const identity = { id: task.id, runVersion: task.version, attempt };
    const runDir = this.#runDir(identity);
    const previous = await this.recover(identity);
    if (previous) return previous;

    const { directory, base } = await this.workspaceFor(task,issue).catch((error) => {
      error.uncertain = false;
      throw error;
    });
    const receipt = {
      kind: this.peer ? 'direct-peer' : 'direct-codex', taskId: task.id, version: task.version, attempt,
      runDir, path: directory, worktreePath: directory, worktreeId: directory, baseCommit: base,
      sessionId: 'direct-codex:' + basename(runDir),
    };
    try {
      issue(() => {
        mkdirSync(join(this.data, 'runs'), { recursive: true });
        mkdirSync(runDir);
      });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const matched = await this.recover(identity);
      if (matched) return matched;
      throw new Error('Existing invocation has no complete launch record; refusing to launch a duplicate');
    }

    const args = this.peer ? this.peerArgs : this.codexArgs(worker, runDir);
    const input = this.peer ? JSON.stringify({
      protocol: 'orca-worker-v1', taskId: task.id, version: task.version, attempt,
      worker: worker.id, readOnly: Boolean(task.readOnly || task.phase !== 'implement'),
      acceptance: task.acceptance ?? [], prompt,
    }) : prompt;
    const child = issue(() => {
      writeJson(join(runDir, 'request.json'), {
        receipt, binary: this.binary, args, prompt: input, directory, timeout: this.timeout, time: Date.now(),
      });
      return spawn(process.execPath, [moduleFile, '--run', runDir], {
        stdio: 'ignore', detached: true, windowsHide: true,
      });
    });
    await new Promise((resolveSpawn, rejectSpawn) => {
      child.once('spawn', resolveSpawn);
      child.once('error', rejectSpawn);
    });
    child.unref();
    return receipt;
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
    const request = readJson(join(runDir, 'request.json'));
    if (!request) return null;
    const receipt = request.receipt;
    if (receipt?.taskId !== id || receipt.version !== runVersion || receipt.attempt !== attempt ||
        this.ownedRun(receipt) !== runDir) {
      throw new Error('Persisted Codex launch receipt could not be matched to this task');
    }
    // request.json is the durable intent, never proof a child executed. Legacy completed
    // runs may have a final marker without a receiver-start journal.
    const started=readJson(join(runDir,'worker-started.json')),finished=readJson(join(runDir,'result.json'));
    if(started?.receiptHash!==receiptHash(request)&&!finished)return null;
    if(finished?.receiptHash&&finished.receiptHash!==receiptHash(request))return null;
    return receipt;
  }

  async inspect(run) {
    const runDir = this.ownedRun(run);
    const finished = readJson(join(runDir, 'result.json'));
    if (finished?.status === 'terminated-unconfirmed') return { state: 'unknown', detail: finished.detail };
    if (finished?.status === 'cancelled-before-start') {
      return { state: 'exited', stopped: true, detail: finished.detail };
    }
    if (finished?.status === 'finished') {
      const reportFile = run.kind === 'direct-peer' ? 'events.jsonl' : 'last-message.txt';
      // A failing process can already have written files and emitted a receipt.
      // Keep that output for inspection without accepting it as success or replaying it.
      const hasOutput = name => (statSync(join(runDir, name), { throwIfNoEntry: false })?.size ?? 0) > 0;
      const output = finished.code === 0 ? loadReport(join(runDir, reportFile), run)
        : { invalidReport: hasOutput(reportFile) || (reportFile !== 'events.jsonl' && hasOutput('events.jsonl')) };
      return {
        state: output.report ? 'idle' : 'exited', ...output,
        detail: finished.code !== 0 ? 'Codex exited without a successful run. See stderr.log.'
          : output.report ? 'Codex turn complete.' : 'Codex turn ended without a valid task report.',
      };
    }
    const started = readJson(join(runDir, 'started.json'));
    const request = readJson(join(runDir, 'request.json'));
    if (started && request && Date.now() < started.time + request.timeout + 30_000) {
      return { state: 'running', detail: 'Waiting for the direct Codex turn.' };
    }
    return request && Date.now() < request.time + 30_000
      ? { state: 'running', detail: 'Waiting for the direct Codex helper to start.' }
      : { state: 'unknown', detail: 'There is no final process receipt. Inspect the run before continuing.' };
  }

  async send() {
    return { accepted: false, supported: false,
      detail: 'Direct Codex exec cannot steer a live turn. Apply the new version after the turn ends.' };
  }

  async stop(run, {issue = send => send()} = {}) {
    const runDir = this.ownedRun(run);
    const finished = readJson(join(runDir, 'result.json'));
    if (finished?.status === 'cancelled-before-start' || finished?.status === 'finished') {
      return { stopped: true, confirmed: true, detail: 'The direct Codex turn is no longer executing.' };
    }
    if (finished) return { stopped: false, confirmed: false, detail: finished.detail };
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

const receiptHash=request=>createHash('sha256').update(JSON.stringify([request.receipt??null,request.binary,request.args,request.directory,request.prompt,request.time,request.timeout])).digest('hex');
async function runHelper(runDir) {
  const request = readJson(join(runDir, 'request.json'));
  const result = join(runDir, 'result.json');
  if (!request) throw new Error('Missing launch request');
  const identity=receiptHash(request);
  if(existsSync(result)||existsSync(join(runDir,'started.json')))return; // including legacy unconfirmed starts
  try{writeFileSync(join(runDir,'started.json'),JSON.stringify({receiptHash:identity,time:Date.now()}),{flag:'wx',flush:true})}
  catch(error){if(error?.code==='EEXIST')return;throw error}
  const finish=value=>writeJson(result,{...value,receiptHash:identity,time:Date.now()});
  const cancel = join(runDir, 'cancel');
  if (existsSync(cancel)) return finish({ status: 'cancelled-before-start', detail: 'Cancelled before Codex started.' });

  const logs = ['events.jsonl', 'stderr.log'].map(name => openSync(join(runDir, name), 'a'));
  let worker;
  try {
    worker = spawn(request.binary, request.args, {
      cwd: request.directory, stdio: ['pipe', ...logs], windowsHide: true,
    });
  } finally {
    logs.forEach(closeSync);
  }
  worker.once('spawn',()=>writeJson(join(runDir,'worker-started.json'),{receiptHash:identity,time:Date.now()}));
  worker.stdin.on('error', () => {});
  worker.stdin.end(request.prompt);
  let termination;
  const timer = setInterval(() => {
    if (termination) return;
    if (existsSync(cancel)) termination = 'Cancellation requested';
    else if (Date.now() >= request.time + request.timeout) termination = 'Codex exceeded its time limit';
    if (!termination) return;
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
