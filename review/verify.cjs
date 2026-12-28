const {init}=require('z3-solver')
const {readFileSync}=require('node:fs')
const {join}=require('node:path')
const assert=require('node:assert/strict')
async function main(){
 const {Z3:z}=await init()
 for(const file of ['ownership.smt2','../distribution/invariants.smt2']){
  const input=readFileSync(join(__dirname,file),'utf8')
  const expected=[...input.matchAll(/\(check-sat\) ; expect (unsat|sat)/g)].map(m=>m[1])
  assert(expected.length>0)
  const c=z.mk_config(),ctx=z.mk_context(c)
  try{
   const result=await z.eval_smtlib2_string(ctx,input)
   assert(!/error|unknown/i.test(result))
   assert.deepEqual(result.match(/^(?:unsat|sat)$/gm),expected)
   console.log(file,expected.filter(x=>x==='sat').length,'sat',expected.filter(x=>x==='unsat').length,'unsat')
   console.log(result)
  }finally{z.del_context(ctx);z.del_config(c)}
 }
}
main().catch(error=>{console.error(error);process.exitCode=1})
