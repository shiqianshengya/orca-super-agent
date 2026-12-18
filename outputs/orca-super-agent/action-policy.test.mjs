import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateActionPolicy, normalizeActionPolicy } from './action-policy.mjs';

const scope = { projectPath: 'fixture', taskId: 'A-013.2', taskVersion: 3 };
const trusted = { ...scope, origin: 'controller' };
const policy = {
  version: 'trial-1', mode: 'enforce',
  rules: { readonly_review: 'allow', local_preview: 'allow', local_handoff: 'allow', deploy: 'deny' },
};

test('disabled, unknown, and unspecified actions require manual handling', () => {
  assert.equal(evaluateActionPolicy(null, { type: 'local_preview' }).reason, 'policy_disabled');
  assert.equal(evaluateActionPolicy(policy, { type: 'unrecognized' }).reason, 'unsupported_action');
  assert.equal(evaluateActionPolicy(policy, { type: 'merge' }).decision, 'manual');
});

test('the policy loader refuses unsupported auto-approval and spelling mistakes', () => {
  assert.throws(() => normalizeActionPolicy({ ...policy, rules: { deploy: 'allow' } }), /不支持自动放行 deploy/);
  assert.throws(() => normalizeActionPolicy({ ...policy, rules: { local_previw: 'allow' } }), /操作或决定无效/);
  assert.throws(() => normalizeActionPolicy({ ...policy, version: 'trial one' }), /需要 version/);
  assert.throws(() => normalizeActionPolicy({ ...policy, mode: 'active' }), /shadow 或 enforce/);
});

test('shadow reports the proposed allow or deny without granting or blocking anything', () => {
  const action = { ...scope, type: 'readonly_review' };
  const evidence = { ...trusted, workspaceReadOnly: true, verificationPassed: true };
  const shadow = { ...policy, mode: 'shadow' };
  const allowed = evaluateActionPolicy(shadow, action, evidence);
  assert.equal(allowed.decision, 'manual');
  assert.equal(allowed.wouldDecide, 'allow');
  const denied = evaluateActionPolicy(shadow, { ...scope, type: 'deploy' });
  assert.equal(denied.decision, 'manual');
  assert.equal(denied.wouldDecide, 'deny');
  assert.equal(evaluateActionPolicy(policy, { ...scope, type: 'deploy' }).decision, 'deny');
});

test('read-only review needs controller evidence scoped to the same project and task version', () => {
  const action = { ...scope, type: 'readonly_review' };
  const evidence = { ...trusted, workspaceReadOnly: true, verificationPassed: true };
  assert.equal(evaluateActionPolicy(policy, action, evidence).decision, 'allow');
  for (const change of [{ origin: 'worker' }, { projectPath: 'elsewhere' }, { taskId: 'A-016' },
    { taskVersion: 2 }, { workspaceReadOnly: false }, { verificationPassed: false }]) {
    assert.equal(evaluateActionPolicy(policy, action, { ...evidence, ...change }).reason, 'required_evidence_missing');
  }
  assert.equal(evaluateActionPolicy(policy, { ...action, taskId: 'invalid' }, evidence).decision, 'manual');
});

test('local preview can only authorize the verified loopback directory', () => {
  const action = { ...scope, type: 'local_preview', directory: 'fixture/web' };
  const evidence = { ...trusted, loopbackOnly: true, directory: action.directory };
  assert.equal(evaluateActionPolicy(policy, action, evidence).decision, 'allow');
  assert.equal(evaluateActionPolicy(policy, action, { ...evidence, loopbackOnly: false }).decision, 'manual');
  assert.equal(evaluateActionPolicy(policy, action, { ...evidence, directory: 'fixture/other' }).decision, 'manual');
});

test('local handoff allow is bound to the verified commit and managed branch for this version', () => {
  const action = { ...scope, type: 'local_handoff', source: 'a'.repeat(40),
    target: 'refs/heads/super-agent/accepted/a-013.2-v3' };
  const evidence = { ...trusted, cleanWorkspace: true, verificationPassed: true, verifiedCommit: action.source };
  assert.equal(evaluateActionPolicy(policy, action, evidence).decision, 'allow');
  assert.equal(evaluateActionPolicy(policy, { ...action, target: 'refs/heads/main' }, evidence).decision, 'manual');
  assert.equal(evaluateActionPolicy(policy, { ...action, target: action.target.replace('v3', 'v2') }, evidence).decision, 'manual');
  assert.equal(evaluateActionPolicy(policy, action, { ...evidence, verifiedCommit: 'b'.repeat(40) }).decision, 'manual');
  assert.equal(evaluateActionPolicy(policy, action, { ...evidence, cleanWorkspace: false }).decision, 'manual');
});

test('the audit fingerprint ignores rule order and changes when the effective settings change', () => {
  const action = { type: 'local_preview' };
  const reversed = Object.fromEntries(Object.entries(policy.rules).reverse());
  const first = evaluateActionPolicy(policy, action);
  assert.match(first.policyFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(first.policyFingerprint, evaluateActionPolicy({ ...policy, rules: reversed }, action).policyFingerprint);
  assert.notEqual(first.policyFingerprint, evaluateActionPolicy({ ...policy, rules: { ...reversed, deploy: 'manual' } }, action).policyFingerprint);
});

test('sensitive operations require manual handling in enforce and after rollback', () => {
  for (const type of ['merge', 'deploy', 'destructive_write', 'credential_change', 'network_publish', 'github_repo_create']) {
    for (const mode of ['enforce', 'shadow']) {
      const config = { ...policy, mode, rules: { [type]: 'manual' } };
      assert.equal(evaluateActionPolicy(config, { ...scope, type }, trusted).decision, 'manual');
      assert.throws(() => normalizeActionPolicy({ ...config, rules: { [type]: 'allow' } }));
    }
  }
});

test('quota reassignment allow requires the original worktree and a paused provider', () => {
  const action = { ...scope, type: 'quota_reassign', worktreeId: 'worktree:original' };
  const evidence = { ...trusted, worktreeId: action.worktreeId, providerPaused: true };
  const enforce = { ...policy, rules: { quota_reassign: 'allow' } };
  assert.equal(evaluateActionPolicy(enforce, action, evidence).decision, 'allow');
  assert.equal(evaluateActionPolicy(enforce, action, { ...evidence, worktreeId: 'different' }).decision, 'manual');
  assert.equal(evaluateActionPolicy(enforce, action, { ...evidence, providerPaused: false }).decision, 'manual');
  assert.equal(evaluateActionPolicy({ ...enforce, mode: 'shadow' }, action, evidence).decision, 'manual');
});
