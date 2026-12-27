import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Windows startup: exact runtime required even when Utility cannot be autoloaded', { skip: process.platform !== 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca queue 验证-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['run-queue.ps1', 'Verify-Release.ps1'].map(path => {
    const text = '\uFEFF' + readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^\uFEFF/, '');
    writeFileSync(join(root, path), text);
    return { path, sha256: createHash('sha256').update(text).digest('hex') };
  });
  const config = join(root, 'project.json'), agent = join(root, 'probe.mjs'), marker = join(root, 'called.json');
  writeFileSync(config, '{}');
  writeFileSync(agent, "import { writeFileSync } from 'node:fs'; writeFileSync(new URL('called.json', import.meta.url), JSON.stringify(process.argv.slice(2)));");
  for (const disabled of [true, false]) for (const bad of [-1, 0, 1]) {
    rmSync(marker, { force: true });
    const manifest = { schemaVersion: 2, version: 'test', runtimeFiles: files.map(f => f.path),
      files: files.map((f, i) => i === bad ? { ...f, sha256: '0'.repeat(64) } : f) };
    writeFileSync(join(root, 'bundle-manifest.json'), JSON.stringify(manifest));
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'Import-Module Microsoft.PowerShell.Management',
      disabled ? "$PSModuleAutoLoadingPreference = 'None'" : '',
      '& .\\run-queue.ps1 -ConfigPath .\\project.json -AgentPath .\\probe.mjs -NodePath $env:FIXTURE_NODE',
    ].join('\r\n');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { cwd: root, windowsHide: true, timeout: 20000, encoding: 'utf8', env: { ...process.env, FIXTURE_NODE: process.execPath } });
    assert.ifError(result.error);
    if (bad < 0) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(marker)), ['watchdog', '--config', config, '--follow', '--recover']);
    } else {
      assert.notEqual(result.status, 0);
      assert.throws(() => readFileSync(marker), { code: 'ENOENT' });
    }
  }
});

test('bundle verification checks helpers before sourcing and can require an independent manifest digest',
  { skip: process.platform !== 'win32' }, t => {
    const root = mkdtempSync(join(tmpdir(), 'orca bundle-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const digest = text => createHash('sha256').update(text).digest('hex');
    const files = [];
    const put = (path, text) => {
      writeFileSync(join(root, path), text);
      const sha256 = digest(text);
      files.push({ path, sha256, size: Buffer.byteLength(text) });
      return sha256;
    };
    for (const name of ['install.ps1', 'Verify-Release.ps1', 'bootstrap-deps.ps1', 'setup-dispatcher.ps1']) {
      put(name, readFileSync(new URL(name, import.meta.url)));
    }
    mkdirSync(join(root, 'vendor'));
    const packages = {};
    for (const name of ['orca', 'git', 'node', 'gh']) {
      const file = `${name}.msi`;
      packages[name] = { file, sha256: put('vendor/' + file, 'synthetic') };
    }
    put('vendor/packages.json', JSON.stringify(packages));
    const manifest = { schemaVersion: 2, version: 'test', files, runtimeFiles: ['Verify-Release.ps1', 'setup-dispatcher.ps1'] };
    const save = () => writeFileSync(join(root, 'bundle-manifest.json'), JSON.stringify(manifest));
    const trusted = digest(JSON.stringify(manifest));
    const verify = () => {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', 'install.ps1', '-VerifyBundle', '-TrustedManifestSHA256', trusted],
      { cwd: root, windowsHide: true, timeout: 20000, encoding: 'utf8' });
      assert.ifError(result.error);
      assert.equal(existsSync(join(root, 'loaded.txt')), false);
      return result.status;
    };
    save();
    assert.equal(verify(), 0);
    for (const name of ['unlisted.mjs', 'vendor/unlisted.ps1']) {
      writeFileSync(join(root, name), 'unlisted');
      assert.notEqual(verify(), 0, name);
      rmSync(join(root, name));
    }
    assert.equal(verify(), 0);
    const helper = 'bootstrap-deps.ps1';
    const changed = readFileSync(join(root, helper), 'utf8') + "\r\nSet-Content -LiteralPath loaded.txt -Value loaded\r\n";
    writeFileSync(join(root, helper), changed);
    assert.notEqual(verify(), 0);
    Object.assign(files.find(f => f.path === helper), { sha256: digest(changed), size: Buffer.byteLength(changed) });
    save();
    assert.notEqual(verify(), 0);
  });
