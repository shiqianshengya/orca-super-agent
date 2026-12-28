import test from'node:test';import assert from'node:assert/strict';import{rig}from'./native-peer.mjs';import{Orca}from'../../outputs/orca-super-agent/orca.mjs';import{canonicalHash}from'../../outputs/orca-super-agent/contract-v2.mjs';
const row=f=>f.store.get(f.task.id),observe=(f,run)=>f.adapter.inspect(run,{store:f.store,grant:f.controller.grant}),finish=run=>({runtimeId:run.runtimeId,runId:run.orcaRunId,dispatchId:run.dispatchId,workerId:run.workerId,sessionId:run.sessionId,stopRequestId:run.receiverIntent.dispatchKey,stage:'process_stopped',lastError:null,helpers:[],helpersComplete:true});
function report(run){return {taskId:run.taskId,version:run.version,attempt:run.attempt,outcome:'success',summary:'Synthetic original report',sessionId:run.sessionId,dispatchId:run.dispatchId,workerId:run.workerId,runtimeId:run.runtimeId,handle:run.handle,orcaRunId:run.orcaRunId,launchToken:run.launchToken,turnId:run.turnId};}
test('F05 authenticated stale coordinator rebind uses original Run after another controller instance',async t=>{
 const f=rig(t);f.peer.bound=null;f.peer.afterCommit=x=>{if(x.proof.intent.kind==='run.bind')throw Error('lost original binding response')};await f.adapter.ensureCoordinator(f.store);assert.equal(f.store.coordinatorRecovery('run_original'),null);
 f.peer.afterCommit=undefined;f.handoff();const other=new Orca(f.config,{receiver:f.peer});await other.ensureCoordinator(f.store);assert.equal(other.coordinatorHandle,'term_original');assert.equal(f.peer.runId,'run_original');assert.deepEqual(f.peer.actions.map(x=>x.kind),['terminal.create','run.bind']);
 f.peer.runtime='foreign';await assert.rejects(other.ensureCoordinator(f.store));assert.equal(f.peer.count(),2);assert.equal(f.peer.calls().length,2);
});
for(const kind of ['direct','supervised'])for(const field of ['sessionId','dispatchId','workerId','runtimeId','handle','orcaRunId','launchToken','turnId'])test('F06 F08 receiver report cannot contradict exact original '+field+' / '+kind,async t=>{
 const f=rig(t,{supervised:kind==='supervised'}),run=await f.activate();f.peer.termination=finish(run);f.peer.report={...report(run),[field]:'foreign-original'};
 const r=await observe(f,run);assert.equal(r.report??null,null);assert.notEqual(r.state,'exited');await f.controller.observe(row(f));assert.equal(row(f).run.dispatchId,run.dispatchId);assert.equal(row(f).attempt,run.attempt);assert.equal(f.peer.calls().length,1);
 f.peer.report=report(run);const ok=await observe(f,run);assert.equal(ok.state,'exited');assert.deepEqual(ok.report,f.peer.report);assert.equal(f.peer.count(),1);
});
test('F07 proved terminal dispatch without a report stays report-pending even with a local preview',async t=>{
 const f=rig(t),run=await f.activate();f.store.change(f.task.id,x=>{x.preview={terminal:'preview_fixture',token:'fixture-only',host:'127.0.0.1',port:8410}});f.peer.termination=finish(run);
 const before=await observe(f,run);assert.equal(before.state,'exited');assert.equal(before.report??null,null);await f.controller.observe(row(f));assert.equal(row(f).state,'report_pending');assert.equal(row(f).run.dispatchId,run.dispatchId);assert.equal(row(f).preview.terminal,'preview_fixture');assert.equal(f.peer.calls().length,1);assert.equal(f.store.history(f.task.id,100,'worker_completion_received').length,1);
 const successor=f.handoff();await successor.observe(row(f));assert.equal(row(f).state,'report_pending');assert.equal(f.store.history(f.task.id,100,'worker_completion_received').length,1);assert.equal(f.peer.count(),1);
});
test('F09 F10 completed original receipt and exact report survive background preview while no transcripts are fetched',async t=>{
 const f=rig(t),run=await f.activate();const range=f.peer.queries.length;const active=await observe(f,run);assert.equal(active.state,'running');assert.equal(active.report??null,null);assert.deepEqual(f.peer.queries.slice(range).map(q=>q.type),['worker-observation']);
 f.store.change(f.task.id,x=>{x.preview={terminal:'preview_fixture',token:'fixture-only',host:'127.0.0.1',port:8410}});f.peer.termination=finish(run);f.peer.report=report(run);
 const completed=await observe(f,run);assert.equal(completed.state,'exited');assert.deepEqual(completed.report,f.peer.report);const query=f.peer.queries.at(-1);assert.equal(query.sessionId,run.sessionId);assert.equal(query.dispatchId,run.dispatchId);assert.equal(query.workerId,run.workerId);assert.equal(query.runtimeId,run.runtimeId);assert.equal(query.requestSHA256,run.receiverIntent.requestSHA256);assert.equal(query.receiptId,run.receiverProof.receiptId);
 f.peer.adjustRead=(q,out)=>{if(q.type==='worker-observation')out.identity={...q,sessionId:'other-session'}};const bad=await observe(f,run);assert.notEqual(bad.state,'exited');assert.equal(bad.report??null,null);assert.equal(f.peer.calls().length,1);
});

for(const key of ['sessionId','runtimeId','turnId','operationId','queueScope','provider','missing-provider-identity'])
test('F11 F12 F13 original provider refusal cannot be attributed from foreign evidence / '+key,async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();const current={...f.peer.provider,error:{kind:'content_filter',message:'Original current receiver refuses.'}};let wrong={...current,error:{kind:'content_filter',message:'Unrelated receiver refusal.'}};if(key==='missing-provider-identity')delete wrong.sessionId;else wrong[key]='foreign-original';
 f.peer.provider=wrong;const invalid=await observe(f,run);assert.notEqual(invalid.providerRejected,true);assert.notEqual(invalid.state,'exited');assert.equal(invalid.quota??false,false);assert(!String(invalid.detail??'').includes('Unrelated receiver refusal.'));
 await f.controller.observe(row(f));assert.equal(row(f).run.dispatchId,run.dispatchId);assert.equal(f.peer.calls().length,1);assert.equal(f.store.history(f.task.id,100,'provider_usage_v2').length,0);
 f.peer.provider=current;const verified=await observe(f,run);assert.equal(verified.providerRejected,true);assert.equal(verified.detail,'Original current receiver refuses.');assert.equal(verified.quotaReplayVeto,true);await f.controller.observe(row(f));
 assert.equal(f.peer.calls().length,1);assert.equal(f.store.quotaPaused(run.provider),false);assert.equal(f.store.history(f.task.id,100,'provider_usage_v2').length,0);
 assert.equal(row(f).workerReceipt?.providerRejected,true);assert.equal(row(f).workerReceipt?.refusal,'Original current receiver refuses.');assert.equal(f.store.history(f.task.id,100,'quota_refusal_confirmed').length,1);
 const successor=f.handoff();f.peer.provider={...current};delete f.peer.provider.error;await successor.observe(row(f));assert.equal(row(f).workerReceipt?.refusal,'Original current receiver refuses.');assert.equal(f.store.history(f.task.id,100,'quota_refusal_confirmed').length,1);assert.equal(f.peer.calls().length,1);
});
test('F15 F21 conflicting provider envelope cannot make terminal original report appear settled',async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();f.peer.provider={...f.peer.provider,sessionId:'other-session',error:{kind:'content_filter',message:'Unrelated refusal.'}};f.peer.termination=finish(run);f.peer.report=report(run);
 const r=await observe(f,run);assert.notEqual(r.state,'exited');assert.equal(r.providerRejected??false,false);assert.equal(r.report??null,null);assert(r.quotaReplayVeto);
 await f.controller.observe(row(f));assert.equal(row(f).run.dispatchId,run.dispatchId);assert.equal(f.peer.calls().length,1);assert.equal(f.store.history(f.task.id,100,'provider_usage_v2').length,0);
});

test('F15 F21 a proved current original refusal remains stopped even if a same-turn report arrives',async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();f.peer.provider={...f.peer.provider,error:{kind:'content_filter',message:'Stop original even with report.'}};f.peer.termination=finish(run);f.peer.report=report(run);
 const r=await observe(f,run);assert.notEqual(r.state,'exited');assert.equal(r.providerRejected,true);assert.equal(r.detail,'Stop original even with report.');
 await f.controller.observe(row(f));const pending=row(f);assert.equal(pending.run?.dispatchId,run.dispatchId);assert.equal(pending.workerReceipt?.refusal,'Stop original even with report.');assert(pending.workerReceipt.replayBlocked);assert.equal(f.store.history(f.task.id,100,'provider_usage_v2').length,0);
 const successor=f.handoff();await successor.tick();assert.equal(f.peer.calls().length,1);assert.equal(row(f).run?.dispatchId,run.dispatchId);assert.equal(row(f).workerReceipt?.refusal,'Stop original even with report.');
});
