import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './agent.mjs';
import { evaluateActionPolicy } from './action-policy.mjs';

function setup(t, routingAutoRollback) {
  const project = mkdtempSync(join(tmpdir(), 'orca-evolve-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const config = join(project, 'project.json');
  const replay = join(project, 'replay.json');
  writeFileSync(config, JSON.stringify({ projectPath: project, routingAutoRollback,
    actionPolicy: { mode: 'enforce', version: 'guard-v1', rules: { deploy: 'deny' } } }));
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, ['--no-warnings',
    fileURLToPath(new URL('./agent.mjs', import.meta.url)), ...args.map(String),
    '--config', config, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  function report(taskId, passed, ms = 70) {
    const bytes = JSON.stringify({ comparisons: [{ taskId, version: 1,
      baseline: { result: { passed: true, ms: 100 } }, candidate: { result: { passed, ms } } }] });
    writeFileSync(replay, bytes);
    return createHash('sha256').update(bytes).digest('hex');
  }
  return { cli, config, replay, report, sample(revision, id, passed, ms) {
    report(id, passed, ms);
    return cli('policy', 'replay', revision, replay);
  } };
}

test('default threshold restores shadow and records durable evidence for three distinct reports', (t) => {
  const { cli, replay, report, sample } = setup(t, { enabled: true });
  assert.equal(sample(0, 'disabled', false).recorded, false);
  const shadow = cli('policy', 'shadow', 0);
  report('promotion', true);
  const active = cli('policy', 'enabled', shadow.revision, replay);
  assert.equal(sample(active.revision, 'loss-1', false).policy.revision, active.revision);
  assert.equal(cli('policy', 'replay', active.revision, replay).recorded, false);
  assert.equal(sample(active.revision, 'loss-2', true, 100).policy.revision, active.revision);
  const hash = report('loss-3', false);
  const { policy } = cli('policy', 'replay', active.revision, replay);
  assert.equal(policy.mode, 'shadow');
  assert.equal(policy.restoredRevision, shadow.revision);
  assert.equal(policy.rollbackOf, active.revision);
  assert.ok(policy.revision > active.revision);
  assert.equal(policy.samples.length, 3);
  assert.equal(policy.samples.at(-1).hash, hash);
  assert.ok(policy.samples.every(({ at }) => Number.isFinite(Date.parse(at))));
  assert.deepEqual(cli('policy'), policy);
  assert.throws(() => sample(active.revision, 'stale', false), /revision is stale/);
});

test('custom threshold and improved reset preserve the restored fingerprint and guarded policies', (t) => {
  const { cli, config, replay, report, sample } = setup(t, { enabled: true, threshold: 2 });
  const guarded = ['merge', 'deploy', 'credential_change', 'destructive_write', 'network_publish', 'github_repo_create'];
  const decisions = () => guarded.map((type) => evaluateActionPolicy(loadConfig(config).actionPolicy, { type }));
  const before = decisions();
  const bytes = readFileSync(config, 'utf8');
  assert.deepEqual(before.map(({ decision }) => decision), ['manual', 'deny', 'manual', 'manual', 'manual', 'manual']);
  const fingerprint = report('promotion', true);
  const active = cli('policy', 'enabled', 0, replay);
  const shadow = cli('policy', 'shadow', active.revision);
  sample(shadow.revision, 'loss-1', false);
  assert.equal(sample(shadow.revision, 'recovery', true).policy.revision, shadow.revision);
  assert.equal(sample(shadow.revision, 'loss-2', false).policy.revision, shadow.revision);
  const { policy } = sample(shadow.revision, 'loss-3', false);
  assert.equal(policy.mode, 'enabled');
  assert.equal(policy.restoredRevision, active.revision);
  assert.equal(policy.rollbackOf, shadow.revision);
  assert.equal(policy.evidence, fingerprint);
  sample(policy.revision, 'restored-loss-1', false);
  const further = sample(policy.revision, 'restored-loss-2', false).policy;
  assert.equal(further.mode, 'disabled');
  assert.equal(further.restoredRevision, 0);
  assert.deepEqual(decisions(), before);
  assert.equal(readFileSync(config, 'utf8'), bytes);
});

test('omitting the opt-in leaves shadow policy and replay history unchanged', (t) => {
  const { cli, sample } = setup(t);
  const shadow = cli('policy', 'shadow', 0);
  for (let i = 0; i < 4; i++) assert.equal(sample(shadow.revision, String(i), false).recorded, false);
  assert.deepEqual(cli('policy'), shadow);
  assert.equal(cli('log').some(({ kind }) => kind === 'routing_replay'), false);
});
