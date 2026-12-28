// No Orca binary, shell, environment credentials or provider is used.
import {once} from 'node:events'
import {request} from 'node:http'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const [base,dir,port,scenario,role,ticket] = process.argv.slice(2)
const load = name => import(pathToFileURL(join(base,name+'.mjs')))
const {Store,Controller}=await load('controller')
const {Orca}=await load('orca')
const db=new Store(dir)
const send=msg=>process.send(msg)
async function gate(point){
  if(scenario!==point||role!=='old')return
  const reply=once(process,'message')
  send({pause:point,owner:c.owner})
  assert.equal((await reply)[0],'resume')
}
function http(method,key,payload){
  return new Promise((resolve,reject)=>{
    const r=request({host:'127.0.0.1',port,method,path:'/'+key,agent:false,timeout:6000},res=>{
      let text=''
      res.on('data',d=>text+=d)
      res.on('end',()=>res.statusCode===200?resolve(JSON.parse(text)):reject(Error('lookup offline')))
    })
    r.on('error',reject)
    r.on('timeout',()=>r.destroy(Error('timeout')))
    r.end(JSON.stringify(payload))
  })
}
const config={dataDir:dir,projectPath:dir,repoId:'fixture',maxParallel:1,maxAttempts:4,staleMs:60000,
 workers:[{id:'writer',agent:'codex',family:'local',roles:['any']}]}
let launches=0,commands=0,active
const supervised=scenario.startsWith('supervised-')
if(supervised)Object.assign(config,{orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture'})
const cli=new Orca(config,{execute:async(_bin,argv,_opts,done)=>{
  const ok=result=>done(null,JSON.stringify({ok:true,result}))
  try{
    if(argv[0]==='repo'&&argv[1]==='show'){
      await gate('adapter')
      return ok({repo:{id:'fixture',path:dir}})
    }
    if(supervised){
      const key=db.audit('A-001')[0].intent.dispatchKey
      const runId=config.orcaRunId,taskId='internal'
      assert.equal(argv[0],'orchestration')
      if(argv[1]==='worker-start'){
        commands++
        const payload={title:argv[argv.indexOf('--task-title')+1],version:active.runVersion,attempt:active.attempt,
          dispatchId:key,worktreeId:'fixture::'+dir}
        const receipt=await http('POST',key,payload)
        if(commands===1)return done(null,JSON.stringify({ok:false,error:{code:'unknown',message:'lost',
          data:{orchestrationRequestId:'request-id',...(scenario==='supervised-safe'?{retrySafe:true}:{})}}}))
        assert(argv.includes('--retry-request')&&argv.includes('request-id'))
        return ok({...receipt,runId})
      }
      const found=await http('GET',key)
      if(argv[1]==='task-list')return ok({tasks:[{id:taskId,title:found.title}]})
      if(argv[1]==='worker-list')return ok({workers:[{runId,taskId,dispatchId:found.dispatchId}]})
      assert.equal(argv[1],'worker-show')
      return ok({dispatch:{id:found.dispatchId,taskId,runId},worker:{worktreeId:found.worktreeId}})
    }
    assert.equal(argv.slice(0,2).join(' '),'worktree create')
    commands++
    if(scenario==='retry'&&commands===1){
      await gate('retry')
      return done(null,JSON.stringify({ok:false,error:{code:'unknown',message:'lost',data:{operationId:'original',retrySafe:true}}}))
    }
    const key=active.intent.dispatchKey
    const receipt=await http('POST',key,{kind:'fixture',taskId:active.id,attempt:active.attempt,version:active.runVersion,
      workerId:active.workerId,launchToken:active.launchToken,dispatchId:key,sessionId:key,worktreeId:'fixture::'+dir})
    await gate('late')
    await gate('watchdog-late')
    ok({launch:{outcome:{kind:'structured',handle:receipt.dispatchId,sessionId:receipt.dispatchId},worktreeId:receipt.worktreeId}})
  }catch(error){done(error,'')}
}})
const executor={
 launch(args){launches++;active=args.task;return cli.launch(args)},
 async recover(task){
   if(supervised)return cli.recover(task)
   const intent=db.audit(task.id).at(-1)?.intent
   assert(intent)
   const receipt=await http('GET',intent.dispatchKey)
   if(receipt)assert.equal(receipt.dispatchId,intent.dispatchKey)
   return receipt
 }
}
const c=new Controller(config,db,executor)
const commit=db.commitChange.bind(db)
db.commitChange=async(...args)=>{
  if(args[2]==='decision')await gate('decision')
  const result=await commit(...args)
  if(args[2]==='decision'&&result?.state==='launching'){
    await gate('dispatch')
    await gate('watchdog')
    // The in-flight barrier is on the receiving side.
    await gate('crash-before')
  }
  return result
}
let error=''
try{
  await gate('ticket')
  c.start(ticket)
  if(role==='old'){
    await gate('claim')
    await c.route(db.get('A-001'))
  }else{
    for(let i=0;i<2;i++){
      const task=db.get('A-001')
      if(task.launchUncertain)await c.recover(task)
      await c.route(db.get(task.id))
    }
  }
}catch(e){error=e.message}
finally{
  c.close()
  db.close()
  send({done:true,launches,commands,error,pid:process.pid})
  process.disconnect()
}
