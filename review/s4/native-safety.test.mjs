
import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs';
import {replayAdmission} from './launch-replay-fixture.mjs';
const project=process.cwd(),worktreeId='fixture::'+project,base={projectPath:project,repoId:'fixture'},cfg={...base,orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture'};
const worker={id:'w',agent:'fixture'};
const reply=(done,result,runtimeId='fixture')=>done(null,JSON.stringify({ok:true,result,...(runtimeId!==null&&{_meta:{runtimeId}})}));
const refusal=(done,code,data,message='Synthetic receiver refusal',runtimeId='fixture')=>done(null,JSON.stringify({ok:false,error:{code,message,data},...(runtimeId!==null&&{_meta:{runtimeId}})}));

for(const [code,message,supervised] of [
 ['terminal_handle_stale','stale coordinator',true],['stable_pane_required','stale pane',true],
 ['invalid_argument','worker-start needs the coordinator bound to the Run, or a worker on an active Dispatch in it.',true],
 ['invalid_argument','insufficient_quota',false],['insufficient_quota','quota reached',false]
])test('S4 native refusal without nonexecution proof remains unknown '+code+' '+message,async t=>{
 const f=replayAdmission(t,worktreeId);let sends=0;
 const adapter=new Orca(supervised?cfg:base,{execute(_bin,args,_opts,done){
  if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:project}});
  sends++;return refusal(done,code,{[supervised?'orchestrationRequestId':'operationId']:'original',retrySafe:true},message);
 }});
 await assert.rejects(adapter.launch({task:f.task,worker,attempt:1,prompt:'synthetic',issue:f.issue}),err=>err.uncertain===true&&!err.bindingRejected);
 assert.equal(sends,1);
});
for(const [code,data] of [['content_filter',{}],['SAFETY',{}],['POLICY_VIOLATION',{}],['unknown',{failureKind:'content_filter'}],['unknown',{refusal:{reason:'not displayable'}}]])test('S4 native structured safety veto defeats explicit retry metadata '+code+' '+JSON.stringify(data),async t=>{
 const f=replayAdmission(t,worktreeId);let sends=0;
 const adapter=new Orca(cfg,{execute(_bin,args,_opts,done){
  if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:project}});
  sends++;return refusal(done,code,{orchestrationRequestId:'original',retrySafe:true,executionStarted:false,...data},'Synthetic safety refusal text');
 }});
 await assert.rejects(adapter.launch({task:f.task,worker,attempt:1,prompt:'synthetic',issue:f.issue}),err=>err.uncertain===true&&err.replayDenied===true&&err.message==='Synthetic safety refusal text');
 assert.equal(sends,1);
});
for(const code of ['terminal_handle_stale','invalid_argument'])test('S4 native weak refusal cannot create a new controller attempt '+code,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-weak-refusal-')),db=new Store(dir);
 const settings={projectPath:dir,repoId:'fixture',orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture',workers:[{id:'w',agent:'fixture',family:'local',roles:['any']}],maxParallel:1,maxAttempts:4};
 let sends=0,binds=0;const adapter=new Orca(settings,{execute(_bin,args,_opts,done){
  if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:dir}});
  if(args[1]==='worker-start'){sends++;return refusal(done,code,{orchestrationRequestId:'original',retrySafe:true},code==='invalid_argument'?'insufficient_quota':'stale')}
  done(Error('unexpected call '+args[1]));
 }});
 const c=new Controller(settings,db,{launch:a=>adapter.launch(a),ensureCoordinator:async()=>{binds++},recover:async()=>null});c.start();
 try{const id=db.create('Update one synthetic file').id;await c.tick();const first=db.get(id);await c.tick();await c.tick();const row=db.get(id);
 assert.equal(first.state,'attention');assert.equal(row.state,'attention');assert.equal(row.attempt,1);assert.equal(row.launchUncertain,true);assert.equal(row.launchRequestId,'original');assert.equal(sends,1);assert.equal(db.audit(id).length,1);assert.equal(db.audit(id)[0].usage,null);assert.equal(db.history(id,20,'worker_reassign').length,0);
 }finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
for(const scenario of ['foreign-run','alias-run','worker-run-alias','wrong-worktree','worktree-alias','foreign-dispatch','absent-readback','altered-spec','altered-context','runtime-missing','runtime-changed-before-replay','runtime-changed-ack','runtime-changed-readback','complete'])test('S4 native replay original envelope and receiver identity '+scenario,async t=>{
 const f=replayAdmission(t,worktreeId),config={...cfg};let sends=0,title,seenInitial=false;
 const adapter=new Orca(config,{execute(_bin,args,_opts,done){
  if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:project}},scenario==='runtime-changed-before-replay'&&sends?'other-generation':'fixture');
  if(args[1]==='task-list')return reply(done,{tasks:[{id:'internal',title}]});
  if(args[1]==='worker-list')return reply(done,{workers:[{runId:'run_fixture',taskId:'internal',dispatchId:'D'}]});
  if(args[1]==='worker-show')return scenario==='absent-readback'?done(Error('missing receiver record')):reply(done,{dispatch:{id:scenario==='foreign-dispatch'?'other':'D',runId:'run_fixture',taskId:'internal'},worker:{dispatchId:'D',worktreeId}},scenario==='runtime-changed-readback'?'other-generation':'fixture');
  if(args[1]!=='worker-start')return done(Error('unexpected '+args[1]));
  sends++;if(sends===1){
   title=args[args.indexOf('--task-title')+1];
   const original=f.peer.history(f.task.id,20,'launch_request_admitted');
   seenInitial=original.length===1&&/^[0-9a-f]{64}$/.test(original[0].payload.requestSHA256)&&/^[0-9a-f]{64}$/.test(original[0].payload.contentSHA256);
   if(scenario==='altered-spec')writeFileSync(args[args.indexOf('--spec-file')+1],'changed after original');
   if(scenario==='altered-context')config.orcaRunId='other-run';
   return refusal(done,'unknown',{orchestrationRequestId:'original',retrySafe:true,executionStarted:false},'original refusal',scenario==='runtime-missing'?null:'fixture');
  }
  return reply(done,{dispatchId:'D',runId:scenario==='foreign-run'?'other-run':'run_fixture',...(scenario==='alias-run'&&{run:{id:'other-run'}}),...(scenario==='worker-run-alias'&&{worker:{runId:'other-run'}}),...(scenario==='worktree-alias'&&{dispatch:{worktreeId:'fixture::other'}}),worktreeId:scenario==='wrong-worktree'?'fixture::other':worktreeId,orchestrationRequestId:'original'},scenario==='runtime-changed-ack'?'other-generation':'fixture');
 }});
 const r=await adapter.launch({task:f.task,worker,attempt:1,prompt:'original prompt',issue:f.issue}).then(value=>({value}),error=>({error}));
 if(scenario==='complete'){assert.equal(r.value?.dispatchId,'D');assert.equal(r.value.orcaRunId,'run_fixture');assert.equal(seenInitial,true)}
 else {assert.equal(r.error?.uncertain,true);assert.equal(r.error?.requestId,'original')}
 assert.equal(sends,['altered-spec','altered-context','runtime-missing','runtime-changed-before-replay'].includes(scenario)?1:2);
});
for(const scenario of ['weak','weak-then-completion','explicit-with-unconfirmed-helper','explicit-not-started','complete-ended-report'])test('S4 spontaneous native quota cannot reassign without original outcome proof '+scenario,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-quota-outcome-')),db=new Store(dir),settings={projectPath:dir,repoId:'fixture',orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture',workers:[{id:'w',family:'first',roles:['any']},{id:'b',family:'second',roles:['any']}],maxParallel:1,maxAttempts:4};
 let id,phase=0,writes=0;const explicit=scenario.startsWith('explicit'),strong=scenario==='complete-ended-report';
 const adapter=new Orca(settings,{execute(_bin,args,_opts,done){
   if(args[1]==='worker-show'){
    const dispatch={id:'D',runId:'run_fixture',taskId:'internal',status:phase?'completed':'failed',lastFailure:{code:'RESOURCE_EXHAUSTED',...(explicit&&{data:{executionStarted:false,retrySafe:true,dispatchId:'D',sessionId:'S'}})}};
    return reply(done,{dispatch,worker:{dispatchId:'D',orcaSessionId:'S',state:strong?'stopped':phase?'succeeded':'failed',...(strong&&{stage:'process_stopped',helpers:[]}),...(scenario==='explicit-with-unconfirmed-helper'&&{helpers:[{outcome:'unconfirmed'}]})},projection:{liveness:{verdict:strong?'exited':'unknown'}}});
   }
   if(args[1]==='show')return reply(done,{places:[{state:'idle'}]});
   if(args[1]==='read')return reply(done,{state:'done',orcaSessionId:args[2],entries:strong?[{kind:'message',role:'assistant',text:'SUPER_AGENT_REPORT\n'+JSON.stringify({taskId:id,version:1,attempt:1,outcome:'failed',summary:'quota reached',quota:true})}]:[]});
   if(args[1]==='worker-read')return reply(done,{dispatchId:'D',source:'transcript',sourceExact:true,transcript:{messages:[]}});
   if(args[1]==='inbox')return reply(done,{messages:[]});writes++;done(Error('unexpected mutation'));
 }});
 const c=new Controller(settings,db,adapter);c.start();try{id=db.create('Original synthetic task').id;db.change(id,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'D',orcaRunId:'run_fixture',runtimeId:'fixture',sessionId:'orca_session_id:S'}}));
 const old=db.get(id);await c.observe(old);let row=db.get(id),eligible=scenario==='explicit-not-started'||strong;
 assert.equal(row.state,eligible?'queued':'running');
 assert.equal(db.history(id,20,'worker_reassign').length,Number(eligible));assert.equal(writes,0);
 if(scenario==='weak-then-completion'){assert.ok(row.run.quotaOutcomeUnknown);phase=1;await c.observe(row);row=db.get(id);assert.equal(row.state,'running');assert.equal(row.run.dispatchId,'D')}
 }finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});

for(const durable of [false,true])test('S4 controller only closes explicit native binding refusal with original admission '+durable,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-binding-proof-')),db=new Store(dir),settings={projectPath:dir,repoId:'fixture',orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture',workers:[{id:'w',agent:'fixture',family:'local',roles:['any']}],maxParallel:1,maxAttempts:4};
 let sends=0;const adapter=new Orca(settings,{execute(_bin,args,_opts,done){
  if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:dir}});
  sends++;return refusal(done,'terminal_handle_stale',{orchestrationRequestId:'original',retrySafe:true,executionStarted:false},'stale binding');
 }});
 const c=new Controller(settings,db,{launch:a=>adapter.launch(durable?a:{...a,issue:send=>send()}),recover:async()=>null});c.start();
 try{const id=db.create('Update one synthetic file').id;await c.tick();const row=db.get(id),ledger=db.audit(id);assert.equal(sends,1);assert.equal(row.state,durable?'queued':'attention');
 assert.equal(row.launchUncertain,!durable);assert.equal(db.history(id,20,'launch_request_admitted').length,Number(durable));assert.equal(ledger.length,1);assert.equal(Boolean(ledger[0].usage),durable);
 if(!durable){await c.tick();assert.equal(db.get(id).attempt,1);assert.equal(sends,1)}
 }finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});

test('S4 original explicit quota veto survives later contradictory positive proof',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-quota-veto-')),db=new Store(dir),settings={...cfg,projectPath:dir,workers:[{id:'w',family:'first',roles:['any']},{id:'b',family:'second',roles:['any']}],maxAttempts:4};let positive=false;
 const adapter=new Orca(settings,{execute(_bin,args,_opts,done){
  if(args[1]==='worker-show')return reply(done,{dispatch:{id:'D',runId:'run_fixture',status:'failed',lastFailure:{code:'RESOURCE_EXHAUSTED',...(positive&&{data:{dispatchId:'D',sessionId:'S',executionStarted:false,retrySafe:true}})}},worker:{dispatchId:'D',state:'failed',orcaSessionId:'S'}});
  if(args[1]==='show')return reply(done,{places:[{state:'idle'}]});
  if(args[1]==='read')return reply(done,{state:'done',orcaSessionId:args[2],entries:[],...(!positive&&{error:{code:'insufficient_quota',data:{retrySafe:false}}})});
  if(args[1]==='worker-read')return reply(done,{});
  done(Error('unexpected mutation'));
 }});
 const c=new Controller(settings,db,adapter);c.start();try{const id=db.create('Original quota veto').id;db.change(id,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'D',orcaRunId:'run_fixture',runtimeId:'fixture',sessionId:'orca_session_id:S'}}));
 await c.observe(db.get(id));const first=db.get(id);assert.equal(first.state,'running');assert.equal(first.run.quotaOutcomeUnknown.replayVeto,true);assert.equal(first.workerReceipt.replayBlocked,true);
 positive=true;await c.observe(db.get(id));const row=db.get(id);assert.equal(row.state,'running');assert.equal(row.run.dispatchId,'D');assert.equal(row.run.quotaOutcomeUnknown.replayVeto,true);assert.equal(row.workerReceipt.replayBlocked,true);assert.equal(db.history(id,20,'quota_replay_veto').length,1);assert.equal(db.history(id,20,'worker_reassign').length,0);
 }finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
