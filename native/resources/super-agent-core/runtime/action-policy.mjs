import { createHash } from 'node:crypto';
export const approvalTaskId = /^A-\d+(?:\.\d+)?$/;
export const handoffRef = (id, version) => `refs/heads/super-agent/accepted/${id.toLowerCase()}-v${version}`;
const versionPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const decisions = new Set(['allow', 'deny', 'manual']);
const guardedActions = ['merge', 'github_repo_create', 'deploy', 'network_publish', 'credential_change', 'destructive_write', 'self_heal_apply'];
const requiredEvidence = new Map([
    ...guardedActions.map((type) => [type, null]),
    ['readonly_review', (_action, evidence) => evidence.workspaceReadOnly === true && evidence.verificationPassed === true],
    ['quota_reassign', (action, evidence) => evidence.providerPaused === true &&
            typeof action.worktreeId === 'string' && evidence.worktreeId === action.worktreeId],
    ['local_preview', (action, evidence) => evidence.loopbackOnly === true &&
            typeof action.directory === 'string' && Boolean(action.directory.trim()) && evidence.directory === action.directory],
    ['local_handoff', (action, evidence) => evidence.cleanWorkspace === true && evidence.verificationPassed === true &&
            typeof action.source === 'string' && commitPattern.test(action.source) && evidence.verifiedCommit === action.source &&
            action.target === handoffRef(action.taskId, action.taskVersion)],
]);
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function normalizeActionPolicy(policy) {
    if (policy === undefined || policy === null)
        return null;
    if (!isRecord(policy) || !['shadow', 'enforce'].includes(policy.mode) ||
        typeof policy.version !== 'string' || !versionPattern.test(policy.version) ||
        !isRecord(policy.rules) || Object.keys(policy).some((key) => !['version', 'mode', 'rules'].includes(key))) {
        throw new Error('actionPolicy 需要 version、shadow 或 enforce 模式和 rules。');
    }
    for (const [type, decision] of Object.entries(policy.rules)) {
        if (!decisions.has(decision) || !requiredEvidence.has(type)) {
            throw new Error(`actionPolicy 的操作或决定无效：${type}。`);
        }
        if (decision === 'allow' && requiredEvidence.get(type) === null) {
            throw new Error(`actionPolicy 不支持自动放行 ${type}。`);
        }
    }
    return { version: policy.version, mode: policy.mode, rules: Object.fromEntries(Object.entries(policy.rules).sort()) };
}
function isScoped(action, evidence) {
    return (evidence.origin === 'controller' &&
        typeof action.projectPath === 'string' && action.projectPath.trim() && evidence.projectPath === action.projectPath &&
        typeof action.taskId === 'string' && approvalTaskId.test(action.taskId) && evidence.taskId === action.taskId &&
        Number.isSafeInteger(action.taskVersion) && action.taskVersion >= 1 && evidence.taskVersion === action.taskVersion);
}
// The caller supplies action and evidence constructed by trusted controller code.
// Worker text, chat instructions and tool claims cannot grant authority.
export function evaluateActionPolicy(value, action, evidence = {}) {
    const policy = normalizeActionPolicy(value);
    const type = typeof action?.type === 'string' ? action.type : null;
    const base = {
        decision: 'manual', wouldDecide: 'manual', reason: 'policy_disabled', actionType: type,
        policyVersion: policy?.version ?? null, mode: policy?.mode ?? null,
        policyFingerprint: policy ? createHash('sha256').update(JSON.stringify(policy)).digest('hex') : null,
    };
    if (!policy)
        return base;
    const verify = requiredEvidence.get(type);
    if (verify === undefined)
        return { ...base, reason: 'unsupported_action' };
    const rule = policy.rules[type] ?? 'manual';
    if (rule === 'manual')
        return { ...base, reason: 'manual_rule' };
    if (rule === 'allow' && (!isRecord(evidence) || !isScoped(action, evidence) || !verify?.(action, evidence))) {
        return { ...base, reason: 'required_evidence_missing' };
    }
    return { ...base, decision: policy.mode === 'enforce' ? rule : 'manual', wouldDecide: rule,
        reason: rule === 'allow' ? 'allowed_by_rule' : 'denied_by_rule' };
}
