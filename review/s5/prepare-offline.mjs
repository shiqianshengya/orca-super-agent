// Stage only the pinned, already installed test dependencies and verified offline media.
// No package manager, lifecycle scripts, network, copying a Git worktree, or user configuration.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, copyFileSync, constants, writeFileSync, mkdtempSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '../..');
const [dependencyRoot, mediaRoot] = process.argv.slice(2);
assert(dependencyRoot && mediaRoot, 'Usage: node review/s5/prepare-offline.mjs <S4> <offline-vendor>');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
assert.equal(git('remote'), '');
assert.equal(git('branch', '--show-current'), 'audit/s5-contract');
const source = realpathSync(dependencyRoot);
assert.notEqual(source, realpathSync(root));
const media = realpathSync(mediaRoot);
const work = join(root, 'work');
mkdirSync(work, { recursive: true });
const evidence = mkdtempSync(join(work, 'preflight-'));
const digest = async f => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(f)) hash.update(chunk);
  return hash.digest('hex');
};
function regular(file, directory = false) {
  const stat = lstatSync(file);
  assert(directory ? stat.isDirectory() : stat.isFile(), 'Unexpected file type: ' + file);
  assert.equal(realpathSync(file), resolve(file), 'Linked input or destination: ' + file);
  return stat;
}
regular(work, true);
const records = [];
async function stage(file, destination, expected) {
  const { size } = regular(file);
  const sha256 = await digest(file);
  if (expected) assert.equal(sha256, expected, 'Vendor hash mismatch');
  const folder = resolve(destination, '..');
  mkdirSync(folder, { recursive: true });
  regular(folder, true);
  if (!existsSync(destination)) copyFileSync(file, destination, constants.COPYFILE_EXCL);
  regular(destination);
  assert.equal(await digest(destination), sha256);
  records.push({ file: relative(root, destination).split(sep).join('/'), size, sha256 });
}
const packages = [];
for (const project of ['review', 'mobile']) {
  const lock = readFileSync(join(root, project, 'package-lock.json'));
  const originalLock = readFileSync(join(source, project, 'package-lock.json'), 'utf8');
  assert.equal(lock.toString().replaceAll('\r\n', '\n'), originalLock.replaceAll('\r\n', '\n'));
  for (const [path, metadata] of Object.entries(JSON.parse(lock).packages)) {
    if (!path) continue;
    assert(/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(path) && !path.includes('..'));
    if (metadata.optional && metadata.os && !metadata.os.includes(process.platform)) {
      packages.push({ project, path, skippedOS: metadata.os });
      continue;
    }
    const original = join(source, project, path);
    regular(original, true);
    const installed = JSON.parse(readFileSync(join(original, 'package.json')));
    assert.equal(installed.version, metadata.version);
    assert.equal(path, 'node_modules/' + installed.name);
    packages.push({ project, path, version: metadata.version });
    for (const item of readdirSync(original, { recursive: true, withFileTypes: true })) {
      const file = join(item.parentPath, item.name);
      if (item.isDirectory()) { regular(file, true); continue; }
      assert(item.isFile() && !/(\.env|\.db|\.sqlite\w*|\.pem|\.key|\.npmrc)$/i.test(item.name));
      await stage(file, join(root, project, path, relative(original, file)));
    }
  }
}
const vendors = JSON.parse(readFileSync(join(root, 'distribution/packages.json')));
for (const { file, sha256 } of Object.values(vendors)) {
  assert(/^[\w-][\w.-]*\.(exe|msi)$/.test(file));
  await stage(join(media, file), join(work, 'offline-vendor', file), sha256);
}
const result = { sha: git('rev-parse', 'HEAD'), node: process.version,
  verification: 'Existing installed test modules: versions and source-to-copy SHA256 only. Media: distribution/packages.json SHA256.',
  packages, records };
writeFileSync(join(evidence, 'input-hashes.json'), JSON.stringify(result, null, 2) + '\n');
console.log(evidence, packages.length, 'lock entries,', records.length, 'files,', Object.keys(vendors).length, 'verified installers');
