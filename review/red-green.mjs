import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync} from 'node:fs'
import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {join} from 'node:path'

const root=join(import.meta.dirname,'..')
const path='outputs/orca-super-agent/worker-report.mjs'
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trimEnd()
const digest=s=>createHash('sha256').update(s).digest('hex')
const run={taskId:'A-009.5',version:3,attempt:3}
const valid={...run,outcome:'success',summary:'ok'}
const message=(obj,nl)=>'SUPER_AGENT_REPORT'+nl+JSON.stringify(obj)
async function probe(ref,property){
 const sha=ref==='TS'?null:git('rev-parse',ref)
 const source=sha?git('show',sha+':'+path):readFileSync(join(root,path),'utf8').trimEnd()
 const api=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
 let cases=0,errors=0,witness
 function step(body,expected,legacy,nl){
   const actual=api.parseWorkerReport(message(valid,nl)+nl+message(body,nl),run,{legacy})
   cases++
   if(!isDeepStrictEqual(expected,actual)){
     errors++
     witness??={body,legacy,nl,expected:expected??null,actual:actual??null}
   }
 }
 if(property==='A-009.5'){
   for(const version of [2,3,4,'3'])for(const attempt of [2,3,4,'3'])
   for(const taskId of [run.taskId,'A-009.4'])for(const outcome of ['success','succeeded','blocked','failed','other'])
   for(const nl of ['\n','\r\n']){
     const body={...valid,version,attempt,taskId,outcome}
     const ok=taskId===run.taskId&&version===3&&attempt===3&&outcome!=='other'
     step(body,ok?{...body,outcome:outcome==='succeeded'?'success':outcome}:undefined,false,nl)
   }
 }else{
   for(const attempt of [3,'3','03',2,[3]])for(const outcome of [undefined,'bogus','success','blocked','failed'])
   for(const summary of ['ok','  ',''])for(const question of [undefined,null,'why',true])
   for(const legacy of [false,true]){
     const body=JSON.parse(JSON.stringify({...valid,attempt,outcome,summary,question}))
     const ok=(attempt===3||legacy&&attempt==='3')&&['success','blocked','failed'].includes(outcome)&&summary.trim()&&question!==true
     step(body,ok?body:undefined,legacy,'\n')
   }
 }
 return {ref,sha,sourceHashTrimmed:digest(source),cases,errors,witness}
}
for(const [property,fix] of [['A-009.5','f2250de'],['legacy-envelope','3b8e2cb']]){
 const matrix=[]
 for(const ref of [fix+'^',fix,'0630495','TS'])matrix.push(await probe(ref,property))
 const data={property,command:'npm --prefix review run audit',seed:'exhaustive, fixed input order',node:process.version,matrix}
 writeFileSync(join(import.meta.dirname,'evidence',property+'.json'),JSON.stringify(data,null,2)+'\n')
 console.log(property,matrix.map(m=>m.ref+': '+m.errors+'/'+m.cases+' mismatches').join(', '))
 assert.ok(matrix[0].errors>0)
 for(const row of matrix.slice(1))assert.equal(row.errors,0)
}
