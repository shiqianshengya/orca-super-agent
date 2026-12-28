import test from 'node:test';import assert from 'node:assert/strict';import {tmpdir} from 'node:os';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
const root=mkdtempSync(join(tmpdir(),'s4-generation-')), project=root; process.on('exit',()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
const config={projectPath:project,repoId:'fixture',orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture',workers:[{id:'w',agent:'fixture',family:'first',roles:['any']},{id:'b',agent:'fixture',family:'second',roles:['any']}],maxParallel:1,maxAttempts:4};
const emit=(r)=>console.log(JSON.stringify(r));
const reply=(done,result,runtimeId='A')=>done(null,JSON.stringify({ok:true,result,_meta:{runtimeId}}));
const runFor=(id)=>({kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'D',orcaRunId:'run_fixture',runtimeId:'A',sessionId:'orca_session_id:S',handle:'term_fixture'});
const reportText=id=>'SUPER_AGENT_REPORT\n'+JSON.stringify({taskId:id,version:1,attempt:1,outcome:'failed',summary:'quota reached',quota:true});

for(const mode of ['direct-report','worker-read-report','inbox-done','missing-direct-meta','same-direct-report'])test('S4 pinned runtime differs or matches across worker-show and '+mode,async()=>{
  const dataDir=join(root,'queue-'+mode);mkdirSync(dataDir);
  const store=new Store(dataDir), settings={...config,dataDir};let id;const calls=[];
  const adapter=new Orca(settings,{execute(_bin,args,_opts,done){
    const cmd=args.slice(0,2).join(' ');calls.push(cmd);
    if(args[1]==='worker-show')return reply(done,{dispatch:{id:'D',runId:'run_fixture',taskId:'internal',status:mode==='inbox-done'?'completed':'failed'},worker:{dispatchId:'D',orcaSessionId:'S',state:mode==='inbox-done'?'succeeded':'failed',helpers:[]},projection:{liveness:{verdict:'exited'}}},'A');
    if(args[1]==='read')return reply(done,{state:'done',orcaSessionId:args[2],entries:['direct-report','missing-direct-meta','same-direct-report'].includes(mode)?[{kind:'message',role:'assistant',text:reportText(id)}]:[]}, mode==='direct-report'?'B':mode==='missing-direct-meta'?null:'A');
    if(args[1]==='worker-read')return reply(done,{source:'transcript',sourceExact:true,dispatchId:'D',transcript:{messages:mode==='worker-read-report'?[{role:'assistant',blocks:[{type:'text',text:reportText(id)}]}]:[]}},mode==='worker-read-report'?'B':'A');
    if(args[1]==='inbox')return reply(done,{messages:[{id:'fake-id',type:'worker_done',run_id:'run_fixture',from_handle:'term_fixture',payload:{taskId:'internal',dispatchId:'D',outcome:'succeeded'}}]},'B');
    throw Error('UNEXPECTED TRANSPORT '+cmd);
  }});
  const c=new Controller(settings,store,adapter);c.start();
  try{
    id=store.create('Original synthetic task').id;store.change(id,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:runFor(id)}));
    const observed=await adapter.inspect(runFor(id));await c.observe(store.get(id));const row=store.get(id);
    const bad=mode==='same-direct-report'?!(observed.quotaProof&&row.state==='queued'):(Boolean(observed.cancelProof||observed.quotaProof)||row.state!=='running');
    emit({mode,expected:'no strong proof on mixed runtime',actual:{observed,taskState:row.state,remainingRun:row.run?.dispatchId,reassign:store.history(id,20,'worker_reassign').length},bad,calls});assert.equal(bad,false);
  }finally{c.close();store.close()}
});
for(const mode of ['B','A','legacy','altered-intent','changed-before-cas'])test('S4 reopen recovery must pin original admitted A against '+mode,async()=>{
 const recoveryRuntime=mode==='B'?'B':'A';
 const dataDir=join(root,'queue-recovery-'+mode);mkdirSync(dataDir);const settings={...config,dataDir};let db=new Store(dataDir);let title,id;let nativeSends=0;
 const a=new Orca(settings,{execute(_bin,args,_opts,done){
   if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:project}},'A');
   if(args[1]==='worker-start'){nativeSends++;title=args[args.indexOf('--task-title')+1];return done(Object.assign(Error('ACK lost'),{code:'ETIMEDOUT'}),'')}
   throw Error('UNEXPECTED TRANSPORT '+args[1]);
 }});
 let c=new Controller(settings,db,{launch:v=>a.launch(v),ensureCoordinator:async()=>{},recover:async()=>null});c.start();
 try{id=db.create('Synthetic lost ACK').id;await c.tick();emit({mode:'recovery-before-reopen',task:db.get(id),admitted:db.history(id,20,'launch_request_admitted').map(e=>e.payload),nativeSends})}finally{c.close();db.close()}
 const calls=[];const b=new Orca(settings,{execute(_bin,args,_opts,done){
   calls.push(args.slice(0,2).join(' '));
   if(args[0]==='repo'){
      if(mode==='changed-before-cas')db.statement("UPDATE events SET payload=json_set(payload,'$.runtimeId','B') WHERE task_id=? AND kind='launch_request_admitted'").run(id);
      return reply(done,{repo:{id:'fixture',path:project}},recoveryRuntime);
   }
   if(args[1]==='task-list')return reply(done,{tasks:[{id:'internal',title}]},recoveryRuntime);
   if(args[1]==='worker-list')return reply(done,{workers:[{runId:'run_fixture',taskId:'internal',dispatchId:'D'}]},recoveryRuntime);
   if(args[1]==='worker-show')return reply(done,{dispatch:{id:'D',runId:'run_fixture',taskId:'internal'},worker:{dispatchId:'D',worktreeId:'fixture::'+project}},recoveryRuntime);
   throw Error('UNEXPECTED TRANSPORT '+args[1]);
 }});
 db=new Store(dataDir);c=new Controller(settings,db,{recover:t=>b.recover(t)});c.start();
 if(mode==='legacy')db.statement("DELETE FROM events WHERE task_id=? AND kind='launch_request_admitted'").run(id);
 if(mode==='altered-intent')db.statement("UPDATE dispatch_audit SET intent=json_set(intent,'$.dispatchKey','foreign-operation') WHERE task_id=?").run(id);
 try{await c.recover(db.get(id));const row=db.get(id),bad=mode==='A'?row.run?.runtimeId!=='A':Boolean(row.run)||row.state!=='attention';emit({mode:'recovery-after-reopen',expected:'original admitted A refuses generation B recovery',actual:{state:row.state,launchUncertain:row.launchUncertain,run:row.run,admitted:db.history(id,20,'launch_request_admitted').map(e=>e.payload),receipts:db.audit(id)},bad,calls,nativeSends});assert.equal(bad,false);assert.equal(nativeSends,1);if(['legacy','altered-intent'].includes(mode))assert.equal(calls.length,0);}finally{c.close();db.close()}
});
