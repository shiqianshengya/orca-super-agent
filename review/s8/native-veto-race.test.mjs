import test from'node:test';import assert from'node:assert/strict';import{rig}from'../s5/native-peer.mjs';
const row=f=>f.store.get(f.task.id),hist=(f,k)=>f.store.history(f.task.id,100,k);
const report=run=>({taskId:run.taskId,version:run.version,attempt:run.attempt,outcome:'success',summary:'Original delayed successful work',workerId:run.workerId,sessionId:run.sessionId,dispatchId:run.dispatchId});
const finish=run=>({runtimeId:run.runtimeId,runId:run.orcaRunId,dispatchId:run.dispatchId,workerId:run.workerId,sessionId:run.sessionId,stopRequestId:run.receiverIntent.dispatchKey,stage:'process_stopped',lastError:null,helpers:[],helpersComplete:true});
const within=async p=>{let timer;try{return await Promise.race([p,new Promise((_,r)=>{timer=setTimeout(()=>r(Error('deterministic barrier not reached')),5000)})]);}finally{clearTimeout(timer)}};
test('T05 stale authenticated report snapshot cannot overtake a newer committed veto on the same original marker',async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();const provider={...f.peer.provider};f.peer.provider={...provider,at:Date.now()+60000};await f.controller.observe(row(f));const marked=row(f);assert(marked.run.quotaOutcomeUnknown);assert(!marked.run.quotaOutcomeUnknown.replayVeto);const key=marked.run.quotaOutcomeUnknown.requestId;
 f.peer.provider=null;f.peer.termination=finish(run);f.peer.report=report(run);
 let release,arrived,first=true;const gate=new Promise(r=>{release=r}),seen=new Promise(r=>{arrived=r}),read=f.peer.read.bind(f.peer);f.peer.read=async q=>{const snapshot=await read(q);if(first&&q.type==='worker-observation'){first=false;arrived();await gate;}return snapshot;};
 const stale=f.controller.observe(marked);
 try{await within(seen);f.peer.provider={...provider,error:{kind:'content_filter',message:'Current original refusal at later observation'}};f.peer.report=null;await within(f.controller.observe(row(f)));assert.equal(row(f).run.quotaOutcomeUnknown.requestId,key);assert.equal(row(f).run.quotaOutcomeUnknown.replayVeto,true);}finally{release();}
 await within(stale);const after=row(f);assert.equal(after.run?.dispatchId,run.dispatchId);assert.equal(after.run.quotaOutcomeUnknown.requestId,key);assert.equal(after.run.quotaOutcomeUnknown.replayVeto,true);assert.equal(after.workerReceipt?.refusal,'Current original refusal at later observation');assert.equal(hist(f,'worker_report').length,1);assert.equal(hist(f,'provider_usage_v2').length,0);assert.equal(f.peer.calls().length,1);
});
test('T07 T09 a parked original unknown stop restores same run and records current refusal without overwriting the stop key',async t=>{
 const f=rig(t),run=await f.activate();f.peer.quota();const provider={...f.peer.provider},status=f.peer.status.bind(f.peer);f.peer.status=async i=>i.kind==='worker.stop'?null:status(i);
 f.peer.afterCommit=x=>{if(x.proof.intent.kind==='worker.stop')throw Error('lost original stop ACK')};await f.controller.observe(row(f));const original=row(f),key=original.run.quotaStop.requestId;assert.equal(f.peer.calls().length,2);
 // Synthetic legacy presentation of exactly the existing pinned run; never a real user queue.
 f.store.change(f.task.id,current=>{current.lateReport={run:current.run,checkAfter:Date.now()-1,until:Date.now()+120000};current.run=null;current.state='needs_input'});
 f.peer.provider={...provider,error:{kind:'content_filter',message:'Current refusal while original report parked'}};f.peer.report=report(run);const next=f.handoff();await next.recoverLateReport(row(f));
 const now=row(f);assert.equal(now.state,'running');assert.equal(now.run?.dispatchId,run.dispatchId);assert.equal(now.run.quotaStop.requestId,key);assert.equal(now.run.quotaStop.replayVeto,true);assert.equal(now.workerReceipt?.refusal,'Current refusal while original report parked');assert.equal(now.lateReport,undefined);assert.equal(hist(f,'worker_report').length,1);assert.equal(f.peer.calls().length,2);
});
