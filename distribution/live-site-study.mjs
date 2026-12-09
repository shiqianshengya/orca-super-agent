import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Store } from '../outputs/orca-super-agent/controller.mjs';
import { createSiteObservations, observationBytes } from '../outputs/orca-super-agent/site-observations.mjs';

const host = Object.freeze({ site: 'lab-host', device: 'local-windows', metric: 'free-memory-bytes' });

if (process.argv[2] === '--collector') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  let sequence = 0;
  process.send({ collector: process.pid, key: publicKey.export({ type: 'spki', format: 'pem' }) });
  process.on('message', (action) => {
    if (action !== 'sample' && action !== 'disconnect') return;
    const frame = { ...host, sequence: ++sequence, capturedAt: new Date().toISOString(),
      ...(action === 'sample' ? { state: 'reading', value: freemem() } : { state: 'disconnected' }) };
    process.send({ frame: { ...frame, signature: sign(null, observationBytes(frame), privateKey).toString('base64') } });
  });
} else {
  const root = mkdtempSync(join(tmpdir(), 'orca-live-site-'));
  const collector = fork(fileURLToPath(import.meta.url), ['--collector'], { windowsHide: true });
  const listen = () => once(collector, 'message', { signal: AbortSignal.timeout(5000) }).then(([data]) => data);
  let queue;
  try {
    const { collector: pid, key } = await listen();
    assert.equal(pid, collector.pid);
    const config = { id: host.site, collectorPublicKey: key, staleAfterMs: 1000,
      devices: [{ id: host.device, metrics: [host.metric] }] };
    queue = new Store(root);
    let site = createSiteObservations(queue, config);
    const next = async (action = 'sample') => {
      const pending = listen();
      collector.send(action);
      const { frame } = await pending;
      const skew = Date.parse(frame.capturedAt) - Date.now();
      assert.ok(skew < 100, 'The local clocks did not agree on sample time');
      if (skew > 0) await delay(skew + 3);
      return frame;
    };
    const initial = await next();
    assert.throws(() => site.import({ ...initial, device: 'not-authorized' }), /未获授权/);
    assert.throws(() => site.import({ ...initial, value: initial.value + 1 }), /签名无效/);
    assert.equal(site.import(initial).inserted, true);
    assert.equal(site.import(initial).inserted, false);
    const get = () => site.status().streams[0];
    assert.equal(get().status, 'online');
    assert.equal(get().value, initial.value);
    assert.ok(initial.value > 0);
    site.import(await next('disconnect'));
    assert.equal(get().status, 'disconnected');
    site.import(await next());
    assert.equal(get().status, 'online');

    site.setTakeover(true);
    assert.equal(get().status, 'takeover');
    const paused = await next();
    assert.throws(() => site.import(paused), /人工已接管/);
    queue.close();
    queue = new Store(root);
    site = createSiteObservations(queue, config);
    assert.equal(get().status, 'takeover');
    await delay(20);
    site.setTakeover(false);
    assert.equal(get().status, 'awaiting-observation');
    assert.throws(() => site.import(paused), /早于最近的人工恢复/);
    site.import(await next());
    assert.equal(get().status, 'online');

    const exited = once(collector, 'exit', { signal: AbortSignal.timeout(5000) });
    collector.kill();
    await exited;
    await delay(config.staleAfterMs + 20);
    assert.equal(get().status, 'stale');
    assert.equal(queue.list().length, 0);
    console.log(JSON.stringify({ scope: 'live-local-host-telemetry', collectorProcess: 'separate',
      source: host.metric, signedReading: true, unauthorizedSourceRejected: true, tamperingRejected: true,
      duplicateSuppressed: true, disconnectReported: true, takeoverAcrossRestart: true,
      recoveredWithFreshReading: true, staleAfterProcessExit: true, tasksCreated: 0 }, null, 2));
  } finally {
    if (collector.exitCode === null && collector.signalCode === null) collector.kill();
    queue?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
