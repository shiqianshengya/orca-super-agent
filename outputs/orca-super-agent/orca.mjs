import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { workerMarker } from './dsh-continuity.mjs';
import { isProviderRejection, isQuotaError, isStandaloneQuota } from './quota.mjs';
import { hasReportMarker, parseWorkerReport } from './worker-report.mjs';

function quotaFromError(error) {
  return [error, error?.kind, error?.code, error?.message].some(isQuotaError);
}

function vetoesReplay(error) {
  return error?.quota === false || error?.data?.quota === false ||
    error?.data?.retrySafe === false || error?.data?.executionStarted === true;
}

function refused(error) {
  return isProviderRejection(error?.message ?? error);
}

// A legacy summary can also be an error from the product under test. Only the
// control plane can corroborate it. Launch retry safety alone says nothing
// about actions already taken by a worker.
function retryableProviderLimit(run, error) {
  const data = error?.data;
  if (!['insufficient_quota', 'RESOURCE_EXHAUSTED', 'usageLimitReached'].includes(error?.code) ||
      data?.retrySafe !== true || data.executionStarted !== false ||
      vetoesReplay(error) || refused(error)) return false;
  const key = run.dispatchId ? 'dispatchId' : 'operationId';
  return typeof run[key] === 'string' && run[key].trim() !== '' && data[key] === run[key] &&
    (data.operationId === undefined || data.operationId === run.operationId) &&
    (data.dispatchId === undefined || data.dispatchId === run.dispatchId) &&
    Boolean(sessionAddress(run.sessionId)) &&
    (data.sessionId === undefined || sessionAddress(data.sessionId) === sessionAddress(run.sessionId));
}

function quotaFromTranscript(entries) {
  // Status rows are provider output. Quoted errors in prompts, tools and replies are not.
  const last = Array.isArray(entries) && entries.at(-1);
  if (!last || last.shortened) return false;
  if (last.kind === 'error' || last.kind === 'status' || last.role === 'system') {
    const text = last.text ?? last.message;
    return quotaFromError(last.failure) || isQuotaError(text) || /^Codex hit its session limit\.?$/i.test(text);
  }
  return false;
}

const windows = process.platform === 'win32';
const installedOrca = windows
  ? [process.env.LOCALAPPDATA, path.join(homedir(), 'AppData', 'Local')]
    .filter(Boolean)
    .map((directory) => path.join(directory, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
    .find(existsSync)
  : undefined;
const defaultOrca = installedOrca || (windows ? 'orca.exe' : 'orca');
const safeLaunchRefusals = new Set([
  'invalid_argument', 'incompatible_runtime', 'selector_ambiguous', 'selector_not_found',
  'LINEAGE_PARENT_AMBIGUOUS', 'agent_launch_model_unsupported', 'agent_launch_effort_unsupported',
  'no_active_sender_terminal',
]);
const staleCoordinatorErrors = new Set(['terminal_handle_stale', 'stable_pane_required']);
const coordinatorRefusal = /^worker-start needs the coordinator bound to the Run, or a worker on an active Dispatch in it\./;

function fault(code, detail, properties = {}) {
  return Object.assign(new Error(detail), { code, uncertain: false, ...properties });
}

function runTitle(task, attempt) {
  return `Super-agent ${task.id} #${attempt}${task.launchToken ? ' ' + task.launchToken : ''}`;
}

function commandArgument(label, value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw fault('invalid_argument', `${label}不能为空，也不能包含空字符。`);
  }
  return value;
}

function workerPrompt(value, extra = '') {
  const prompt = commandArgument('Worker 指令', value);
  if (prompt.length > 24_000) throw fault('invalid_argument', `Worker 指令超过本地 CLI 长度上限${extra}。`);
  return prompt;
}

function repoSelector(config) {
  if (config.repoId) return `id:${config.repoId.replace(/^id:/, '')}`;
  if (config.projectPath) return `path:${path.resolve(config.projectPath)}`;
  throw fault('project_required', '请在配置中填写本地 Git 仓库的 projectPath 或 Orca repoId。');
}

function worktreeSelector(id) {
  return id.startsWith('id:') ? id : `id:${id}`;
}

function belongsToRepo(worktreeId, selector) {
  return worktreeId && worktreeSelector(worktreeId).startsWith(`${selector}::`);
}

function sessionAddress(id) {
  if (!id || typeof id !== 'string' || id.startsWith('term_')) return undefined;
  return id.startsWith('orca_session_id:') ? id : `orca_session_id:${id}`;
}

function decodeJson(value) {
  try { return JSON.parse(value); } catch { return undefined; }
}

function lastAssistantReply(entries) {
  return (Array.isArray(entries) ? entries : []).findLast(
    (entry) => entry.kind === 'message' && entry.role === 'assistant' && typeof entry.text === 'string' && entry.text.trim(),
  );
}

function matchingReport(entries, run) {
  const lastReply = lastAssistantReply(entries);
  if (lastReply && !lastReply.shortened) return parseWorkerReport(lastReply.text, run);
}

function sameLocalPath(a, b) {
  const normalize = (value) => {
    const absolute = path.resolve(value);
    return windows ? absolute.toLowerCase() : absolute;
  };
  return typeof a === 'string' && typeof b === 'string' && normalize(a) === normalize(b);
}

function agentLaunchFlags(worker) {
  const flags = [`--agent=${commandArgument('Agent', worker.agent)}`];
  if (worker.model) flags.push(`--model=${commandArgument('模型', worker.model)}`);
  if (worker.effort && !worker.model) throw fault('invalid_argument', '显式推理档位需要对应的模型 ID。');
  if (worker.effort) flags.push(`--effort=${commandArgument('推理档位', worker.effort)}`);
  return flags;
}

function workspaceDetail(worktreeId) {
  return worktreeId?.includes('::') ? worktreeId.slice(worktreeId.indexOf('::') + 2) : undefined;
}

function agentTerminal(effects) {
  return effects?.find(({ kind, role }) => kind === 'terminal' && role === 'agent');
}

function launchReceipt(task, worker, attempt, { worktreePath, ...fields }) {
  return { taskId: task.id, version: task.version, attempt, workerId: worker.id,
    worktreePath: worktreePath || workspaceDetail(fields.worktreeId), requestedModel: worker.model || null,
    requestedEffort: worker.effort || null, ...fields };
}

function claimRecovery(store, key, next, claimed) {
  return store?.transaction(() => {
    const current = store.coordinatorRecovery(key);
    if (!claimed(current)) store.setCoordinatorRecovery(key, next);
    return current;
  });
}

export class Orca {
  #projectLookup;

  constructor(config = {}, { execute = execFile } = {}) {
    this.config = config;
    this.execute = execute;
    this.coordinatorHandle = config.orcaCoordinatorHandle;
    this.executable = config.orcaPath || defaultOrca;
    if (windows && /\.(cmd|bat)$/i.test(this.executable)) {
      throw fault('invalid_argument', '请使用 Orca 自带的 orca.exe。批处理包装器无法安全传递 Worker 指令。');
    }
  }

  #request(args, { timeout = 12_000, mutation = false } = {}) {
    const argv = [...args, '--environment', 'local', '--json'];
    const windowsCommandLength = [this.executable, ...argv].reduce((total, value) => {
      // Reserve for libuv quoting of spaces, embedded quotes and backslashes.
      return total + value.length + (value.match(/["\\]/g)?.length || 0) + 3;
    }, 0);
    if (windows && windowsCommandLength > 30_000) {
      throw fault('invalid_argument', 'Worker 指令超过 Windows 进程参数长度，请缩短证据和指令。');
    }
    return new Promise((resolve, reject) => {
      this.execute(this.executable, argv, {
        windowsHide: true,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
      }, (processError, stdout) => {
        // A mutation with no receipt may already have taken effect.
        const response = decodeJson(typeof stdout === 'string' ? stdout.replace(/^\uFEFF/, '') : undefined);
        if (response?.ok === true && 'result' in response) return resolve(response);
        const error = response?.error;
        const code = error?.code || processError?.code || 'orca_bad_response';
        const didNotStart = code === 'ENOENT' || code === 'EACCES' || code === 'EPERM';
        const bindingRejected = args[0] === 'orchestration' && args[1] === 'worker-start'
          && response?.ok === false && (staleCoordinatorErrors.has(code) || coordinatorRefusal.test(error?.message ?? ''));
        const replayDenied = refused(error) || error?.data?.executionStarted === true ||
          error?.data?.retrySafe === false || (quotaFromError(error) && vetoesReplay(error));
        reject(fault(code, error?.message || `Orca CLI 无法完成 ${args.slice(0, 2).join(' ')}（${code}）。`, {
          uncertain: mutation && !didNotStart && !bindingRejected && !safeLaunchRefusals.has(code),
          bindingRejected, replayDenied,
          operationId: error?.data?.operationId,
          requestId: error?.data?.orchestrationRequestId,
          retrySafe: error?.data?.retrySafe === true,
        }));
      });
    });
  }

  async #result(args, options) {
    return (await this.#request(args, options)).result;
  }

  async retiredWorkers(deadline = Infinity) {
    const run = this.config.orcaRunId;
    if (!run) throw new Error('巡检缺少 Run。');
    const pages = await Promise.all(['reclaimable', 'retained'].map(async state => {
      const rows = [], seen = new Set();
      let cursor;
      do {
        if (Date.now() >= deadline) throw new Error('巡检分页超时。');
        const page = await this.#result(['orchestration', 'worker-list', '--run', run,
          '--terminal-state', state, '--full', ...(cursor ? ['--cursor', cursor] : [])]);
        if (!Array.isArray(page.workers)) throw new Error('Orca 未返回终端列表。');
        for (const row of page.workers) {
          if (row.runId === run && row.terminalState === state && row.resource?.ownerDispatchId === row.dispatchId &&
              row.resource?.retainedReason !== 'user_requested' && ['succeeded','failed','stopped'].includes(row.workerState)) {
            rows.push(row.dispatchId);
          }
        }
        cursor = page.nextCursor;
        if (cursor && (typeof cursor !== 'string' || seen.has(cursor))) throw new Error('终端列表分页异常。');
        seen.add(cursor);
      } while (cursor);
      return rows;
    }));
    return new Set(pages.flat());
  }

  async #requestLaunch(args, retryFlag, requestIdField, condition) {
    const options = { timeout: 55_000, mutation: true };
    try { return await this.#request(args, options); }
    catch (error) {
      const requestId = error[requestIdField];
      if (error.replayDenied || !requestId || !error[condition]) throw error;
      try { return await this.#request([...args, retryFlag, requestId], options); }
      catch (replayError) {
        replayError.uncertain = true;
        replayError[requestIdField] ??= requestId;
        throw replayError;
      }
    }
  }

  #dispatchRequest(command, dispatchId, extra = [], options) {
    return this.#request(['orchestration', command, '--dispatch', dispatchId, ...extra, '--full'], options);
  }

  #project() {
    // Share only an in-flight lookup. Later dispatch batches still verify the live repo.
    this.#projectLookup ??= this.#verifyProject().finally(() => { this.#projectLookup = undefined; });
    return this.#projectLookup;
  }

  async #verifyProject() {
    const selector = repoSelector(this.config);
    const { repo } = await this.#result(['repo', 'show', '--repo', selector]);
    if (!repo?.id) throw fault('orca_repo_unknown', 'Orca 未返回目标项目的身份。');
    if (repo.kind === 'folder') throw fault('project_not_git', '当前版本为每项写任务建立 Git worktree，需要 Git 仓库。');
    if (repo.sshConnectionId || (repo.hostId && repo.hostId !== 'local')) {
      throw fault('project_not_local', '当前版本仅派工到本地 Orca Git 仓库。');
    }
    if (this.config.projectPath && !sameLocalPath(repo.path, this.config.projectPath)) {
      throw fault('project_mismatch', 'projectPath 与 Orca 解析出的仓库路径不一致。请填写仓库根目录。');
    }
    return repo;
  }

  async doctor() {
    try {
      const status = await this.#result(['status']);
      if (status.runtime?.reachable !== true) {
        return { ok: false, status, agents: [], code: 'runtime_unavailable', detail: 'Orca 本地运行时未就绪。打开 Orca 后再运行 doctor。' };
      }
      const [{ agents }, project] = await Promise.all([
        this.#result(['agent', 'installed']),
        this.config.repoId || this.config.projectPath ? this.#project() : Promise.resolve(null),
      ]);
      return {
        ok: Boolean(project && agents?.length), status, project, agents: agents || [],
        detail: !project ? 'Orca 已连接，尚未配置项目。'
          : !agents?.length ? 'Orca 已连接，未发现已启用的 Agent。' : '可访问 Orca 本地运行时、项目和 Agent。',
      };
    } catch (error) {
      return { ok: false, agents: [], code: error.code, detail: error.message };
    }
  }

  async #createCoordinator(workspacePath = this.config.projectPath, store, key, pending) {
    let handle;
    try {
      const repo = await this.#project();
      const { worktree } = await this.#result(['worktree', 'show', '--worktree', `path:${path.resolve(workspacePath)}`]);
      if (!belongsToRepo(worktree?.id, `id:${repo.id}`)) {
        throw fault('project_mismatch', '总控终端必须建立在配置的 Orca 项目内。');
      }
      handle = await this.#createPersistentTerminal(worktreeSelector(worktree.id), 'Super-agent coordinator');
      if (!handle || !/^term_[a-z\d-]+$/i.test(handle)) {
        throw fault('orca_terminal_unconfirmed', 'Orca 未返回专用终端句柄，请先在 Orca 核对是否已创建。', { uncertain: true });
      }
    } catch (error) {
      if (!error.uncertain) store?.setCoordinatorRecovery(key, null);
      throw error;
    }
    store?.setCoordinatorRecovery(key, { ...pending, handle });
    return handle;
  }

  async #createPersistentTerminal(workspace, title, ...args) {
    const { terminal } = await this.#result(['terminal', 'create', '--worktree', workspace, '--title', title,
      '--keep-open', ...args], { mutation: true });
    return terminal?.handle;
  }

  #currentRun(handle) {
    return this.#result(['orchestration', 'run-current', '--from', handle]);
  }

  async ensureCoordinator(store) {
    const runId = this.config.orcaRunId;
    if (this.config.managedSupervision && !runId) {
      throw fault('orca_run_unconfirmed', '此队列等待初始化监督 Run。重新运行试用安装程序继续配置。');
    }
    if (!runId && !this.coordinatorHandle) return;
    if (!runId) {
      const { runId: active } = await this.#currentRun(this.coordinatorHandle);
      if (active) return;
      throw fault('orca_run_unconfirmed', '请为受监督模式配置原 Orca Run ID。');
    }
    const shown = await this.#request(['orchestration', 'run-show', '--id', runId, '--full']);
    const { run } = shown.result;
    if (run?.id !== runId) throw fault('orca_run_unconfirmed', 'Orca 未确认原 Run，已暂停新派工。');
    const runtimeId = shown._meta?.runtimeId;
    const bound = run.coordinator_handle;
    const pending = store.coordinatorRecovery(runId);
    if (bound) {
      const active = await this.#currentRun(bound).catch((error) => {
        if (staleCoordinatorErrors.has(error.code)) return null;
        throw error;
      });
      if (active?.runId === runId) {
        if (pending) store.setCoordinatorRecovery(runId, null);
        this.coordinatorHandle = bound;
        return;
      }
      if (active?.runId) throw fault('orca_coordinator_conflict', '原协调者终端正绑定其他 Run，已暂停新派工。');
    }

    // An ambiguous create in this runtime must be reconciled or repaired manually, not repeated.
    let handle = pending?.runtimeId === runtimeId ? pending.handle : null;
    if (handle && pending.blocked) throw fault('orca_coordinator_unconfirmed', pending.blocked);
    if (!handle) {
      if (pending && (!runtimeId || pending.runtimeId === runtimeId)) {
        throw fault('orca_terminal_unconfirmed', '上次创建协调者终端的结果未确认，请在 Orca 核对并绑定原 Run。');
      }
      if (!runtimeId) throw fault('orca_runtime_unconfirmed', '无法确认当前 Orca 运行实例，已暂停新派工。');
      store.setCoordinatorRecovery(runId, { runtimeId });
      handle = await this.#createCoordinator(undefined, store, runId, { runtimeId });
    }
    try {
      const args = ['orchestration', 'run-use', '--id', runId, '--from', handle];
      if (handle === pending?.handle && pending.requestId) args.push('--retry-request', pending.requestId);
      await this.#result(args, { mutation: true });
    } catch (error) {
      store.setCoordinatorRecovery(runId, { runtimeId, handle, ...(error.uncertain && error.requestId
        ? { requestId: error.requestId } : { blocked: error.message }) });
      if (!error.uncertain) throw error;
      // The bind can have succeeded even if the response was lost.
    }
    const verified = await this.#currentRun(handle);
    if (verified.runId !== runId) throw fault('orca_coordinator_unconfirmed', '替代终端尚未确认绑定原 Run，已暂停新派工。');
    this.coordinatorHandle = handle;
    store.setCoordinatorRecovery(runId, null);
    store.event(null, 'coordinator_rebound', { runId, runtimeId, handle });
  }

  async setupCoordinator(workspacePath = this.config.projectPath, store) {
    const key = 'initial-supervision';
    const pending = claimRecovery(store, key, { terminalPending: true }, Boolean);
    if (pending?.binding) return pending.binding;
    if (pending && !pending.handle) throw fault('orca_terminal_unconfirmed', '原总控终端创建结果待确认。', { uncertain: true });
    const handle = pending?.handle || await this.#createCoordinator(workspacePath, store, key);
    const args = ['orchestration', 'run-create', '--from', handle,
      '--objective', 'Local Super-agent durable worker management'];
    const save = (runId) => {
      if (!runId) throw fault('orca_run_unconfirmed', 'Orca 未返回受监督运行编号。', { uncertain: true });
      const binding = { orcaCoordinatorHandle: handle, orcaRunId: runId };
      store?.setCoordinatorRecovery(key, { binding });
      return binding;
    };
    const started = claimRecovery(store, key, { handle, runStarted: true }, (record) => record?.runStarted || record?.binding);
    if (started?.binding) return started.binding;
    if (started?.runStarted) {
      const current = await this.#currentRun(handle).catch(() => null);
      if (current?.runId) return save(current.runId);
      if (!started.requestId) throw fault('orca_run_unconfirmed', '原监督 Run 创建结果待确认。', { uncertain: true });
      return save((await this.#result([...args, '--retry-request', started.requestId], { mutation: true })).runId);
    }
    try {
      const { runId } = await this.#result(args, { mutation: true });
      return save(runId);
    } catch (error) {
      store?.setCoordinatorRecovery(key, { handle, runStarted: error.uncertain, requestId: error.requestId });
      throw fault(error.code, `专用终端 ${handle} 已创建，运行配置尚未完成。${error.message}`, { uncertain: error.uncertain });
    }
  }

  async startPreview(worktreeId, directory, port) {
    const repo = await this.#project();
    if (!belongsToRepo(worktreeId, `id:${repo.id}`)) {
      throw fault('project_mismatch', '预览终端必须使用当前 Orca 项目的任务工作区。');
    }
    const token = randomUUID();
    const script = fileURLToPath(new URL('./preview.mjs', import.meta.url));
    const quote = windows ? (value) => `'${value.replaceAll("'", "''")}'`
      : (value) => `'${value.replaceAll("'", "'\\''")}'`;
    const ttl = this.config.previewTtlMs;
    if (ttl != null && (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > 7*86400000)) throw Error('预览有效期无效。');
    const command = `${windows ? '& ' : ''}${[process.execPath, script, directory, String(port), token, ...(ttl ? [String(ttl)] : [])].map(quote).join(' ')}`;
    const terminal = await this.#createPersistentTerminal(worktreeSelector(worktreeId), 'Super-agent preview', '--command', command,
      ...(windows ? ['--shell', 'powershell.exe'] : []));
    if (!terminal) throw fault('orca_preview_unconfirmed', 'Orca 未返回预览终端句柄。', { uncertain: true });
    const ready = new RegExp(`^ORCA_PREVIEW ${token} (http://127\\.0\\.0\\.1:[0-9]+/)\\s*$`);
    for (let attempt = 0; attempt < 12; attempt++) {
      const result = await this.#result(['terminal', 'read', '--terminal', terminal, '--limit', '1024']).catch(() => null);
      for (const line of result?.terminal?.tail ?? []) {
        const match = line.match(ready);
        if (match) return { url: match[1], token, terminal, directory, worktreeId, port: Number(new URL(match[1]).port) };
        if (line.startsWith(`ORCA_PREVIEW_ERROR ${token} `)) {
          throw fault('orca_preview_start_failed', `预览启动失败：${line.split(' ').slice(2).join(' ')}`);
        }
      }
      await delay(500);
    }
    throw fault('orca_preview_unconfirmed', `预览终端 ${terminal} 已创建，请在 Orca 核对启动输出。`, { uncertain: true });
  }

  async launch({ task, worker, attempt, prompt }) {
    const { id } = await this.#project();
    const projectRepoId = `id:${id}`;
    const resume = worker.agent === 'dsh' && task.launchToken ? workerMarker(task) + '\n' : '';
    // Validate the operator's input before adding the internal dispatch envelope.
    const promptText = resume + workerPrompt(prompt, '，请缩短证据和指令');
    const launchFlags = agentLaunchFlags(worker);
    const name = `super-agent-${String(task.id).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 56)}`;
    const previousWorktreeId = task.worktreeId && worktreeSelector(task.worktreeId);
    if (previousWorktreeId && !belongsToRepo(previousWorktreeId, projectRepoId)) {
      throw fault('project_mismatch', '待复用的 worktree 不属于当前 Orca 仓库。');
    }
    if (this.coordinatorHandle || this.config.orcaRunId) {
      return this.#launchSupervised({ task, worker, attempt, promptText, projectRepoId, name, previousWorktreeId, launchFlags });
    }
    const args = previousWorktreeId
      ? ['agent', 'launch', '--worktree', previousWorktreeId]
      : ['worktree', 'create', '--name', name, '--no-parent', '--repo', projectRepoId, '--setup', 'skip'];
    if (!previousWorktreeId && this.config.baseRef) args.push(`--base-branch=${this.config.baseRef}`);
    args.push(...launchFlags, `--prompt=${promptText}`);
    if (worker.surface) {
      if (!['chat', 'terminal'].includes(worker.surface)) throw fault('invalid_argument', 'surface 必须是 chat 或 terminal。');
      args.push(`--surface=${worker.surface}`);
    }

    const result = await this.#requestLaunch(args, '--retry-launch', 'operationId', 'retrySafe');
    const envelope = result.result;
    const launch = envelope.launch || envelope;
    const outcome = launch.outcome;
    const handle = outcome?.handle || envelope.agentTerminalHandle;
    const worktreeId = launch.worktreeId || envelope.worktree?.id || task.worktreeId;
    if (!handle || !belongsToRepo(worktreeId, projectRepoId)) {
      throw fault('orca_launch_unconfirmed', 'Orca 未返回可关联的 Worker 与 worktree 身份，需核对已有会话后再派工。', {
        uncertain: true, operationId: launch.operationId,
      });
    }
    const kind = outcome?.kind === 'structured' ? 'chat' : 'terminal';
    return launchReceipt(task, worker, attempt, { kind, handle, worktreeId,
      worktreePath: envelope.worktree?.path,
      sessionId: sessionAddress(outcome?.sessionId || (kind === 'chat' ? handle : undefined)),
      runtimeId: result._meta?.runtimeId, operationId: launch.operationId,
      promptOutcome: launch.prompt?.outcome,
    });
  }

  async #launchSupervised({ task, worker, attempt, promptText, projectRepoId, name, previousWorktreeId, launchFlags }) {
    const coordinator = commandArgument('Orca coordinator handle', this.coordinatorHandle);
    if (!/^term_[a-z\d-]+$/i.test(coordinator)) throw fault('invalid_argument', 'orcaCoordinatorHandle 必须填写专用 Orca 终端句柄。');
    if (worker.surface) throw fault('invalid_argument', 'Orca 监督模式采用 Orca 的 Agent 界面偏好，请在 Orca 内设置 Chat 或 Terminal。');
    const args = ['orchestration', 'worker-start', '--from', coordinator, '--worktree',
      previousWorktreeId || 'new-top-level', '--timeout-ms', '20000', '--full', '--keep-open',
      '--task-title', runTitle(task, attempt), ...launchFlags];
    if (this.config.orcaRunId) args.push('--run', commandArgument('Orca Run ID', this.config.orcaRunId));
    if (!previousWorktreeId) args.push('--repo', projectRepoId, '--name', name, '--setup', 'skip',
      ...(this.config.baseRef ? [`--base-branch=${this.config.baseRef}`] : []));
    const dataDir = this.config.dataDir ? path.resolve(this.config.dataDir) : tmpdir();
    await mkdir(dataDir, { recursive: true });
    const specDir = await mkdtemp(path.join(dataDir, 'orca-spec-'));
    const specFile = path.join(specDir, 'task.txt');
    let response;
    try {
      await writeFile(specFile, promptText, { encoding: 'utf8', mode: 0o600 });
      args.push('--spec-file', specFile);
      response = await this.#requestLaunch(args, '--retry-request', 'requestId', 'uncertain');
    } finally {
      await unlink(specFile).catch(() => {});
      await rmdir(specDir).catch(() => {});
    }
    const receipt = response.result;
    const dispatchId = receipt.dispatchId;
    const effects = Array.isArray(receipt.effects) ? receipt.effects : [];
    let worktreeId = receipt.worktreeId ?? effects.find((effect) => effect.kind === 'worktree')?.id
      ?? (previousWorktreeId ? previousWorktreeId.slice(3) : undefined);
    const shown = dispatchId && !worktreeId
      ? (await this.#dispatchRequest('worker-show', dispatchId).catch(() => null))?.result : null;
    worktreeId ??= shown?.projection?.workspace?.id ?? shown?.worker?.worktreeId;
    if (!dispatchId || !belongsToRepo(worktreeId, projectRepoId)) {
      throw fault('orca_worker_start_unconfirmed', 'Orca 未返回同一项目中可关联的监督任务和 worktree，需核对现有派工。', {
        uncertain: Boolean(dispatchId || worktreeId || receipt.state !== 'failed'), dispatchId,
      });
    }
    const agentEffect = agentTerminal(effects);
    const handle = agentEffect?.id ?? receipt.terminal ?? shown?.worker?.agentTerminalHandle;
    return launchReceipt(task, worker, attempt, {
      kind: 'supervised', dispatchId, orcaRunId: receipt.runId ?? receipt.run?.id,
      worktreeId, handle, runtimeId: response._meta?.runtimeId,
      sessionId: sessionAddress(agentEffect?.sessionId),
      effectiveModel: receipt.launch?.effective?.model, effectiveEffort: receipt.launch?.effective?.effort,
      startState: receipt.state,
    });
  }

  async #inspectSupervised(run) {
    const shown = await this.#dispatchRequest('worker-show', run.dispatchId);
    const { dispatch, worker, projection, observation, terminalResource } = shown.result;
    const dispatchId = dispatch?.id ?? worker?.dispatchId;
    if (dispatchId !== run.dispatchId || (worker?.dispatchId && worker.dispatchId !== dispatchId) ||
        (run.orcaRunId && dispatch?.runId && dispatch.runId !== run.orcaRunId)) {
      return { state: 'unknown', detail: 'Orca 未确认监督记录属于本任务。' };
    }

    const agentEffect = agentTerminal(worker?.effects);
    let sessionId = sessionAddress(worker?.orcaSessionId ?? agentEffect?.sessionId ?? run.sessionId);
    if ([run.sessionId, worker?.orcaSessionId, agentEffect?.sessionId].some(id => id && sessionAddress(id) !== sessionId)) {
      return { state: 'unknown', detail: '会话身份有冲突，等待原派工的准确记录。' };
    }
    const handle = worker?.agentTerminalHandle ?? terminalResource?.terminalHandle ?? agentEffect?.id ?? run.handle;
    const live = projection?.liveness?.verdict;
    const activity = projection?.stage?.activity;
    const dispatchStatus = dispatch?.status ?? worker?.state;
    const settled = ['completed', 'failed', 'cancelled', 'stopped', 'succeeded'].includes(dispatchStatus);
    if (!settled && observation?.agentWait) {
      return { state: 'running', sessionId, detail: '监督 Worker 等待在 Orca 中处理交互。' };
    }
    const kind = handle?.startsWith('term_') ? 'terminal' : 'chat';
    const direct = sessionId || kind === 'terminal' ? await this.inspect({
      ...run, kind, handle, sessionId,
      runtimeId: shown._meta?.runtimeId,
    }, { settled }) : null;
    const stopped = live === 'exited' || direct?.state === 'exited';
    // A retained terminal or background command can still look active after Orca settles the dispatch.
    if (!settled && direct?.quotaSource) return { state: 'unknown', sessionId, detail: '等待原派工确认结束。' };
    if (!settled && !stopped && (direct?.state === 'running' || direct?.report)) return direct;
    sessionId = direct?.sessionId ?? sessionId;
    if (!settled && !stopped && direct?.state !== 'idle' && !['idle', 'done'].includes(activity)) {
      return live === 'live' || ['starting', 'ready', 'running'].includes(worker?.state)
        ? { state: 'running', sessionId }
        : { state: 'unknown', sessionId, detail: 'Orca 尚未确认监督 Worker 的执行状态。' };
    }
    const read = direct?.report ? null : (await this.#dispatchRequest('worker-read', dispatchId,
      ['--source', 'transcript', '--limit', '16']).catch(() => null))?.result;
    const exact = read?.sourceExact === true ? !read.dispatchId || read.dispatchId === dispatchId
      : read?.dispatchId === dispatchId && read.sourceIdentity && !read.fallbackReason && read.sourceExact !== false;
    const entries = read?.source === 'transcript' && exact ? read.transcript?.messages?.map(({ role, blocks }) => ({
      kind: 'message', role, text: blocks?.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'),
    })) : undefined;
    const report = direct?.report ?? matchingReport(entries, run);
    const succeeded = ['completed', 'succeeded'].includes(dispatchStatus) ||
      projection?.outcome === 'succeeded' || worker?.state === 'succeeded';
    const orcaTaskId = dispatch?.taskId ?? projection?.taskId ?? run.orcaTaskId;
    const failures = [worker?.lastError, dispatch?.lastFailure];
    const rejected = direct?.providerRejected || failures.some(refused);
    if (!report && !succeeded && rejected) {
      return { state: stopped ? 'exited' : 'idle', sessionId, providerRejected: true, dispatchId,
        usage: dispatch?.usage ?? worker?.usage };
    }
    // The transcript fallback must not discard a malformed receipt observed on either path.
    if (!report && !succeeded && (direct?.invalidReport || hasReportMarker(lastAssistantReply(entries)?.text))) {
      if (!settled && !stopped) return { state: 'unknown', sessionId, detail: '等待原派工结束并核对报告。' };
      return { state: stopped ? 'exited' : 'idle', sessionId, dispatchId, invalidReport: true };
    }
    // A stop receipt proves process state only. It cannot override newer evidence.
    const stopConfirmed = worker?.state === 'stopped' && worker.stage === 'process_stopped' && !worker.lastError &&
      !worker.helperStopError && !worker.helpers?.some(helper => ['unconfirmed', 'starting'].includes(helper.outcome));
    const stoppedForQuota = !report && !succeeded && run.quotaStop && worker?.dispatchId === dispatchId && stopConfirmed;
    const providerLimit = direct?.quota || failures.some(quotaFromError) || quotaFromTranscript(entries);
    const quotaCandidate = report ? report.quota : providerLimit || stoppedForQuota;
    if (direct?.quotaUnconfirmed || (quotaCandidate && (rejected || direct?.replayDenied || failures.some(vetoesReplay)))) {
      if (!settled && !stopped) return { state: 'unknown', sessionId, detail: '正在核对原派工的额度及执行状态。' };
      return { state: stopped ? 'exited' : 'idle', sessionId, dispatchId, report, quotaUnconfirmed: true };
    }
    if (stoppedForQuota) {
      return { state: 'exited', quota: true, quotaStopped: true, dispatchId, sessionId, retryAt: run.quotaStop.retryAt };
    }
    const bare = report ? isStandaloneQuota(report.summary)
      : direct?.quotaSource || (!direct?.quota && isStandaloneQuota(direct?.detail));
    if (bare && !succeeded && !report?.quota) {
      if (!settled && !stopped) return { state: 'unknown', sessionId, detail: '等待原派工确认结束。' };
      const safe = dispatchStatus === 'failed' && sessionId && run.sessionId &&
        report?.quota !== false &&
        (direct?.quotaSource || retryableProviderLimit(run, dispatch?.lastFailure ?? worker?.lastError));
      return { state: stopped ? 'exited' : 'idle', sessionId: run.sessionId ?? sessionId, dispatchId,
        report, detail: direct?.detail, usage: dispatch?.usage ?? worker?.usage,
        ...(safe && { quota: true, quotaSource: 'dispatch_failure' }) };
    }
    const quota = !report && !succeeded && providerLimit;
    if (quota && !settled && !stopped) {
      if (!direct?.quota || !direct.sessionId || direct.state !== 'idle') {
        return { state: 'unknown', sessionId, detail: '正在核对当前会话的额度状态。' };
      }
      const notice = await this.#dispatchMail(run, orcaTaskId, sessionId).catch(() => null);
      return { state: 'idle', quota: true, quotaStop: true, dispatchId, sessionId,
        retryAt: notice?.retryAt, usage: dispatch?.usage ?? worker?.usage };
    }
    const state = stopped ? 'exited' : 'idle';
    if (!report && succeeded) {
      const receipt = await this.#dispatchMail(run, orcaTaskId).catch(() => null);
      return { state, sessionId, completion: receipt ?? { dispatchId, outcome: 'succeeded' } };
    }
    const detail = stopped ? 'Orca 确认监督 Worker 已退出。'
      : quota && !['working', 'running', 'starting'].includes(activity) ? '模型额度不足。' : direct?.detail;
    const usage = dispatch?.usage ?? worker?.usage;
    const retryAfterMs = dispatch?.lastFailure?.retryAfterMs ?? worker?.lastError?.retryAfterMs;
    return { state, report, ...(!report && { quota }), sessionId, detail, ...(stopConfirmed && { stopped: true }),
      ...(usage && {usage}), ...(quota && retryAfterMs && {retryAfterMs}) };
  }

  async #dispatchMail(run, orcaTaskId, quotaSession) {
    if (!run.orcaRunId || !orcaTaskId || !run.handle) return null;
    const type = quotaSession ? 'escalation' : 'worker_done';
    const { messages } = await this.#result(['orchestration', 'inbox', '--terminal', `run:${run.orcaRunId}`,
      '--limit', '50', '--full']);
    for (const message of messages ?? []) {
      if (message.type !== type || message.run_id !== run.orcaRunId || message.from_handle !== run.handle) continue;
      const payload = typeof message.payload === 'string' ? decodeJson(message.payload) : message.payload;
      if (payload?.taskId === orcaTaskId && payload.dispatchId === run.dispatchId) {
        if (quotaSession) {
          if (sessionAddress(payload.sessionId) !== quotaSession || payload.handle !== run.handle ||
              payload.turnOutcome !== 'failure' || payload.failureKind !== 'usageLimitReached') continue;
          const retryAt = Date.parse(payload.resetsAt ?? payload.continuesAt);
          const delay = retryAt - Date.now();
          if (delay > 0 && delay <= 7 * 86400000) return { retryAt };
          continue;
        }
        return { dispatchId: run.dispatchId, messageId: message.id, outcome: payload.outcome,
          reportPath: typeof payload.reportPath === 'string' ? payload.reportPath.slice(0, 500) : undefined,
          summary: typeof message.body === 'string' ? message.body.slice(0, 4000) : undefined };
      }
    }
    return null;
  }

  async recover(task) {
    const runId = this.config.orcaRunId;
    if (!runId || !task.launchToken || !task.launchUncertain) return null;
    const listed = await this.#result(['orchestration', 'task-list', '--run', runId]);
    const matches = (listed.tasks ?? []).filter((row) => row.title === runTitle(task, task.attempt));
    if (matches.length !== 1) {
      if (task.launchRequestId) {
        const receipt = await this.#result(['orchestration', 'request-show', '--request', task.launchRequestId]).catch(() => null);
        if (receipt?.state === 'pending') throw fault('orca_request_pending', '原派工请求仍待 Orca 确认。');
      }
      return null;
    }
    const owned = await this.#result(['orchestration', 'worker-list', '--run', runId, '--limit', '100', '--full']);
    const rows = (owned.workers ?? []).filter((row) => row.taskId === matches[0].id && row.runId === runId);
    if (rows.length !== 1) return null;
    const dispatchId = rows[0].dispatchId;
    const shown = await this.#dispatchRequest('worker-show', dispatchId);
    const detail = shown.result;
    const workspace = detail.worker?.worktreeId;
    const repo = await this.#project();
    if (detail.dispatch?.id !== dispatchId || detail.dispatch?.runId !== runId ||
        detail.dispatch?.taskId !== matches[0].id || !workspace?.startsWith(`${repo.id}::`) ||
        (task.worktreeId && task.worktreeId !== workspace)) return null;
    const effect = agentTerminal(detail.worker?.effects);
    return {
      kind: 'supervised', dispatchId, orcaRunId: runId, taskId: task.id, version: task.runVersion, attempt: task.attempt,
      workerId: task.workerId, worktreeId: workspace, worktreePath: workspaceDetail(workspace),
      sessionId: sessionAddress(effect?.sessionId), handle: detail.worker?.agentTerminalHandle ?? effect?.id,
      runtimeId: shown._meta?.runtimeId,
    };
  }

  async #verifiedTerminal(run, handle, runtimeId) {
    const response = await this.#request(['terminal', 'show', '--terminal', handle]);
    const terminal = response.result.terminal;
    const sameWorktree = terminal?.worktreeId
      ? worktreeSelector(terminal.worktreeId) === worktreeSelector(run.worktreeId)
      : sameLocalPath(terminal?.worktreePath, run.worktreePath);
    if ((runtimeId && response._meta?.runtimeId !== runtimeId) || terminal?.handle !== handle || !sameWorktree) {
      throw fault('terminal_identity_unverified', 'Orca 未证实此终端属于本任务。');
    }
    return terminal;
  }

  async #terminal(run) {
    try {
      return await this.#verifiedTerminal(run, run.handle, run.runtimeId);
    } catch (originalError) {
      const address = sessionAddress(run.sessionId);
      if (!address) throw originalError;
      const shown = await this.#request(['agent', 'show', address]);
      if (sessionAddress(shown.result.orcaSessionId) !== address) throw originalError;
      const handles = new Set((shown.result.places || []).filter((place) => place.kind === 'terminal')
        .map((place) => place.terminalHandle || place.handle).filter((handle) => handle?.startsWith('term_')));
      if (handles.size !== 1) throw originalError;
      return this.#verifiedTerminal(run, [...handles][0], shown._meta?.runtimeId);
    }
  }

  async inspect(run, { settled = false } = {}) {
    try {
      if (run.kind === 'supervised') return await this.#inspectSupervised(run);
      let terminal;
      let address = sessionAddress(run.sessionId);
      if (!address && run.kind === 'terminal') {
        terminal = await this.#terminal(run);
        const paneKey = terminal.paneKey || (terminal.tabId && terminal.leafId ? `${terminal.tabId}:${terminal.leafId}` : null);
        const { agents, truncated } = await this.#result(['agent', 'list', '--worktree', worktreeSelector(run.worktreeId)]);
        if (!truncated) address = sessionAddress(agents?.find((agent) => agent.kind === 'terminal'
          && (agent.terminalHandle === run.handle || agent.handle === run.handle || (paneKey && agent.paneKey === paneKey)))?.orcaSessionId);
      }
      if (!address) return { state: 'unknown', detail: '等待 Orca 报告此 Worker 的会话 ID。' };
      const location = settled ? null : await this.#result(['agent', 'show', address]).catch(() => null);
      const places = location?.places;
      const needsPerson = places?.some((place) => place.state === 'waiting' || place.state === 'blocked');
      if (needsPerson || places?.some((place) => place.state === 'working')) {
        return { state: 'running', sessionId: address, detail: needsPerson ? 'Worker 等待在 Orca 中处理交互。' : undefined };
      }
      let readError;
      const read = await this.#result(['agent', 'read', address, '--limit', '12']).catch((error) => {
        readError = error;
        return null;
      });
      if ((settled || read?.orcaSessionId) && sessionAddress(read?.orcaSessionId) !== address) {
        return { state: 'unknown', sessionId: address, detail: readError?.message };
      }
      const report = read && (settled || read.state === 'done') ? matchingReport(read.entries, run) : undefined;
      const last = Array.isArray(read?.entries) && read.entries.at(-1);
      const status = last && !last.shortened && (last.kind === 'error' || last.kind === 'status' || last.role === 'system');
      const failures = [read?.error, ...(status ? [last, last.failure] : [])];
      const rejected = failures.some(refused) || (status && isProviderRejection(last.text));
      const quota = (run.kind !== 'chat' || !run.dispatchId || sessionAddress(read?.orcaSessionId) === address) &&
        (quotaFromError(read?.error) || quotaFromTranscript(read?.entries));
      const ended = settled || read?.state === 'done' ||
        (read?.state == null && run.kind === 'chat' && (run.dispatchId || places?.length) &&
          sessionAddress(read?.orcaSessionId) === address);
      if (ended && !report && rejected) return { state: 'idle', sessionId: address, providerRejected: true };
      if (ended && !report && hasReportMarker(lastAssistantReply(read?.entries)?.text)) {
        return { state: 'idle', sessionId: address, invalidReport: true };
      }
      const replayDenied = failures.some(vetoesReplay);
      if (ended && (report ? report.quota : quota) && (rejected || replayDenied)) {
        return { state: 'idle', sessionId: address, report, quotaUnconfirmed: true };
      }
      const bare = isStandaloneQuota(report?.summary) || (!report && last?.role === 'assistant' &&
        !last.shortened && isStandaloneQuota(last.text));
      if (bare && report?.quota !== false && (settled || read?.state === 'done') && read?.orcaSessionId && run.sessionId &&
          last === lastAssistantReply(read.entries) && retryableProviderLimit(run, read.error)) {
        return { state: 'idle', report, sessionId: run.sessionId, quota: true, quotaSource: 'session_error',
          ...(!report && { detail: last.text }) };
      }
      if (report) return { state: 'idle', report, sessionId: address };
      if (settled || read?.state === 'done') {
        if (last?.role === 'assistant' && !last.shortened && isStandaloneQuota(last.text) &&
            (!quotaFromError(read?.error) || vetoesReplay(read.error) ||
              read.error.data?.retrySafe !== undefined || read.error.data?.executionStarted !== undefined ||
              refused(read.error))) {
          return { state: 'idle', sessionId: address, detail: last.text };
        }
      }
      if (settled) return { state: 'idle', quota, sessionId: address, ...(replayDenied && { replayDenied }) };
      if (run.kind === 'terminal') {
        terminal ??= await this.#terminal({ ...run, sessionId: address }).catch(() => null);
        if (terminal) {
          const wait = await this.#result(['terminal', 'wait', '--terminal', terminal.handle, '--for', 'exit', '--timeout-ms', '100'], { timeout: 4_000 }).catch(() => null);
          if (wait?.wait?.handle === terminal.handle && wait.wait.condition === 'exit' && wait.wait.satisfied === true) {
            return { state: 'exited', quota, sessionId: address, detail: 'Orca 确认此终端已退出。' };
          }
        }
      }
      if (read?.state === 'working') return { state: 'running', sessionId: address };
      // A failed chat can have a final error entry and no state. Only success is marked done.
      if (read?.state === 'done' || (quota && read?.state == null && run.kind === 'chat' &&
          (run.dispatchId ? sessionAddress(read?.orcaSessionId) === address : places?.length))) {
        return { state: 'idle', quota, sessionId: address, detail: quota ? '模型额度不足。' : '当前 Worker 回合已结束，尚无可匹配的任务报告。' };
      }
      return { state: 'unknown', sessionId: address, detail: readError?.message || 'Orca 未返回可确认的执行状态。' };
    } catch (error) {
      return { state: 'unknown', detail: error.message };
    }
  }

  async send(run, prompt) {
    const message = workerPrompt(prompt);
    if (run.kind === 'chat') {
      const address = sessionAddress(run.sessionId);
      if (!address) throw fault('session_required', '无法确定 Orca 聊天会话。');
      const result = await this.#result(['agent', 'send', '--id', address, `--text=${message}`, '--now'], { mutation: true });
      return { accepted: result.status === 'accepted', requestId: result.receipt?.requestId, detail: result.status };
    }
    const recipient = run.kind === 'supervised' ? `dispatch:${run.dispatchId}` : (await this.#terminal(run)).handle;
    const result = await this.#result([
      'orchestration', 'send', '--to', recipient, '--type', 'dispatch',
      '--subject', `Super-agent ${run.taskId}`, `--body=${message}`,
    ], { mutation: true });
    const messageId = result.message?.id || result.messageId || result.id;
    return { accepted: Boolean(messageId), requestId: messageId, detail: '终端收到邮件回执后仍需 Worker 确认。' };
  }

  async stop(run, { quotaSession } = {}) {
    try {
      if (run.kind === 'supervised') {
        if (quotaSession) {
          const latest = await this.inspect({ ...run, kind: 'chat', sessionId: quotaSession });
          if (latest.state !== 'idle' || !latest.quota || latest.report || latest.sessionId !== quotaSession) {
            return { confirmed: false, changed: true };
          }
        }
        const { result: receipt } = await this.#dispatchRequest('worker-stop', run.dispatchId, [], { timeout: 35_000, mutation: true });
        const helpersUnconfirmed = receipt.helperStopError
          || receipt.helpers?.some((helper) => ['unconfirmed', 'starting'].includes(helper.outcome));
        const confirmed = receipt.dispatchId === run.dispatchId && !helpersUnconfirmed
          && ['stopped', 'already_stopped'].includes(receipt.state)
          && ['closed_agent_terminal', 'closed_agent_chat', 'closed_agent_session', 'already_stopped'].includes(receipt.processAction);
        return { confirmed, detail: confirmed ? 'Orca 确认此监督 Worker 已停止。'
          : receipt.lastError || 'Orca 尚未确认监督 Worker 和附属进程停止。' };
      }
      const current = await this.inspect(run);
      if (run.kind === 'chat') {
        return ['idle', 'exited'].includes(current.state)
          ? { confirmed: true, detail: 'Orca 确认已到达回合边界。' }
          : { confirmed: false, detail: '此版本的直接聊天 CLI 没有停止命令，请在对应 Orca 会话中停止，或等待回合结束。' };
      }
      if (current.state === 'exited') return { confirmed: true, detail: current.detail };
      const terminal = await this.#terminal(run);
      const { close } = await this.#result(['terminal', 'close', '--terminal', terminal.handle], { mutation: true });
      return close?.ptyKilled === true || close?.ptyStopVerdict === 'stopped'
        ? { confirmed: true, detail: 'Orca 确认已停止此 Worker 的终端进程。' }
        : { confirmed: false, detail: 'Orca 未证实此 Worker 的终端进程已停止。' };
    } catch (error) {
      return { confirmed: false, detail: error.message };
    }
  }
}
