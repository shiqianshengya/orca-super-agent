import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, normalize, resolve } from 'node:path';
import { approvalTaskId, commitPattern as sha, evaluateActionPolicy, handoffRef } from './action-policy.mjs';
import { hasVerification } from './router.mjs';
import { taskQuestion } from './worker-report.mjs';
import { handoffRules, rememberPreferences, deliverySettings } from './delivery.mjs';

const exec = promisify(execFile);
const stamp = () => new Date().toISOString();
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const approvalScope = (config,task,card) => fingerprint([config.projectPath,task.id,task.version,task.acceptance,task.constraints,
  task.worktreeId,task.worktreePath,card.kind,card.source,card.target,card.expected,card.tree,card.method,card.patchHash,
  card.workspace,card.expiresAt,card.confirmTarget,card.backup,card.description,config.approvalGuard,
  evaluateActionPolicy(config.actionPolicy,{type:card.kind}).policyFingerprint]);
const activeCards = ['pending', 'approved', 'applying'];
const manualActions = ['self_heal_apply', 'deploy', 'destructive_write', 'credential_change', 'network_publish', 'github_repo_create'];
const versionField = "json_extract(data, '$.version')";
const parentField = "json_extract(data, '$.parentId')";
const titlePrefix = "substr(json_extract(data, '$.goal'), 1, 180)";
const pausedField = "nullif(json_extract(data, '$.pausedAt'), '')";
const delivered = `(json_extract(data, '$.state') = 'completed' AND json_extract(data, '$.result.version') = ${versionField}) IS TRUE`;
const attention = `((${pausedField} IS NOT NULL AND json_extract(data, '$.state') <> 'cancelled')
  OR (json_extract(data, '$.childIds') IS NULL AND json_extract(data, '$.state') IN ('needs_input','attention'))) IS TRUE`;
const currentResult = (task, version) => task.version === version && task.result?.version === version;
const awaitsApproval = (task, version) => task.version === version && task.state === 'awaiting_approval';
const branchCard = (task, kind, details) => ({
  id: randomUUID(), kind, taskId: task.id, version: task.version, ...details, workspace: task.worktreePath, createdAt: stamp(),
});

async function git(cwd, ...args) {
  const { stdout } = await exec('git', ['--no-optional-locks', '-c', 'core.hooksPath=' +
    (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args], {
    cwd, timeout: 12000, windowsHide: true, maxBuffer: 100000,
  });
  return stdout.trim();
}

const localPath = (value) => {
  const path = normalize(realpathSync(value));
  return process.platform === 'win32' ? path.toLowerCase() : path;
};

async function checkWorkspace(config, workspace) {
  const [origin, worktree, root] = await Promise.all([
    git(config.projectPath, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    git(workspace, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    git(workspace, 'rev-parse', '--show-toplevel'),
  ]);
  if (localPath(origin) !== localPath(worktree) || localPath(root) !== localPath(workspace)) {
    throw new Error('工作区不属于当前 Git 项目。');
  }
  if (localPath(config.projectPath) === localPath(workspace)) throw new Error('交接来源必须是独立任务工作区。');
}

export async function verifiedCommit(config, workspace, detail = '请先在任务工作区准备并复核一个干净的本地提交。') {
  await checkWorkspace(config, workspace);
  const [head, changes] = await Promise.all([
    git(workspace, 'rev-parse', 'HEAD^{commit}'), git(workspace, 'status', '--porcelain'),
  ]);
  if (!sha.test(head) || changes) throw new Error(detail);
  return head;
}

export function mergeApprovalTarget(task) {
  const scope = task.instructions.at(-1)?.text ?? task.goal;
  if (/(?:不要|不需要|禁止|无需|暂不).{0,12}(?:合并|合入)/.test(scope)) return null;
  return /(?:^|\n)\s*申请合入本地分支[：:]\s*([a-z\d][a-z\d._/-]{0,119})\s*(?:\r?\n|$)/i.exec(scope)?.[1] ?? null;
}

const branchPattern = /^[a-z\d][a-z\d._/-]{0,119}$/i;

async function resolveBranch(project, branch) {
  if (typeof branch !== 'string' || !branchPattern.test(branch)) throw new Error('请输入现有的本地分支名。');
  const ref = `refs/heads/${branch}`;
  await git(project, 'check-ref-format', ref).catch(() => { throw new Error('本地分支名无效。'); });
  return ref;
}

async function refHead(project, ref) {
  const listed = (await git(project, 'for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ref))
    .split('\n').map((line) => line.split('\0')).find(([name]) => name === ref);
  if (!listed) return '';
  if (listed[2] || !sha.test(listed[1])) throw new Error('目标不是可安全更新的本地分支。');
  return listed[1];
}

async function mergePreview(project, target, source) {
  const base = await git(project, 'merge-base', target, source)
    .catch(() => { throw new Error('两端提交没有共同祖先，不能自动合并。'); });
  if (base === source) return { method: 'already', tree: null };
  if (base === target) return { method: 'fast-forward', tree: null };
  const preview = await git(project, 'merge-tree', '--write-tree', target, source).catch((error) => {
    if (error.code === 1) throw new Error('合并预检发现冲突，请先在独立工作区解决，再重新申请。');
    throw error;
  });
  const tree = preview.split(/\r?\n/, 1)[0];
  if (!sha.test(tree)) throw new Error('Git 未返回可确认的合并树。');
  return { method: 'merge-commit', tree };
}

async function targetWorktree(config, card, mode = 'claim') {
  const parent = resolve(config.dataDir, 'merge-worktrees');
  if (mode !== 'cleanup') mkdirSync(parent, { recursive: true });
  if (localPath(parent) !== localPath(config.dataDir) + normalize('/merge-worktrees')) {
    throw new Error('隔离合并目录的位置发生变化。');
  }
  if (!/^[0-9a-f-]{36}$/i.test(card.id)) throw new Error('审批标识无效。');
  const path = join(parent, card.id);
  if (mode === 'cleanup-if-present' && !existsSync(path)) return;
  if (mode === 'claim' && !existsSync(path)) {
    await git(config.projectPath, 'worktree', 'add', '--no-checkout', '--', path, card.target.slice(11)).catch((error) => {
      if (/already (?:used|checked out)|is already checked out/i.test(error.stderr ?? '')) {
        throw new Error('目标分支正在其他工作区检出。释放该分支后，请重新申请合并。');
      }
      throw error;
    });
  }
  if (lstatSync(path).isSymbolicLink() || localPath(dirname(path)) !== localPath(parent) ||
      readdirSync(path).some((entry) => entry !== '.git')) throw new Error('隔离合并工作区内容发生变化。');
  await checkWorkspace(config, path);
  if (await git(path, 'symbolic-ref', '--quiet', 'HEAD') !== card.target) throw new Error('隔离合并工作区未锁定目标分支。');
  if (mode !== 'claim') await git(config.projectPath, 'worktree', 'remove', '--force', '--', path);
}

export function approvalRequested(task) {
  const scope = task.instructions.at(-1)?.text ?? task.goal;
  if (/(?:不要|不需要|禁止|无需|暂不).{0,14}交接分支/.test(scope)) return false;
  return /(?:批准后|需要审批|申请|准备|交付时|然后|完成后)\s*(?:创建|建立|生成)?\s*(?:本地)?\s*交接分支/.test(scope);
}

export class Approvals {
  constructor(store, config) {
    this.store = store;
    this.config = config;
    this.db = store.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS approval_cards (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, version INTEGER NOT NULL,
      kind TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(task_id, version, kind));
      CREATE INDEX IF NOT EXISTS panel_results ON tasks(id, ${versionField}, ${parentField}) WHERE ${delivered};
      CREATE INDEX IF NOT EXISTS panel_titles ON tasks(id, ${titlePrefix});
      CREATE INDEX IF NOT EXISTS panel_attention ON tasks(id, ${parentField}, ${pausedField}) WHERE ${attention};`);
  }

  handoffPolicy(task, source, target) {
    const action = { type: 'local_handoff', projectPath: this.config.projectPath,
      taskId: task.id, taskVersion: task.version, source, target };
    return evaluateActionPolicy(handoffRules(this.store,this.config,task), action, {
      ...action, origin: 'controller', cleanWorkspace: true,
      verificationPassed: hasVerification(task.result, task), verifiedCommit: task.result?.verifiedCommit,
    });
  }

  byTask(id, version, kind) {
    const row = kind === 'merge'
      ? this.store.statement("SELECT data FROM approval_cards WHERE task_id=? AND version=? AND kind LIKE 'merge:%' ORDER BY rowid DESC LIMIT 1")
        .get(id, version)
      : this.store.statement('SELECT data FROM approval_cards WHERE task_id=? AND version=? AND kind=?')
        .get(id, version, kind);
    return row ? JSON.parse(row.data) : null;
  }

  get(id) {
    const row = this.store.statement('SELECT data FROM approval_cards WHERE id=?').get(id);
    if (!row) throw new Error('找不到这张审批卡。');
    return JSON.parse(row.data);
  }

  put(card) {
    const kind = card.kind === 'merge' ? `merge:${card.id}` : card.kind;
    this.store.statement('INSERT INTO approval_cards VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(card.id, card.taskId, card.version, kind, JSON.stringify(card));
  }

  register(card, task, detail) {
    card.operationId = createHash('sha256').update(JSON.stringify([this.config.projectPath, task.id, task.version,
      card.kind, card.source, card.target, card.expected, task.acceptance])).digest('hex');
    if (this.config.approvalGuard?.enabled) {
      const ttl = this.config.approvalGuard.ttlMs ?? 86400000;
      if (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > 7*86400000) throw Error('审批有效期无效。');
      card.expiresAt = Date.now()+ttl;
      card.confirmTarget = card.kind === 'destructive_write';
      card.scope = approvalScope(this.config,task,card);
    }
    this.put(card);
    if (card.status === 'denied') return card;
    const { id: approvalId, source, target, expected, version } = card;
    const ready = card.status === 'applied';
    if (card.kind === 'merge') task.blockedMergeTarget = null;
    this.store.put({ ...task, state: ready ? 'completed' : 'awaiting_approval', detail },
      ready ? 'approval_not_needed' : 'approval_requested', { approvalId, operationId: card.operationId, source, target, expected, version });
    return card;
  }

  async #mergeDraft(task, branch) {
    const project = this.config.projectPath;
    const target = await resolveBranch(project, branch);
    const [source, expected, checkedOut] = await Promise.all([
      verifiedCommit(this.config, task.worktreePath), refHead(project, target), git(project, 'worktree', 'list', '--porcelain'),
    ]);
    if (source !== task.result.verifiedCommit) throw new Error('来源提交与复核记录不一致，请先重新复核。');
    if (!expected) throw new Error('目标必须是已存在的本地分支。');
    const preview = await mergePreview(project, expected, source);
    if (preview.method !== 'already' && checkedOut.split(/\r?\n/).includes(`branch ${target}`)) {
      throw new Error('目标分支正在工作区检出。为避免改动当前工作目录，请释放该分支后重新申请。');
    }
    const already = preview.method === 'already';
    const description = already ? '' :
      (await git(project, 'diff', '--stat', expected, preview.tree ?? source, '--')).slice(0, 1600);
    return { source, target, expected, preview, already, description };
  }

  async #handoffDraft(task, id) {
    const source = await verifiedCommit(this.config, task.worktreePath, '交接工作区有未提交改动，需先在该工作区准备一个干净的交接提交。');
    const description = (await git(task.worktreePath, 'show', '--format=%s', '--stat', '--stat-width=88', source, '--')).slice(0, 1600);
    return { source, target: handoffRef(id, task.version), description };
  }

  activeForTask(id, version) {
    for (const kind of ['merge', 'handoff', ...manualActions]) {
      const card = this.byTask(id, version, kind);
      if (manualActions.includes(kind) ? card?.status === 'pending' : activeCards.includes(card?.status)) return card;
    }
    return null;
  }

  prepareManual(id, version, type, target, {backup,description} = {}) {
    const guarded = this.config.approvalGuard?.enabled;
    if (guarded && type === 'destructive_write' &&
        (!/^[a-f0-9]{64}$/.test(backup ?? '') || typeof description !== 'string' || !description.trim())) {
      throw Error('需要影响清单及可恢复备份的 SHA-256。');
    }
    if (description != null && (typeof description !== 'string' || description.length > 1600)) throw Error('操作摘要过长。');
    if (type === 'self_heal_apply' || !manualActions.includes(type) || typeof target !== 'string' ||
        !target.trim() || target.length > 240 || /[\x00-\x1f\x7f]/.test(target)) {
      throw new Error('请提供受管操作及其目标。');
    }
    return this.store.transaction(() => {
      const task = this.store.get(id);
      if (task.version !== version || !['completed', 'needs_input'].includes(task.state) || this.store.pausedBy(task)) {
        throw new Error('请核对任务版本、暂停状态和申请条件。');
      }
      if (this.byTask(id, version, type)) throw new Error('此版本已有同类审批，请更新任务后重新申请。');
      const policy = evaluateActionPolicy(this.config.actionPolicy, { type });
      this.store.event(id, 'action_policy_evaluated', policy);
      return this.register(branchCard(task, type, {
        target: target.trim(), description, backup, previousState: task.state, status: policy.decision === 'deny' ? 'denied' : 'pending', policy,
      }), task, '等待人工确认。批准后由负责人执行并记录结果。');
    });
  }

  prepareMerge(id, version, branch) { return this.#prepareBranch('merge', id, version, branch); }
  prepare(id, version) { return this.#prepareBranch('handoff', id, version); }

  async #prepareBranch(kind, id, version, branch) {
    if (!approvalTaskId.test(id)) throw new Error('任务编号无效。');
    const task = this.store.get(id);
    const merging = kind === 'merge';
    const previous = merging ? this.byTask(id, version, kind) : null;
    const usable = (row) => row.state === 'completed' || (merging && row.state === 'needs_input' &&
      (row.blockedMergeTarget === branch || ['stale', 'blocked', 'rejected'].includes(previous?.status)));
    if (!currentResult(task, version) || !usable(task) || !task.worktreePath ||
        (merging && !sha.test(task.result?.verifiedCommit ?? ''))) {
      throw new Error(merging ? '需要先复核当前版本的干净提交，再申请合并。' :
        '需要当前版本已通过验证且具有独立工作区的任务。');
    }
    const existing = !merging && this.byTask(id, version, kind);
    if (existing) return existing;
    const { source, target, expected, preview, already, description } = merging
      ? await this.#mergeDraft(task, branch) : await this.#handoffDraft(task, id);
    return this.store.transaction(() => {
      const latest = this.store.get(id);
      const unchanged = merging ? latest.result?.verifiedCommit === source : latest.worktreePath === task.worktreePath;
      if (latest.version !== version || !unchanged || !usable(latest)) {
        throw new Error(merging ? '任务或复核记录已变化，请刷新。' : '任务已有变化，请刷新后重新申请。');
      }
      const prior = this.byTask(id, version, kind);
      if (merging) {
        if (activeCards.includes(prior?.status)) throw new Error('这项任务已有进行中的合并审批。');
        if (prior?.status === 'applied' && prior.target === target && prior.resultHead === expected) return prior;
        const card = branchCard(task, kind, { status: already ? 'applied' : 'pending', source, target, expected,
          ...preview, description });
        if (already) card.resultHead = expected;
        return this.register(card, latest, already ? `本地分支 ${branch} 已经包含已复核的来源提交。` :
          `等待批准合入本地分支 ${branch}。`);
      }
      if (prior) return prior;
      const policy = this.handoffPolicy(latest, source, target);
      if (policy.mode) this.store.event(id, 'action_policy_evaluated', { ...policy, source, target, version });
      const automatic = policy.decision === 'allow';
      const card = branchCard(task, kind, {
        status: policy.decision === 'deny' ? 'denied' : automatic ? 'approved' : 'pending',
        source, target, description,
      });
      if (policy.mode) card.policy = policy;
      if (automatic) Object.assign(card, { decidedAt: stamp(), decidedBy: 'project-policy' });
      return this.register(card, latest, automatic ? '项目规则已批准创建本地交接分支。'
        : '等待批准创建本地交接分支。其他可运行的任务继续执行。');
    });
  }

  assertScope(card, task) {
    if (card.scope || this.config.approvalGuard?.enabled) {
      if (this.store.pausedBy(task) || task.version !== card.version || !(card.expiresAt > Date.now()) ||
          card.scope !== approvalScope(this.config,task,card) ||
          evaluateActionPolicy(this.config.actionPolicy,{type:card.kind}).decision === 'deny') {
        throw Error('审批已过期、策略或目标已变化，旧批准无效。');
      }
    }
  }

  recordExecution(id, status, evidenceHash) {
    if (!['applied','failed','unknown'].includes(status) || !/^[a-f0-9]{64}$/.test(evidenceHash ?? '')) throw Error('需要结果和证据 SHA-256。');
    return this.store.transaction(()=>{
      const card=this.get(id), task=this.store.get(card.taskId);
      if (!manualActions.includes(card.kind) || task.version !== card.version || card.status !== 'approved') throw Error('无对应批准。');
      if (card.execution && card.execution.status !== 'unknown') {
        if (card.execution.status === status && card.execution.evidenceHash === evidenceHash) return card.execution;
        throw Error('操作已登记终态。');
      }
      if (task.state !== 'needs_input') throw Error('任务状态已变化。');
      card.execution={operationId:card.operationId,status,evidenceHash,at:stamp()};
      this.put(card);
      const verified = status === 'applied' && card.previousState === 'completed' && currentResult(task,card.version);
      this.store.put({...task,state:verified?'completed':'needs_input',detail:status === 'unknown'
        ? '操作结果待对账，请勿重复执行。' : '负责人已登记操作结果 '+status+'。原验收要求保留。'},
        'manual_execution_recorded',card.execution);
      return card.execution;
    });
  }

  decide(id, decision, {confirmation} = {}) {
    if (!['approve', 'reject'].includes(decision)) throw new Error('未知审批决定。');
    return this.store.transaction(() => {
      const card = this.get(id);
      const task = this.store.get(card.taskId);
      if (task.version !== card.version) throw new Error('任务已有新版本，旧审批已失效。');
      if (card.status !== 'pending') return card;
      if (task.state !== 'awaiting_approval') throw new Error('任务已离开待审批状态。');
      if (decision === 'approve') {
        this.assertScope(card, task);
        if (card.confirmTarget && confirmation !== card.target) throw Error('请再次输入完整操作目标。');
      }
      if (decision === 'approve' && card.kind === 'self_heal_apply') {
        if (createHash('sha256').update(readFileSync(join(card.directory,'repair.patch'))).digest('hex') !== card.patchHash) {
          throw Error('补丁已变更，必须重新复核。');
        }
      }
      card.status = decision === 'approve' ? 'approved' : 'rejected';
      card.decidedAt = stamp();
      this.put(card);
      if (manualActions.includes(card.kind)) {
        const detail = card.status === 'approved'
          ? '已批准。请负责人核对目标后执行，并记录实际结果。'
          : '操作已拒绝。';
        this.store.put({ ...task, state: 'needs_input', detail });
      } else if (card.status === 'rejected') {
        const detail = card.kind === 'merge'
          ? '本地合并已拒绝。可重新申请或修改任务要求。' : '本地交接操作已拒绝。可修改任务要求后继续。';
        this.store.put({ ...task, state: 'needs_input', detail });
      }
      this.store.event(task.id, 'approval_decided', { approvalId: card.id, operationId: card.operationId, decision });
      return card;
    });
  }

  async #cleanMergeWorktree(card, mode = 'cleanup-if-present') {
    try { await targetWorktree(this.config, card, mode); }
    catch { this.store.event(card.taskId, 'merge_workspace_cleanup_needed', { approvalId: card.id }); }
  }

  async #requireSource(card, message) {
    const verified = verifiedCommit(this.config, card.workspace);
    if (await (card.kind === 'merge' ? verified.catch(() => null) : verified) !== card.source) throw new Error(message);
  }

  async applyMerge(card) {
    const project = this.config.projectPath;
    const label = card.target.startsWith('refs/heads/') ? card.target.slice(11) : '';
    if (!sha.test(card.expected) || (await resolveBranch(project, label)) !== card.target ||
        !['already', 'fast-forward', 'merge-commit'].includes(card.method)) throw new Error('合并审批记录无效。');
    const observed = await refHead(project, card.target);
    if (card.resultHead && observed === card.resultHead) {
      await this.#cleanMergeWorktree(card);
      return card;
    }
    if (observed !== card.expected) throw new Error('目标分支已变化，旧批准无效，请重新申请合并。');
    const staleSource = '来源提交或工作区已变化，旧批准无效，请重新复核。';
    await this.#requireSource(card, staleSource);
    if (card.method === 'already') return { ...card, resultHead: observed };
    await targetWorktree(this.config, card);
    try {
      if (!card.resultHead) {
        let resultHead = card.source;
        if (card.method === 'merge-commit') {
          if (!sha.test(card.tree ?? '')) throw new Error('批准的合并树无效。');
          resultHead = await git(project, '-c', 'user.name=Super-agent', '-c', 'user.email=super-agent@localhost',
            '-c', 'commit.gpgsign=false', 'commit-tree', card.tree, '-p', card.expected, '-p', card.source,
            '-m', `Merge approved task ${card.taskId} v${card.version}`);
        }
        if (!sha.test(resultHead)) throw new Error('Git 未返回可确认的合并提交。');
        card = { ...card, resultHead };
        this.put(card);
      }
      await this.#requireSource(card, staleSource);
      // Force a fixed expected head, even if another process moved the branch after preflight.
      this.assertScope(card,this.store.get(card.taskId));
      await git(project, 'update-ref', '--no-deref', card.target, card.resultHead, card.expected);
      return card;
    } finally { await this.#cleanMergeWorktree(card, 'cleanup'); }
  }

  async applyHandoff(card, task) {
    const project = this.config.projectPath;
    const existing = await refHead(project, card.target);
    if (existing === card.source) return;
    if (existing) throw new Error('目标分支已存在且指向不同提交。');
    await this.#requireSource(card, '来源提交或工作区已变化，原批准不能继续。');
    const policy = this.handoffPolicy(task, card.source, card.target);
    if (policy.decision === 'deny' || (card.decidedBy === 'project-policy' &&
        (policy.decision !== 'allow' || policy.policyFingerprint !== card.policy?.policyFingerprint))) {
      throw new Error('项目规则已变化或拒绝当前交接，旧批准无效。');
    }
    if (!awaitsApproval(this.store.get(card.taskId), task.version)) throw new Error('任务版本已变化。');
    this.assertScope(card,this.store.get(card.taskId));
    await git(project, 'update-ref', '--no-deref', card.target, card.source, '0'.repeat(card.source.length));
  }

  async execute() {
    const rows = this.store.statement(`SELECT data FROM approval_cards WHERE (kind='handoff' OR kind LIKE 'merge:%')
      AND json_extract(data, '$.status') IN ('approved', 'applying')`).all();
    for (const { data } of rows) {
      const card = JSON.parse(data);
      const task = this.store.get(card.taskId);
      if (!awaitsApproval(task, card.version)) {
        this.put({ ...card, status: 'stale' });
        continue;
      }
      const isMerge = card.kind === 'merge';
      if ((card.kind === 'handoff' && card.target !== handoffRef(card.taskId, card.version)) || !sha.test(card.source)) {
        throw new Error('审批记录的 Git 操作超出范围。');
      }
      let settled = { ...card, status: 'applying' };
      if (!this.store.transaction(() => {
        const latest = this.get(card.id);
        if (!['approved','applying'].includes(latest.status) || latest.resultHead !== card.resultHead ||
            !awaitsApproval(this.store.get(card.taskId),card.version)) return false;
        if (latest.status === 'approved') this.store.event(card.taskId,'approval_claimed',
          {approvalId:card.id,operationId:card.operationId},'approval-claim:'+card.id);
        this.put(settled);
        return true;
      })) continue;
      let failure;
      try {
        if (isMerge) settled = await this.applyMerge(settled);
        else await this.applyHandoff(settled, task);
      } catch (error) {
        if (error.killed || error.code === 'ETIMEDOUT') continue;
        if (isMerge) await this.#cleanMergeWorktree(card);
        settled = this.get(card.id);
        const alreadyApplied = settled.resultHead &&
          await refHead(this.config.projectPath, card.target).catch(() => '') === settled.resultHead;
        if (!alreadyApplied) failure = error.cmd ? 'Git 未完成本地操作，请核对目标分支后重新申请。' : error.message;
      }
      this.store.transaction(() => {
        const latest = this.store.get(card.taskId);
        if (this.get(card.id).status !== 'applying') return;
        const stale = failure && /旧批准无效|重新复核/.test(failure);
        this.put({ ...settled, status: failure ? (stale ? 'stale' : 'blocked') : 'applied', finishedAt: stamp(), failure });
        this.store.event(card.taskId, failure ? 'approval_blocked' : 'approval_applied', { approvalId: card.id, operationId: card.operationId, target: card.target, resultHead: settled.resultHead });
        if (!awaitsApproval(latest, card.version)) return;
        const detail = failure ?? (isMerge
          ? `本地分支 ${card.target.slice(11)} 已包含批准的提交。`
          : `已创建本地交接分支 ${card.target.slice(11)}。`);
        this.store.put({ ...latest, state: failure ? 'needs_input' : 'completed', detail });
      });
    }
  }

  review(id, version) {
    return this.store.transaction(() => {
      const task = this.store.get(id);
      if (!currentResult(task, version) || task.state !== 'completed') {
        throw new Error('只有当前版本已交付的成果可以验收。');
      }
      this.ensureDelivered(task);
      const prior = this.byTask(task.id, version, 'review');
      if (prior) return prior;
      const card = { id: randomUUID(), kind: 'review', taskId: task.id, version, status: 'accepted', decidedAt: stamp() };
      this.put(card);
      this.store.event(task.id, 'human_review_accepted', { version, id: card.id });
      for (const verified of task.childIds?.map((child) => this.store.get(child)) ?? [task]) {
        rememberPreferences(this.store,this.config,verified,card);
        const report = verified.result;
        if (!report?.workerId || !hasVerification(report, verified)) continue;
        this.store.event(verified.id, 'routing_sample', { version: verified.version, phase: 'verify',
          workerId: report.workerId, reviewedAttempt: report.attempt, passed: true, method: 'human_acceptance', approvalId: card.id },
        `review-sample:${verified.id}:${verified.version}:${report.attempt}`);
      }
      return card;
    });
  }

  ensureDelivered(task) {
    const state=this.delivery(task);
    if(state && state.outcome!=='completed')throw new Error('交付流程尚未完成，请核对交接动作和原回执。');
  }

  deliveryMode() { return deliverySettings(this.config); }

  inDelivery(task,policy=this.deliveryMode()) {
    if(!policy || !task)return false;
    const row=this.store.statement("SELECT min(seq) seq FROM events WHERE task_id=? AND kind='created'")
      .get(task.parentId??task.id);
    return row?.seq>policy.afterEvent;
  }

  // Both clients read this projection from the same snapshot, including in-flight approvals.
  delivery(task,policy=this.deliveryMode()) {
    if(!this.inDelivery(task,policy))return;
    const root=task.parentId?this.store.get(task.parentId):task;
    const rows=root.childIds?.map(id=>this.store.get(id))??[root];
    const states=rows.map(t=>{
      if(t.pausedAt || t.run || t.cancelRequested)return 'working';
      if(t.state==='completed' && currentResult(t,t.version)){
        const kind=mergeApprovalTarget(t)?'merge':approvalRequested(t)?'handoff':null;
        if(kind && t.worktreePath && this.config.approvals) {
          const card=this.byTask(t.id,t.version,kind);
          if(!card || ['approved','applying'].includes(card.status))return 'working';
          if(card.status!=='applied')return 'blocked';
        }
        return 'done';
      }
      if(t.state==='awaiting_approval' && this.activeForTask(t.id,t.version)?.status==='pending')return 'approval';
      if(['attention','needs_input','cancelled'].includes(t.state))return 'blocked';
      return t.state==='queued' && t.dependencies?.some(id=>rows.find(p=>p.id===id)?.state!=='completed')?'waiting':'working';
    });
    const complete=states.every(s=>s==='done') && root.state==='completed' && currentResult(root,root.version);
    const stopped=!root.pausedAt && !root.cancelRequested && !states.includes('working') &&
      states.some(s=>s==='blocked' || s==='approval');
    const outcome=complete?'completed':stopped?'partial':'working';
    const lines=rows.map((t,i)=>{
      const r=t.result??t.evidence;
      const report=this.store.history(t.id,1,'dispatcher_verified')[0]?.payload;
      const pair=report && report.version===t.version && report.reviewedAttempt===r?.attempt ?
        report.workerId+' → '+report.reviewerId : '';
      return {id:t.id,version:t.version,attempt:t.attempt,status:states[i],pair,
        passed:r?.checks?.filter(x=>x.status==='passed').length??0, checks:r?.checks?.length??0,
        files:r?.files?.length??0};
    });
    return {outcome,lines,done:states.filter(s=>s==='done').length,approval:states.includes('approval'),
      key:fingerprint([root.id,root.version,outcome,lines])};
  }

  snapshot(input = {}) {
    return this.store.transaction(() => this.#readBoard(input), { deferred: true });
  }

  #readBoard(input) {
    const get = (id) => this.store.get(id);
    const title = (task, limit = 180) => task.goal.split(/\r?\n/, 1)[0].slice(0, limit);
    const row = (task,delivery=this.delivery(task)) => ({
      id: task.id, version: task.version, title: title(task), delivery,
      detail: (task.detail ?? '').slice(0, 420), worktree: task.worktreePath,
      checks: (task.result?.checks ?? []).slice(0, 8).map(({ name, status, details }) =>
        ({ name, status, details: details?.slice(0, 400) })),
      files: task.result?.files?.slice(0, 10),
      canMerge: Boolean(task.worktreePath && currentResult(task, task.version) && sha.test(task.result?.verifiedCommit ?? '')),
      summary: delivery && task.result ? [
        (delivery.outcome==='completed'?'已交付':delivery.outcome==='partial'?'部分交付':'交接处理中')+
          ' '+delivery.done+'/'+delivery.lines.length,
        ...delivery.lines.map(r=>r.id+' · '+r.pair+' · 检查通过 '+r.passed+'/'+r.checks+' · 报告文件 '+r.files),
        task.result.summary?.slice(0,1200)].filter(Boolean).join('\n') : task.result?.summary?.slice(0, 1200),
      workerReceipt: task.workerReceipt && task.workerReceipt.version === task.version ? {
        reportPath: task.workerReceipt.reportPath, summary: task.workerReceipt.summary?.slice(0, 800),
      } : undefined,
      children: task.result?.children?.map(({ id, summary }) => ({ id, summary: summary?.slice(0, 180) })),
      reworkChoices: task.childIds?.map((id) => ({ id, title: title(get(id), 90) })),
    });
    const cards = new Map();
    for (const { id, version } of this.store.list({ states: ['awaiting_approval'] })) {
      const card = this.activeForTask(id, version);
      if (card) cards.set(id, card);
    }
    // Only materialize the visible tasks. Preserve insertion order even across A-999.
    const ids = (sql) => JSON.parse(this.store.statement(`SELECT json_group_array(id) AS ids FROM (${sql})`).get().ids);
    const reviewed = `EXISTS (SELECT 1 FROM approval_cards c WHERE c.task_id = tasks.id
      AND c.version = json_extract(tasks.data, '$.version') AND c.kind = 'review')`;
    const results = `SELECT id FROM tasks INDEXED BY panel_results WHERE ${delivered}`;
    const accepted = ids(`${results} AND ${reviewed} ORDER BY rowid DESC LIMIT 12`);
    const reviews = ids(`${results} AND ${parentField} IS NULL AND NOT ${reviewed} ORDER BY rowid`);
    const blocked = ids(`SELECT id FROM tasks INDEXED BY panel_attention WHERE ${attention}
      AND (${pausedField} IS NOT NULL OR ${parentField} IS NULL OR NOT EXISTS
        (SELECT 1 FROM tasks p WHERE p.id = json_extract(tasks.data, '$.parentId')
          AND nullif(json_extract(p.data,'$.pausedAt'), '') IS NOT NULL)) ORDER BY rowid`);
    const lists = { approvals: [...cards.keys()], reviews, blocked };
    let pagination;
    if (Number.isSafeInteger(input?.page) && input.page >= 0) {
      const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
      const matches = new Set();
      if (query) {
        const titles = this.store.statement(`SELECT id, ${titlePrefix} AS goal FROM tasks INDEXED BY panel_titles`);
        for (const task of titles.iterate()) {
          if (`${task.id} ${title(task)}`.toLowerCase().includes(query)) matches.add(task.id);
        }
      }
      const sections = Object.keys(lists);
      const counts = {}, pages = {};
      for (const name of sections) {
        const items = lists[name];
        counts[name] = items.length;
        if (query) lists[name] = items.filter((id) => matches.has(id));
        pages[name] = Math.max(1, Math.ceil(lists[name].length / 24));
      }
      const section = sections.includes(input.section) ? input.section : sections.find((name) => counts[name]) ?? 'blocked';
      const page = Math.min(input.page, pages[section] - 1);
      for (const name of sections) {
        const start = name === section ? page * 24 : 0;
        lists[name] = lists[name].slice(start, start + 24);
      }
      pagination = { section, counts, page, pages, query };
    }
    return { project: this.config.projectPath,
      approvals: lists.approvals.map((id) => ({ ...row(get(id)), card: cards.get(id) })),
      reviews: lists.reviews.map((id) => row(get(id))), accepted: accepted.map((id) => row(get(id))),
      blocked: lists.blocked.map(get).map((task) => ({
        ...row(task), pausedAt: task.pausedAt, recoverable: !task.pausedAt && task.state === 'needs_input',
        question: taskQuestion(task) ?? undefined,
        mergeRetry: this.byTask(task.id, task.version, 'merge')?.target?.slice(11) ?? task.blockedMergeTarget,
      })),
      ...(pagination && { pagination }),
    };
  }
}
