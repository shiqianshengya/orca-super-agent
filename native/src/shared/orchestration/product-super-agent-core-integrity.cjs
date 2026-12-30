// One immutable code payload. These are source/build-time and observed-byte
// checks, not Authenticode, a signed runtime lease, or permission to launch.
const { createHash } = require('node:crypto')
const {
  constants,
  lstatSync,
  opendirSync,
  openSync,
  fstatSync,
  readSync,
  closeSync
} = require('node:fs')
const { isAbsolute, join } = require('node:path')

const PRODUCT_CORE_MANIFEST_SHA256 =
  'edbfd4ebbb16be88d626a23fd428d6cc602fe5a8e091febc37b22f79d8c9addb'
const PRODUCT_CORE_SOURCE_COMMIT = '90565ff4ff0c5527d42e1e7413d27380868d953a'
const superAgentCoreExtraResource = Object.freeze({
  from: 'resources/super-agent-core',
  to: 'super-agent-core'
})
// The exact pinned package currently has 75 files (bounded below), depth at most
// four, and no file over 202 KB. Never traverse or allocate unbounded input.
const MAX_ENTRIES = 128
const MAX_DEPTH = 6
const MAX_RELATIVE_LENGTH = 128
const MAX_RECORD_BYTES = 512 * 1024
const MAX_TOTAL_BYTES = 4 * 1024 * 1024
const MAX_MANIFEST_BYTES = 128 * 1024
const MAX_NATIVE_SOURCE_BYTES = 256 * 1024
const MAX_NATIVE_TOTAL_BYTES = 8 * 1024 * 1024
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fail = (message) => {
  throw new Error(`Super-Agent product payload: ${message}`)
}

function regular(path, directory = false, bigint = false) {
  const stat = bigint ? lstatSync(path, { bigint: true }) : lstatSync(path)
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) {
    fail('non-regular entry')
  }
  return stat
}

function relativeRegularFile(root, relative) {
  regular(root, true)
  const parts = relative.split('/')
  let current = root
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i])
    regular(current, i < parts.length - 1)
  }
  return regular(current)
}
const sameIdentity = (a, b) =>
  a.ino === b.ino &&
  a.birthtimeNs === b.birthtimeNs &&
  (a.dev === b.dev || a.dev === 0n || b.dev === 0n)
/** File bytes are read from one handle with an exact allocation/read budget.
 * A lstat alone is insufficient: the file may expand or change before open.
 * This remains an integrity observation, not an executable file lease. */
function readBoundedRegular(path, ceiling, exactSize) {
  const before = regular(path, false, true)
  if (
    before.size < 0n ||
    before.size > BigInt(ceiling) ||
    (exactSize !== undefined && BigInt(exactSize) !== before.size)
  ) {
    fail('size mismatch: bounded read')
  }
  const expected = Number(before.size)
  let fd
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    )
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !sameIdentity(before, opened) || opened.size !== before.size) {
      fail('size mismatch: file changed before read')
    }
    const bytes = Buffer.alloc(expected)
    let offset = 0
    while (offset < expected) {
      const count = readSync(fd, bytes, offset, expected - offset, null)
      if (!Number.isSafeInteger(count) || count <= 0 || count > expected - offset) {
        fail('size mismatch: short read')
      }
      offset += count
    }
    // One byte is enough to reject a file that grew during the bounded read.
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) {
      fail('byte budget: file grew during read')
    }
    const after = fstatSync(fd, { bigint: true }),
      current = regular(path, false, true)
    if (
      !after.isFile() ||
      !sameIdentity(opened, after) ||
      !sameIdentity(opened, current) ||
      after.size !== before.size ||
      current.size !== before.size
    ) {
      fail('size mismatch: file changed')
    }
    return bytes
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}
function readPinnedManifest(root) {
  if (!isAbsolute(root)) {
    fail('absolute package root required')
  }
  regular(root, true)
  const path = join(root, 'manifest.json')
  const bytes = readBoundedRegular(path, MAX_MANIFEST_BYTES)
  if (sha256(bytes) !== PRODUCT_CORE_MANIFEST_SHA256) {
    fail('fixed manifest digest mismatch')
  }
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (
    manifest.protocol !== 'orca-product-super-agent-payload/1' ||
    manifest.sourceCommit !== PRODUCT_CORE_SOURCE_COMMIT ||
    manifest.entry !== 'runtime/agent.mjs' ||
    manifest.embeddedEntry !== 'runtime/embedded-runtime.mjs' ||
    manifest.inheritedReceiverEntry !== 'runtime/receiver-host.mjs' ||
    JSON.stringify(manifest.watchdog) !== JSON.stringify(['watchdog', '--follow', '--recover']) ||
    manifest.approvalTemplate !== 'approval-template/orca-plugin.json'
  ) {
    fail('invalid original source/entry contract')
  }
  return manifest
}

function checkPaths(records) {
  if (!Array.isArray(records) || records.length > MAX_ENTRIES) {
    fail('inventory entry budget')
  }
  const seen = new Set()
  let total = 0
  for (const row of records) {
    if (
      typeof row.path !== 'string' ||
      row.path.length > MAX_RELATIVE_LENGTH ||
      row.path.split('/').length > MAX_DEPTH ||
      !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(row.path) ||
      row.path.split('/').some((part) => part === '.' || part === '..') ||
      seen.has(row.path.toLowerCase()) ||
      (!/^[a-f0-9]{40}$/.test(row.gitBlob) &&
        !(
          row.path.startsWith('live-data/agent/') &&
          typeof row.sourceManifestEntry === 'string' &&
          ((row.path === 'live-data/agent/transport/original-owned-pipe.mjs' &&
            row.sourceManifestEntry === 'agent/transport/original-owned-pipe.mjs') ||
            /^(?:agent\/)?[a-z0-9-]+\.(?:mjs|cjs|json)$/.test(row.sourceManifestEntry))
        )) ||
      !/^[a-f0-9]{64}$/.test(row.sha256) ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0 ||
      row.bytes > MAX_RECORD_BYTES
    ) {
      fail('invalid inventory entry')
    }
    total += row.bytes
    if (total > MAX_TOTAL_BYTES) {
      fail('total payload byte budget')
    }
    seen.add(row.path.toLowerCase())
  }
}
function inventory(root, filesExpected, dirsExpected) {
  regular(root, true)
  const files = new Set(filesExpected),
    dirs = new Set(dirsExpected)
  const budget = files.size + dirs.size
  if (budget > MAX_ENTRIES) {
    fail('inventory entry budget')
  }
  let entries = 0
  const visit = (relative, depth) => {
    if (depth > MAX_DEPTH) {
      fail('inventory depth budget')
    }
    const absolute = relative ? join(root, ...relative.split('/')) : root
    const before = regular(absolute, true, true)
    // opendir avoids allocating an array for an untrusted enormous directory.
    const directory = opendirSync(absolute, { bufferSize: 16 })
    try {
      if (!sameIdentity(before, regular(absolute, true, true))) {
        fail('exact inventory mismatch: directory changed')
      }
      let entry
      while ((entry = directory.readSync()) !== null) {
        const name = relative ? `${relative}/${entry.name}` : entry.name
        if (++entries > budget || name.length > MAX_RELATIVE_LENGTH) {
          fail('exact inventory mismatch: entry budget')
        }
        if (entry.isSymbolicLink()) {
          fail('link in package')
        }
        const path = join(root, ...name.split('/'))
        if (entry.isDirectory()) {
          if (!dirs.delete(name)) {
            fail('exact inventory mismatch: unexpected directory')
          }
          regular(path, true)
          visit(name, depth + 1)
        } else {
          if (!files.delete(name)) {
            fail('exact inventory mismatch: unexpected file')
          }
          regular(path)
        }
      }
      if (!sameIdentity(before, regular(absolute, true, true))) {
        fail('exact inventory mismatch: directory changed')
      }
    } finally {
      directory.closeSync()
    }
  }
  visit('', 0)
  if (files.size || dirs.size || entries !== budget) {
    fail('exact inventory mismatch: missing entries')
  }
}
function expectedDirs(paths) {
  const dirs = new Set()
  for (const relative of paths) {
    const parts = relative.split('/')
    for (let length = 1; length < parts.length; length++) {
      dirs.add(parts.slice(0, length).join('/'))
    }
  }
  return [...dirs].sort()
}
function verifyRecords(root, records, additional = []) {
  checkPaths(records)
  const required = [...records.map((r) => r.path), ...additional].sort()
  inventory(root, required, expectedDirs(required))
  for (const row of records) {
    const path = join(root, ...row.path.split('/'))
    if (relativeRegularFile(root, row.path).size !== row.bytes) {
      fail(`size mismatch: ${row.path}`)
    }
    if (sha256(readBoundedRegular(path, row.bytes, row.bytes)) !== row.sha256) {
      fail(`content mismatch: ${row.path}`)
    }
  }
}
function verifyProductSuperAgentCore(root) {
  const manifest = readPinnedManifest(root)
  if (
    !Array.isArray(manifest.files) ||
    manifest.files.length !== 52 ||
    !Array.isArray(manifest.canonicalSources) ||
    manifest.canonicalSources.length !== 54
  ) {
    fail('source/product closure counts mismatch')
  }
  const live = manifest.liveData
  if (
    !live ||
    live.sourceManifestSHA256 !==
      'bbe43d1d693347252fe75b5a3e88da9bc312eae8ecfa9e96e3ac1cc7be376066' ||
    live.liveCommit !== '21ed5fe98a7c954a70878f29f5e2eef9bf5ab4f8' ||
    live.nativeCommit !== 'f47636955e103fc7d302e212dccaa88514da9502' ||
    live.clientCommit !== 'b3e3956d06aa7340165269987328d254f15e8785' ||
    live.containsExecutable !== false ||
    live.containsBundledNode !== false ||
    live.containsSignedManifest !== false ||
    live.registeredHost !== false ||
    live.releaseAllowed !== false ||
    !Array.isArray(live.files) ||
    live.files.length !== 23 ||
    !Array.isArray(live.compatibleCoreClientInputs) ||
    live.compatibleCoreClientInputs.length !== 7 ||
    !Array.isArray(live.formalReachable) ||
    live.formalReachable.length !== 17 ||
    !Array.isArray(live.nativeAuthoritySources) ||
    live.nativeAuthoritySources.length !== 2 ||
    JSON.stringify(live.buildOnly) !== JSON.stringify(['agent/native-policy.cjs']) ||
    live.formalReachable.includes('native-policy.cjs')
  ) {
    fail('Live generated data is not the pinned non-executable closure')
  }
  for (const input of live.compatibleCoreClientInputs) {
    const source = input.relativePath.startsWith('client/') ? input.relativePath.slice(7) : ''
    if (!manifest.files.some((row) => row.source === source && row.sha256 === input.sha256)) {
      fail('core/Live client input mismatch')
    }
  }
  verifyRecords(root, [...manifest.files, ...live.files], ['manifest.json'])
  // Re-read the pinned manifest after the byte walk. This is not an OS file lock.
  readPinnedManifest(root)
  return Object.freeze({
    manifestSHA256: PRODUCT_CORE_MANIFEST_SHA256,
    sourceCommit: PRODUCT_CORE_SOURCE_COMMIT,
    agentEntry: join(root, 'runtime', 'agent.mjs'),
    embeddedEntry: join(root, 'runtime', 'embedded-runtime.mjs'),
    inheritedReceiverEntry: join(root, 'runtime', 'receiver-host.mjs'),
    watchdog: Object.freeze(['watchdog', '--follow', '--recover']),
    approvalTemplate: join(root, 'approval-template', 'orca-plugin.json'),
    liveDataSourceManifestSHA256: live.sourceManifestSHA256,
    liveDataOnly: true
  })
}
function verifyProductSuperAgentCoreBeforePack(repoRoot) {
  const payload = join(repoRoot, superAgentCoreExtraResource.from)
  verifyProductSuperAgentCore(payload)
  const manifest = readPinnedManifest(payload)
  verifyRecords(join(repoRoot, 'product', 'super-agent-core'), manifest.canonicalSources)
}
// These are the exact native source inputs of the imported Live Build-Agent
// output. It may be staged as data before native integration; a joint product
// build must not silently use data built from another native tree.
function inspectProductLiveNativeSourceInputs(repoRoot) {
  const payload = join(repoRoot, superAgentCoreExtraResource.from)
  verifyProductSuperAgentCore(payload)
  const expected = new Map()
  const manifest = readPinnedManifest(payload)
  for (const name of ['inputs.json', 'formal-inputs.json']) {
    const relative = `live-data/agent/${name}`
    const row = manifest.liveData.files.find((file) => file.path === relative)
    if (!row) {
      fail('missing pinned native source inputs')
    }
    relativeRegularFile(payload, relative)
    const bytes = readBoundedRegular(
      join(payload, 'live-data', 'agent', name),
      row.bytes,
      row.bytes
    )
    if (sha256(bytes) !== row.sha256) {
      fail('native source provenance changed')
    }
    const input = JSON.parse(bytes)
    for (const [key, hash] of Object.entries(input.inputs)) {
      if (!key.startsWith('native/')) {
        continue
      }
      const relative = key.slice('native/'.length)
      if (
        !/^src\/[A-Za-z0-9._/-]+$/.test(relative) ||
        relative.split('/').some((part) => !part || part === '.' || part === '..') ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        (expected.has(relative) && expected.get(relative) !== hash)
      ) {
        fail('invalid native source provenance')
      }
      expected.set(relative, hash)
    }
  }
  for (const source of manifest.liveData.nativeAuthoritySources) {
    const relative = source.relativePath
    if (
      !/^src\/main\/[A-Za-z0-9._/-]+$/.test(relative) ||
      relative.split('/').some((part) => !part || part === '.' || part === '..') ||
      !/^[a-f0-9]{64}$/.test(source.sha256) ||
      (expected.has(relative) && expected.get(relative) !== source.sha256)
    ) {
      fail('invalid native authority provenance')
    }
    expected.set(relative, source.sha256)
  }
  if (expected.size !== 149) {
    fail('native source inventory budget')
  }
  const mismatched = []
  let nativeTotal = 0
  for (const [relative, hash] of expected) {
    const file = join(repoRoot, ...relative.split('/'))
    try {
      const stat = relativeRegularFile(repoRoot, relative)
      if (
        !Number.isSafeInteger(stat.size) ||
        stat.size < 0 ||
        stat.size > MAX_NATIVE_SOURCE_BYTES ||
        nativeTotal + stat.size > MAX_NATIVE_TOTAL_BYTES
      ) {
        mismatched.push(relative)
        continue
      }
      nativeTotal += stat.size
      if (sha256(readBoundedRegular(file, stat.size, stat.size)) !== hash) {
        mismatched.push(relative)
      }
    } catch {
      mismatched.push(relative)
    }
  }
  return Object.freeze({ checked: expected.size, mismatched: Object.freeze(mismatched.sort()) })
}
function verifyProductLiveNativeSourceInputs(repoRoot) {
  const result = inspectProductLiveNativeSourceInputs(repoRoot)
  if (result.mismatched.length) {
    fail(`Live native inputs require a combined source/build: ${result.mismatched.join(', ')}`)
  }
  return result
}
function verifyProductSuperAgentCoreAfterPack(resourcesRoot) {
  return verifyProductSuperAgentCore(join(resourcesRoot, superAgentCoreExtraResource.to))
}
function observeProductSuperAgentPayload(resourcesRoot) {
  if (typeof resourcesRoot !== 'string' || !isAbsolute(resourcesRoot)) {
    return 'unknown'
  }
  const root = join(resourcesRoot, superAgentCoreExtraResource.to)
  try {
    lstatSync(root)
  } catch (error) {
    return error?.code === 'ENOENT' ? 'not-packaged' : 'invalid'
  }
  try {
    verifyProductSuperAgentCore(root)
    return 'verified-bytes'
  } catch {
    return 'invalid'
  }
}
module.exports = {
  PRODUCT_CORE_MANIFEST_SHA256,
  PRODUCT_CORE_SOURCE_COMMIT,
  superAgentCoreExtraResource,
  verifyProductSuperAgentCore,
  verifyProductSuperAgentCoreBeforePack,
  verifyProductSuperAgentCoreAfterPack,
  inspectProductLiveNativeSourceInputs,
  verifyProductLiveNativeSourceInputs,
  observeProductSuperAgentPayload
}
