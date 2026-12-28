// Read-only installed-file inventory. No project configuration or queue database is opened.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {strict as assert} from 'node:assert'
const source=process.argv[2]
const git=(...args)=>execFileSync('git',args,{cwd:source,encoding:'utf8'}).trim()
const hash=buf=>createHash('sha256').update(buf).digest('hex')
const filehash=p=>hash(readFileSync(p))
const head=git('rev-parse','HEAD')
const remote=git('ls-remote','origin','refs/heads/main').split(/\s/)[0]
const origin='https://github.com/shiqianshengya/orca-super-agent'
assert.equal(git('remote','get-url','origin').replace(/\.git$/,''),origin)
const inventory=git('ls-tree','-r',head).split('\n').map(line=>{
 const [meta,path]=line.split('\t');return {path,object:meta.split(' ')[2]}
})
const paths=inventory.map(item=>item.path)
const baseline={at:new Date().toISOString(),head,remote,origin,branch:git('branch','--show-current'),
  modified:git('status','--porcelain').split('\n'),nodes:[process.version],
  commits:Number(git('rev-list','--count',head)),nonMerges:Number(git('rev-list','--count','--no-merges',head)),
  types:paths.filter(p=>/\.([mc]?ts|tsx)$/.test(p)),core:paths.filter(p=>p.startsWith('outputs/orca-super-agent/')&&p.endsWith('.mjs')&&!p.endsWith('.test.mjs')).length}
baseline.instances=['OrcaSuperAgent','OrcaSuperAgent-PLC'].map(name=>{
  const dir=join(process.env.LOCALAPPDATA,name),manifest=join(dir,'bundle-manifest.json')
  const m=JSON.parse(readFileSync(manifest,'utf8').replace(/^\uFEFF/,''))
  const checks=m.runtimeFiles.map(path=>{
    const sha=filehash(join(dir,path))
    const expected=m.files.find(obj=>obj.path===path)?.sha256
    return {path,sha,match:sha===expected}
  })
  return {name,version:m.version,manifest:filehash(manifest),checks}
})
const mobile=join(process.env.LOCALAPPDATA,'OrcaMobileCenter')
const version=readFileSync(join(mobile,'supervise.mjs'),'utf8').match(/const dir = join\(root, '([^']+)'\)/)[1]
baseline.mobile={version,files:['public/ui.js','server.mjs','queue.mjs','start.mjs','package.json'].map(path=>{
  const sha=filehash(join(mobile,version,path))
  return {path,sha,match:sha===filehash(join(source,'mobile',path))}
})}
writeFileSync(join(import.meta.dirname,'evidence/baseline.json'),JSON.stringify({...baseline,inventory},null,2)+'\n')
console.log({head,remote,modified:baseline.modified.length,inventory:inventory.length,core:baseline.core,types:baseline.types,
  instances:baseline.instances.map(i=>[i.name,i.version,i.checks.length,i.checks.every(c=>c.match)]),mobile:[version,baseline.mobile.files.every(c=>c.match)]})
