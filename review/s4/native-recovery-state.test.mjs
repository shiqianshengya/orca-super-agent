import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Store,Controller} from '../../outputs/orca-super-agent/controller.mjs';
import {digest} from '../../outputs/orca-super-agent/policy-decisions.mjs';
import {launchEnvelopeDigest} from '../../outputs/orca-super-agent/execution-fence.mjs';
const emit=(done,result,runtimeId)=>done(null,JSON.stringify({ok:true,result,_meta:{runtimeId}}));
for(const mode of ['direct-foreign','direct-missing','direct-exact','direct-corrupt','supervised-corrupt','direct-before-cas'])test('native admission cannot be bypassed by unpinned recovery wrapper '+mode,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'direct-recovery-pin-')),supervised=mode==='supervised-corrupt',cfg={projectPath:dir,dataDir:dir,repoId:'fixture',...(supervised&&{orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_fixture'}),workers:[{id:'w',agent:'fixture',roles:['any']}],maxParallel:1,maxAttempts:4};
 let nativeSends=0,db=new Store(dir),c,id;
 const a=new Orca(cfg,{execute(_bin,args,_opts,done){if(args[0]==='repo')return emit(done,{repo:{id:'fixture',path:dir}},'A');nativeSends++;done(Object.assign(Error('lost ACK'),{code:'ETIMEDOUT'}),'')}});
 c=new Controller(cfg,db,{launch:x=>a.launch(x),ensureCoordinator:async()=>{},recover:async()=>null});c.start();
 try{id=db.create('Synthetic initial operation lost ack').id;await c.tick();assert.equal(db.get(id).state,'attention');const admission=db.history(id,10,'launch_request_admitted')[0].payload;assert.equal(admission.runtimeId,'A');assert.equal(admission.field,supervised?'requestId':'operationId');}finally{c.close();db.close()}
 db=new Store(dir);
 let recoverCalls=0,receivedPin;
 if(mode.includes('corrupt'))db.statement("UPDATE events SET payload=json_set(payload,'$.requestSHA256','corrupt') WHERE task_id=? AND kind='launch_request_admitted'").run(id);
 c=new Controller(cfg,db,{recover:async t=>{recoverCalls++;receivedPin=t.recoveryPin;if(mode==='direct-before-cas')db.statement("UPDATE events SET payload=json_set(payload,'$.requestSHA256','corrupt') WHERE task_id=? AND kind='launch_request_admitted'").run(id);return {kind:supervised?'supervised':'chat',taskId:t.id,version:t.runVersion,attempt:t.attempt,workerId:t.workerId,dispatchId:'D',sessionId:'S',worktreeId:'fixture::'+dir,...(mode==='direct-missing'?{}:{runtimeId:['direct-exact','direct-before-cas'].includes(mode)?'A':'B'})}}});c.start();
 try{await c.recover(db.get(id));const row=db.get(id),admission=db.history(id,10,'launch_request_admitted')[0].payload;console.log(JSON.stringify({mode,nativeSends,recoverCalls,receivedPin,originalRuntime:admission.runtimeId,actualRun:row.run,state:row.state,receipt:db.audit(id)[0].receipt}));
 assert.equal(nativeSends,1);if(mode==='direct-exact'){assert.equal(row.run.runtimeId,'A');assert.equal(row.state,'running');assert.equal(receivedPin.field,'operationId');assert.equal(receivedPin.runtimeId,'A')}
 else{assert.equal(row.state,'attention');assert.equal(row.launchUncertain,true);assert.ok(!row.run);assert.equal(db.audit(id)[0].receipt,null);if(mode.includes('corrupt'))assert.equal(recoverCalls,0)}
 }finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});

test('generic recovery is not allowed to commit across absent native admission appearing',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-recovery-absent-')),cfg={projectPath:dir,dataDir:dir,repoId:'fixture',workers:[{id:'w',agent:'fixture',roles:['any']}],maxParallel:1,maxAttempts:4};let db=new Store(dir),c,id,calls=0;
 c=new Controller(cfg,db,{launch:async()=>{throw Error('local receipt missing')}});c.start();
 try{id=db.create('Synthetic local executor pending').id;await c.tick();assert.equal(db.get(id).state,'attention');assert.equal(db.history(id,10,'launch_request_admitted').length,0)}finally{c.close();db.close()}
 db=new Store(dir);c=new Controller(cfg,db,{recover:async t=>{
  calls++;const {intent}=db.audit(id)[0],field='operationId',runtimeId='A',argumentsSHA256='a'.repeat(64),contentSHA256='b'.repeat(64),contextSHA256='c'.repeat(64);
  db.event(id,'launch_request_admitted',{taskId:id,version:t.runVersion,attempt:t.attempt,launchToken:t.launchToken,operationId:intent.operationId,dispatchKey:intent.dispatchKey,field,runtimeId,argumentsSHA256,contentSHA256,contextSHA256,requestSHA256:launchEnvelopeDigest(field,argumentsSHA256,contentSHA256,contextSHA256,runtimeId)},'launch-original:'+digest([id,t.runVersion,t.attempt]));
  return {kind:'fixture',taskId:id,version:t.runVersion,attempt:t.attempt,workerId:t.workerId,sessionId:'unbound-local-result'};
 }});c.start();
 try{await c.recover(db.get(id));const row=db.get(id);console.log(JSON.stringify({mode:'absent-to-present',calls,state:row.state,run:row.run,admission:db.history(id,10,'launch_request_admitted')[0].payload}));assert.equal(calls,1);assert.equal(row.state,'attention');assert.ok(!row.run);assert.equal(db.audit(id)[0].receipt,null)}finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
test('generic local executor with no native admission preserves its own recovery contract',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-recovery-generic-')),cfg={projectPath:dir,dataDir:dir,workers:[{id:'w',agent:'fixture',roles:['any']}],maxParallel:1,maxAttempts:4};let db=new Store(dir),c,id,calls=0;
 c=new Controller(cfg,db,{launch:async()=>{throw Error('local receipt missing')}});c.start();
 try{id=db.create('Synthetic local executor pending').id;await c.tick();assert.equal(db.get(id).state,'attention')}finally{c.close();db.close()}
 db=new Store(dir);c=new Controller(cfg,db,{recover:async t=>{calls++;return {kind:'fixture',taskId:id,version:t.runVersion,attempt:t.attempt,workerId:t.workerId,sessionId:'local-result'}}});c.start();
 try{await c.recover(db.get(id));const row=db.get(id);assert.equal(calls,1);assert.equal(row.state,'running');assert.equal(row.run.sessionId,'local-result');assert.equal(db.history(id,10,'launch_request_admitted').length,0)}finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
test('default direct native recovery with no Run stays on original admission without touching runtime',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-direct-default-')),cfg={projectPath:dir,dataDir:dir,repoId:'fixture',workers:[{id:'w',agent:'fixture',roles:['any']}],maxParallel:1,maxAttempts:4};let db=new Store(dir),id,c,calls=0;
 const a=new Orca(cfg,{execute(_bin,args,_opts,done){if(args[0]==='repo')return emit(done,{repo:{id:'fixture',path:dir}},'A');return done(Object.assign(Error('lost'),{code:'ETIMEDOUT'}),'')}});
 c=new Controller(cfg,db,{launch:x=>a.launch(x)});c.start();try{id=db.create('Synthetic native direct lost').id;await c.tick();assert.equal(db.get(id).state,'attention')}finally{c.close();db.close()}
 db=new Store(dir);const b=new Orca(cfg,{execute(){calls++;throw Error('unexpected read')}});c=new Controller(cfg,db,b);c.start();
 try{await c.recover(db.get(id));assert.equal(calls,0);assert.equal(db.get(id).state,'attention');assert.ok(!db.get(id).run);assert.equal(db.audit(id)[0].receipt,null)}finally{c.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
