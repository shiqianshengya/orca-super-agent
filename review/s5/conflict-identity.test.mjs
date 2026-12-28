import test from 'node:test';import assert from'node:assert/strict';import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';import{spawnSync}from'node:child_process';import{fileURLToPath}from'node:url';
import{Controller,Store}from'../../outputs/orca-super-agent/controller.mjs';import{operate,provenOperation}from'../../outputs/orca-super-agent/operation-journal.mjs';import{canonicalHash,CONTRACT,ENVELOPE}from'../../outputs/orca-super-agent/contract-v2.mjs';import{authorized}from'../../outputs/orca-super-agent/execution-fence.mjs';import{Peer,sample,policy}from'./peer.mjs';import{rig}from'./native-peer.mjs';
const evidence=(name,value)=>{if(!process.env.S5_EVIDENCE)return;const d=join(process.env.S5_EVIDENCE,'conflict-boundaries');mkdirSync(d,{recursive:true});writeFileSync(join(d,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'})};
const veto=(r,revision)=>({...r,proof:{...r.proof,revision,error:{kind:'content_filter',message:'Original receiver stopped.'}}});
const at=(r,revision)=>({...r,proof:{...r.proof,revision}});
function setup(t){const dir=mkdtempSync(join(tmpdir(),'conflict-floor-')),peer=new Peer(dir),i=sample(),first=new Store(dir),stores=[first];t.after(()=>{for(const d of stores)try{d.close()}catch{};peer.close();rmSync(dir,{recursive:true,force:true,maxRetries:8});});return {dir,peer,i,first,open(){const db=new Store(dir);stores.push(db);return db}};}
const payload=(db,i)=>db.history(i.taskId,100,'receiver_operation_v2').at(-1).payload;
for(const fault of ['rejected-target','changed-ack','higher-frozen-proof','different-request','legacy-no-floor']){
 test('Receiver conflict identity floor is independent of a usable result / '+fault,async t=>{
  const {peer,first,i,open}=setup(t),read=peer.status.bind(peer),send=peer.mutate.bind(peer);peer.rejectFirst=true;
  peer.mutate=async(...args)=>{const r=await send(...args);if(args[1]&&fault!=='changed-ack')throw Error('lost same-key retry');return at(r,args[1]?10:8);};
  peer.status=async req=>{const r=await read(req);if(r.proof.state==='not-started')return at(r,9);if(fault==='changed-ack')return {...r,proof:{...r.proof,revision:12,receiptId:'changed-receipt'}};return at(r,12)};
  let result=await operate(first,i,peer,policy({allowRetry:true}));const good=await read(i);
  if(fault!=='changed-ack'){assert.equal(result.state,'unknown');result=await operate(first,i,peer,policy({validate:()=>false}),true);}
  assert.equal(result.state,'conflict');assert(!provenOperation(first,i,good.result));const orig=payload(first,i);assert.equal(orig.decision,null);first.close();const db=open();
  if(fault==='legacy-no-floor'){
   // Construct the historical tail format locally; never load another queue.
   db.statement("UPDATE events SET payload=json_remove(payload,'$.floorChecked','$.identityFloor') WHERE kind='receiver_operation_v2' AND json_extract(payload,'$.step')='conflict'").run();
   peer.status=async()=>veto(good,100);const closed=await operate(db,i,peer,policy(),true);assert.equal(closed.state,'conflict');assert(!payload(db,i).origin);assert.equal(peer.calls().length,2);return;
  }

  const want=fault==='higher-frozen-proof'?14:12;
  if(fault==='higher-frozen-proof'){peer.status=async()=>at(good,14);assert.equal((await operate(db,i,peer,policy(),true)).state,'conflict');}
  if(fault==='different-request'){peer.status=async()=>({...good,proof:{...good.proof,requestId:'other',revision:1000}});assert.equal((await operate(db,i,peer,policy(),true)).state,'conflict');}
  peer.status=async()=>veto(good,want-1);assert.equal((await operate(db,i,peer,policy(),true)).state,'conflict');assert.equal(payload(db,i).identityFloor.revision,want);assert.equal(orig.identityFloor?.requestId,good.proof.requestId);assert.equal(orig.identityFloor.revision,12);assert.equal(orig.floorChecked,true);
  const current=fault==='different-request'?want+1:want;peer.status=async()=>veto(good,current);assert.deepEqual(await operate(db,i,peer,policy(),true),{state:'refused',reason:'Original receiver stopped.'});assert.equal(payload(db,i).origin.revision,current);
  peer.status=async()=>at(good,current+1);assert.equal((await operate(db,i,peer,policy(),true)).state,'refused');assert(!provenOperation(db,i,good.result));assert.equal(peer.calls().length,2);assert.equal(peer.count(),1);
 });
}
const actor=fileURLToPath(new URL('./conflict-actor.mjs',import.meta.url));
function child(dir,mode,i,config={}){const res=spawnSync(process.execPath,['--no-warnings',actor,dir,mode,JSON.stringify(i),JSON.stringify(config)],{timeout:20000,encoding:'utf8',windowsHide:true});assert.ifError(res.error);assert.equal(res.signal,null);assert.equal(res.status,mode==='successor'?0:84,res.stderr);const data=JSON.parse(readFileSync(join(dir,'conflict-marker.json')));assert.notEqual(data.pid,process.pid);assert.equal(data.mode,mode);return {...data,exit:res.status};}
for(const phase of ['refusal-before-commit','refusal-after-commit'])test('Refusal event and original attribution survive exactly their own SQLite commit / '+phase,async t=>{
 const {dir,peer,i,first,open}=setup(t),read=peer.status.bind(peer);peer.status=async()=>null;assert.equal((await operate(first,i,peer,policy())).state,'unknown');first.close();
 const raw=await read(i),r=veto(raw,12);peer.db.prepare('UPDATE history SET receipt=? WHERE op=?').run(JSON.stringify(r),i.dispatchKey);const result=child(dir,phase,i),db=open();
 const committed=phase==='refusal-after-commit';assert.equal(payload(db,i).step,committed?'refused':'unknown');if(committed){assert.equal(payload(db,i).origin.revision,12);assert.equal(payload(db,i).reason,'Original receiver stopped.');}
 else assert.equal(payload(db,i).origin,undefined);
 peer.status=committed?async()=>at(raw,13):read;
 assert.deepEqual(await operate(db,i,peer,policy(),true),{state:'refused',reason:'Original receiver stopped.'});assert.equal(payload(db,i).origin.requestId,r.proof.requestId);assert.equal(payload(db,i).origin.proofSHA256,canonicalHash(r.proof));assert.equal(peer.calls().length,1);assert.equal(peer.count(),1);evidence(phase,{result,observerPID:process.pid,committed,terminal:payload(db,i),writes:peer.count()});
});
for(const kind of ['same-grant','new-owner'])test('User-facing controller cannot attach a verified Run after a later original veto / '+kind,async t=>{
 const f=rig(t),real=f.adapter.launch.bind(f.adapter),owner=f.controller.grant;let reached=false,report;
 f.adapter.launch=async opts=>{const run=await real(opts),i=run.receiverIntent;assert(provenOperation(f.store,i,((({receiverIntent,receiverProof,contract,...rest})=>rest)(run))));
   const raw=await f.peer.status(i),r=veto(raw,12);f.peer.db.prepare('UPDATE history SET receipt=? WHERE op=?').run(JSON.stringify(r),i.dispatchKey);
   if(kind==='new-owner'){f.controller.close();report=child(f.dir,'successor',i,f.config);assert.equal(authorized(f.store,owner),false);assert.notEqual(report.owner,owner);}
   else{assert(authorized(f.store,owner));report=await operate(f.store,i,f.peer,policy(),true);assert.equal(report.state,'refused');}
   reached=true;return run;
 };
 await f.controller.tick();await f.controller.drain();assert.equal(reached,true);assert.equal(f.store.get(f.task.id).run??null,null);assert.equal(f.store.history(f.task.id,100,'launched').length,0);assert.equal(f.peer.count(),1);assert.equal(f.peer.calls().length,1);
 const last=payload(f.store,f.peer.i);assert.equal(last.step,'refused');assert.equal(last.reason,'Original receiver stopped.');assert.equal(last.origin.revision,12);evidence(kind,{report,owner,parentPID:process.pid,run:f.store.get(f.task.id).run??null,launched:0,terminal:last,writes:f.peer.count()});
});
for(const phase of ['same-grant','new-owner'])test('User-facing controller cannot charge or dispatch after a later original veto / '+phase,async t=>{
 let c;t.after(()=>c?.close());const f=rig(t,{started:false}),cfg={...f.config,modelBudget:{mode:'enforce',routerUnits:2,taskUnits:20,dailyUnits:100,defaultUnits:1},router:{contract:CONTRACT,provider:'synthetic',model:'router',modelVersion:'r1',endpoint:'https://invalid.invalid/synthetic',apiKeyEnv:'UNSET_SYNTHETIC_ONLY',policy:'always',retention:'none',maxCalls:1,maxCostMicros:20,accountId:'synthetic-budget',authorizationId:'synthetic-auth',authorizationExpiresAt:Date.now()+300000}};
 c=new Controller(cfg,f.store,f.adapter,{modelReceiver:f.peer});c.start();let reached=false,i,body,report;const orig=f.peer.makeResult;
 f.peer.makeResult=(op,key,p)=>{if(op.kind!=='model.route')return orig(op,key,p);i=op;body={protocol:ENVELOPE,source:'provider-operation-history',target:p.target,contentSHA256:op.contentSHA256,budgetSHA256:op.budgetSHA256,receiverRequestId:key,providerRequestId:'synthetic-provider-1',usage:{inputTokens:11,outputTokens:6,costMicros:7},decision:{...JSON.parse(Buffer.from(p.content).toString('utf8')).input.defaultDecision,instructions:'Synthetic only.'}};return body};
 const real=f.store.commitChange.bind(f.store),owner=c.grant;f.store.commitChange=async(...args)=>{
   if(!reached&&i&&provenOperation(f.store,i,body)){
     reached=true;const raw=await f.peer.status(i),r=veto(raw,12);f.peer.db.prepare('UPDATE history SET receipt=? WHERE op=?').run(JSON.stringify(r),i.dispatchKey);
     if(phase==='new-owner'){c.close();report=child(f.dir,'successor',i,cfg);assert(!authorized(f.store,owner));}
     else{assert(authorized(f.store,owner));report=await operate(f.store,i,f.peer,policy(),true);assert.equal(report.state,'refused');}
   }
   return real(...args);
 };
 try{await c.tick();await c.drain();}catch(err){assert.equal(err.reason,'unproven-model-usage');}
 assert(reached);assert.equal(f.peer.count(),1);assert.equal(f.peer.calls().length,1);for(const tag of ['router_usage_v2','router_receipt','launched'])assert.equal(f.store.history(f.task.id,100,tag).length,0,tag);
 const last=payload(f.store,i);assert.equal(last.step,'refused');assert.equal(last.origin.revision,12);assert.equal(last.reason,'Original receiver stopped.');
 evidence('charge-'+phase,{report,owner,parentPID:process.pid,charge:0,launch:0,terminal:last,writes:f.peer.count()});
});
