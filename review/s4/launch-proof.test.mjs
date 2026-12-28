import assert from 'node:assert/strict';
import test from 'node:test';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Controller} from '../../outputs/orca-super-agent/controller.mjs';
import {issueForLaunch,launchEnvelopeDigest} from '../../outputs/orca-super-agent/execution-fence.mjs';
import {replayAdmission} from './launch-replay-fixture.mjs';
const root=process.cwd(),worktreeId='fixture::'+root,config={projectPath:root,repoId:'fixture'};
for(const supervised of [false,true]){
 const label=supervised?'supervised':'direct',field=supervised?'orchestrationRequestId':'operationId',key='original-receiver';
 for(const scenario of ['missing-proof','missing-durable','complete','missing-echo']){
  test('S4 durable launch replay '+label+' '+scenario,async t=>{
   const f=replayAdmission(t,worktreeId);let sends=0,title;
   const adapter=new Orca({...config,...(supervised&&{orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture'})},{execute(_bin,args,_opts,done){
    if(args[0]==='repo')return done(null,JSON.stringify({ok:true,result:{repo:{id:'fixture',path:root}},_meta:{runtimeId:'fixture'}}));
    if(args[1]==='task-list')return done(null,JSON.stringify({ok:true,result:{tasks:[{id:'internal',title}]},_meta:{runtimeId:'fixture'}}));
    if(args[1]==='worker-list')return done(null,JSON.stringify({ok:true,result:{workers:[{taskId:'internal',runId:'run_fixture',dispatchId:'D'}]},_meta:{runtimeId:'fixture'}}));
    if(args[1]==='worker-show')return done(null,JSON.stringify({ok:true,result:{dispatch:{id:'D',runId:'run_fixture',taskId:'internal'},worker:{dispatchId:'D',worktreeId}},_meta:{runtimeId:'fixture'}}));
    sends++;if(sends===1)title=args[args.indexOf('--task-title')+1];
    if(sends===1)return done(null,JSON.stringify({ok:false,error:{code:'unknown',message:'Synthetic original refusal/lost response',data:{[field]:key,retrySafe:true,...(scenario!=='missing-proof'&&{executionStarted:false})}},_meta:{runtimeId:'fixture'}}));
    const rows=f.peer.history(f.task.id,20,'launch_replay_admitted');
    // Durable proof must be visible from another connection before the second send.
    if(scenario==='complete'||scenario==='missing-echo'){
      assert.equal(rows.length,1);
      assert.equal(rows[0].payload.receiverId,key);
      assert.equal(rows[0].payload.operationId,'local-operation');
      assert.equal(rows[0].payload.executionStarted,false);
    }
    const echo=scenario==='missing-echo'?{}:{[field]:key};
    return done(null,JSON.stringify({ok:true,result:supervised?{dispatchId:'D',runId:'run_fixture',worktreeId,...echo}:{launch:{worktreeId,outcome:{kind:'structured',handle:'H'},...echo}},_meta:{runtimeId:'fixture'}}));
   }});
   const result=await adapter.launch({task:f.task,worker:{id:'w',agent:'fixture'},attempt:1,prompt:'synthetic',issue:scenario==='missing-durable'?send=>send():f.issue}).then(value=>({value}),error=>({error}));
   if(scenario==='complete')assert.equal(result.value?.worktreeId,worktreeId);
   else assert.equal(result.error?.uncertain,true);
   assert.equal(sends,scenario==='missing-proof'||scenario==='missing-durable'?1:2);
   assert.equal(f.peer.history(f.task.id,20,'launch_replay_admitted').length,scenario==='missing-proof'||scenario==='missing-durable'?0:1);
  });
 }
}

test('S4 durably admitted replay is single across lost callback and controller takeover',t=>{
 const f=replayAdmission(t,worktreeId),envelope={field:'requestId',argumentsSHA256:'a'.repeat(64),contentSHA256:'b'.repeat(64),contextSHA256:'c'.repeat(64),runtimeId:'fixture'};
 envelope.requestSHA256=launchEnvelopeDigest(envelope.field,envelope.argumentsSHA256,envelope.contentSHA256,envelope.contextSHA256,envelope.runtimeId);
 const proof={...envelope,receiverId:'original',retryArgumentsSHA256:'f'.repeat(64),retrySafe:true,executionStarted:false};let sends=0;
 assert.throws(()=>f.issue.replay(proof,()=>{sends++}),/缺少原派工/);
 f.issue.initial(envelope,()=>assert.equal(f.peer.history(f.task.id,20,'launch_request_admitted').length,1));
 assert.throws(()=>f.issue.replay(proof,()=>{sends++;assert.equal(f.peer.history(f.task.id,20,'launch_replay_admitted').length,1);throw Error('synthetic lost transport result')}),/lost transport/);
 assert.throws(()=>f.issue.replay(proof,()=>{sends++}),/已经登记/);
 // Simulate a buggy replacement token for the same durable dispatch row.
 f.store.change(f.task.id,row=>{row.launchToken='replacement-local-token'});
 const replacement=issueForLaunch(f.store,f.c.grant,f.store.get(f.task.id));
 assert.throws(()=>replacement.replay(proof,()=>{sends++}),/原持久派工身份已变化/);
 f.c.close();const next=new Controller({},f.peer,{});next.start();try{
 const parked=f.peer.get(f.task.id);assert.equal(parked.state,'attention');assert.equal(parked.launchUncertain,true);
 const gate=issueForLaunch(f.peer,next.grant,parked);
 assert.throws(()=>gate.replay(proof,()=>{sends++}),/原派工已经失效/);
 assert.throws(()=>gate.replay({...proof,receiverId:'new-operation'},()=>{sends++}),/原派工已经失效/);
 assert.equal(sends,1);assert.equal(f.peer.history(f.task.id,20,'launch_replay_admitted').length,1);
 }finally{next.close()}
});
