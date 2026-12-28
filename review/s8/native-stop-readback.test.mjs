import test from'node:test';import assert from'node:assert/strict';import{rig}from'../s5/native-peer.mjs';
const row=f=>f.store.get(f.task.id),hist=(f,k)=>f.store.history(f.task.id,100,k),marker=r=>r.run?.quotaStop??r.run?.quotaOutcomeUnknown;
const initial=f=>f.peer.calls().length,finish=(run,key=run.receiverIntent.dispatchKey)=>({runtimeId:run.runtimeId,runId:run.orcaRunId,dispatchId:run.dispatchId,workerId:run.workerId,sessionId:run.sessionId,stopRequestId:key,stage:'process_stopped',lastError:null,helpers:[],helpersComplete:true});
const report=(run,text='Original local report')=>({taskId:run.taskId,version:run.version,attempt:run.attempt,workerId:run.workerId,sessionId:run.sessionId,dispatchId:run.dispatchId,turnId:run.turnId,outcome:'success',summary:text,files:['synthetic.txt'],checks:[{name:'Synthetic local evidence',status:'passed',details:'Deterministic report'}]});
const freeze=(f,run)=>{const r=row(f);assert(r.run,'original run was cleared');assert.equal(r.run.dispatchId,run.dispatchId);assert.equal(r.attempt,run.attempt);assert.equal(marker(r)?.replayVeto,true);assert.equal(r.workerReceipt?.replayBlocked,true);assert.equal(hist(f,'provider_usage_v2').length,0);assert.equal(hist(f,'quota_replay_veto').length,1)};
for(const source of ['foreign','missing'])for(const follow of ['quota','report'])test('F15 F21 first conflicting terminal refusal survives handoff / '+source+' / '+follow,async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();const orig={...f.peer.provider};
 f.peer.provider={...orig,error:{kind:'content_filter',message:'foreign refusal must not be displayed'}};if(source==='foreign')f.peer.provider.sessionId='different-session';else delete f.peer.provider.sessionId;
 f.peer.termination=finish(run);f.peer.report=report(run);await f.controller.observe(row(f));freeze(f,run);assert.equal(row(f).workerReceipt?.refusal,undefined);assert.equal(hist(f,'worker_report').length,0);assert.equal(hist(f,'quota_outcome_unknown').length,1);
 const successor=f.handoff();
 if(follow==='quota'){f.peer.provider=orig;f.peer.report=null;f.peer.termination=null;}else{f.peer.provider=null;f.peer.report=report(run,'Late same-turn report');f.peer.termination=finish(run);}
 await successor.observe(row(f));await successor.tick();freeze(f,run);assert.equal(initial(f),1);assert.equal(hist(f,'quota_stop_requested').length,0);assert.equal(hist(f,'worker_reassign').length,0);
 if(follow==='report')assert.equal(hist(f,'worker_report').length,1);
});
test('F15 F21 persisted authentic current refusal cannot be cleared by a later clean success report',async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();f.peer.provider={...f.peer.provider,error:{kind:'content_filter',message:'Original authenticated refusal'}};await f.controller.observe(row(f));freeze(f,run);assert.equal(row(f).workerReceipt.refusal,'Original authenticated refusal');
 const successor=f.handoff();f.peer.provider=null;f.peer.termination=finish(run);f.peer.report=report(run);
 await successor.observe(row(f));await successor.tick();freeze(f,run);assert.equal(row(f).workerReceipt.refusal,'Original authenticated refusal');assert.equal(hist(f,'worker_report').length,1);assert.equal(initial(f),1);
});
async function unknownStop(f){
 const run=await f.activate();f.peer.quota();const provider={...f.peer.provider},old=f.peer.status.bind(f.peer);let visible=false;
 f.peer.status=async i=>i.kind==='worker.stop'&&!visible?null:old(i);
 f.peer.afterCommit=x=>{if(x.proof.intent.kind==='worker.stop')throw Error('lost committed original stop reply')};await f.controller.observe(row(f));
 const r=row(f);assert.equal(r.state,'running');assert.equal(r.run.dispatchId,run.dispatchId);assert(r.run.quotaStop?.requestId);assert.equal(initial(f),2);assert.equal(hist(f,'provider_usage_v2').length,0);
 return{run,provider,key:r.run.quotaStop.requestId,restore(){visible=true;f.peer.afterCommit=undefined}};
}
for(const type of ['report','refusal','report+refusal','foreign-report','malformed-report'])test('F24 F34 T01 T03 unknown original stop retains only authenticated read-only evidence / '+type,async t=>{
 const f=rig(t),{run,provider,key,restore}=await unknownStop(f),next=f.handoff();
 if(type.includes('refusal'))f.peer.provider={...provider,error:{kind:'content_filter',message:'Current refusal during original stop'}};
 else f.peer.provider=null;
 if(type.includes('report'))f.peer.report=report(run,'Original report while stop receipt unavailable');
 if(type==='foreign-report')f.peer.report.sessionId='foreign-session';
 if(type==='malformed-report')f.peer.report={taskId:run.taskId,version:run.version,attempt:run.attempt,outcome:400};
 const previousQueries=f.peer.queries.length;await next.observe(row(f));await next.observe(row(f));
 assert(f.peer.queries.slice(previousQueries).some(q=>q.type==='worker-observation'&&q.stopRequestId===key),'missing authenticated worker readback while stop history unknown');
 assert.equal(row(f).state,'running');assert.equal(row(f).run.dispatchId,run.dispatchId);assert.equal(row(f).run.quotaStop.requestId,key);assert.equal(initial(f),2);assert.equal(hist(f,'provider_usage_v2').length,0);
 const validReport=type==='report'||type==='report+refusal';assert.equal(hist(f,'worker_report').length,validReport?1:0);
 if(type.includes('refusal')){freeze(f,run);assert.equal(row(f).workerReceipt.refusal,'Current refusal during original stop');assert.equal(hist(f,'worker_report').length,validReport?1:0);restore();f.peer.provider=provider;f.peer.report=null;await next.observe(row(f));freeze(f,run);assert.equal(row(f).workerReceipt.refusal,'Current refusal during original stop');assert.equal(initial(f),2);}
});
test('F34 actual stop history and complete original worker proof are both needed before a single reassignment',async t=>{
 const f=rig(t),{run,key,restore}=await unknownStop(f),next=f.handoff();assert.equal(f.peer.termination.stopRequestId,key);await next.observe(row(f));assert.equal(row(f).run.dispatchId,run.dispatchId);assert.equal(hist(f,'provider_usage_v2').length,0);restore();await next.observe(row(f));assert.equal(row(f).run,null);assert.equal(row(f).state,'queued');assert.equal(hist(f,'provider_usage_v2').length,1);assert.equal(initial(f),2);assert.equal(hist(f,'quota_stop_requested').length,1);
});
test('F22 T05 proved original late work cannot disappear and become quota no-work after stop history returns',async t=>{
 const f=rig(t),{run,provider,key,restore}=await unknownStop(f),next=f.handoff();f.peer.provider=null;f.peer.report=report(run,'Earlier authenticated work');await next.observe(row(f));assert.equal(hist(f,'worker_report').length,1);assert.equal(row(f).run.quotaStop.requestId,key);restore();f.peer.report=null;f.peer.provider=provider;await next.observe(row(f));freeze(f,run);assert.equal(hist(f,'worker_report').length,1);assert.equal(initial(f),2);assert.equal(hist(f,'worker_reassign').length,0);
});
test('T06 authenticated refusal during user cancellation stays recorded while original stop identity is pinned',async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();const original={...f.peer.provider};f.peer.provider=null;const old=f.peer.status.bind(f.peer);f.peer.status=async i=>i.kind==='worker.stop'?null:old(i);f.peer.afterCommit=x=>{if(x.proof.intent.kind==='worker.stop')throw Error('lost user cancellation stop ACK')};
 f.store.cancel(f.task.id);await f.controller.observe(row(f));const stop=row(f).stopRequest?.requestId;assert(stop);assert.equal(initial(f),2);
 f.peer.provider={...original,error:{kind:'content_filter',message:'Current refusal during user cancellation'}};const next=f.handoff();await next.observe(row(f));await next.observe(row(f));assert.equal(row(f).state,'cancel_pending');assert.equal(row(f).stopRequest.requestId,stop);freeze(f,run);assert.equal(row(f).workerReceipt.refusal,'Current refusal during user cancellation');assert.equal(initial(f),2);
});
