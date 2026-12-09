import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
const [base, current] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(base && current, 'Pass the old and new release roots containing orca-super-agent and orca-approval-card.');
const root = mkdtempSync(join(tmpdir(), 'orca-read-perf-'));
const project = join(root, 'project.json');
try {
  writeFileSync(project, JSON.stringify({projectPath: root, dataDir: './state', approvals: true}));
  const first = await import(pathToFileURL(join(current, 'orca-super-agent', 'approval-panel-api.mjs')));
  const { loadConfig } = await import(pathToFileURL(join(current, 'orca-super-agent', 'agent.mjs')));
  const { Store } = await import(pathToFileURL(join(current, 'orca-super-agent', 'controller.mjs')));
  const task = await Store.using(loadConfig(project), store => store.create('Check an isolated delivery artifact.'));
  const specs = [['baseline', base], ['current', current]];
  const adapters = new Map();
  for (const [name, release] of specs) {
    const temp = join(root, name);
    mkdirSync(temp);
    cpSync(join(release, 'orca-approval-card', 'src', 'worker.mjs'), join(temp, 'worker.mjs'));
    writeFileSync(join(temp, 'local.json'), JSON.stringify({node: process.execPath, project,
      bridge: join(release, 'orca-super-agent', 'approval-panel-api.mjs')}));
    const handlers = new Map();
    (await import(pathToFileURL(join(temp, 'worker.mjs')))).default({panels: {handle: (key, fn) => handlers.set(key, fn)}});
    adapters.set(name, handlers);
  }
  for (const [operation, arg] of [['list', {}], ['handoff', {id: task.id, version: task.version}]]) {
    const results = Object.fromEntries(specs.map(([name])=>[name, []]));
    async function call(name) { return adapters.get(name).get('approvals.' + operation)(arg, { signal: new AbortController().signal }); }
    const reference = JSON.parse(JSON.stringify(await first.approvalRequest(project, operation, arg)));
    for (const [name] of specs) assert.deepEqual(await call(name), reference);
    for (let i = 0; i < 35; i++) for (const [name] of (i % 2 ? [...specs].reverse() : specs)) {
      const before = performance.now();
      const result = await call(name);
      results[name].push(performance.now() - before);
      assert.deepEqual(result, reference);
    }
    console.log(JSON.stringify({operation, samples: 35, baselineP95ms: +results.baseline.sort((a,b)=>a-b)[33].toFixed(2),
      currentP95ms: +results.current.sort((a,b)=>a-b)[33].toFixed(2)}));
  }
} finally { rmSync(root, {recursive:true, force:true}); }
