import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { releaseRecord, verifyRelease } from './release-proof.mjs';

test('release proof requires an independent signer and binds source, exact artifact set and bytes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'orca-test-signature-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'release');
  mkdirSync(folder);
  const key = join(root, 'review');
  const other = join(root, 'other');
  const trusted = key + '.pub';
  const commit = 'a'.repeat(40);
  const desktop = 'Orca-SuperAgent-Windows-x64-trial.' + commit.slice(0, 12);
  const ssh = (args, input) => execFileSync('ssh-keygen', args, { input, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  for (const path of [key, other]) ssh(['-q', '-t', 'ed25519', '-N', '', '-f', path]);
  const paths = [`${desktop}.zip`, `${desktop}.exe`, 'Orca-Mobile-2.1.0-pilot.1-Windows.zip'];
  for (const name of paths) writeFileSync(join(folder, name), name);
  const data = await releaseRecord(folder, commit, '2.1.0-pilot.1');
  const manifest = join(folder, 'release.json');
  const sign = (bytes, signer = key, context = 'orca-super-agent-release-v1') => {
    writeFileSync(manifest, bytes);
    writeFileSync(manifest + '.sig', ssh(['-Y', 'sign', '-n', context, '-f', signer], bytes));
  };
  const verify = () => verifyRelease(folder, commit, trusted);
  sign(data);
  assert.equal((await verify()).files.length, 3);
  await assert.rejects(verifyRelease(folder, 'b'.repeat(40), trusted), /source/);
  await assert.rejects(verifyRelease(folder, commit, other + '.pub'));
  copyFileSync(trusted, join(folder, 'local.pub'));
  await assert.rejects(verifyRelease(folder, commit, join(folder, 'local.pub')), /independently/);
  await assert.rejects(verify(), /Unexpected file/);
  rmSync(join(folder, 'local.pub'));
  for (const name of paths) {
    writeFileSync(join(folder, name), 'x'.repeat(name.length));
    await assert.rejects(verify(), /differs/);
    writeFileSync(join(folder, name), name);
  }
  writeFileSync(manifest, data + ' ');
  await assert.rejects(verify());
  sign(data, other);
  await assert.rejects(verify());
  sign(data, key, 'git');
  await assert.rejects(verify());
  sign(data.replace('shiqianshengya/', 'another/'));
  await assert.rejects(verify(), /source/);
  const incomplete = JSON.parse(data);
  incomplete.files.pop();
  sign(JSON.stringify(incomplete));
  await assert.rejects(verify(), /differs/);
});
