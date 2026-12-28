// Diagnostic only. Do not execute even the system Orca CLI. An unchanged built-in
// constructor selects the protocol before we substitute a read-only synthetic repo.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Orca} from '../../outputs/orca-super-agent/orca.mjs'

for (const supervised of [false,true]) {
  const dir=mkdtempSync(join(tmpdir(),'s8-empty-'))
  const calls=[]
  try {
    const config={mode:'orca',repoId:'fixture',projectPath:dir,dataDir:dir,
      ...(supervised?{orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture'}:{})}
    const executor=new Orca(config)
    executor.execute=(_path,args,_options,done)=>{
      const call=args.slice(0,2).join(' ')
      calls.push(call)
      if(call!=='repo show')throw Error('Unexpected command; nothing executed')
      done(null,JSON.stringify({ok:true,result:{repo:{id:'fixture',path:dir}},_meta:{runtimeId:'fixture-runtime'}}))
    }
    let error
    try {
      await executor.launch({task:{id:'A-001',version:1,launchToken:'fixture'},worker:{id:'writer',agent:'codex'},
        attempt:1,prompt:'Synthetic input',issue:{native:true}})
    }catch(e){error=e}
    console.log(JSON.stringify({node:process.version,supervised,contract:executor.contract,
      hasReceiver:!!executor.receiver,calls,reason:error?.reason,code:error?.code,detail:error?.message}))
    assert.equal(error?.reason,'missing-original-admission')
    assert.deepEqual(calls,['repo show'])
    assert.equal(error?.replayDenied,true)
  }finally{rmSync(dir,{recursive:true,force:true,maxRetries:4})}
}
