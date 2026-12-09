import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './agent.mjs';
import { Controller, Store } from './controller.mjs';

test('versioned policy survives restart and rollback leaves the original dispatch intact', async (t) => {
  const project = mkdtempSync(join(tmpdir(), 'orca-policy-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const file = join(project, 'project.json');
  const replay = join(project, 'replay.json');
  writeFileSync(file, JSON.stringify({ projectPath: project, dataDir: './state', adaptiveRouting: 'shadow',
    workers: [{ id: 'test', agent: 'codex', model: 'gpt-6.2-sol', roles: ['investigate', 'implement', 'verify'] }],
  }));
  const agent = fileURLToPath(new URL('./agent.mjs', import.meta.url));
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, ['--no-warnings', agent, ...args,
    '--config', file, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.deepEqual(cli('policy'), { revision: 0, mode: 'shadow' });
  writeFileSync(replay, JSON.stringify({ verdict: 'improved', cases: 1, unverified: 0, regressions: 0 }));
  assert.throws(() => cli('policy', 'enabled', '0', replay), /回放结果缺少/);
  writeFileSync(replay, JSON.stringify({ comparisons: [{ taskId: 'isolated-1', version: 1,
    baseline: { result: { passed: true, ms: 100 } }, candidate: { result: { passed: true, ms: 70 } } }] }));
  const active = cli('policy', 'enabled', '0', replay);
  assert.equal(active.mode, 'enabled');
  assert.match(active.evidence, /^[a-f0-9]{64}$/);
  assert.throws(() => cli('policy', 'disabled', '0'), /策略已变化/);
  assert.equal(cli('insights').adaptiveRouting, 'enabled');

  const config = loadConfig(file);
  await Store.using(config, async (store) => {
    const controller = new Controller(config, store, { async launch() { return { handle: 'fixture-live' }; },
      async inspect() { return { state: 'running' }; } });
    controller.start();
    try {
      const task = store.create('检查隔离样例的项目说明');
      await controller.tick();
      const original = store.get(task.id);
      assert.equal(original.state, 'running');
      assert.equal(store.history(task.id, 1, 'decision')[0].payload.routingPolicyRevision, active.revision);
      const rollback = cli('policy', 'rollback', String(active.revision));
      assert.equal(rollback.mode, 'shadow');
      assert.equal(rollback.rollbackOf, active.revision);
      assert.equal(cli('insights').adaptiveRouting, 'shadow');
      assert.deepEqual(store.get(task.id), original);
    } finally { controller.close(); }
  });
});
