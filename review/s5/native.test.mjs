import assert from 'node:assert/strict';
import test from 'node:test';
import {rig} from './native-peer.mjs';
import {CONTRACT} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {boundRun,stopBound} from '../../outputs/orca-super-agent/native-v2.mjs';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
const row=f=>f.store.get(f.task.id);
const count=(f,kind)=>f.peer.actions.filter(a=>a.kind===kind).length;
const hist=(f,kind)=>f.store.history(f.task.id,100,kind);
test('C08 coordinator creation lost response reconciles the same original terminal and Run',async t=>{
 const f=rig(t,{supervised:false,started:false});
 f.peer.afterCommit=x=>{if(x.proof.intent.kind==='run.create')throw Error('lost run-create response')};
 await assert.rejects(f.adapter.setupCoordinator(f.dir,f.store),{uncertain:true});
 assert.equal(count(f,'terminal.create'),1);assert.equal(count(f,'run.create'),1);
 assert.equal(f.peer.count(),2);
 f.peer.afterCommit=undefined;
 const adopted=await f.adapter.setupCoordinator(f.dir,f.store);
 assert.deepEqual(adopted,{orcaCoordinatorHandle:'term_original',orcaRunId:'run_original'});
 assert.deepEqual(await f.adapter.setupCoordinator(f.dir,f.store),adopted);
 assert.equal(f.peer.count(),2);assert.equal(f.peer.calls().length,2);
});
test('C09 unsupported V2 capability and bare CLI metadata never authorize a native write',async t=>{
 const f=rig(t);
 f.peer.unsupported=true;
 const input=f.prepare();
 await assert.rejects(f.adapter.launch(input),{uncertain:true});
 assert.equal(f.peer.calls().length,0);assert.equal(f.peer.count(),0);
 let writes=0;
 const cli=new Orca(f.config,{execute(_exe,args,_opt,cb){
  if(args[0]==='repo')return cb(null,JSON.stringify({ok:true,result:{repo:{id:'fixture',path:f.dir}},_meta:{runtimeId:'A'}}));
  writes++;cb(Error('unexpected write'));
 }});
 await assert.rejects(cli.launch(input),{uncertain:true});
 assert.equal(writes,0);
});
test('C10 native launch replay preserves the exact admitted operation, separate history and single effect',async t=>{
 const f=rig(t);
 f.peer.rejectFirst=true;
 const run=await f.adapter.launch(f.prepare());
 assert.equal(run.contract,CONTRACT);assert(boundRun(f.store,run));
 assert.equal(f.peer.calls().length,2);assert.equal(f.peer.count(),1);
 assert.deepEqual(f.peer.calls().map(r=>r.key),[null,'receipt-local-dispatch']);
 const intent=hist(f,'launch_request_admitted')[0].payload.receiverIntent;
 assert.equal(intent.dispatchKey,'local-dispatch');assert.equal(intent.operationId,'local-operation');
 assert.deepEqual(intent,run.receiverIntent);
 assert.equal(hist(f,'launch_replay_admitted').length,1);
 assert.deepEqual(hist(f,'receiver_operation_v2').map(r=>r.payload.step),['prepared','admitted','not-started','retry-admitted','applied']);
});
test('C10 actual controller recovers a lost native launch receipt after handoff without new dispatch',async t=>{
 const f=rig(t);
 f.peer.afterCommit=x=>{if(x.proof.intent.kind==='worker.start')throw Error('response lost')};
 await f.controller.tick();
 assert.equal(count(f,'worker.start'),1);assert.equal(f.peer.count(),1);
 assert.equal(row(f).launchUncertain,true);assert.equal(row(f).run??null,null);
 f.peer.afterCommit=undefined;
 const next=f.handoff();
 await next.tick();
 const recovered=row(f);
 assert.equal(recovered.state,'running');assert.equal(recovered.launchUncertain,false);
 assert(boundRun(f.store,recovered.run));assert.equal(f.peer.count(),1);
 assert.equal(hist(f,'launch_recovered').length,1);
 assert.equal(hist(f,'launch_replay_admitted').length,0);
});
test('C11 quota closure requires exact provider turn and stop transaction, then settles the original attempt once',async t=>{
 const f=rig(t);
 const run=await f.activate();
 f.peer.quota();
 await f.controller.observe(row(f));
 await f.controller.observe(row(f));
 assert.equal(count(f,'worker.stop'),1);
 assert.equal(f.peer.count(),2);
 const settled=row(f);
 assert.equal(settled.state,'queued');assert.equal(settled.attempt,1);assert.equal(settled.run,null);
 const audit=f.store.audit(f.task.id,20);
 assert.equal(audit.filter(a=>a.usage).length,1);
 assert.equal(audit[0].intent.dispatchKey,run.receiverIntent.dispatchKey);
 assert.equal(hist(f,'provider_usage_v2').length,1);
 assert.equal(hist(f,'provider_usage_v2')[0].payload.receiverReportedUsage,8);
 assert.equal(hist(f,'provider_usage_v2')[0].payload.providerRequestId,'provider-one');
});
for(const fault of ['lost','weak-helper'])test((fault==='lost'?'C12':'C13')+' original cancellation cannot issue a second stop after '+fault,async t=>{
 const f=rig(t);const run=await f.activate();
 f.store.cancel(f.task.id);
 if(fault==='lost')f.peer.afterCommit=x=>{if(x.proof.intent.kind==='worker.stop')throw Error('lost stop response')};
 else f.peer.adjustRead=(q,r)=>{if(q.type==='worker-observation'&&r.termination)r.termination={...r.termination,helpersComplete:false}};
 await f.controller.observe(row(f));
 let pending=row(f);
 assert.equal(pending.state,'cancel_pending');
 const stop=pending.stopRequest.requestId;
 assert.equal(pending.run.dispatchId,run.dispatchId);
 assert.equal(count(f,'worker.stop'),1);
 const next=f.handoff();
 if(fault==='weak-helper'){
  await next.observe(row(f));
  assert.equal(row(f).state,'cancel_pending');
  assert.equal(row(f).stopRequest.requestId,stop);
 }
 f.peer.afterCommit=undefined;f.peer.adjustRead=undefined;
 await next.observe(row(f));await next.observe(row(f));
 assert.equal(row(f).state,'cancelled');assert.equal(row(f).run,null);
 assert.equal(count(f,'worker.stop'),1);assert.equal(f.peer.count(),2);
 assert.equal(hist(f,'stop_confirmed').length,1);
});
test('C14 delayed stop proof cannot settle a different current run or cause a second stop',async t=>{
 const f=rig(t);const run=await f.activate();f.store.cancel(f.task.id);
 const send=f.peer.mutate.bind(f.peer);
 f.peer.mutate=async (...args)=>{const receipt=await send(...args);if(args[0].kind==='worker.stop')
   f.store.change(f.task.id,c=>{c.run={...c.run,dispatchId:'other-dispatch'}});return receipt};
 await f.controller.observe(row(f));
 assert.equal(row(f).state,'cancel_pending');assert.equal(row(f).run.dispatchId,'other-dispatch');
 assert.equal(hist(f,'stop_confirmed').length,0);
 f.peer.mutate=send;await f.controller.observe(row(f));
 assert.equal(count(f,'worker.stop'),1);assert.equal(f.peer.count(),2);
 assert.equal(row(f).run.dispatchId,'other-dispatch');assert.equal(run.dispatchId,'disp-original');
});
test('C16 structured original provider refusal vetoes quota continuation without a stop or fresh launch',async t=>{
 const f=rig(t);await f.activate();f.peer.quota();
 f.peer.provider.error={kind:'content_filter',message:'Synthetic original refusal'};
 await f.controller.observe(row(f));await f.controller.observe(row(f));
 assert.equal(count(f,'worker.stop'),0);assert.equal(count(f,'worker.start'),1);
 assert.equal(row(f).state,'running');assert.ok(row(f).run);
 assert.match(JSON.stringify(row(f)),/Synthetic original refusal/);
 assert.equal(hist(f,'quota_replay_veto').length,1);
});
test('C14 a once-verified worker observation cannot be reused after its contents are changed',async t=>{
 const f=rig(t);const run=await f.activate();f.store.cancel(f.task.id);
 const observed=await f.adapter.inspect(run,{store:f.store,grant:f.controller.grant});
 assert.equal(observed.state,'running');
 observed.state='exited';observed.cancelProof='process_stopped';observed.stopped=true;
 await f.controller.observeCancellation(row(f),observed);
 assert.equal(row(f).state,'cancel_pending');assert.equal(count(f,'worker.stop'),0);
 assert.equal(hist(f,'stop_confirmed').length,0);
});
test('C14 receiver identity swapped at the last cancellable stop point never receives a mutation',async t=>{
 const f=rig(t);const run=await f.activate(),original={...f.peer.principal};
 const fence={db:f.store,owner:f.controller.grant,eligible:()=>{
   f.peer.principal={...original,receiverId:'another-receiver'};return true;
 }};
 await assert.rejects(stopBound(fence,f.peer,run,'original-stop'),{uncertain:true});
 assert.equal(count(f,'worker.stop'),0);assert.equal(f.peer.calls().length,1);
 assert.equal(f.peer.count(),1);
});
test('C11 modified or fabricated quota observation cannot reserve or issue a stop directly',async t=>{
 const f=rig(t);const run=await f.activate();
 const observed=await f.adapter.inspect(run,{store:f.store,grant:f.controller.grant});
 observed.quota=true;observed.providerEvidence={providerRequestId:'fabricated'};
 assert.equal(await f.controller.stopLimitedWorker(row(f),observed),false);
 assert.equal(count(f,'worker.stop'),0);assert.equal(row(f).run.quotaStop,undefined);
 assert.equal(hist(f,'quota_stop_requested').length,0);
});
test('C11 a changed provider receipt after stop keeps the original dispatch frozen and does not count usage as closed',async t=>{
 const f=rig(t);const run=await f.activate();f.peer.quota();
 const original={...f.peer.provider};
 f.peer.afterCommit=x=>{if(x.proof.intent.kind==='worker.stop')f.peer.provider={...original,usage:99}};
 await f.controller.observe(row(f));
 assert.equal(row(f).state,'running');assert.equal(row(f).run.dispatchId,run.dispatchId);
 assert.equal(row(f).run.quotaStop.providerEvidence.receiverReportedUsage,8);
 assert.equal(count(f,'worker.stop'),1);assert.equal(hist(f,'provider_usage_v2').length,0);
 f.peer.provider=original;f.peer.afterCommit=undefined;
 await f.controller.observe(row(f));
 assert.notEqual(row(f).state,'queued');
 assert.equal(count(f,'worker.stop'),1);assert.equal(count(f,'worker.start'),1);
});
