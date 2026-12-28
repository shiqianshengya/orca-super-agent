import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {rig} from './native-peer.mjs';
import {classify,canonicalHash} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {sample,policy} from './peer.mjs';
import {boundRun} from '../../outputs/orca-super-agent/native-v2.mjs';
import {operate,pendingOperations} from '../../outputs/orca-super-agent/operation-journal.mjs';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
const cli=fileURLToPath(new URL('../../outputs/orca-super-agent/agent.mjs',import.meta.url));
const row=f=>f.store.get(f.task.id);
const lost=kind=>r=>{if(r.proof.intent.kind===kind)throw Error('503 lost after commit')};
for(const [fault,patch] of Object.entries({
  future:()=>({at:Date.now()+30000}),expired:()=>({at:Date.now()-60000,resetAt:Date.now()-5}),
  'invalid calendar':()=>({resetAt:Number.MAX_SAFE_INTEGER}),
  'correlation only':q=>({providerRequestId:q.operationId}),'session only':q=>({providerRequestId:q.sessionId}),
  'turn only':q=>({providerRequestId:q.turnId})
}))test('C11 original quota window rejects '+fault+' before stop and reassignment',async t=>{
  const f=rig(t);await f.activate();f.peer.quota();
  Object.assign(f.peer.provider,patch(f.peer.provider));await f.controller.observe(row(f));
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
  assert.equal(row(f).attempt,1);assert.equal(row(f).run.quotaStop,undefined);
  assert.equal(f.store.history(f.task.id,100,'provider_usage_v2').length,0);
});
test('C09 local correlation and dispatch identifiers cannot stand in for independent receiver IDs',()=>{
  const intent=sample();
  const negative={intent,state:'not-started',executionStarted:false,retrySafe:true,effects:0,objectExists:false,revision:1,requestId:'receiver-request'};
  const positive={intent,state:'applied',effects:1,revision:2,requestId:'receiver-request',receiptId:'receiver-receipt',resultSHA256:canonicalHash({ok:true})};
  assert.equal(classify(intent,negative).state,'not-started');assert.equal(classify(intent,positive).state,'applied');
  for(const key of [intent.operationId,intent.launchToken,intent.dispatchKey]){
    assert.equal(classify(intent,{...negative,requestId:key}).state,'unknown');
    assert.equal(classify(intent,{...positive,requestId:key}).state,'unknown');
    assert.equal(classify(intent,{...positive,receiptId:key}).state,'unknown');
  }
  assert.equal(classify(intent,{...positive,receiptId:positive.requestId}).state,'unknown');
});
test('C08 binding adopts only the original objective, generation and receiver history',async t=>{
  const f=rig(t,{supervised:false,started:false});
  f.peer.afterCommit=lost('run.create');
  await assert.rejects(f.adapter.setupCoordinator(f.dir,f.store));
  const pending=f.store.coordinatorRecovery('initial-supervision');
  assert.equal(pending.phase,'bind-pending');
  assert.equal(f.peer.objective,'Local Super-agent durable worker management [orca-supervision:'+pending.op+']');
  const original=f.peer.objective;
  f.peer.objective='foreign objective';
  await assert.rejects(f.adapter.setupCoordinator(f.dir,f.store));
  f.peer.objective=original;f.peer.runtime='other';
  await assert.rejects(f.adapter.setupCoordinator(f.dir,f.store));
  f.peer.runtime='A';
  assert.equal((await f.adapter.setupCoordinator(f.dir,f.store)).orcaRunId,'run_original');
  const status=f.peer.status.bind(f.peer);
  f.peer.status=async i=>{const x=await status(i);if(i.kind==='run.create')x.proof.intent.taskId='impostor';return x};
  await assert.rejects(f.adapter.setupCoordinator(f.dir,f.store));
  assert.equal(f.peer.calls().length,2);assert.equal(f.peer.count(),2);
});
test('C08 confirmed stale binding can be rebound once, losing the bind reply cannot duplicate the terminal',async t=>{
  const {store,peer,adapter}=rig(t);
  peer.bound=null;peer.afterCommit=lost('run.bind');
  await adapter.ensureCoordinator(store);
  assert.equal(store.coordinatorRecovery('run_original'),null);
  assert.equal(adapter.coordinatorHandle,'term_original');
  await adapter.ensureCoordinator(store);
  assert.deepEqual(peer.actions.map(a=>a.kind),['terminal.create','run.bind']);
  peer.bound='term_impostor';
  await assert.rejects(adapter.ensureCoordinator(store));
  assert.equal(peer.count(),2);assert.equal(peer.calls().length,2);
});
test('C08 unknown terminal creation never creates a new terminal or a fresh Run',async t=>{
  const f=rig(t,{supervised:false,started:false});
  f.peer.afterCommit=lost('terminal.create');
  for(let n=0;n<2;n++)await assert.rejects(f.adapter.setupCoordinator(f.dir,f.store));
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
});
for(const reason of ['503','correlation','runtime','no-history','policy','grant','scope','modelVersion','endpointSHA256','family','spec','budget','paused','worktree','intent','criteria','worker']){
  test('C09 C10 no replay on '+reason+' during the original admission',async t=>{
    const {peer,store,adapter,prepare,controller}=rig(t);
    peer.rejectFirst=true;
    const input=prepare(),real=peer.mutate.bind(peer);
    input.worker={...input.worker};
    let reached=false;
    peer.mutate=async(i,k,p)=>{
      const reply=await real(i,k,p);
      if(k!==undefined)return reply;
      if(reason==='spec'){
        const file=p.argv.indexOf('--spec-file');assert.notEqual(file,-1);
        writeFileSync(p.argv[file+1],'replaced');
      }
      reached=true;
      if(reason==='503')throw Object.assign(Error('503 temporarily unavailable'),{retrySafe:true});
      if(reason==='correlation')reply.proof={correlationId:'local-operation',retrySafe:true,executionStarted:false};
      if(reason==='runtime'){peer.runtime='B';peer.principal.runtimeId='B'}
      if(reason==='no-history')peer.status=async()=>null;
      if(reason==='policy')reply.proof.error={code:'content_filter',message:'Blocked by safety policy'};
      if(reason==='grant')controller.close();
      if(reason==='scope')peer.principal.queueScope='other';
      if(['modelVersion','endpointSHA256','family'].includes(reason))input.worker[reason]='changed';
      if(reason==='budget')store.event(i.taskId,'budget_reserved',{dispatchKey:i.dispatchKey,units:999});
      if(reason==='worktree')store.change(i.taskId,r=>{r.worktreeId='fixture::other'});
      if(reason==='worker')store.change(i.taskId,r=>{r.workerId='different'});
      if(reason==='criteria')store.change(i.taskId,r=>{r.goal='a different task'});
      if(reason==='intent')store.statement("UPDATE dispatch_audit SET intent=json_set(intent,'$.workerId','other') WHERE task_id=?").run(i.taskId);
      if(reason==='paused')store.change(i.taskId,r=>{r.pausedAt=Date.now()});
      return reply;
    };
    await assert.rejects(adapter.launch(input));
    assert.equal(reached,true);
    assert.equal(peer.count(),0);assert.equal(peer.calls().length,1);
    assert.equal(store.history(input.task.id,10,'launch_replay_admitted').length,0);
  });
}
test('C10 direct nonexecution is proved twice and one result is read back on its original key',async t=>{
  const f=rig(t,{supervised:false});f.peer.rejectFirst=true;
  const run=await f.activate();assert.equal(run.kind,'chat');assert(boundRun(f.store,run));
  assert.equal(run.receiverIntent.kind,'agent.launch');
  assert.deepEqual(f.peer.calls().map(c=>c.key),[null,'receipt-local-dispatch']);
  assert.equal(f.peer.count(),1);assert.equal(f.peer.readCount,2);
});
test('C10 increasing receiver revision preserves the original immutable proof and allows a verified recovery',async t=>{
  const f=rig(t),input=f.prepare(),original=await f.adapter.launch(input);
  f.store.change(f.task.id,r=>{r.state='attention';r.launchUncertain=true});
  const read=f.peer.status.bind(f.peer);
  f.peer.status=async i=>{const r=await read(i);r.proof.revision++;return r};
  const next=f.handoff();await next.recover(row(f));
  assert.equal(row(f).state,'running');assert.ok(boundRun(f.store,row(f).run));
  assert.deepEqual(row(f).run.receiverProof,original.receiverProof);
  assert.equal(f.peer.calls().length,1);
});
for(const detail of ['already_stopped','no-helpers','active-helper','wrong-stop','runtime','session','readback','unaccounted']){
  test('C15 weak terminal proof remains pending until a complete observation '+detail,async t=>{
    const f=rig(t),{peer,store,task,controller}=f;
    await f.activate();store.cancel(task.id);await controller.observe(row(f));
    const key=row(f).stopRequest.requestId;
    peer.adjustRead=(q,r)=>{
      const h={...r.termination};
      if(detail==='already_stopped')h.stage=detail;
      if(detail==='no-helpers')delete h.helpers;
      if(detail==='active-helper')h.helpers=[{id:'1',outcome:'running',lastError:null}];
      if(detail==='wrong-stop')h.stopRequestId='other';
      if(detail==='runtime')h.runtimeId='other';
      if(detail==='session')h.sessionId='other';
      if(detail==='readback')r.identity={...q,dispatchKey:'different'};
      if(detail==='unaccounted')h.helpersComplete=false;
      r.termination=h;
    };
    await controller.observe(row(f));await controller.observe(row(f));
    assert.equal(row(f).stopRequest.requestId,key);assert.equal(store.history(task.id,10,'stop_confirmed').length,0);
    delete peer.adjustRead;
    await controller.observe(row(f));assert.equal(row(f).state,'cancelled');
    assert.equal(peer.calls().length,2);
  });
}
test('V2 unknown message freezes a different kind and newer attempt of the same task',async t=>{
  const f=rig(t),{peer,store,adapter,controller}=f;
  const run=await f.activate(),base={store,grant:controller.grant,taskId:f.task.id,version:1};
  const message={...base,operationId:'msg-original'};
  peer.afterCommit=lost('message.send');
  await assert.rejects(adapter.send(run,'Synthetic note',message));
  await assert.rejects(adapter.send(run,'Different note',{...message,operationId:'replacement'}));
  assert.equal(peer.count(),2);
  const other=sample({taskId:f.task.id,attempt:2,operationId:'other',dispatchKey:'next'},'model.route',peer.principal,['foreign'],['different-resource']);
  await assert.rejects(operate(store,other,peer,policy()));
  assert.equal(peer.calls().length,2);
  assert.deepEqual(pendingOperations(store).map(x=>x.kind),['message.send']);
  peer.afterCommit=undefined;
  assert.equal((await adapter.send(run,'Synthetic note',message)).requestId,'receipt-msg-original');
  assert.equal(peer.calls().length,2);assert.deepEqual(pendingOperations(store),[]);
});
test('V2 only the same completed task and directory can open or close a loopback preview',async t=>{
  const f=rig(t),{peer,store,adapter,controller,task,dir}=f;
  const run=await f.activate(),base={store,grant:controller.grant,taskId:task.id,version:1};
  store.change(task.id,x=>{x.state='completed';x.run=null;x.worktreePath=dir});
  await assert.rejects(adapter.startPreview(run.worktreeId,tmpdir(),0,{...base,operationId:'outside'}));
  const key='preview-op';
  const preview=await adapter.startPreview(run.worktreeId,dir,0,{...base,operationId:key});
  assert.equal(preview.token,key);assert.equal(preview.host,'127.0.0.1');
  store.change(task.id,x=>{x.preview=preview});
  await assert.rejects(adapter.closePreview({...preview,token:'other'},{...base,operationId:'wrong-close'}));
  assert.equal((await adapter.closePreview(preview,{...base,operationId:'close-original'})).closed,true);
  assert.equal(peer.count(),3);assert.equal(peer.calls().length,3);
});
test('CLI pending-effects reads only existing local evidence without initializing or leaking content',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'s5-read-only-'));
  const dataDir=join(dir,'queue'),cfg=join(dir,'synthetic.json');
  let store,peer;
  t.after(()=>{peer?.close();store?.close();rmSync(dir,{force:true,recursive:true,maxRetries:6})});
  const configure=projectPath=>writeFileSync(cfg,JSON.stringify({mode:'orca',projectPath,dataDir}));
  const args=['--no-warnings',cli,'pending-effects','--config',cfg,'--json'];
  const run=()=>spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true,timeout:10000});
  configure(dir);assert.notEqual(run().status,0);assert.equal(existsSync(dataDir),false);
  store=new Store(dataDir);store.verifyScope(dir,'orca');
  const task=store.create('No raw content should be printed');
  const {Peer}=await import('./peer.mjs');
  peer=new Peer(dir,{receiverId:'receipt-source',runtimeId:'A',queueScope:store.queueIdentity()});
  const intent=sample({taskId:task.id,launchToken:'synthetic-not-for-display'},'worker.start',peer.principal);
  peer.afterCommit=lost('worker.start');
  await operate(store,intent,peer,policy());
  const before=store.history(task.id,100);
  const result=run();assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),store.pendingReceiverOperations());
  assert(!/synthetic-not-for-display|No raw content/.test(result.stdout));
  assert.deepEqual(store.history(task.id,100),before);assert.equal(peer.calls().length,1);
  configure(join(dir,'other'));assert.notEqual(run().status,0);
});
