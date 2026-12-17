import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from './controller.mjs';
import { createSiteObservations, observationBytes } from './site-observations.mjs';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-site-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const settings = { id: 'site-a', collectorPublicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    staleAfterMs: 3000, devices: [{ id: 'device-a', metrics: ['voltage', 'temperature'] }] };
  let now = Date.parse('2026-12-09T01:00:00.000Z');
  let store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const site = (configuration = settings) => createSiteObservations(store, configuration, () => now);
  return {
    site, settings,
    advance: (ms) => { now += ms; },
    reopen() { store.close(); store = new Store(directory); return site(); },
    frame(overrides = {}, signer = privateKey) {
      const frame = { site: 'site-a', device: 'device-a', metric: 'voltage', sequence: 1,
        capturedAt: new Date(now).toISOString(), state: 'reading', value: 24, ...overrides };
      return { ...frame, signature: sign(null, observationBytes(frame), signer).toString('base64') };
    },
    audit: () => store.history(null, 40),
    tasks: () => store.list(),
  };
}

test('verify identity, signed contents, timestamp and sequence without dispatching tasks', (t) => {
  const f = fixture(t);
  const site = f.site();
  const frame = f.frame();
  assert.equal(site.status().streams[0].status, 'awaiting-observation');
  assert.throws(() => site.import(f.frame({ site: 'site-b' })), /未获授权/);
  assert.throws(() => site.import(f.frame({ device: 'device-b' })), /未获授权/);
  assert.throws(() => site.import(f.frame({ metric: 'control' })), /未获授权/);
  const unexpected = generateKeyPairSync('ed25519').privateKey;
  assert.throws(() => site.import(f.frame({}, unexpected)), /签名无效/);
  assert.throws(() => site.import({ ...frame, value: 25 }), /签名无效/);
  assert.throws(() => site.import({ ...frame, command: 'unexpected' }), /格式无效/);
  assert.throws(() => site.import(f.frame({ capturedAt: '2026-12-09T01:00:00.050Z' })), /未来/);
  assert.throws(() => site.import(f.frame({ capturedAt: '2026-12-09T01:00:00Z' })), /采集时间无效/);
  assert.throws(() => site.import(f.frame({ capturedAt: '2026-12-09T00:59:56.000Z' })), /过期/);
  assert.deepEqual(site.import(frame), { inserted: true, sequence: 1 });
  assert.deepEqual(site.import(frame), { inserted: false, sequence: 1 });
  assert.throws(() => site.import(f.frame({ value: 25 })), /序号或采集时间回退/);
  assert.throws(() => site.import(f.frame({ sequence: 2, capturedAt: '2026-12-09T00:59:59.999Z' })), /采集时间回退/);
  assert.equal(f.audit().length, 1);
  assert.equal(site.status().streams[0].value, 24);
  assert.equal(site.status().streams[1].status, 'awaiting-observation');
  const isolated = f.site({ ...f.settings, id: 'site-b' });
  assert.equal(isolated.status().streams[0].status, 'awaiting-observation');
  assert.deepEqual(f.tasks(), []);
});

test('signed stream boundaries: clock skew, TTL and takeover are enforced before and after reboot', (t) => {
  const f = fixture(t);
  let sequence = 0;
  for (const paused of [false, true]) for (const restart of [false, true]) for (const age of [-1, 0, 1, 2999, 3000, 3001]) {
    f.advance(5000);
    const site = f.site();
    site.setTakeover(paused);
    const frame = f.frame({ sequence: ++sequence });
    f.advance(age);
    const receiver = restart ? f.reopen() : site;
    if (paused || age < 0 || age >= f.settings.staleAfterMs) assert.throws(() => receiver.import(frame));
    else {
      assert.equal(receiver.import(frame).inserted, true);
      assert.equal(receiver.import(frame).inserted, false);
      assert.equal(receiver.status().streams[0].status, 'online');
    }
    assert.deepEqual(f.tasks(), []);
  }
});

test('disconnect, stale observations and operator takeover stay visible after restart', (t) => {
  const f = fixture(t);
  let site = f.site();
  site.import(f.frame());
  f.advance(3001);
  const stale = site.status().streams[0];
  assert.equal(stale.status, 'stale');
  assert.equal('value' in stale, false);
  site.import(f.frame({ sequence: 2, state: 'disconnected', value: null }));
  assert.equal(site.status().streams[0].status, 'disconnected');
  assert.deepEqual(site.setTakeover(true), { changed: true, paused: true });
  site = f.reopen();
  assert.deepEqual(site.setTakeover(true), { changed: false, paused: true });
  assert.equal(site.status().streams[0].status, 'takeover');
  assert.throws(() => site.import(f.frame({ sequence: 3 })), /人工已接管/);
  const queuedBeforeResume = f.frame({ sequence: 3 });
  f.advance(10);
  assert.deepEqual(site.setTakeover(false), { changed: true, paused: false });
  assert.equal(site.status().streams[0].status, 'awaiting-observation');
  assert.throws(() => site.import(queuedBeforeResume), /人工恢复/);
  assert.deepEqual(site.import(f.frame({ sequence: 3 })), { inserted: true, sequence: 3 });
  assert.equal(site.status().streams[0].status, 'online');
  assert.deepEqual(f.audit().map(({ kind }) => kind), [
    'site_observation:site-a:device-a:voltage', 'site_observation:site-a:device-a:voltage', 'site_control:site-a',
    'site_control:site-a', 'site_observation:site-a:device-a:voltage',
  ]);
  assert.deepEqual(f.tasks(), []);
});
