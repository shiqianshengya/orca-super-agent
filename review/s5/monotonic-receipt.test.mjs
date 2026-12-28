import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';import {fork} from 'node:child_process';import {tmpdir} from 'node:os';import {join} from 'node:path';import {fileURLToPath} from 'node:url';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';import {operate,pendingOperations,provenOperation} from '../../outputs/orca-super-agent/operation-journal.mjs';import {canonicalHash,classify,matchingReadback} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {Peer,sample,policy} from './peer.mjs';
function rig(t){const dir=mkdtempSync(join(tmpdir(),'revision-')),peer=new Peer(dir),i=sample(),first=new Store(dir);const dbs=[first];
 t.after(()=>{dbs.forEach(d=>{try{d.close()}catch{}});peer.close();rmSync(dir,{recursive:true,force:true,maxRetries:8})});return {dir,peer,i,first,open(){const d=new Store(dir);dbs.push(d);return d;}};}
const veto=r=>({...r,proof:{...r.proof,error:{kind:'content_filter',message:'Stop this original operation.'}}});
const at=(r,n)=>({...r,proof:{...r.proof,revision:n}});
for(const scenario of ['applied-readback/wrong-request','applied-readback/stale','not-started-readback/wrong-request','not-started-readback/stale','first-ack/no-request','first-ack/no-revision']){
 test('Only a bound original refusal may terminate this receiver operation / '+scenario,async t=>{
  const {peer,i,first}=rig(t),read=peer.status.bind(peer),mutate=peer.mutate.bind(peer);
  peer.rejectFirst=scenario.startsWith('not-started');
  peer.mutate=async(...args)=>{const base=at(await mutate(...args),5);if(!scenario.startsWith('first-ack'))return base;
    const x=veto(base);delete x.proof[scenario.endsWith('no-request')?'requestId':'revision'];return x;};
  peer.status=async req=>{const x=veto(at(await read(req),scenario.endsWith('stale')?4:5));if(scenario.endsWith('wrong-request'))x.proof.requestId='other-original';return x;};
  const result=await operate(first,i,peer,policy({allowRetry:true}));
  assert.notEqual(result.state,'refused');assert.notEqual(result.state,'applied');assert.equal(peer.calls().length,1);
  assert(!pendingOperations(first).some(x=>x.state==='refused'));assert.equal(peer.count(),peer.rejectFirst?0:1);
 });
}
for(const fault of ['older','same-revision-change','wrong-request','old-refusal','current-refusal','newer']){
 test('Lost single same-key retry retains the highest nonexecution revision / '+fault,async t=>{
  const {peer,i,first,open}=rig(t),read=peer.status.bind(peer),mutate=peer.mutate.bind(peer);peer.rejectFirst=true;
  peer.mutate=async(...args)=>{const out=await mutate(...args);if(args[1]!==undefined)throw Error('lost retry receipt');return at(out,8);};
  peer.status=async req=>at(await read(req),9);
  assert.equal((await operate(first,i,peer,policy({allowRetry:true}))).state,'unknown');first.close();const d=open();
  const current=await read(i);assert.equal(current.proof.state,'applied');let supplied=at(current,({older:8,'same-revision-change':9,'wrong-request':10,'old-refusal':8,'current-refusal':10,newer:10})[fault]);
  if(fault==='wrong-request')supplied.proof.requestId='different';
  if(fault.endsWith('refusal'))supplied=veto(supplied);peer.status=async()=>supplied;
  const r=await operate(d,i,peer,policy(),true);if(fault==='newer')assert.equal(r.state,'applied');else if(fault==='current-refusal')assert.deepEqual(r,{state:'refused',reason:'Stop this original operation.'});
  else{assert.notEqual(r.state,'applied');assert.notEqual(r.state,'refused');assert.equal(provenOperation(d,i,current.result),false);}
  if(fault==='older'||fault==='old-refusal'){d.close();const next=open();peer.status=async()=>at(current,11);assert.equal((await operate(next,i,peer,policy(),true)).state,'applied');}
  assert.equal(peer.calls().length,2);assert.deepEqual(peer.calls().map(c=>c.key),[null,'receipt-'+i.dispatchKey]);assert.equal(peer.count(),1);
 });
}
test('Closed receipt remembers advanced history across restarts without rewriting the bound execution proof',async t=>{
 const {peer,i,first,open}=rig(t),read=peer.status.bind(peer);const done=await operate(first,i,peer,policy());assert.equal(done.state,'applied');
 const raw=await read(i);peer.status=async()=>at(raw,11);const newer=await operate(first,i,peer,policy(),true);assert.deepEqual(newer.proof,done.proof);
 first.close();const db=open();peer.status=async()=>veto(at(raw,10));const late=await operate(db,i,peer,policy(),true);assert(!['refused','applied'].includes(late.state));
 peer.status=async()=>at(raw,9);assert.notEqual((await operate(db,i,peer,policy(),true)).state,'applied');
 peer.status=async()=>veto(at(raw,12));assert.equal((await operate(db,i,peer,policy(),true)).state,'refused');peer.status=async()=>at(raw,13);
 assert.equal((await operate(db,i,peer,policy(),true)).state,'refused');const terminal=db.history(i.taskId,100,'receiver_operation_v2').at(-1).payload;assert.equal(terminal.origin.requestId,raw.proof.requestId);assert.equal(terminal.origin.revision,12);assert.match(terminal.origin.proofSHA256,/^[a-f0-9]{64}$/);assert.equal(peer.count(),1);assert.equal(peer.calls().length,1);
});
test('Pure receipt comparison does not accept a refusal from a different request or older revision',async t=>{
 const {peer,i}=rig(t);const ack=at(await peer.mutate(i),4);const good=veto(at(ack,5));
 assert.equal(matchingReadback(i,ack.proof,good.proof,ack.result).state,'refused');
 for(const p of [{...good.proof,revision:3},{...good.proof,requestId:'other'}]){assert.equal(classify(i,p,ack.proof.requestId,4).state,'unknown');assert.notEqual(matchingReadback(i,ack.proof,p,ack.result).state,'refused');}
});
function child(dir,i){const proc=fork(fileURLToPath(new URL('./revision-reader.mjs',import.meta.url)),[dir,JSON.stringify(i)],{execArgv:['--no-warnings'],windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
 let stdout='',stderr='',reply,readyR,readyJ,endR,endJ;const ready=new Promise((r,j)=>{readyR=r;readyJ=j}),end=new Promise((r,j)=>{endR=r;endJ=j});void end.catch(()=>{});void ready.catch(()=>{});
 proc.stdout.on('data',b=>stdout+=b);proc.stderr.on('data',b=>stderr+=b);proc.on('message',v=>{if(v.ready)readyR(v);if(v.result)reply=v;});
 proc.once('error',e=>{readyJ(e);endJ(e)});proc.once('exit',(code,signal)=>{if(code!==0||!reply){const e=Error('child '+code+' '+signal+': '+stderr);readyJ(e);endJ(e)}else endR({...reply,code,signal,stdout,stderr});});
 return {proc,ready,end,send:r=>proc.send(r)};
}
for(const order of ['success-then-current-veto','current-veto-then-success','newer-success-then-stale-veto']){
 test('Separate SQLite observer processes linearize terminal refusal / '+order,async t=>{
  const {peer,i,first,open,dir}=rig(t),read=peer.status.bind(peer);peer.status=async()=>null;
  assert.equal((await operate(first,i,peer,policy())).state,'unknown');first.close();const base=await read(i);
  const a=child(dir,i),b=child(dir,i);
  try{
   const [x,y]=await Promise.all([a.ready,b.ready]);assert.notEqual(x.pid,y.pid);assert(![x.pid,y.pid].includes(process.pid));
   const early=order==='current-veto-then-success'?veto(at(base,4)):at(base,order.startsWith('newer')?5:3);
   const later=order==='current-veto-then-success'?at(base,5):veto(at(base,4));
   a.send(early);const one=await a.end;b.send(later);const two=await b.end;
   assert.equal(one.reads,1);assert.equal(two.reads,1);
   const db=open();peer.status=async()=>at(base,7);
   const final=await operate(db,i,peer,policy(),true);
   if(order.startsWith('newer')){assert.equal(one.result.state,'applied');assert(!['refused','applied'].includes(two.result.state));assert.equal(final.state,'applied');}
   else{assert.equal(one.result.state,order.startsWith('success')?'applied':'refused');assert.deepEqual(two.result,{state:'refused',reason:'Stop this original operation.'});assert.deepEqual(final,two.result);}
   assert.equal(peer.count(),1);assert.equal(peer.calls().length,1);
   if(process.env.S5_EVIDENCE){const dest=join(process.env.S5_EVIDENCE,'revision-races');mkdirSync(dest,{recursive:true});writeFileSync(join(dest,order+'.json'),JSON.stringify({order,primaryPID:process.pid,one,two,final,writes:peer.count(),calls:peer.calls()},null,2)+'\n',{flag:'wx'});}
  }finally{for(const c of [a,b])if(c.proc.exitCode===null&&!c.proc.killed)c.proc.kill();}
 });
}

import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
for(const phase of ['before-commit','after-commit'])test('Revision watermark survives exactly its own SQLite commit / '+phase,async t=>{
 const {peer,i,first,open,dir}=rig(t);first.close();
 const res=spawnSync(process.execPath,['--no-warnings',fileURLToPath(new URL('./revision-writer.mjs',import.meta.url)),dir,phase],{timeout:20000,windowsHide:true,encoding:'utf8'});
 assert.ifError(res.error);assert.equal(res.signal,null);assert.equal(res.status,83,res.stderr);const marker=JSON.parse(readFileSync(join(dir,'barrier.json')));
 assert.equal(marker.phase,phase);assert.notEqual(marker.pid,process.pid);const db=open(),raw=await peer.status(i);
 assert.equal(db.history(i.taskId,100,'receiver_watermark_v2').length,phase==='after-commit'?1:0);assert.equal(pendingOperations(db)[0].state,'admitted');
 if(phase==='after-commit'){peer.status=async()=>veto(at(raw,8));const stale=await operate(db,i,peer,policy(),true);assert(!['applied','refused'].includes(stale.state));}
 peer.status=async()=>at(raw,9);assert.equal((await operate(db,i,peer,policy(),true)).state,'applied');assert.equal(peer.count(),1);assert.equal(peer.calls().length,1);
 if(process.env.S5_EVIDENCE){const d=join(process.env.S5_EVIDENCE,'revision-races');mkdirSync(d,{recursive:true});writeFileSync(join(d,phase+'.json'),JSON.stringify({marker,observerPID:process.pid,exit:res.status,signal:res.signal,calls:peer.calls(),effects:peer.count()},null,2)+'\n',{flag:'wx'});}
});
test('Finite binding table checks the request and revision before interpreting an authenticated veto',async t=>{
 const {peer,i}=rig(t),raw=await peer.mutate(i);let total=0,wrongIfVetoFirst=0,wrongIfRevisionIgnored=0;
 for(const floor of [1,2,3])for(const received of [null,0,1,2,3,4])for(const rid of [raw.proof.requestId,'another',undefined])for(const correct of [false,true])for(const refused of [false,true]){
   const proof={...raw.proof,revision:received,requestId:rid,intent:correct?i:sample({taskId:'other'}),...(refused&&{error:{kind:'content_filter',message:'Current refusal.'}})};
   const bound=correct&&rid===raw.proof.requestId&&Number.isInteger(received)&&received>=floor;
   assert.equal(classify(i,proof,raw.proof.requestId,floor).state,bound?(refused?'refused':'applied'):'unknown');
   total++;if(refused&&!bound)wrongIfVetoFirst++;if(correct&&rid===raw.proof.requestId&&received>0&&received<floor)wrongIfRevisionIgnored++;
 }
 assert.equal(total,216);assert(wrongIfVetoFirst>0&&wrongIfRevisionIgnored>0);
});

for(const scenario of ['no-retry decision','known-request conflict','model readback'])
test('Frozen original status still recognizes only its bound present refusal / '+scenario,async t=>{
 const {peer,first,open}=rig(t),i=sample({},scenario==='model readback'?'model.route':'worker.start'),read=peer.status.bind(peer);
 if(scenario==='model readback'){
   peer.rejectFirst=true;
   const body={error:{kind:'content_filter',message:'Receiver declined this model request.'}};
   peer.status=async q=>{const {proof}=await read(q);return {proof:{intent:q,requestId:proof.requestId,revision:2,state:'applied',receiptId:'original-stop-marker',resultSHA256:canonicalHash(body),effects:1},result:body}};
   assert.deepEqual(await operate(first,i,peer,policy()),{state:'refused',reason:'Receiver declined this model request.'});
   assert.equal(peer.count(),0);assert.equal(peer.calls().length,1);return;
 }
 peer.rejectFirst=scenario==='no-retry decision';if(!peer.rejectFirst)peer.status=async q=>{const r=await read(q);return {...r,proof:{...r.proof,requestId:'another'}}};
 const firstResult=await operate(first,i,peer,policy());assert.equal(firstResult.state,peer.rejectFirst?'not-started':'conflict');
 first.close();const db=open(),r=await read(i);
 if(peer.rejectFirst){
   peer.status=async()=>at(r,6);assert.equal((await operate(db,i,peer,policy(),true)).state,'not-started');
   peer.status=async()=>veto(at(r,5));assert.notEqual((await operate(db,i,peer,policy(),true)).state,'refused');
 }
 peer.status=async()=>veto(at(r,7));assert.deepEqual(await operate(db,i,peer,policy({allowRetry:true}),true),{state:'refused',reason:'Stop this original operation.'});
 peer.status=async()=>at(r,8);assert.equal((await operate(db,i,peer,policy())).state,'refused');assert.equal(peer.calls().length,1);assert.equal(peer.count(),peer.rejectFirst?0:1);
});
