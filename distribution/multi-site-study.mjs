import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../outputs/orca-super-agent/agent.mjs';
import { Controller, Store } from '../outputs/orca-super-agent/controller.mjs';
import { hasVerification } from '../outputs/orca-super-agent/router.mjs';
import { observationBytes } from '../outputs/orca-super-agent/site-observations.mjs';
import { replayRouting } from './replay-routing.mjs';

const agent = fileURLToPath(new URL('../outputs/orca-super-agent/agent.mjs', import.meta.url));
const study = fileURLToPath(import.meta.url);
const workers = [
  { id: 'local-collector', agent: 'fixture-reader', roles: ['investigate'], capabilities: ['investigation'] },
  { id: 'local-reviewer', agent: 'fixture-reviewer', roles: ['verify'], capabilities: ['verification'] },
];
const criteria = [{ id: 'C1', text: '用独立的本地检查核验签名观测值。' }];
const describeSite = (id, metric) => ({ site: id, device: 'local-collector', metric });
const sha256 = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

function collect(id, metric, path) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  let sequence = 0;
  process.send({ pid: process.pid, key: publicKey.export({ type: 'spki', format: 'pem' }) });
  process.on('message', (request) => {
    if (request !== 'sample') return;
    const value = metric === 'free-memory-bytes' ? freemem() : statSync(path).size;
    const observation = { ...describeSite(id, metric), sequence: ++sequence, capturedAt: new Date().toISOString(),
      state: 'reading', value };
    const signature = sign(null, observationBytes(observation), privateKey).toString('base64');
    process.send({ frame: { ...observation, signature } });
  });
}

function cli(config, ...args) {
  const stdout = execFileSync(process.execPath, ['--no-warnings', agent, ...args, '--config', config, '--json'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(stdout);
}

async function verifyTask(config, id, verifyReading, metric) {
  return Store.using(loadConfig(config), async (store) => {
    const { version, acceptance } = store.get(id);
    assert.deepEqual(acceptance, criteria);
    let observation;
    const controller = new Controller(loadConfig(config), store, {
      async launch({ task, attempt }) { return { taskId: task.id, version: task.version, attempt }; },
      async inspect(run) {
        observation = await verifyReading();
        return { state: 'idle', report: { ...run, outcome: 'success', summary: '签名观测值已核对。',
          checks: [{ criterionId: 'C1', name: '核对本地采样', status: 'passed',
            details: '独立核验了 ' + metric + '，值为 ' + observation }] } };
      },
    });
    controller.start();
    try {
      for (let i = 0; i < 5 && store.get(id).state !== 'completed'; i++) await controller.tick();
      const task = store.get(id);
      assert.equal(task.state, 'completed', task.detail);
      assert.equal(task.version, version);
      assert.ok(hasVerification(task.result, task));
      assert.deepEqual(task.acceptance, acceptance);
      return { ...task.result, observedValue: observation };
    } finally { controller.close(); }
  });
}

async function localRevalidation(config, observation) {
  const implementations = {
    'linear-check': (samples, expected) => expected.every((value) => samples.includes(Math.abs(value))),
    'value-index': (samples, expected) => {
      const index = new Set(samples);
      return expected.every((value) => index.has(value));
    },
  };
  const ids = Object.keys(implementations);
  const workers = ids.map((id) => ({ id, agent: 'fixture', roles: ['verify'] }));
  const run = (id, i, signedInput) => {
    const samples = Array.from({ length: 4500 + i * 71 }, (_, j) => j + observation);
    if (signedInput) samples.push(-1);
    const expected = samples.slice(-1300);
    const before = performance.now();
    const observed = implementations[id](samples, expected);
    const ms = performance.now() - before;
    assert.ok(expected.every((value) => samples.includes(value)), 'independent expected result');
    return { workerId: id, phase: 'verify', version: 1, method: 'independent_review',
      evidenceRef: sha256([id, i, observed, observation, signedInput]), acceptance: criteria, ms,
      checks: [{ id: 'C1', status: observed ? 'passed' : 'failed' }] };
  };
  const training = ids.flatMap((id) => Array.from({ length: 6 }, (_, i) => {
    const result = run(id, i, true);
    return { ...result, taskId: 'fitting-' + id + '-' + i, attempt: 1, passed: result.checks[0].status === 'passed' };
  }));
  const cases = Array.from({ length: 6 }, (_, i) => ({
    task: { id: 'held-out-' + i, version: 1, goal: '核验当地观测', instructions: [], readOnly: true,
      retryPhase: 'verify', acceptance: criteria },
    outcomes: ids.map((id) => run(id, 10 + i, false)),
  }));
  assert.equal(cli(config, 'policy').mode, 'shadow');
  const report = await replayRouting({ workers, training, cases });
  assert.equal(report.verdict, 'improved');
  assert.equal(report.regressions, 0);
  assert.equal(report.unverified, 0);
  assert.ok(report.comparisons.every((row) => row.baseline.worker === 'linear-check' &&
    row.candidate.worker === 'value-index' && row.baseline.result.passed && row.candidate.result.passed));
  assert.equal(cli(config, 'policy').mode, 'shadow');
  return { cases: report.cases, regressions: report.regressions, verdict: report.verdict, deltaMs: Number(report.deltaMs.toFixed(3)) };
}

async function exercise() {
  const root = mkdtempSync(join(tmpdir(), 'orca-multi-site-'));
  const collectors = [];
  const file = join(root, 'recipient-corpus.txt');
  try {
    writeFileSync(file, 'Recipient local verification corpus\n'.repeat(107));
    const handoff = generateKeyPairSync('ed25519');
    const secret = join(root, 'source-handoff-key.pem');
    writeFileSync(secret, handoff.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    async function start(id, metric, trustedHandoffKeys = {}) {
      const collector = fork(study, ['--collector', id, metric, file], { windowsHide: true });
      collectors.push(collector);
      const listen = () => once(collector, 'message', { signal: AbortSignal.timeout(5000) }).then(([data]) => data);
      const { key, pid } = await listen();
      assert.equal(pid, collector.pid);
      const projectPath = join(root, id);
      mkdirSync(projectPath);
      const config = join(projectPath, 'project.json');
      const envelope = join(projectPath, 'sample.json');
      writeFileSync(config, JSON.stringify({ projectPath, dataDir: './queue', mode: 'orca', workers,
        adaptiveRouting: 'shadow', siteObservations: { id, collectorPublicKey: key, staleAfterMs: 1500,
          devices: [{ id: 'local-collector', metrics: [metric] }], trustedHandoffKeys } }));
      return { id, metric, collector, config, async sample() {
        const pending = listen();
        collector.send('sample');
        const { frame } = await pending;
        writeFileSync(envelope, JSON.stringify(frame));
        assert.equal(cli(config, 'site', 'import', envelope).inserted, true);
        const status = cli(config, 'site', 'status').streams[0];
        assert.equal(status.status, 'online');
        assert.equal(status.value, frame.value);
        return frame.value;
      } };
    }

    const source = await start('host-lab', 'free-memory-bytes');
    const recipient = await start('file-lab', 'file-size-bytes', {
      [source.id]: handoff.publicKey.export({ type: 'spki', format: 'pem' }),
    });
    assert.notEqual(source.collector.pid, recipient.collector.pid);
    for (const site of [source, recipient]) {
      const capabilities = cli(site.config, 'site', 'capabilities');
      assert.equal(capabilities.site, site.id);
      assert.deepEqual(capabilities.workers, workers.map(({ id, roles }) => ({ id, roles })));
    }
    const original = await Store.using(loadConfig(source.config), (store) =>
      store.transaction(() => store.insertTask('核验来源现场的只读观测。', true, { group: { acceptance: criteria } })));
    await verifyTask(source.config, original.id, async () => {
      const value = await source.sample();
      assert.ok(value > 0 && value <= totalmem());
      return value;
    }, source.metric);
    const transfer = cli(source.config, 'site', 'export', original.id, recipient.id, secret);
    const fileEnvelope = join(root, 'transfer.json');
    writeFileSync(fileEnvelope, JSON.stringify(transfer));
    assert.throws(() => cli(source.config, 'site', 'receive', fileEnvelope), (error) => Boolean(error.status));
    const altered = join(root, 'altered.json');
    writeFileSync(altered, JSON.stringify({ ...transfer, acceptance: [{ id: 'C1', text: '改变原验收标准' }] }));
    assert.throws(() => cli(recipient.config, 'site', 'receive', altered), /交接签名无效/);
    assert.deepEqual(cli(recipient.config, 'status'), []);

    const off = once(source.collector, 'exit', { signal: AbortSignal.timeout(5000) });
    source.collector.kill();
    await off;
    await delay(1520);
    assert.equal(cli(source.config, 'site', 'status').streams[0].status, 'stale');
    const received = cli(recipient.config, 'site', 'receive', fileEnvelope);
    assert.equal(received.duplicate, false);
    const replayed = cli(recipient.config, 'site', 'receive', fileEnvelope);
    assert.equal(replayed.duplicate, true);
    assert.equal(replayed.id, received.id);
    const local = cli(recipient.config, 'status', received.id);
    const provenance = cli(recipient.config, 'handoff', received.id).sourceHandoff;
    assert.deepEqual(local.sourceHandoff, provenance);
    assert.deepEqual(provenance, { from: source.id, taskId: original.id, version: original.version,
      evidence: transfer.evidence, digest: provenance.digest });
    assert.match(provenance.digest, /^[a-f0-9]{64}$/);
    assert.equal(local.state, 'queued');
    assert.equal(local.readOnly, true);
    const finished = await verifyTask(recipient.config, received.id, async () => {
      const value = await recipient.sample();
      assert.equal(value, statSync(file).size);
      return value;
    }, recipient.metric);
    const revalidation = await localRevalidation(recipient.config, finished.observedValue);
    for (const [site, expected] of [[source, original.id], [recipient, received.id]]) {
      const tasks = cli(site.config, 'status');
      assert.deepEqual(tasks.map(({ id }) => id), [expected]);
      assert.deepEqual(tasks[0].acceptance, criteria);
    }
    console.log(JSON.stringify({ scope: 'two-isolated-local-observation-processes', metricSources: [source.metric, recipient.metric],
      observedSiteCount: 2, separateCollectors: true, sourceStaleWhileRecipientActive: true,
      authorizedHandoff: true, alteredAcceptanceRejected: true, duplicateSuppressed: true, provenanceVerified: true,
      recipientIndependentlyVerified: true, originalAcceptancePreserved: true, revalidation }, null, 2));
  } finally {
    for (const collector of collectors) {
      if (collector.exitCode !== null || collector.signalCode !== null) continue;
      const exited = once(collector, 'exit', { signal: AbortSignal.timeout(5000) });
      collector.kill();
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--collector') collect(...process.argv.slice(3));
else await exercise();
