import { authorized } from './execution-fence.mjs';
import { APPROVAL, cardStatus } from './contract-v2.mjs';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { diskCoordinates } from './disk-identity.mjs';
import { existsSync, readFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync, readdirSync, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, normalize, resolve } from 'node:path';
import { approvalTaskId, commitPattern as sha, evaluateActionPolicy, handoffRef } from './action-policy.mjs';
import { hasVerification } from './router.mjs';
import { taskQuestion } from './worker-report.mjs';
import { handoffRules, rememberPreferences, deliverySettings } from './delivery.mjs';
const exec = promisify(execFile);
const stamp = () => new Date().toISOString();
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const approvalScope = (config, task, card) => fingerprint([config.projectPath, task.id, task.version, task.acceptance, task.constraints,
    task.worktreeId, task.worktreePath, card.kind, card.source, card.target, card.expected, card.tree, card.method, card.patchHash,
    card.workspace, card.expiresAt, card.confirmTarget, card.backup, card.description, config.approvalGuard,
    evaluateActionPolicy(config.actionPolicy, { type: card.kind }).policyFingerprint]);
const gitCard = (card) => card.kind === 'handoff' || card.kind === 'merge';
const projectIdentity = (config) => {
    if (!config.projectPath)
        throw Error('需要核对审批项目目录。');
    return fingerprint(diskCoordinates(config.projectPath, 'directory'));
};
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
async function completeReads(jobs) {
    // A refused check must drain its other read-only Git processes before returning,
    // not leave them running against a workspace the caller may immediately release.
    const settled = await Promise.allSettled(jobs), failure = settled.find(x => x.status === 'rejected');
    if (failure)
        throw failure.reason;
    return settled.map(x => x.value);
}
const git = (cwd, ...args) => gitEnv(cwd, undefined, ...args);
async function gitEnv(cwd, env, ...args) {
    const input = typeof args.at(-1) === 'object' ? args.pop().stdin : undefined;
    const pending = exec('git', ['--no-optional-locks', '-c', 'core.attributesFile=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'protocol.allow=never', '-c', 'core.hooksPath=' +
            (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args], {
        cwd, env: { ...(env ?? process.env), GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: (process.platform === 'win32' ? 'NUL' : '/dev/null'), GIT_ATTR_NOSYSTEM: '1', GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' }, timeout: 12000, windowsHide: true, maxBuffer: args.includes('-z') ? 4 * 1024 * 1024 : 100000,
    });
    if (input !== undefined) {
        pending.child.stdin.on('error', () => { });
        pending.child.stdin.end(input);
    }
    const { stdout } = await pending;
    return args.includes('-z') ? stdout : stdout.trim();
}
const localPath = (value) => {
    const path = normalize(realpathSync(value));
    return process.platform === 'win32' ? path.toLowerCase() : path;
};
async function assertSafeGit(project) {
    const blocked = await git(project, 'config', '--name-only', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor|remote\\..*\\.partialclonefilter|merge\\..*\\.driver|filter\\..*\\.(clean|smudge|process)|diff\\..*\\.(command|textconv))$')
        .catch((e) => { if (e.code === 1)
        return ''; throw e; });
    if (blocked)
        throw Error('当前 Git 仓库启用了部分克隆或外部处理器，停止审批操作。');
    // Local drivers remain forbidden. Ignoring a global executable must not silently
    // reinterpret active LFS or diff attributes as ordinary tracked content.
    const names = await git(project, 'ls-files', '-z');
    if (!names)
        return;
    for (const cached of [[], ['--cached']]) {
        const attrs = (await git(project, 'check-attr', ...cached, '-z', '--stdin', 'filter', 'diff', 'merge', { stdin: names })).split('\0');
        for (let j = 0; j + 2 < attrs.length; j += 3) {
            const k = attrs[j + 1], v = attrs[j + 2];
            if (['unspecified', 'unset', 'set'].includes(v))
                continue;
            if (k === 'merge' && ['text', 'binary', 'union'].includes(v))
                continue;
            throw Error('受审批路径启用了外部或无法核验的 Git 属性，停止操作。');
        }
    }
}
async function assertTreeAttributes(project, tree, env) {
    // A non-checked-out target (or new path in the merged tree) is not covered
    // by ls-files in either current worktree. Read exactly this immutable tree.
    if (!sha.test(tree ?? ''))
        throw Error('Git 属性预检树身份无效。');
    const names = await gitEnv(project, env, 'ls-tree', '-r', '--name-only', '-z', tree, '--');
    if (!names)
        return;
    const paths = names.split('\0').slice(0, -1);
    if (!names.endsWith('\0') || paths.some(p => !p || p.includes('\uFFFD')))
        throw Error('Git 树路径无法无损核验属性。');
    const text = await gitEnv(project, env, 'check-attr', '--source=' + tree, '-z', '--stdin', 'filter', 'diff', 'merge', { stdin: names });
    const attrs = text.split('\0');
    if (!text.endsWith('\0') || attrs.length !== paths.length * 9 + 1)
        throw Error('Git 树属性预检回执不完整。');
    for (let i = 0; i < paths.length; i++) {
        for (const [j, key] of ['filter', 'diff', 'merge'].entries()) {
            const off = i * 9 + j * 3, v = attrs[off + 2];
            if (attrs[off] !== paths[i] || attrs[off + 1] !== key)
                throw Error('Git 树属性预检回执身份错误。');
            if (['unspecified', 'unset', 'set'].includes(v) || (key === 'merge' && ['text', 'binary', 'union'].includes(v)))
                continue;
            throw Error('批准的具体 Git 树启用了外部或无法核验的属性，停止操作。');
        }
    }
}
async function checkWorkspace(config, workspace) {
    await completeReads([assertSafeGit(config.projectPath), assertSafeGit(workspace)]);
    const [origin, worktree, root] = await completeReads([
        git(config.projectPath, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
        git(workspace, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
        git(workspace, 'rev-parse', '--show-toplevel'),
    ]);
    if (localPath(origin) !== localPath(worktree) || localPath(root) !== localPath(workspace)) {
        throw new Error('工作区不属于当前 Git 项目。');
    }
    if (localPath(config.projectPath) === localPath(workspace))
        throw new Error('交接来源必须是独立任务工作区。');
}
export async function verifiedCommit(config, workspace, detail = '请先在任务工作区准备并复核一个干净的本地提交。') {
    await checkWorkspace(config, workspace);
    const [head, changes] = await completeReads([
        git(workspace, 'rev-parse', 'HEAD^{commit}'), git(workspace, 'status', '--porcelain'),
    ]);
    if (!sha.test(head) || changes)
        throw new Error(detail);
    await assertTreeAttributes(workspace, head);
    return head;
}
export function mergeApprovalTarget(task) {
    const scope = task.instructions.at(-1)?.text ?? task.goal;
    if (/(?:不要|不需要|禁止|无需|暂不).{0,12}(?:合并|合入)/.test(scope))
        return null;
    return /(?:^|\n)\s*申请合入本地分支[：:]\s*([a-z\d][a-z\d._/-]{0,119})\s*(?:\r?\n|$)/i.exec(scope)?.[1] ?? null;
}
const branchPattern = /^[a-z\d][a-z\d._/-]{0,119}$/i;
async function resolveBranch(project, branch) {
    if (typeof branch !== 'string' || !branchPattern.test(branch))
        throw new Error('请输入现有的本地分支名。');
    const ref = `refs/heads/${branch}`;
    await git(project, 'check-ref-format', ref).catch(() => { throw new Error('本地分支名无效。'); });
    return ref;
}
async function refHead(project, ref) {
    const listed = (await git(project, 'for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ref))
        .split('\n').map((line) => line.split('\0')).find(([name]) => name === ref);
    if (!listed)
        return '';
    if (listed[2] || !sha.test(listed[1]))
        throw new Error('目标不是可安全更新的本地分支。');
    return listed[1];
}
async function mergePreview(project, target, source) {
    const bases = (await git(project, 'merge-base', '--all', target, source)
        .catch(() => { throw Error('两端提交没有共同祖先，不能自动合并。'); })).split(/\r?\n/);
    if (bases.length !== 1)
        throw Error('两端提交有多个共同祖先，不能自动核验虚拟合并树。');
    const [base] = bases;
    await completeReads([...new Set([base, source, target])].map(rev => assertTreeAttributes(project, rev)));
    if (base === source)
        return { method: 'already', tree: null };
    if (base === target)
        return { method: 'fast-forward', tree: null };
    // Preview objects belong only to this disposable object store, never the approved repo.
    const original = await git(project, 'rev-parse', '--path-format=absolute', '--git-path', 'objects');
    const sandboxParent = realpathSync(tmpdir()), scratch = mkdtempSync(join(sandboxParent, 'orca-merge-preview-'));
    try {
        const env = { ...process.env, GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: original };
        const preview = await gitEnv(project, env, 'merge-tree', '--write-tree', target, source).catch((e) => { if (e.code === 1)
            throw Error('合并预检发现冲突，请先在独立工作区解决，再重新申请。'); throw e; });
        const tree = preview.split(/\r?\n/, 1)[0];
        if (!sha.test(tree))
            throw Error('Git 未返回可确认的合并树。');
        await assertTreeAttributes(project, tree, env);
        const summary = (await gitEnv(project, env, 'diff', '--stat', target, tree, '--')).slice(0, 1600);
        return { method: 'merge-commit', tree: tree, summary };
    }
    finally {
        if (lstatSync(scratch).isSymbolicLink() || localPath(dirname(realpathSync(scratch))) !== localPath(sandboxParent))
            throw Error('合并预检目录身份已变，拒绝清理。');
        rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    }
}
async function targetWorktree(config, card, mode, effect) {
    const parent = resolve(config.dataDir, 'merge-worktrees');
    if (!existsSync(parent) && mode !== 'claim')
        return;
    if (!existsSync(parent))
        await effect('mkdir-worktrees', () => mkdirSync(parent, { recursive: true }));
    if (localPath(parent) !== localPath(config.dataDir) + normalize('/merge-worktrees')) {
        throw new Error('隔离合并目录的位置发生变化。');
    }
    if (!/^[0-9a-f-]{36}$/i.test(card.id))
        throw new Error('审批标识无效。');
    const path = join(parent, card.id);
    if (mode === 'cleanup-if-present' && !existsSync(path))
        return;
    if (mode === 'claim' && existsSync(path))
        throw Error('专用工作区已存在，禁止重建或清理未知目录。');
    if (mode === 'claim' && !existsSync(path)) {
        await effect('worktree-add', () => git(config.projectPath, 'worktree', 'add', '--no-checkout', '--', path, card.target.slice(11))).catch((error) => {
            if (/already (?:used|checked out)|is already checked out/i.test(error.stderr ?? '')) {
                throw new Error('目标分支正在其他工作区检出。释放该分支后，请重新申请合并。');
            }
            throw error;
        });
    }
    if (lstatSync(path).isSymbolicLink() || localPath(dirname(path)) !== localPath(parent) ||
        readdirSync(path).some((entry) => entry !== '.git'))
        throw new Error('隔离合并工作区内容发生变化。');
    await checkWorkspace(config, path);
    if (await git(path, 'symbolic-ref', '--quiet', 'HEAD') !== card.target)
        throw new Error('隔离合并工作区未锁定目标分支。');
    if (mode !== 'claim')
        await effect('worktree-remove', () => git(config.projectPath, 'worktree', 'remove', '--force', '--', path));
}
export function approvalRequested(task) {
    const scope = task.instructions.at(-1)?.text ?? task.goal;
    if (/(?:不要|不需要|禁止|无需|暂不).{0,14}交接分支/.test(scope))
        return false;
    return /(?:批准后|需要审批|申请|准备|交付时|然后|完成后)\s*(?:创建|建立|生成)?\s*(?:本地)?\s*交接分支/.test(scope);
}
export class Approvals {
    constructor(store, config, { existingOnly = false } = {}) {
        this.store = store;
        this.config = config;
        this.db = store.db;
        if (existingOnly)
            return;
        this.db.exec(`CREATE TABLE IF NOT EXISTS approval_cards (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, version INTEGER NOT NULL,
      kind TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(task_id, version, kind));
      CREATE INDEX IF NOT EXISTS panel_results ON tasks(id, ${versionField}, ${parentField}) WHERE ${delivered};
      CREATE INDEX IF NOT EXISTS panel_titles ON tasks(id, ${titlePrefix});
      CREATE INDEX IF NOT EXISTS panel_attention ON tasks(id, ${parentField}, ${pausedField}) WHERE ${attention};`);
    }
    // The envelope belongs to a specific approval and queue. Never synthesize
    // authorization from a legacy card, even when role and version are current.
    #seal(card) {
        return fingerprint([APPROVAL, card.id, card.operationId, card.taskId, card.version, card.kind, card.queueScope,
            card.projectIdentity, card.source, card.target, card.expected, card.workspace, card.tree, card.method,
            card.description, card.expiresAt, card.confirmTarget, card.policy?.policyFingerprint, card.scope]);
    }
    #event(card, kind, payload, tag) {
        if (Number(this.store.event(card.taskId, kind, { approvalId: card.id, operationId: card.operationId, ...payload }, 'approval-v2:' + card.id + ':' + tag)) !== 1)
            throw Error('原审批步骤已登记，停止重复操作。');
    }
    #proof(card, tag, kind) {
        const row = this.store.statement('SELECT task_id,kind,payload FROM events WHERE dedupe=?').get('approval-v2:' + card.id + ':' + tag);
        if (!row || row.task_id !== card.taskId || row.kind !== kind)
            return;
        const data = JSON.parse(row.payload);
        if (data.approvalId === card.id && data.operationId === card.operationId && data.seal === this.#seal(card))
            return data;
    }
    #prepared(card) {
        return card.contract === APPROVAL && card.queueScope === this.store.queueIdentity() &&
            card.projectIdentity === projectIdentity(this.config) && this.#proof(card, 'prepared', 'approval_prepared_v2');
    }
    #decided(card) {
        const proof = this.#proof(card, 'decision', 'approval_decision_v2');
        return proof?.decision === 'approved' && proof.decidedAt === card.decidedAt && proof.decidedBy === (card.decidedBy ?? null) &&
            (proof.delegatedPolicy ?? null) === (card.delegatedPolicy ?? null);
    }
    #policyCurrent(card, task) {
        if (card.kind !== 'handoff' || card.decidedBy !== 'project-policy')
            return true;
        const policy = this.handoffPolicy(task, card.source, card.target);
        return policy.decision === 'allow' && policy.policyFingerprint === (card.delegatedPolicy ?? card.policy?.policyFingerprint);
    }
    #unclaimed(card) {
        return !card.gitClaim && !card.resultHead && !card.execution && !card.reconciliation && !card.finishedAt && !card.scopeBlocked &&
            !this.store.statement(`SELECT 1 FROM events WHERE task_id=? AND kind IN
        ('approval_claimed','approval_step_v2','approval_applied','approval_blocked','approval_closed_no_effect')
        AND (NOT json_valid(payload) OR json_extract(payload,'$.approvalId')=?) LIMIT 1`).get(card.taskId, card.id);
    }
    #replaceable(card) {
        return card?.status === 'stale' && card.closure === 'stale-no-effect' && this.#prepared(card) &&
            this.#proof(card, 'no-effect', 'approval_closed_no_effect')?.noEffect === true;
    }
    present(card, task) {
        const unverified = () => ({ ...card, ...cardStatus({ status: card.status, scoped: false, scopeMatches: false,
                expired: true, revoked: true, ledger: 'unverified' }) });
        // A legacy JSON card can be smaller than its indexed row. It remains visible,
        // but the row is not evidence to manufacture its missing approval identity.
        if (typeof card.taskId !== 'string' || !card.taskId || (!gitCard(card) && !manualActions.includes(card.kind)))
            return unverified();
        try {
            task ??= this.store.find(card.taskId);
            if (!task || task.id !== card.taskId || task.version !== card.version)
                return unverified();
            if (!gitCard(card))
                return card;
            const verified = Boolean(this.#prepared(card));
            if (!verified)
                return unverified();
            const prepared = this.#unclaimed(card) &&
                (card.status === 'pending' || card.status === 'approved' && this.#decided(card));
            const scopeMatches = card.scope === approvalScope(this.config, task, card) && card.version === task.version;
            const revoked = Boolean(this.store.pausedBy(task)) || task.state !== 'awaiting_approval' ||
                (scopeMatches && !this.#policyCurrent(card, task)) ||
                evaluateActionPolicy(this.config.actionPolicy, { type: card.kind }).decision === 'deny';
            const fields = cardStatus({ status: card.status, scoped: verified,
                scopeMatches,
                expired: !(card.expiresAt > Date.now()), revoked,
                ledger: card.reconciliation === 'observed' ? 'observed' :
                    card.status === 'applied' || this.#replaceable(card) ? 'closed' : prepared ? 'prepared' : 'admitted' });
            return { ...card, ...fields };
        }
        catch {
            return unverified();
        }
    }
    async #closeUnsent(card, owns) {
        // No action ever passed the first claim CAS. Also require the exact old
        // target to be unchanged. A pre-existing matching result proves no actor.
        const eligible = (last) => owns() && last.status === 'approved' && this.#seal(last) === this.#seal(card) &&
            this.#prepared(last) && this.#decided(last) && this.#unclaimed(last) &&
            this.present(last).authorityStatus === 'expired' && !this.#hasGitConflict(last.taskId, last.target, last.id);
        if (!eligible(card))
            return;
        const project = this.config.projectPath;
        try {
            await assertSafeGit(project);
            if (!card.target.startsWith('refs/heads/') || await resolveBranch(project, card.target.slice(11)) !== card.target)
                return;
            const observed = await refHead(project, card.target);
            if (card.kind === 'merge' ? observed !== card.expected : observed !== '')
                return;
            this.store.transaction(() => {
                const current = this.get(card.id), task = this.store.get(card.taskId);
                if (!eligible(current) || !awaitsApproval(task, card.version))
                    return;
                this.#event(current, 'approval_closed_no_effect', { seal: this.#seal(current), noEffect: true, observed }, 'no-effect');
                this.put({ ...current, status: 'stale', closure: 'stale-no-effect', finishedAt: stamp(),
                    decision: { status: current.status, decidedAt: current.decidedAt, decidedBy: current.decidedBy } });
                this.store.put({ ...task, state: 'completed', detail: '原审批已过期。已核实原操作未进入执行，需按当前规则重新审批。' });
            });
        }
        catch { /* Missing readback or changed authority: retain the original lock. */ }
    }
    handoffPolicy(task, source, target) {
        const action = { type: 'local_handoff', projectPath: this.config.projectPath,
            taskId: task.id, taskVersion: task.version, source, target };
        return evaluateActionPolicy(handoffRules(this.store, this.config, task), action, {
            ...action, origin: 'controller', cleanWorkspace: true,
            verificationPassed: hasVerification(task.result, task), verifiedCommit: task.result?.verifiedCommit,
        });
    }
    byTask(id, version, kind) {
        const row = kind === 'merge' || kind === 'handoff'
            ? this.store.statement("SELECT data FROM approval_cards WHERE task_id=? AND version=? AND (kind=? OR kind LIKE ?) ORDER BY rowid DESC LIMIT 1")
                .get(id, version, kind, kind + ':%')
            : this.store.statement('SELECT data FROM approval_cards WHERE task_id=? AND version=? AND kind=?')
                .get(id, version, kind);
        return row ? JSON.parse(row.data) : null;
    }
    get(id) {
        const row = this.store.statement('SELECT data FROM approval_cards WHERE id=?').get(id);
        if (!row)
            throw new Error('找不到这张审批卡。');
        return JSON.parse(row.data);
    }
    put(card) {
        const kind = card.kind === 'merge' || card.kind === 'handoff' && card.contract === APPROVAL ? card.kind + ':' + card.id : card.kind;
        this.store.statement('INSERT INTO approval_cards VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
            .run(card.id, card.taskId, card.version, kind, JSON.stringify(card));
    }
    register(card, task, detail) {
        card.operationId = createHash('sha256').update(JSON.stringify([this.config.projectPath, task.id, task.version,
            card.kind, card.source, card.target, card.expected, task.acceptance])).digest('hex');
        if (card.kind === 'merge' || card.kind === 'handoff' || this.config.approvalGuard?.enabled) {
            const ttl = this.config.approvalGuard?.ttlMs ?? 86400000;
            if (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > 7 * 86400000)
                throw Error('审批有效期无效。');
            card.expiresAt = Date.now() + ttl;
            card.confirmTarget = card.kind === 'destructive_write';
            card.scope = approvalScope(this.config, task, card);
        }
        if (gitCard(card)) {
            if (!card.id || !sha.test(card.source ?? '') || typeof card.target !== 'string' || !card.target.startsWith('refs/heads/') ||
                card.taskId !== task.id || card.version !== task.version || card.kind === 'merge' && !sha.test(card.expected ?? '') ||
                card.kind === 'handoff' && card.target !== handoffRef(task.id, task.version))
                throw Error('审批项目或目标身份不完整。');
            card.contract = APPROVAL;
            card.projectIdentity = projectIdentity(this.config);
            card.queueScope = this.store.queueIdentity();
            const seal = this.#seal(card);
            this.#event(card, 'approval_prepared_v2', { seal }, 'prepared');
            if (card.status === 'approved')
                this.#event(card, 'approval_decision_v2', { seal, decision: 'approved', decidedAt: card.decidedAt, decidedBy: card.decidedBy ?? null }, 'decision');
        }
        this.put(card);
        if (card.status === 'denied')
            return card;
        const { id: approvalId, source, target, expected, version } = card;
        const ready = card.status === 'applied';
        if (card.kind === 'merge')
            task.blockedMergeTarget = null;
        this.store.put({ ...task, state: ready ? 'completed' : 'awaiting_approval', detail }, ready ? 'approval_not_needed' : 'approval_requested', { approvalId, operationId: card.operationId, source, target, expected, version });
        return card;
    }
    async #mergeDraft(task, branch) {
        const project = this.config.projectPath;
        const target = await resolveBranch(project, branch);
        const [source, expected, checkedOut] = await completeReads([
            verifiedCommit(this.config, task.worktreePath), refHead(project, target), git(project, 'worktree', 'list', '--porcelain'),
        ]);
        if (source !== task.result.verifiedCommit)
            throw new Error('来源提交与复核记录不一致，请先重新复核。');
        if (!expected)
            throw new Error('目标必须是已存在的本地分支。');
        const preview = await mergePreview(project, expected, source);
        if (preview.method !== 'already' && checkedOut.split(/\r?\n/).includes(`branch ${target}`)) {
            throw new Error('目标分支正在工作区检出。为避免改动当前工作目录，请释放该分支后重新申请。');
        }
        const already = preview.method === 'already';
        const description = already ? '' : (preview.summary ?? (await git(project, 'diff', '--stat', expected, preview.tree ?? source, '--')).slice(0, 1600));
        delete preview.summary;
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
            if (manualActions.includes(kind) ? card?.status === 'pending' : activeCards.includes(card?.status))
                return card;
        }
        return null;
    }
    prepareManual(id, version, type, target, { backup, description } = {}) {
        const guarded = this.config.approvalGuard?.enabled;
        if (guarded && type === 'destructive_write' &&
            (!/^[a-f0-9]{64}$/.test(backup ?? '') || typeof description !== 'string' || !description.trim())) {
            throw Error('需要影响清单及可恢复备份的 SHA-256。');
        }
        if (description != null && (typeof description !== 'string' || description.length > 1600))
            throw Error('操作摘要过长。');
        if (type === 'self_heal_apply' || !manualActions.includes(type) || typeof target !== 'string' ||
            !target.trim() || target.length > 240 || /[\x00-\x1f\x7f]/.test(target)) {
            throw new Error('请提供受管操作及其目标。');
        }
        return this.store.transaction(() => {
            const task = this.store.get(id);
            if (task.version !== version || !['completed', 'needs_input'].includes(task.state) || this.store.pausedBy(task)) {
                throw new Error('请核对任务版本、暂停状态和申请条件。');
            }
            if (this.byTask(id, version, type))
                throw new Error('此版本已有同类审批，请更新任务后重新申请。');
            const policy = evaluateActionPolicy(this.config.actionPolicy, { type });
            this.store.event(id, 'action_policy_evaluated', policy);
            return this.register(branchCard(task, type, {
                target: target.trim(), description, backup, previousState: task.state, status: policy.decision === 'deny' ? 'denied' : 'pending', policy,
            }), task, '等待人工确认。批准后由负责人执行并记录结果。');
        });
    }
    prepareMerge(id, version, branch, owns) { return this.#prepareBranch('merge', id, version, branch, owns); }
    prepare(id, version, owns, renewal) { return this.#prepareBranch('handoff', id, version, undefined, owns, renewal); }
    canRenewHandoff(card, task) {
        if (card?.kind !== 'handoff' || card.decidedBy !== 'project-policy' ||
            card.taskId !== task.id || card.version !== task.version || task.state !== 'completed' ||
            card.source !== task.result?.verifiedCommit || card.target !== handoffRef(task.id, task.version) ||
            !this.#replaceable(card) || !this.#decided(card))
            return false;
        const policy = this.handoffPolicy(task, card.source, card.target);
        return policy.decision === 'allow' && policy.policyFingerprint !== (card.delegatedPolicy ?? card.policy?.policyFingerprint);
    }
    async #prepareBranch(kind, id, version, branch, owns = () => true, renewal) {
        if (!approvalTaskId.test(id))
            throw new Error('任务编号无效。');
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
        if (existing && !this.#replaceable(existing))
            return existing;
        const { source, target, expected, preview, already, description } = merging
            ? await this.#mergeDraft(task, branch) : await this.#handoffDraft(task, id);
        return this.store.transaction(() => {
            const latest = this.store.get(id);
            if (!owns())
                throw Error('原审批准备的授权已经结束。');
            const unchanged = merging ? latest.result?.verifiedCommit === source : latest.worktreePath === task.worktreePath;
            if (latest.version !== version || !unchanged || !usable(latest)) {
                throw new Error(merging ? '任务或复核记录已变化，请刷新。' : '任务已有变化，请刷新后重新申请。');
            }
            if (this.#hasGitConflict(id, target))
                throw Error('原 Git 操作尚待对账，拒绝生成新审批。');
            const prior = this.byTask(id, version, kind);
            if (merging) {
                if (activeCards.includes(prior?.status))
                    throw new Error('这项任务已有进行中的合并审批。');
                if (prior?.status === 'applied' && prior.target === target && prior.resultHead === expected)
                    return prior;
                const card = branchCard(task, kind, { status: already ? 'applied' : 'pending', source, target, expected,
                    ...preview, description });
                if (already)
                    card.resultHead = expected;
                return this.register(card, latest, already ? `本地分支 ${branch} 已经包含已复核的来源提交。` :
                    `等待批准合入本地分支 ${branch}。`);
            }
            // Recheck after the asynchronous Git reads. Never renew a manual card,
            // an uncertain write or a grant transferred to another branch or revision.
            if (renewal && (prior?.id !== renewal.id || source !== renewal.source || target !== renewal.target ||
                !this.canRenewHandoff(prior, latest)))
                return prior;
            if (prior && !this.#replaceable(prior))
                return prior;
            const policy = this.handoffPolicy(latest, source, target);
            if (policy.mode)
                this.store.event(id, 'action_policy_evaluated', { ...policy, source, target, version });
            const automatic = policy.decision === 'allow';
            const card = branchCard(task, kind, {
                status: policy.decision === 'deny' ? 'denied' : automatic ? 'approved' : 'pending',
                source, target, description,
            });
            if (policy.mode)
                card.policy = policy;
            if (automatic)
                Object.assign(card, { decidedAt: stamp(), decidedBy: 'project-policy' });
            return this.register(card, latest, automatic ? '项目规则已批准创建本地交接分支。'
                : '等待批准创建本地交接分支。其他可运行的任务继续执行。');
        });
    }
    #hasGitConflict(taskId, target, except = '') {
        // Check the original persisted cards, not a marker populated by a later
        // tick. Any unresolved approved/applying Git operation on this task or
        // target excludes alternatives, including legacy cards without scope.
        return Boolean(this.store.statement(`SELECT 1 FROM approval_cards WHERE id<>?
      AND (kind='handoff' OR kind LIKE 'handoff:%' OR kind='merge' OR kind LIKE 'merge:%')
      AND (json_extract(data,'$.status') IN ('approved','applying') OR json_extract(data,'$.scopeBlocked')=1)
      AND (task_id=? OR json_extract(data,'$.target')=?) LIMIT 1`).get(except, taskId, target));
    }
    assertScope(card, task) {
        if (gitCard(card) && (!this.#prepared(card) || card.status === 'pending' && !this.#unclaimed(card) ||
            card.status === 'approved' && (!this.#unclaimed(card) || !this.#decided(card)) ||
            card.status === 'applying' && !this.#decided(card)))
            throw Error('审批已过期或缺少原步骤账，旧批准无效。');
        if (card.kind === 'merge' || card.kind === 'handoff' || card.scope || this.config.approvalGuard?.enabled) {
            if (this.store.pausedBy(task) || task.version !== card.version || !(card.expiresAt > Date.now()) ||
                card.scope !== approvalScope(this.config, task, card) || !this.#policyCurrent(card, task) ||
                evaluateActionPolicy(this.config.actionPolicy, { type: card.kind }).decision === 'deny') {
                throw Error('审批已过期、策略或目标已变化，旧批准无效。');
            }
        }
    }
    recordExecution(id, status, evidenceHash) {
        if (!['applied', 'failed', 'unknown'].includes(status) || !/^[a-f0-9]{64}$/.test(evidenceHash ?? ''))
            throw Error('需要结果和证据 SHA-256。');
        return this.store.transaction(() => {
            const card = this.get(id), task = this.store.get(card.taskId);
            if (!manualActions.includes(card.kind) || task.version !== card.version || card.status !== 'approved')
                throw Error('无对应批准。');
            if (card.execution && card.execution.status !== 'unknown') {
                if (card.execution.status === status && card.execution.evidenceHash === evidenceHash)
                    return card.execution;
                throw Error('操作已登记终态。');
            }
            if (task.state !== 'needs_input')
                throw Error('任务状态已变化。');
            card.execution = { operationId: card.operationId, status, evidenceHash: evidenceHash, at: stamp() };
            this.put(card);
            const verified = status === 'applied' && card.previousState === 'completed' && currentResult(task, card.version);
            this.store.put({ ...task, state: verified ? 'completed' : 'needs_input', detail: status === 'unknown'
                    ? '操作结果待对账，请勿重复执行。' : '负责人已登记操作结果 ' + status + '。原验收要求保留。' }, 'manual_execution_recorded', card.execution);
            return card.execution;
        });
    }
    decide(id, decision, { confirmation } = {}) {
        if (!['approve', 'reject'].includes(decision))
            throw new Error('未知审批决定。');
        return this.store.transaction(() => {
            const card = this.get(id);
            const task = this.store.get(card.taskId);
            if (task.version !== card.version)
                throw new Error('任务已有新版本，旧审批已失效。');
            if (card.status !== 'pending')
                return card;
            if (task.state !== 'awaiting_approval')
                throw new Error('任务已离开待审批状态。');
            if (decision === 'approve') {
                this.assertScope(card, task);
                if ((card.kind === 'merge' || card.kind === 'handoff') && this.#hasGitConflict(card.taskId, card.target, card.id))
                    throw Error('原 Git 批准或操作尚待对账，禁止批准替代操作。');
                if (card.confirmTarget && confirmation !== card.target)
                    throw Error('请再次输入完整操作目标。');
            }
            if (decision === 'approve' && card.kind === 'self_heal_apply') {
                if (createHash('sha256').update(readFileSync(join(card.directory, 'repair.patch'))).digest('hex') !== card.patchHash) {
                    throw Error('补丁已变更，必须重新复核。');
                }
            }
            card.status = decision === 'approve' ? 'approved' : 'rejected';
            card.decidedAt = stamp();
            if (gitCard(card) && card.status === 'approved')
                this.#event(card, 'approval_decision_v2', { seal: this.#seal(card), decision: card.status, decidedAt: card.decidedAt, decidedBy: null }, 'decision');
            this.put(card);
            if (manualActions.includes(card.kind)) {
                const detail = card.status === 'approved'
                    ? '已批准。请负责人核对目标后执行，并记录实际结果。'
                    : '操作已拒绝。';
                this.store.put({ ...task, state: 'needs_input', detail });
            }
            else if (card.status === 'rejected') {
                const detail = card.kind === 'merge'
                    ? '本地合并已拒绝。可重新申请或修改任务要求。' : '本地交接操作已拒绝。可修改任务要求后继续。';
                this.store.put({ ...task, state: 'needs_input', detail });
            }
            this.store.event(task.id, 'approval_decided', { approvalId: card.id, operationId: card.operationId, decision });
            return card;
        });
    }
    async #cleanMergeWorktree(card, mode, fx) {
        try {
            await targetWorktree(this.config, card, mode, fx);
        }
        catch { /* A missing ACK stays on the original claim; a retired grant must not write. */ }
    }
    async #requireSource(card, message) {
        const verified = verifiedCommit(this.config, card.workspace);
        if (await (card.kind === 'merge' ? verified.catch(() => null) : verified) !== card.source)
            throw new Error(message);
    }
    async applyMerge(card, fx, saveHead) {
        const project = this.config.projectPath;
        const label = card.target.startsWith('refs/heads/') ? card.target.slice(11) : '';
        if (!sha.test(card.expected) || (await resolveBranch(project, label)) !== card.target ||
            !['already', 'fast-forward', 'merge-commit'].includes(card.method))
            throw new Error('合并审批记录无效。');
        const observed = await refHead(project, card.target);
        if (card.resultHead && observed === card.resultHead) {
            return card;
        }
        if (observed !== card.expected)
            throw new Error('目标分支已变化，旧批准无效，请重新申请合并。');
        const staleSource = '来源提交或工作区已变化，旧批准无效，请重新复核。';
        await this.#requireSource(card, staleSource);
        const preview = await mergePreview(project, card.expected, card.source);
        if (preview.method !== card.method || (preview.tree ?? null) !== (card.tree ?? null))
            throw Error('具体批准的 Git 树预检已变化。');
        if (card.method === 'already')
            return { ...card, resultHead: observed };
        if ((await git(project, 'worktree', 'list', '--porcelain')).split(/\r?\n/).includes('branch ' + card.target))
            throw Error('目标分支正在其他工作区检出。');
        await targetWorktree(this.config, card, 'claim', fx);
        try {
            if (!card.resultHead) {
                let resultHead = card.source;
                if (card.method === 'merge-commit') {
                    if (!sha.test(card.tree ?? ''))
                        throw new Error('批准的合并树无效。');
                    const tree = (await fx('merge-tree', () => git(project, 'merge-tree', '--write-tree', card.expected, card.source))).split(/\r?\n/, 1)[0];
                    if (tree !== card.tree)
                        throw Error('批准的合并树与实际不一致。');
                    await assertTreeAttributes(project, tree);
                    resultHead = await fx('commit-tree', () => git(project, '-c', 'user.name=Super-agent', '-c', 'user.email=super-agent@localhost', '-c', 'commit.gpgsign=false', 'commit-tree', card.tree, '-p', card.expected, '-p', card.source, '-m', `Merge approved task ${card.taskId} v${card.version}`));
                }
                if (!sha.test(resultHead))
                    throw new Error('Git 未返回可确认的合并提交。');
                card = { ...card, resultHead };
                saveHead(resultHead);
            }
            await this.#requireSource(card, staleSource);
            await assertTreeAttributes(project, card.resultHead);
            // Force a fixed expected head, even if another process moved the branch after preflight.
            this.assertScope(this.get(card.id), this.store.get(card.taskId));
            await fx('update-ref', () => git(project, 'update-ref', '--no-deref', card.target, card.resultHead, card.expected));
            return card;
        }
        finally {
            await this.#cleanMergeWorktree(card, 'cleanup', fx);
        }
    }
    async applyHandoff(card, task, fx) {
        const project = this.config.projectPath;
        const existing = await refHead(project, card.target);
        if (existing === card.source)
            return 'observed';
        if (existing)
            throw new Error('目标分支已存在且指向不同提交。');
        await this.#requireSource(card, '来源提交或工作区已变化，原批准不能继续。');
        if (this.handoffPolicy(task, card.source, card.target).decision === 'deny' || !this.#policyCurrent(card, task)) {
            throw new Error('项目规则已变化或拒绝当前交接，旧批准无效。');
        }
        if (!awaitsApproval(this.store.get(card.taskId), task.version))
            throw new Error('任务版本已变化。');
        this.assertScope(this.get(card.id), this.store.get(card.taskId));
        await fx('update-ref', () => git(project, 'update-ref', '--no-deref', card.target, card.source, '0'.repeat(card.source.length)));
    }
    // Only the active controller can take over a previously scoped, eligible
    // shadow handoff. Keep the original seal and record the effective grant
    // separately. No promotion for legacy cards, merges or manual decisions.
    async #acceptDelegated(grant) {
        if (!grant || this.config.actionPolicy?.mode !== 'shadow' || !this.config.approvalGuard?.enabled ||
            this.deliveryMode()?.localHandoff !== true || !authorized(this.store, grant))
            return;
        const rows = this.store.statement(`SELECT id FROM approval_cards
      WHERE kind LIKE 'handoff:%' AND json_extract(data,'$.status')='pending'`).all();
        const eligible = (card) => {
            if (!authorized(this.store, grant) || card.kind !== 'handoff' || card.status !== 'pending' ||
                card.decidedAt || card.decidedBy || card.delegatedPolicy || card.policy?.mode !== 'shadow' ||
                card.policy?.wouldDecide !== 'allow' || card.policy?.actionType !== 'local_handoff' ||
                card.policy.policyFingerprint !== evaluateActionPolicy(this.config.actionPolicy, { type: 'local_handoff' }).policyFingerprint)
                return;
            const task = this.store.get(card.taskId);
            if (!awaitsApproval(task, card.version) || !approvalRequested(task) || mergeApprovalTarget(task) ||
                task.worktreePath !== card.workspace || card.target !== handoffRef(task.id, task.version) ||
                this.byTask(task.id, task.version, 'handoff')?.id !== card.id ||
                this.#hasGitConflict(card.taskId, card.target, card.id))
                return;
            this.assertScope(card, task);
            const policy = this.handoffPolicy(task, card.source, card.target);
            if (policy.decision === 'allow')
                return { task, policy };
        };
        for (const { id } of rows) {
            if (!authorized(this.store, grant))
                return;
            try {
                const initial = this.get(id);
                if (!eligible(initial))
                    continue;
                await this.#requireSource(initial, '交接来源已变化。');
                if (await refHead(this.config.projectPath, initial.target) !== '')
                    continue;
                this.store.transaction(() => {
                    const card = this.get(id), now = eligible(card);
                    if (!now || this.#seal(initial) !== this.#seal(card))
                        return;
                    const { task, policy } = now;
                    Object.assign(card, { status: 'approved', decidedBy: 'project-policy', decidedAt: stamp(),
                        delegatedPolicy: policy.policyFingerprint });
                    this.#event(card, 'approval_decision_v2', { seal: this.#seal(card), decision: 'approved',
                        decidedAt: card.decidedAt, decidedBy: card.decidedBy, delegatedPolicy: card.delegatedPolicy }, 'decision');
                    this.put(card);
                    this.store.event(task.id, 'action_policy_evaluated', { ...policy, source: card.source, target: card.target, version: task.version });
                    this.store.put({ ...task, detail: '调度者已按当前项目授权批准本地交接。' }, 'approval_decided', { approvalId: card.id, operationId: card.operationId, decision: 'approve', decidedBy: card.decidedBy });
                });
            }
            catch { /* Missing authority or Git evidence keeps the existing card pending. */ }
        }
    }
    async execute(grant = this.store.acquiredOwner) {
        await this.#acceptDelegated(grant);
        const rows = this.store.statement(`SELECT data FROM approval_cards WHERE (kind='handoff' OR kind LIKE 'handoff:%' OR kind='merge' OR kind LIKE 'merge:%')
      AND json_extract(data, '$.status') IN ('approved', 'applying')`).all();
        for (const { data } of rows) {
            const card = JSON.parse(data);
            const task = this.store.get(card.taskId);
            // Keep the old unknown authorization active and visible for manual
            // reconciliation. Do not expire it into permission for a new card/step.
            if (typeof card.scope !== 'string' || !(/^[a-f0-9]{64}$/.test(card.scope))) {
                this.store.transaction(() => {
                    if (grant ? !authorized(this.store, grant) : Boolean(this.store.controller()?.owner))
                        return;
                    const row = this.get(card.id);
                    if (!['approved', 'applying'].includes(row.status) || row.scopeBlocked ||
                        (typeof row.scope === 'string' && /^[a-f0-9]{64}$/.test(row.scope)))
                        return;
                    const detail = '旧 Git 批准缺少原授权范围，请人工核对原批准及目标，禁止重发或新建替代操作。';
                    this.put({ ...row, scopeBlocked: true, scopeBlockReason: detail });
                    this.store.event(row.taskId, 'approval_scope_unconfirmed', { approvalId: row.id, operationId: row.operationId, status: row.status }, 'approval-scope-unconfirmed:' + row.id);
                    const current = this.store.get(row.taskId);
                    if (awaitsApproval(current, row.version))
                        this.store.put({ ...current, detail });
                });
                continue;
            }
            // A version change cannot settle an old claim or authorize a replacement.
            if (!awaitsApproval(task, card.version))
                continue;
            const isMerge = card.kind === 'merge';
            // A legacy branch card without the original scoped authorization is read-only.
            if (typeof card.scope !== 'string' || !(/^[0-9a-f]{64}$/.test(card.scope)))
                continue;
            if (card.status === 'approved') {
                try {
                    this.assertScope(card, task);
                }
                catch {
                    try {
                        await this.#closeUnsent(card, () => grant ? authorized(this.store, grant) : !this.store.controller()?.owner);
                    }
                    catch { /* frozen */ }
                    continue;
                }
            }
            if ((card.kind === 'handoff' && card.target !== handoffRef(card.taskId, card.version)) || !sha.test(card.source)) {
                throw new Error('审批记录的 Git 操作超出范围。');
            }
            const owns = () => grant ? authorized(this.store, grant) : !this.store.controller()?.owner;
            const fp = (c) => JSON.stringify([c.id, c.taskId, c.version, c.operationId, c.kind, c.source, c.target, c.expected, c.method, c.tree, c.workspace, c.scope, c.expiresAt, c.decidedAt, c.decidedBy, c.policy?.policyFingerprint, c.delegatedPolicy]);
            const fingerprint = fp(card), isOriginal = () => { const current = this.get(card.id); return owns() && fp(current) === fingerprint && awaitsApproval(this.store.get(card.taskId), card.version) && !this.#hasGitConflict(card.taskId, card.target, card.id); };
            if (!isOriginal())
                continue;
            try {
                await assertSafeGit(this.config.projectPath);
            }
            catch {
                continue;
            }
            if (!isOriginal())
                continue;
            let settled, failure;
            if (card.status === 'applying') {
                // A successor (and a concurrent observer) may read, never re-send or clean up.
                const head = await refHead(this.config.projectPath, card.target).catch(() => null);
                const expected = isMerge ? card.resultHead : card.source;
                if (!expected || head !== expected || !isOriginal() || this.get(card.id).gitClaim?.id !== card.gitClaim?.id)
                    continue;
                if (card.gitClaim && (!['ack', 'admitted'].includes(card.gitClaim.steps?.['update-ref']) || Object.entries(card.gitClaim.steps).some(([s, status]) => s !== 'update-ref' && status === 'admitted')))
                    continue;
                settled = { ...card, resultHead: expected, reconciliation: 'observed', cleanupNeeded: card.gitClaim?.steps?.['worktree-add'] === 'ack' && card.gitClaim?.steps?.['worktree-remove'] !== 'ack' };
            }
            else {
                const claim = { id: randomUUID(), owner: grant ?? null, steps: {} };
                if (!this.store.transaction(() => {
                    const last = this.get(card.id);
                    if (!isOriginal() || last.status !== 'approved' || last.gitClaim)
                        return false;
                    try {
                        this.assertScope(last, this.store.get(last.taskId));
                    }
                    catch {
                        return false;
                    }
                    this.put({ ...last, status: 'applying', gitClaim: claim });
                    this.store.event(card.taskId, 'approval_claimed', { approvalId: card.id, operationId: card.operationId, claim: claim.id }, 'approval-claim:' + card.id);
                    return true;
                }))
                    continue;
                const current = () => { const row = this.get(card.id); if (!isOriginal() || row.status !== 'applying' || row.gitClaim?.id !== claim.id)
                    throw Error('原审批授权已变化，冻结本次 Git 操作。'); this.assertScope(row, this.store.get(card.taskId)); return row; };
                const fx = async (step, send) => {
                    this.store.transaction(() => {
                        const row = current(), steps = row.gitClaim.steps;
                        if (step === 'worktree-remove' && steps['worktree-add'] !== 'ack')
                            throw Error('没有可确认的工作区创建回执。');
                        if (steps[step] || Object.values(steps).includes('admitted'))
                            throw Error('原 Git 步骤结果未知，仅可只读对账。');
                        steps[step] = 'admitted';
                        this.#event(row, 'approval_step_v2', { seal: this.#seal(row), claim: claim.id, step, phase: 'admitted' }, step + '-admitted');
                        this.put(row);
                    });
                    const result = await this.store.transaction(() => { const row = current(); if (row.gitClaim.steps[step] !== 'admitted' || this.#proof(row, step + '-admitted', 'approval_step_v2')?.claim !== claim.id)
                        throw Error('Git 步骤已改变。'); return { p: send() }; }).p;
                    this.store.transaction(() => { const row = current(); if (row.gitClaim.steps[step] !== 'admitted')
                        throw Error('原步骤待核。'); row.gitClaim.steps[step] = 'ack'; this.#event(row, 'approval_step_v2', { seal: this.#seal(row), claim: claim.id, step, phase: 'ack' }, step + '-ack'); this.put(row); });
                    return result;
                };
                const saveHead = (head) => this.store.transaction(() => { const row = current(); if (row.resultHead && row.resultHead !== head)
                    throw Error('Git 结果冲突。'); this.put({ ...row, resultHead: head }); });
                try {
                    if (isMerge) {
                        settled = await this.applyMerge(card, fx, saveHead);
                    }
                    else {
                        const observed = await this.applyHandoff(card, task, fx);
                        settled = { ...card, resultHead: card.source, ...(observed && { reconciliation: 'observed' }) };
                    }
                }
                catch (error) {
                    const last = this.get(card.id);
                    if (!isOriginal() || Object.values(last.gitClaim?.steps ?? {}).includes('admitted') || error.killed || error.code === 'ETIMEDOUT')
                        continue;
                    failure = error.cmd ? 'Git 未完成本地操作，请核对目标分支后重新申请。' : error.message;
                    settled = last;
                }
                settled = { ...settled, gitClaim: this.get(card.id).gitClaim };
                if (settled.gitClaim.steps['worktree-add'] === 'ack' && settled.gitClaim.steps['worktree-remove'] !== 'ack')
                    settled.cleanupNeeded = true;
                if (Object.values(settled.gitClaim.steps).includes('admitted'))
                    continue;
            }
            this.store.transaction(() => {
                const latest = this.store.get(card.taskId);
                if (!isOriginal() || this.get(card.id).status !== 'applying' || this.get(card.id).gitClaim?.id !== settled.gitClaim?.id)
                    return;
                const stale = failure && /旧批准无效|重新复核/.test(failure);
                this.put({ ...settled, status: failure ? (stale ? 'stale' : 'blocked') : 'applied', finishedAt: stamp(), failure });
                this.store.event(card.taskId, failure ? 'approval_blocked' : 'approval_applied', { approvalId: card.id, operationId: card.operationId, target: card.target, resultHead: settled.resultHead, evidenceKind: settled.reconciliation ?? 'acknowledged', ...(settled.cleanupNeeded && { cleanupNeeded: true }) });
                if (!awaitsApproval(latest, card.version))
                    return;
                const detail = failure ?? (settled.reconciliation === 'observed' ? '只读核对到目标分支与批准结果一致；不证明原执行者身份。' + (settled.cleanupNeeded ? '专用工作区清理仍待核对。' : '') : isMerge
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
            if (prior)
                return prior;
            const card = { id: randomUUID(), kind: 'review', taskId: task.id, version, status: 'accepted', decidedAt: stamp() };
            this.put(card);
            this.store.event(task.id, 'human_review_accepted', { version, id: card.id });
            for (const verified of task.childIds?.map((child) => this.store.get(child)) ?? [task]) {
                rememberPreferences(this.store, this.config, verified, card);
                const report = verified.result;
                if (!report?.workerId || !hasVerification(report, verified))
                    continue;
                this.store.event(verified.id, 'routing_sample', { version: verified.version, phase: 'verify',
                    workerId: report.workerId, reviewedAttempt: report.attempt, passed: true, method: 'human_acceptance', approvalId: card.id }, `review-sample:${verified.id}:${verified.version}:${report.attempt}`);
            }
            return card;
        });
    }
    ensureDelivered(task) {
        const state = this.delivery(task);
        if (state && state.outcome !== 'completed')
            throw new Error('交付流程尚未完成，请核对交接动作和原回执。');
    }
    deliveryMode() { return deliverySettings(this.config); }
    inDelivery(task, policy = this.deliveryMode()) {
        if (!policy || !task)
            return false;
        const row = this.store.statement("SELECT min(seq) seq FROM events WHERE task_id=? AND kind='created'")
            .get(task.parentId ?? task.id);
        return row?.seq > policy.afterEvent;
    }
    // Both clients read this projection from the same snapshot, including in-flight approvals.
    delivery(task, policy = this.deliveryMode()) {
        if (!this.inDelivery(task, policy))
            return;
        const root = task.parentId ? this.store.get(task.parentId) : task;
        const rows = root.childIds?.map(id => this.store.get(id)) ?? [root];
        const states = rows.map(t => {
            if (t.pausedAt || t.run || t.cancelRequested)
                return 'working';
            if (t.state === 'completed' && currentResult(t, t.version)) {
                const kind = mergeApprovalTarget(t) ? 'merge' : approvalRequested(t) ? 'handoff' : null;
                if (kind && t.worktreePath && this.config.approvals) {
                    const card = this.byTask(t.id, t.version, kind);
                    if (!card || ['approved', 'applying'].includes(card.status))
                        return 'working';
                    if (card.status !== 'applied')
                        return 'blocked';
                }
                return 'done';
            }
            if (t.state === 'awaiting_approval' && this.activeForTask(t.id, t.version)?.status === 'pending')
                return 'approval';
            if (['attention', 'needs_input', 'cancelled'].includes(t.state))
                return 'blocked';
            return t.state === 'queued' && t.dependencies?.some(id => rows.find(p => p.id === id)?.state !== 'completed') ? 'waiting' : 'working';
        });
        const complete = states.every(s => s === 'done') && root.state === 'completed' && currentResult(root, root.version);
        const stopped = !root.pausedAt && !root.cancelRequested && !states.includes('working') &&
            states.some(s => s === 'blocked' || s === 'approval');
        const outcome = complete ? 'completed' : stopped ? 'partial' : 'working';
        const lines = rows.map((t, i) => {
            const r = t.result ?? t.evidence;
            const report = this.store.history(t.id, 1, 'dispatcher_verified')[0]?.payload;
            const pair = report && report.version === t.version && report.reviewedAttempt === r?.attempt ?
                report.workerId + ' → ' + report.reviewerId : '';
            return { id: t.id, version: t.version, attempt: t.attempt, status: states[i], pair,
                passed: r?.checks?.filter(x => x.status === 'passed').length ?? 0, checks: r?.checks?.length ?? 0,
                files: r?.files?.length ?? 0 };
        });
        return { outcome, lines, done: states.filter(s => s === 'done').length, approval: states.includes('approval'),
            key: fingerprint([root.id, root.version, outcome, lines]) };
    }
    snapshot(input = {}) {
        return this.store.transaction(() => this.#readBoard(input), { deferred: true });
    }
    #readBoard(input) {
        const get = (id) => this.store.get(id);
        const title = (task, limit = 180) => task.goal.split(/\r?\n/, 1)[0].slice(0, limit);
        const row = (task, delivery = this.delivery(task)) => ({
            id: task.id, version: task.version, title: title(task), delivery,
            detail: (task.detail ?? '').slice(0, 420), worktree: task.worktreePath,
            checks: (task.result?.checks ?? []).slice(0, 8).map(({ name, status, details }) => ({ name, status, details: details?.slice(0, 400) })),
            files: task.result?.files?.slice(0, 10),
            canMerge: Boolean(task.worktreePath && currentResult(task, task.version) && sha.test(task.result?.verifiedCommit ?? '')),
            summary: delivery && task.result ? [
                (delivery.outcome === 'completed' ? '已交付' : delivery.outcome === 'partial' ? '部分交付' : '交接处理中') +
                    ' ' + delivery.done + '/' + delivery.lines.length,
                ...delivery.lines.map(r => r.id + ' · ' + r.pair + ' · 检查通过 ' + r.passed + '/' + r.checks + ' · 报告文件 ' + r.files),
                task.result.summary?.slice(0, 1200)
            ].filter(Boolean).join('\n') : task.result?.summary?.slice(0, 1200),
            workerReceipt: task.workerReceipt && task.workerReceipt.version === task.version ? {
                reportPath: task.workerReceipt.reportPath, summary: task.workerReceipt.summary?.slice(0, 800),
            } : undefined,
            children: task.result?.children?.map(({ id, summary }) => ({ id, summary: summary?.slice(0, 180) })),
            reworkChoices: task.childIds?.map((id) => ({ id, title: title(get(id), 90) })),
        });
        const cards = new Map();
        for (const { id, version } of this.store.list({ states: ['awaiting_approval'] })) {
            const card = this.activeForTask(id, version);
            if (card)
                cards.set(id, this.present(card, this.store.find(id)));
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
                    if (`${task.id} ${title(task)}`.toLowerCase().includes(query))
                        matches.add(task.id);
                }
            }
            const sections = Object.keys(lists);
            const counts = {}, pages = {};
            for (const name of sections) {
                const items = lists[name];
                counts[name] = items.length;
                if (query)
                    lists[name] = items.filter((id) => matches.has(id));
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
