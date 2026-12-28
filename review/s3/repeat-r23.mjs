// Independent repetitions of R23 using an unchanged assertion and identical post-snapshot barrier.
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trimEnd()
const core='outputs/orca-super-agent'
mkdirSync('work',{recursive:true})
const root=mkdtempSync(resolve('work','r23-'))
const original=git('show','0630495:'+core+'/worker-failure.test.mjs')
const needle='    await controller.observe(task);'
assert.equal(original.split(needle).length,2)
const source=original.replace(needle,`    writeFileSync(dir + '/snapshot-' + lane, '1');
    const limit = Date.now() + 10000;
    while (!existsSync(dir + '/snapshot-' + (1 - lane))) {
      if (Date.now() > limit) throw Error('missing peer snapshot');
      await delay(10);
    }
`+needle)
for(const ref of ['7cbec4b','3b8e2cb','0630495','98c352a','HEAD']){
  const sha=git('rev-parse',ref),dir=join(root,ref)
  mkdirSync(dir)
  const archive=join(dir,'archive.tar')
  git('archive','--format=tar','-o',archive,sha,core)
  execFileSync('tar.exe',['-xf',archive,'-C',dir])
  const file=join(dir,core,'worker-failure.test.mjs')
  writeFileSync(file,source)
  for(let i=1;i<=3;i++){
    const result=spawnSync(process.execPath,['--no-warnings','--test','--test-reporter=tap',
      '--test-name-pattern=^two Node processes with the same cancel',file],
      {encoding:'utf8',timeout:30000,env:{...process.env,TEMP:dir,TMP:dir}})
    const tap=result.stdout
    console.log(JSON.stringify({node:process.version,sha,i,exit:result.status,tap}))
    assert.match(tap,/# tests 1\b/)
    assert.equal(result.status,ref==='7cbec4b'?1:0)
    if(ref==='7cbec4b'){
      assert.match(tap,/ERR_ASSERTION/)
      assert.match(tap,/\+\s+'ctx_fixture'/)
    }else assert.match(tap,/"calls":\["ctx_fixture"\]/)
  }
}
