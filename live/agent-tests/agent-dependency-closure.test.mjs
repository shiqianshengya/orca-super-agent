import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {inspect} from './verify-agent-dependency-closure.mjs'

const live=fileURLToPath(new URL('..',import.meta.url)),emitted=join(live,'work','agent')
const parser=process.env.ORCA_CLOSURE_PARSER

test('actual twenty-one generated modules have exact closed relative import edges; old observation manifest does not authorize autonomous agent',()=>{
 assert.ok(parser)
 const report=inspect(emitted,live,parser)
 assert.equal(report.emittedModules,21)
 assert.ok(report.groups.candidateRoots.reachable.includes('common-epoch.mjs'))
 assert.deepEqual(report.missing,[])
 assert.equal(report.formal.oldObservationInventory.length,8)
 assert.equal(report.formal.oldInventoryContainsAgent,false)
 assert.equal(report.formal.stockIntakeOwnerMissing,true)
 assert.equal(report.formal.stockProductionAgentChannelDisabled,true)
 assert.equal(report.formal.formalStartupEntrypointPresent,false)
 assert.equal(report.formal.releaseAllowed,false)
 assert.deepEqual(report.groups.candidateRoots.unresolved,[])
 assert.deepEqual(report.groups.candidateRoots.external,[])
 assert.deepEqual(report.external,['semver','zod'])
 assert.ok(report.dynamic.some(r=>r.module==='native-policy.cjs'))
})

for(const variant of ['complete','missing-relative','escape-relative','bare-external','dynamic-import']){
 test('static closure property '+variant,t=>{
   const work=join(live,'work','property-acceptance','closure-fixtures');mkdirSync(work,{recursive:true})
   const root=mkdtempSync(join(work,'case-'))
   const body={
     complete:"import './b.mjs';", 'missing-relative':"import './b.mjs';",
     'escape-relative':"import '../b.mjs';", 'bare-external':"import 'unknown-unpackaged-dependency';",
     'dynamic-import':"export const load=(x)=>import(x);"
   }[variant]
   writeFileSync(join(root,'a.mjs'),body)
   if(variant==='complete')writeFileSync(join(root,'b.mjs'),'export const inert=1;')
   const result=inspect(root,null,parser,{candidateRoots:['a.mjs']})
   if(variant==='complete'){assert.deepEqual(result.missing,[]);assert.equal(result.groups.candidateRoots.reachable.length,2)}
   if(variant==='missing-relative'||variant==='escape-relative')assert.equal(result.missing.length,1)
   if(variant==='bare-external')assert.deepEqual(result.external,['unknown-unpackaged-dependency'])
   if(variant==='dynamic-import')assert.equal(result.dynamic.length,1)
 })
}