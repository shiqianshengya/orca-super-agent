import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'

test('each runtime module is present exactly once in its package allowlist',()=>{
  const root=join(import.meta.dirname,'..')
  for (const [dir,script] of [['outputs/orca-super-agent','distribution/build-trial-bundle.ps1'],
                              ['outputs/orca-approval-card/src','distribution/build-trial-bundle.ps1'],
                              ['mobile','mobile/package.mjs']]){
    const source=readFileSync(join(root,script),'utf8')
    for(const name of readdirSync(join(root,dir))){
      if(!/\.(mjs|tsx)$/.test(name) || name.endsWith('.test.mjs') || name==='package.mjs')continue
      const entry=dir.endsWith('/src')?'src/'+name:name
      assert.equal(source.split("'"+entry+"'").length-1,1,entry)
    }
  }
})
