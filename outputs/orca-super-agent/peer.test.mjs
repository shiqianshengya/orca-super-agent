import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { loadConfig } from './agent.mjs';
import { Codex } from './codex.mjs';

test('a standalone worker exchanges the protocol and reuses its recorded checkout after restart', { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-peer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const adapter = join(root, 'worker.mjs');
  const configPath = join(root, 'project.json');
  mkdirSync(project);
  const git = (...args) => execFileSync('git', args, { cwd: project, windowsHide: true });
  git('init', '-q');
  writeFileSync(join(project, 'summary.txt'), 'Verified local fixture');
  git('add', 'summary.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    'commit', '-qm', 'fixture');
  writeFileSync(adapter, [
    "import { readFileSync } from 'node:fs';",
    'const input = JSON.parse(readFileSync(0, "utf8"));',
    'if (input.protocol !== "orca-worker-v1" || !input.readOnly) process.exit(2);',
    'console.log("SUPER_AGENT_REPORT");',
    'console.log(JSON.stringify({ taskId: input.taskId, version: input.version, attempt: input.attempt,',
    'outcome: "success", summary: readFileSync("summary.txt", "utf8"),',
    'checks: [{ criterionId: input.acceptance[0].id, status: "passed" }], files: ["summary.txt"] }));',
  ].join('\n'));
  writeFileSync(configPath, JSON.stringify({ mode: 'peer', projectPath: project, dataDir: './queue',
    peerPath: process.execPath, peerArgs: [adapter],
    workers: [{ id: 'local-peer', agent: 'shell-peer', roles: ['investigate'] }],
  }));
  const config = loadConfig(configPath);
  const agent = () => new Codex(loadConfig(configPath));
  assert.equal((await agent().doctor()).mode, 'peer');
  const worker = config.workers[0];
  const task = { id: 'A-001.1', version: 1, phase: 'investigate', acceptance: [{ id: 'C1', text: 'Check the fixture' }] };
  const first = await agent().launch({ task, worker, attempt: 1, prompt: 'Read the fixture' });
  assert.equal(first.kind, 'direct-peer');
  assert.deepEqual(await agent().launch({ task, worker, attempt: 1, prompt: 'Retry the same run' }), first);
  async function completed(run) {
    for (let tries = 0; tries < 100; tries++) {
      const result = await agent().inspect(run);
      if (result.report) return result.report;
      assert.equal(result.state, 'running', result.detail);
      await delay(60);
    }
    assert.fail('No external Worker report received');
  }
  assert.equal((await completed(first)).summary, 'Verified local fixture');
  const next = { ...task, id: 'A-001.2', workspaceFrom: task.id, worktreePath: first.worktreePath,
    worktreeId: first.worktreeId };
  const second = await agent().launch({ task: next, worker, attempt: 1, prompt: 'Read shared evidence' });
  assert.equal(second.worktreePath, first.worktreePath);
  assert.deepEqual((await completed(second)).files, ['summary.txt']);
  assert.equal(existsSync(join(project, 'summary.txt')), true);
  assert.equal(readFileSync(join(project, 'summary.txt'), 'utf8'), 'Verified local fixture');
});
