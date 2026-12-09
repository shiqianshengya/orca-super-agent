import { createHash } from 'node:crypto';

const guardedActions = new Set([
  'merge', 'github_repo_create', 'deploy', 'network_publish', 'credential_change', 'destructive_write',
]);
const localActions = new Set(['readonly_review', 'local_preview', 'local_handoff']);
const decisions = new Set(['allow', 'deny', 'manual']);
const versionPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const taskIdPattern = /^A-\d+(?:\.\d+)?$/;
const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeActionPolicy(policy) {
  if (policy === undefined || policy === null) return null;
  if (!isRecord(policy) || !['shadow', 'enforce'].includes(policy.mode) ||
      typeof policy.version !== 'string' || !versionPattern.test(policy.version) ||
      !isRecord(policy.rules) || Object.keys(policy).some((key) => !['version', 'mode', 'rules'].includes(key))) {
    throw new Error('actionPolicy 需要 version、shadow 或 enforce 模式和 rules。');
  }
  for (const [type, decision] of Object.entries(policy.rules)) {
    if (!decisions.has(decision) || (!localActions.has(type) && !guardedActions.has(type))) {
      throw new Error(`actionPolicy 的操作或决定无效：${type}。`);
    }
    if (decision === 'allow' && guardedActions.has(type)) {
      throw new Error(`actionPolicy 不支持自动放行 ${type}。`);
    }
  }
  return { version: policy.version, mode: policy.mode, rules: Object.fromEntries(Object.entries(policy.rules).sort()) };
}

function isScoped(action, evidence) {
  return evidence.origin === 'controller' &&
    typeof action.projectPath === 'string' && action.projectPath.trim() && evidence.projectPath === action.projectPath &&
    typeof action.taskId === 'string' && taskIdPattern.test(action.taskId) && evidence.taskId === action.taskId &&
    Number.isSafeInteger(action.taskVersion) && action.taskVersion >= 1 && evidence.taskVersion === action.taskVersion;
}

function hasRequiredEvidence(action, evidence) {
  switch (action.type) {
    case 'readonly_review':
      return evidence.workspaceReadOnly === true && evidence.verificationPassed === true;
    case 'local_preview':
      return evidence.loopbackOnly === true &&
        typeof action.directory === 'string' && Boolean(action.directory.trim()) && evidence.directory === action.directory;
    case 'local_handoff':
      return evidence.cleanWorkspace === true && evidence.verificationPassed === true &&
        typeof action.source === 'string' && commitPattern.test(action.source) && evidence.verifiedCommit === action.source &&
        action.target === `refs/heads/super-agent/accepted/${action.taskId.toLowerCase()}-v${action.taskVersion}`;
    default:
      return false;
  }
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
  if (!policy) return base;
  if (!localActions.has(type) && !guardedActions.has(type)) return { ...base, reason: 'unsupported_action' };
  const rule = policy.rules[type] ?? 'manual';
  if (rule === 'manual') return { ...base, reason: 'manual_rule' };
  if (rule === 'deny') return {
    ...base, decision: policy.mode === 'enforce' ? 'deny' : 'manual', wouldDecide: 'deny', reason: 'denied_by_rule',
  };
  if (!isRecord(evidence) || !isScoped(action, evidence) || !hasRequiredEvidence(action, evidence)) {
    return { ...base, reason: 'required_evidence_missing' };
  }
  return { ...base, decision: policy.mode === 'enforce' ? 'allow' : 'manual', wouldDecide: 'allow', reason: 'allowed_by_rule' };
}
