const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const digest = (b) => createHash('sha256').update(b).digest('hex')
const repo = path.resolve(__dirname, '..')
const base = path.join(repo, 'out', 'OrcaLive')
const manifest = 'release.manifest'
const header = 'ORCA-INSTALL-AUTONOMOUS/2'
const runtimeHash = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
function stage(live, node) {
  const cs = fs.readFileSync(path.join(live, 'src', 'InstallVerification.cs'), 'utf8')
  const block = cs.split('string[] AutonomousRequired={')[1].split('};')[0]
  const names = Array.from(block.matchAll(/"([a-zA-Z0-9./-]+)"/g), (m) => m[1])
  assert.equal(names.length, 30)
  assert.deepEqual([...new Set(names)].sort(), names)
  const rows = [header]
  fs.mkdirSync(base)
  for (const name of names) {
    assert(!name.startsWith('/') && !name.includes('..') && name !== 'agent/intake.mjs')
    const source =
      name === 'runtime/node.exe'
        ? node
        : path.join(live, name.startsWith('agent/') ? 'work' : '', name)
    assert(fs.lstatSync(source).isFile())
    const bytes = fs.readFileSync(source),
      sha = digest(bytes)
    if (name === 'runtime/node.exe') assert.equal(sha, runtimeHash)
    if (name.startsWith('agent/'))
      assert.equal(
        sha,
        digest(fs.readFileSync(path.join(repo, 'resources/super-agent-core/live-data', name)))
      )
    const file = path.join(base, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes, { flag: 'wx' })
    rows.push([name, sha, bytes.length].join('\t'))
  }
  fs.writeFileSync(path.join(base, manifest), rows.join('\n') + '\n', { flag: 'wx' })
  fs.copyFileSync(
    path.join(path.dirname(node), 'LICENSE'),
    path.join(repo, 'out', 'OrcaLive-Node-LICENSE.txt')
  )
  return verify(base)
}
function verify(root) {
  const rows = [header]
  function walk(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(file)
        continue
      }
      assert(item.isFile() && !item.isSymbolicLink())
      const name = path.relative(root, file).split(path.sep).join('/')
      if (name === manifest) continue
      const b = fs.readFileSync(file)
      assert(b.length > 0)
      rows.push([name, digest(b), b.length].join('\t'))
    }
  }
  walk(root)
  assert.equal(rows.length, 31)
  const text = rows.sort().join('\n') + '\n'
  assert.equal(text, fs.readFileSync(path.join(root, manifest), 'utf8'))
  return digest(text)
}
if (require.main === module) console.log(stage(process.argv[2], process.argv[3]))
module.exports = { verify, base }
