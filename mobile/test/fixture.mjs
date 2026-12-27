import { mkdtempSync, rmSync, writeFileSync, cpSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Store, Controller } from '../../outputs/orca-super-agent/controller.mjs'
import { Approvals } from '../../outputs/orca-super-agent/approvals.mjs'
import { connectQueue } from '../queue.mjs'
import { gateway } from '../server.mjs'

export async function fixture(t, gatewayOptions = {}, approvalGuard){
  const root=mkdtempSync(join(tmpdir(),'orca-phone-'))
  const engine=join(root,'orca-super-agent')
  cpSync(fileURLToPath(new URL('../../outputs/orca-super-agent/',import.meta.url)),engine,{recursive:true,filter:p=>!p.endsWith('.test.mjs')})
  const config={mode:'orca',projectPath:join(root,'Ocean'),dataDir:join(root,'state'),maxParallel:2,maxAttempts:8,staleMs:60000,
    approvals:true,approvalGuard,workers:[{id:'sol',agent:'fixture',roles:['any'],effort:'low'},{id:'deepseek',agent:'fixture',roles:['verify','investigate']}]}
  mkdirSync(config.projectPath)
  const file=join(root,'project.json'),target=join(root,'queue-target.txt')
  writeFileSync(file,JSON.stringify(config))
  writeFileSync(target,file)
  const panel=join(root,'orca-approval-card','src')
  mkdirSync(panel,{recursive:true})
  writeFileSync(join(panel,'local.json'),JSON.stringify({project:file}))
  const store=new Store(config.dataDir)
  const cards=new Approvals(store,config)
  const launches=[]
  const worker=new Controller(config,store,{
    async launch({task,attempt,worker}){
      const run={taskId:task.id,version:task.version,attempt,workerId:worker.id,dispatchId:task.id+'-'+attempt,worktreeId:task.id}
      launches.push(run)
      return run
    },
    async inspect(run){return {state:'idle',report:{taskId:run.taskId,version:run.version,attempt:run.attempt,outcome:'success',
      summary:'fixture',checks:[{name:'check',status:'passed',criterionId:'C1',details:'verified'}]}}}
  })
  worker.start()
  let now=Date.now()
  const pushHosts=gatewayOptions.pushHosts ?? new Set(['push.example.invalid'])
  const queue=await connectQueue(root,{pushHosts})
  const service=await gateway(queue,{localOnly:true,pushHosts,clock:()=>now,...gatewayOptions})
  t.after(()=>{service.close();worker.close();store.close();rmSync(root,{recursive:true,force:true})})
  const post=async (origin,body,cookie='',extra={})=>{
    const r=await fetch(origin+'/api',{method:'POST',headers:{'content-type':'application/json','x-orca-client':'mobile-2',origin,cookie,...extra},body:JSON.stringify(body)})
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}
  }
  const admin=async(op,options={})=>(await post(service.adminOrigin,{op,...options})).body
  const api=(body,token,extra)=>post(service.internal,body,token,extra)
  const pair=async()=> (await api({op:'pair',code:(await admin('issue')).code})).cookie
  function mcp(name,args={}){
    const input=JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}})+'\n'
    const child=spawnSync(process.execPath,['--no-warnings',join(engine,'queue-mcp.mjs'),target],{input,encoding:'utf8',windowsHide:true})
    const {result}=JSON.parse(child.stdout)
    if(result.isError)throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  function seed(){
    const t=store.create('更新官网与移动端布局')
    store.change(t.id,{state:'needs_input',attempt:2,worktreeId:'same',
      acceptance:[{id:'C1',text:'窄屏通过'}],detail:'需要补充测试设备',
      evidence:{taskId:t.id,attempt:2,version:1,phase:'verify',question:'应使用哪些移动端浏览器？'}})
    const group=store.create('SUPER_AGENT_PLAN\n'+JSON.stringify({goal:'独立复核移动端交付',tasks:['检查静态资源','验证适配','汇总结果'].map((goal,i)=>({
      key:'step'+i,readOnly:true,intensity:'low',acceptance:['标准 '+i],goal,dependsOn:i===2?['step0','step1']:[]}))}))
    for(const id of group.childIds)store.change(id,{state:'completed',worktreeId:id,result:{version:1,summary:'全部通过'}})
    store.settleGroups()
    const a=store.change(store.create('合并文档修订到本地分支').id,{state:'awaiting_approval'})
    cards.put({taskId:a.id,id:'review-123',kind:'merge',version:1,status:'pending',source:'a'.repeat(40),
      target:'refs/heads/main',expected:'b'.repeat(40),description:'1 file changed'})
    const b=store.change(store.create('静态资源检查').id,{state:'needs_input',detail:'等待环境信息',worktreeId:'web'})
    return {t,group,a,b}
  }
  return {root,config,service,queue,store,worker,launches,admin,api,pair,mcp,seed,cards,target,advance:ms=>{now+=ms}}
}
