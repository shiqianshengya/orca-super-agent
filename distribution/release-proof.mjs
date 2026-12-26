// Run the verifier from a trusted checkout with a separately provisioned SSH public key.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = 'shiqianshengya/orca-super-agent';
const namespace = 'orca-super-agent-release-v1';
const principal = 'orca-release';
const root = resolve(import.meta.dirname, '..');
const ssh = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh-keygen.exe') : 'ssh-keygen';

function command(program, args, options = {}) {
  return execFileSync(program, args, { windowsHide: true, encoding: 'utf8', stdio: 'pipe', ...options });
}

function externalKey(key, folder) {
  const file = realpathSync(key);
  const location = relative(realpathSync(folder), file);
  if (!isAbsolute(location) && location.split(/[\\/]/)[0] !== '..') {
    throw new Error('Use an independently provisioned key outside the artifact directory.');
  }
  return file;
}

function regular(file) {
  const stat = lstatSync(file);
  if (!stat.isFile()) throw new Error(`Expected a regular file: ${basename(file)}`);
  return stat;
}

function trustedSigners(key, folder, scratch) {
  const line = readFileSync(externalKey(key, folder), 'utf8').trim();
  const match = /^(ssh-ed25519 [A-Za-z0-9+/]+=*)(?: [^\r\n]*)?$/.exec(line);
  if (!match) throw new Error('Expected a single Ed25519 public key.');
  const path = join(scratch, 'allowed_signers');
  writeFileSync(path, `${principal} ${match[1]}\n`, { flag: 'wx' });
  return path;
}

export async function releaseRecord(folder, commit, mobileVersion) {
  if (typeof commit !== 'string' || typeof mobileVersion !== 'string' ||
      !/^[0-9a-f]{40}$/.test(commit) || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(mobileVersion)) {
    throw new Error('Expected an exact commit and mobile version.');
  }
  const desktop = `Orca-SuperAgent-Windows-x64-trial.${commit.slice(0, 12)}`;
  const files = [];
  for (const name of [`${desktop}.zip`, `${desktop}.exe`, `Orca-Mobile-${mobileVersion}-Windows.zip`]) {
    const path = join(folder, name);
    const before = regular(path);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const after = regular(path);
    if (!before.size || before.size !== after.size || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino) {
      throw new Error('Artifact empty or changed while hashing.');
    }
    files.push({ name, bytes: after.size, sha256: hash.digest('hex') });
  }
  return JSON.stringify({ schema: 1, repository, commit, mobileVersion, files }, null, 2) + '\n';
}

export async function verifyRelease(folder, commit, publicKey) {
  const manifest = join(folder, 'release.json');
  const signature = manifest + '.sig';
  if (regular(manifest).size > 16384 || regular(signature).size > 16384) throw new Error('Oversized release metadata.');
  const bytes = readFileSync(manifest);
  const scratch = mkdtempSync(join(tmpdir(), 'orca-verify-'));
  try {
    const trusted = trustedSigners(publicKey, folder, scratch);
    command(ssh, ['-Y', 'verify', '-f', trusted, '-I', principal, '-n', namespace, '-s', signature], { input: bytes });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  const record = JSON.parse(bytes);
  if (record.commit !== commit || record.repository !== repository) throw new Error('Unexpected release source.');
  const expected = await releaseRecord(folder, commit, record.mobileVersion);
  if (!bytes.equals(Buffer.from(expected))) throw new Error('Release inventory or artifact differs.');
  const inventory = new Set(['release.json', 'release.json.sig', ...record.files.map(file => file.name)]);
  if (readdirSync(folder).some(name => !inventory.has(name))) throw new Error('Unexpected file in release directory.');
  return record;
}

// The signing path builds exactly the verified Git tree in a new directory. It never signs supplied ZIPs.
async function build(folder, commit, publicKey, privateKey) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Full commit required.');
  if (existsSync(folder)) throw new Error('Choose a new output directory.');
  const scratch = mkdtempSync(join(dirname(folder), '.orca-build-'));
  try {
    const stage = join(scratch, 'packages');
    const ready = join(scratch, 'ready');
    mkdirSync(stage);
    mkdirSync(ready);
    const trusted = trustedSigners(publicKey, stage, scratch);
    const key = externalKey(privateKey, stage);
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index'), GIT_NO_REPLACE_OBJECTS: '1' };
    const git = args => command('git', args, { cwd: root, env });
    // Require this exact SSH key, not a different signature type accepted by the local Git configuration.
    if (!git(['cat-file', 'commit', commit]).split('\n\n')[0].includes('\ngpgsig -----BEGIN SSH SIGNATURE-----')) {
      throw new Error('Expected an SSH signed source commit.');
    }
    git(['-c', 'gpg.ssh.program=' + ssh.replaceAll('\\', '/'), '-c',
      'gpg.ssh.allowedSignersFile=' + trusted.replaceAll('\\', '/'), 'verify-commit', commit]);
    git(['read-tree', commit]);
    const source = join(scratch, 'src');
    git(['checkout-index', '--all', '--prefix=' + source.replaceAll('\\', '/') + '/']);
    const version = 'trial.' + commit.slice(0, 12);
    const zip = join(stage, `Orca-SuperAgent-Windows-x64-${version}.zip`);
    const vendor = join(source, 'work', 'offline-vendor');
    mkdirSync(vendor, { recursive: true });
    const packages = JSON.parse(readFileSync(join(source, 'distribution/packages.json')));
    const vendorCache = process.env.ORCA_OFFLINE_VENDOR || join(root, 'work/offline-vendor');
    for (const { file } of Object.values(packages)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:msi|exe)$/.test(file)) throw new Error('Invalid vendor name.');
      cpSync(join(vendorCache, file), join(vendor, file));
    }
    const ps = (script, args) => command('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', `distribution/${script}.ps1`, ...args], { cwd: source });
    ps('build-trial-bundle', ['-Version', version, '-OutputPath', zip]);
    ps('build-trial-exe', ['-Bundle', zip]);
    command(process.execPath, ['mobile/package.mjs', stage], { cwd: source, env: { ...process.env, npm_config_offline: 'true' } });
    const mobile = JSON.parse(readFileSync(join(source, 'mobile/package.json')));
    const bytes = await releaseRecord(stage, commit, mobile.version);
    const signature = command(ssh, ['-Y', 'sign', '-n', namespace, '-f', key], { input: bytes });
    writeFileSync(join(stage, 'release.json'), bytes, { flag: 'wx' });
    writeFileSync(join(stage, 'release.json.sig'), signature, { flag: 'wx' });
    const record = JSON.parse(bytes);
    for (const name of [...record.files.map(file => file.name), 'release.json.sig', 'release.json']) {
      renameSync(join(stage, name), join(ready, name));
    }
    await verifyRelease(ready, commit, publicKey);
    renameSync(ready, folder);
    return record;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, folder, commit, publicKey, privateKey, ...extra] = process.argv.slice(2);
  if (!publicKey || !['verify', 'build'].includes(action) || extra.length || (action === 'build') !== Boolean(privateKey)) {
    throw new Error('Use verify DIR COMMIT TRUSTED_PUB or build NEW_DIR COMMIT TRUSTED_PUB SIGNING_KEY');
  }
  const dir = resolve(folder);
  const record = action === 'build' ? await build(dir, commit, publicKey, privateKey) : await verifyRelease(dir, commit, publicKey);
  console.log(JSON.stringify(record));
}
