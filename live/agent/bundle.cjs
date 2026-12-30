'use strict'
const { resolve, join, relative, sep } = require('node:path')
const { execFileSync } = require('node:child_process')
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs')
const { createHash } = require('node:crypto')
const base = resolve(__dirname, '../..')
const out = join(base, 'live/work/agent')
const esbuild = require(process.argv[2])
const commands = { native:'f47636955e103fc7d302e212dccaa88514da9502',
  client:'b3e3956d06aa7340165269987328d254f15e8785' }
const git = (name,...args) => execFileSync('git',['--no-optional-locks','-C',join(base,name),...args],
  { windowsHide:true,encoding:'utf8',maxBuffer:8000000 }).trim()
for (const [name,commit] of Object.entries(commands)) {
  if (git(name,'rev-parse','HEAD') !== commit || git(name,'remote') ||
    git(name,'status','--porcelain','--untracked-files=normal')) throw Error('Expected clean pinned '+name+' source')
}
mkdirSync(out,{recursive:true})
const host = join(base, 'native/src/packages/process-host/src')
const built = esbuild.buildSync({
  absWorkingDir:base, bundle:true, platform:'node', target:'node22', format:'cjs',
  packages:'external',
  entryPoints:{'native-policy':'live/agent/native-policy.entry.ts',ports:'live/agent/ports.entry.ts',handshake:'live/agent/handshake.entry.ts'},
  outdir:out, outExtension:{'.js':'.cjs'}, metafile:true, sourcemap:false,
  alias:{
    '@orca/process-host/windows-system-binary':join(host,'windows-system-binary.ts'),
    '@orca/process-host':join(host,'run-process.ts')
  }
})
const manifest = {}
for (const name of Object.keys(built.metafile.inputs).sort()) {
  const absolute = resolve(base,name)
  const parts = relative(base,absolute).split(sep)
  const sha = algorithm => createHash(algorithm).update(readFileSync(absolute)).digest('hex')
  if (!['live','client','native'].includes(parts[0])) throw Error('Unexpected dependency '+name)
  if (parts[0] !== 'live') {
    const content = readFileSync(absolute)
    const id = createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex')
    if (id !== git(parts[0],'rev-parse','HEAD:'+parts.slice(1).join('/'))) throw Error('Non-pinned input '+name)
  }
  manifest[name] = sha('sha256')
}
writeFileSync(join(out,'inputs.json'),JSON.stringify({commands,inputs:manifest},null,2)+'\n')
console.log('Verified',Object.keys(manifest).length,'source inputs')
