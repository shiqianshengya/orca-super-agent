const {readFileSync}=require('node:fs')
const {join}=require('node:path')
const {deepStrictEqual}=require('node:assert')
const {init}=require('z3-solver')
async function check(){
  const source=readFileSync(join(__dirname,'invariants.smt2'),'utf8')
  const expected=[...source.matchAll(/\(check-sat\) ; expect (unsat|sat)/g)].map(m=>m[1])
  const {Z3:z}=await init()
  const config=z.mk_config(),context=z.mk_context(config)
  try{
    const output=await z.eval_smtlib2_string(context,source)
    console.log(output)
    if(!expected.length || /error|unknown/i.test(output))throw Error('Incomplete SMT result')
    deepStrictEqual(output.match(/^(?:sat|unsat)$/gm),expected)
  }finally{z.del_context(context);z.del_config(config)}
}
check().catch(error=>{console.error(error);process.exitCode=1})
