import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mockHost, mount } from 'orca/testing';
import * as before from './src/baseline';
import * as after from './src/review';

const source = resolve(process.env.ORCA_PANEL_SOURCE_ROOT, 'outputs/orca-super-agent');
const { approvalRequest } = await import(pathToFileURL(join(source, 'approval-panel-api.mjs')).href);
const { Store } = await import(pathToFileURL(join(source, 'controller.mjs')).href);
const { loadConfig } = await import(pathToFileURL(join(source, 'agent.mjs')).href);
const temp = mkdtempSync(join(process.cwd(), 'queue-study-'));
const taskId = (i: number) => 'A-' + String(i).padStart(6, '0');
const normalize = (value: unknown) => JSON.parse(JSON.stringify(value));

async function seed(size: number) {
  const dir = join(temp, String(size));
  mkdirSync(join(dir, 'project'), { recursive: true });
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify({ mode: 'orca', projectPath: 'project', dataDir: 'queue', approvals: true }));
  await Store.using(loadConfig(path), (store) => store.transaction(() => {
    for (let i = 1; i <= size; i++) {
      store.put({ id: taskId(i), version: 1, attempt: 0, goal: '隔离任务 ' + i, state: 'needs_input',
        createdAt: '2026-12-09T07:00:00.000Z', instructions: [], detail: '等待补充验收要求。' });
    }
  }));
  return path;
}

const press = (text: string) => ({ type: 'Button', text });
const field = { type: 'Input', label: '任务编号或标题' };
const mounts = (module, config) => mount(module, { host: mockHost({ requests: {
  'approvals.list': async (input) => normalize(await approvalRequest(config, 'list', input)),
  'approvals.resume': async (input) => normalize(await approvalRequest(config, 'resume', input)),
} }) });
const stats = (times: number[]) => {
  times.sort((a, b) => a - b);
  return {
    p50: +times[Math.floor(times.length / 2)].toFixed(2),
    p95: +times[Math.ceil(times.length * 0.95) - 1].toFixed(2),
  };
};

test('real Orca test runtime, identical local SQLite workloads', async (t) => {
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  for (const size of [100, 1000, 5000]) {
    const config = await seed(size);
    const times = [[], []].map(() => ({ open: [], refresh: [], tab: [] }));
    const findings = [[], []];
    const modules = [before, after];
    const samples = 21;
    for (let i = 0; i <= samples; i++) {
      for (const j of i % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        const panel = await mounts(modules[j], config);
        try {
          const opened = performance.now();
          const errors = panel.errors.map((error) => error.message ?? String(error));
          const cards = panel.findAll({ type: 'Card' }).length;
          if (i === 0) {
            findings[j].push({ cards, errors });
            if (j === 1) assert.equal(cards, 24);
          } else if (!errors.length) {
            await panel.press(press('刷新'));
            const refreshed = performance.now();
            await panel.press(press('待验收 0'));
            await panel.press(press('需处理 ' + size));
            times[j].open.push(opened - start);
            times[j].refresh.push(refreshed - opened);
            times[j].tab.push(performance.now() - refreshed);
          }
        } finally { panel.unmount(); }
      }
    }
    console.log('PANEL_BENCH', JSON.stringify({ size, samples, before: findings[0][0], after: findings[1][0],
      timeMs: times.map(({ open, refresh, tab }) => open.length ? {
        completedSamples: open.length, open: stats(open), refresh: stats(refresh), switchAwayAndBack: stats(tab),
      } : { completedSamples: 0 }),
    }));
    if (size !== 5000) continue;

    const legacy = await approvalRequest(config, 'list', {});
    assert.equal(legacy.blocked.length, 5000);
    assert.equal(legacy.pagination, undefined);
    const pages = await Promise.all([0, 1, 208, 10000].map((page) =>
      approvalRequest(config, 'list', { section: 'blocked', page, query: '' })));
    assert.deepEqual(pages.map((p) => p.pagination.page), [0, 1, 208, 208]);
    assert.deepEqual(pages.map((p) => p.blocked.length), [24, 24, 8, 8]);
    assert.deepEqual(pages[1].blocked, legacy.blocked.slice(24, 48));

    const panel = await mounts(after, config);
    try {
      assert.equal(panel.find({ type: 'Badge', text: taskId(1) })?.type, 'Badge');
      await panel.press(press('下一页'));
      assert.equal(panel.find({ type: 'Badge', text: taskId(25) })?.type, 'Badge');
      await panel.press(press('上一页'));
      assert.equal(panel.find({ type: 'Badge', text: taskId(1) })?.type, 'Badge');
      await panel.type(field, taskId(5000).toLowerCase());
      await panel.press(press('查找'));
      assert.equal(panel.findAll({ type: 'Card' }).length, 1);
      assert.equal(panel.find({ type: 'Badge', text: taskId(5000) })?.type, 'Badge');
      await panel.press(press('补充要求'));
      await panel.type({ type: 'Textarea', label: '补充要求' }, '沿用原验收，记录新结论。');
      await panel.press(press('提交并继续'));
      assert.equal(panel.findAll({ type: 'Card' }).length, 0);
      assert.ok(panel.find({ type: 'Button', text: '需处理 4999' }));
      assert.deepEqual(panel.errors, []);
      await Store.using(loadConfig(config), (store) => {
        const task = store.get(taskId(5000));
        assert.equal(task.state, 'queued');
        assert.equal(task.version, 2);
        assert.equal(task.instructions.at(-1).text, '沿用原验收，记录新结论。');
      });
    } finally { panel.unmount(); }
  }
});
