import {createServer} from 'node:http'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {appendFileSync,readFileSync,mkdtempSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const old=process.argv.includes('--before')
const base=resolve(old?(process.env.S2_EXPORT||'work/base'):'','outputs/orca-super-agent')
const {Store,controllerAlive}=await import(pathToFileURL(join(base,'controller.mjs')))
const {SupervisorChild}=await import(pathToFileURL(join(base,'supervision.mjs')))
mkdirSync('work',{recursive:true})
const root=mkdtempSync(resolve('work','s2-'))
const log=record=>console.log(JSON.stringify(record))
log({node:process.version,sqlite:process.versions.sqlite,variant:old?'73d22c7':'candidate',seed:'barrier-02',root})
const transfers=['ticket','claim','decision','dispatch','watchdog','adapter','late','retry','watchdog-late','in-flight']
const faults=['normal','lost','crash-before','crash-after','offline','db-before','db-after','unknown','mismatch']
const cases=[...transfers,...faults,'supervised-unknown','supervised-safe']
async function scenario(name){
 const dir=join(root,name)
 mkdirSync(dir)
 const db=new Store(dir)
 const {id}=db.create('Update one synthetic file')
 const file=join(dir,'sink.jsonl')
 writeFileSync(file,'')
 const ledger=()=>readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
 const records=[],actors=[],traffic=[],order=[]
 let offline=name==='offline',oldChild
 const snapshot=stage=>{
    const t=db.get(id),a=db.audit(id)
    const entry={stage,state:t.state,attempt:t.attempt,unknown:!!t.launchUncertain,run:!!t.run,
       intents:a.length,receipts:a.filter(x=>x.receipt).length,keys:a.map(x=>x.intent.dispatchKey),
       events:db.history(id).map(x=>x.kind),post:traffic.filter(x=>x==='POST').length,
       lookup:traffic.filter(x=>x==='GET').length,writes:ledger().length,detail:t.detail}
    records.push(entry)
    return entry
 }
 const server=createServer(async(req,res)=>{
   const key=req.url.slice(1)
   traffic.push(req.method)
   if(req.method==='POST'){
     let data=''
     for await (const part of req)data+=part
     const receipt=JSON.parse(data)
     assert.equal(receipt.dispatchId,key)
     if(name==='in-flight'){
        order.push('sink:received')
        snapshot('received')
        db.release(db.controller().owner)
        successor='successor'
        db.acquire(successor)
        order.push('controller:transfer')
        snapshot('transferred')
     }
     // Only this explicit positive control coalesces requests. The default sink appends on EVERY send.
     if(name==='supervised-safe'&&ledger().some(x=>x.dispatchId===key)){
       order.push('sink:dedupe')
       return res.end(data)
     }
     appendFileSync(file,JSON.stringify(receipt)+'\n',{flush:true})
     order.push('sink:append')
     if(name==='crash-after'){oldChild.kill('SIGKILL');return}
     if(['lost','offline','unknown','mismatch'].includes(name)){req.socket.destroy();return}
     return res.end(data)
   }
   order.push(offline?'lookup:offline':'lookup')
   if(offline){req.socket.destroy();return}
   const match=ledger().find(x=>x.dispatchId===key)
   const reply=name==='unknown'?null:name==='mismatch'?{...match,launchToken:'different'}:match??null
   res.end(JSON.stringify(reply))
 })
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 let successor
 try{
   assert(db.claimWatchdog('watchdog-1'))
   if(name.startsWith('db-')){
     const op=name==='db-before'?'INSERT':'UPDATE OF receipt'
     db.db.exec("CREATE TRIGGER fail_audit BEFORE "+op+" ON dispatch_audit BEGIN SELECT RAISE(ABORT, 's2 injected database failure'); END")
   }
   async function actor(role){
    let child,finished,exit,fail
    const forkActor=ticket=>{
     child=fork(new URL('./actor.mjs',import.meta.url),[base,dir,String(server.address().port),name,role,...(ticket?[ticket]:[])],
      {windowsHide:true,execArgv:['--no-warnings'],env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir,USERPROFILE:dir,HOME:dir}})
     if(role==='old')oldChild=child
     exit=once(child,'exit')
     child.on('message',msg=>{
       try{
        if(msg.done){finished=msg;return}
        assert.equal(msg.pause,name)
        snapshot('paused')
        order.push('old:pause')
        if(name==='crash-before'){child.kill('SIGKILL');return}
        if(['watchdog','watchdog-late','ticket'].includes(name)){
          db.releaseWatchdog('watchdog-1')
          assert(db.claimWatchdog('watchdog-2'))
          order.push('watchdog:transfer')
        }else{
          // Explicit cooperative revocation. No PID forgery or bypass of liveness checks.
          db.release(msg.owner)
          successor='successor'
          db.acquire(successor)
          if(name==='decision')db.change(id,{state:'routing'},'successor_claim',{})
          order.push('controller:transfer')
        }
        snapshot('transferred')
        order.push('old:resume')
        child.send('resume')
       }catch(e){fail=e;child.kill()}
     })
     return child
    }
    if(role==='old')assert(new SupervisorChild().restart(db,'watchdog-1',controllerAlive,forkActor,e=>{fail=e}))
    else forkActor()
    const timer=setTimeout(()=>{fail=Error('actor timeout');child.kill()},15000)
    const [code,signal]=await exit
    clearTimeout(timer)
    if(fail)throw fail
    if(role==='old'&&name.startsWith('crash-')){assert(signal||code!==0);assert(!finished)}
    else{assert.equal(code,0);assert(finished)}
    actors.push({role,code,signal,...finished})
    order.push(role+':exit')
   }
   await actor('old')
   const first=snapshot('exited')
   if(successor){assert.equal(db.controller()?.owner,successor);db.release(successor)}
   if(name.startsWith('db-'))db.db.exec('DROP TRIGGER fail_audit')
   if(!transfers.includes(name)||['late','watchdog','watchdog-late','in-flight','dispatch','adapter','retry'].includes(name)){
      await actor('restart')
      snapshot('reopened')
      offline=false
      await actor('reconnect')
      snapshot('rechecked')
   }
   const final=records.at(-1)
   log({name,order,actors,records,ledger:ledger().map(x=>({key:x.dispatchId,version:x.version,attempt:x.attempt}))})
   if(transfers.includes(name)){
     if(name==='in-flight'){
       assert.equal(records[1].stage,'transferred')
       assert.equal(records[1].writes,0)
       assert.equal(first.writes,1)
       assert.equal(first.receipts,0)
       assert.equal(final.receipts,1)
       assert.equal(final.post,1)
       return
     }
     assert(order.includes('old:resume'),name)
     if(name==='ticket')assert.match(actors[0].error,/ticket/)
     const late=['late','watchdog-late'].includes(name)
     const shouldWrite=late||old&&name!=='ticket'
     assert.equal(first.writes,Number(shouldWrite),name)
     if(!old&&['claim','decision','dispatch','watchdog'].includes(name))assert.equal(actors[0].launches,0)
     if(!old&&!late)assert.equal(first.post,0)
     if(name==='retry')assert.equal(actors[0].commands,old?2:1)
     if(name==='watchdog-late')assert.equal(first.receipts,old?1:0)
     if(!old&&['watchdog','retry','adapter','dispatch'].includes(name)){
       assert(final.unknown);assert.equal(final.state,'attention');assert.equal(final.post,0)
     }
     if(late){assert.equal(final.post,1);assert.equal(final.receipts,1)}
     if(name==='claim')assert.equal(first.state,old?'running':'queued')
     if(name==='decision'&&!old)assert.equal(first.state,'routing')
     if(name==='late'&&!old){assert.equal(first.receipts,0);assert(first.unknown);assert.equal(final.receipts,1)}
     return
   }
   if(name.startsWith('supervised-')){
     assert.equal(final.intents,1)
     assert.equal(final.receipts,1)
     assert.equal(final.state,'running')
     if(name==='supervised-unknown'){
       assert.equal(first.unknown,!old)
       assert.equal(final.post,old?2:1)
       assert.equal(final.writes,old?2:1)
       assert.equal(final.lookup,old?0:3)
     }else{
       assert.equal(final.post,2)
       assert.equal(final.writes,1)
       assert(order.includes('sink:dedupe'))
     }
     return
   }
   if(name==='db-before'){assert.match(actors[0].error,/database failure/);assert.equal(first.intents,0);assert.equal(first.writes,0)}
   if(name==='db-after'){assert.match(first.detail,/database failure/);assert.equal(first.receipts,0)}
   if(name==='offline'){assert(records[1].unknown);assert.equal(records[1].receipts,0)}
   if(['lost','offline','unknown','mismatch','db-after'].includes(name)){
      assert.equal(first.state,'attention');assert(first.unknown);assert.equal(first.writes,1)
   }
   const held=['crash-before','unknown','mismatch'].includes(name)
   assert.equal(final.state,held?'attention':'running',name)
   assert.equal(final.unknown,held)
   assert.equal(final.receipts,Number(!held))
   assert.equal(final.intents,1)
   assert.equal(final.post,name==='crash-before'?0:1)
   assert.equal(final.writes,final.post)
   assert.equal(actors.slice(1).reduce((n,x)=>n+x.launches,0),Number(name==='db-before'))
   if(final.writes)assert.equal(ledger()[0].dispatchId,final.keys[0])
 }finally{server.closeAllConnections();server.close();db.close()}
}
for(const name of cases)await scenario(name)
log({passed:cases.length,criteria:old?'reproduced prior behavior, including failures':'candidate safety assertions'})
