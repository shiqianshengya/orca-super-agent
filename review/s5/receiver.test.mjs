import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {intent,canonical,canonicalHash,validIntent,capability,classify,matchingReadback,stopped,quotaEvidence,rejection,ENVELOPE} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {operate,pendingOperations,provenOperation} from '../../outputs/orca-super-agent/operation-journal.mjs';
import {Peer,principal,sample,allow,policy,target,resource,subject,fingerprint} from './peer.mjs';
function setup(t){
  const d=mkdtempSync(join(tmpdir(),'receiver-v2-')),store=new Store(d),peer=new Peer(d),other=new Store(d);
  t.after(()=>{other.close();peer.close();store.close();rmSync(d,{recursive:true,maxRetries:8})});
  return {store,other,peer,dir:d,i:sample()};
}
test('V2 canonical bytes are stable and reject implicit conversions or hidden fields',()=>{
  assert.equal(canonicalHash({b:2,a:[false,1]}),canonicalHash({a:[false,1],b:2}));
  assert.notEqual(canonicalHash('原文'),canonicalHash('原文 '));
  for(const input of [new Date(),{x:undefined},Infinity,NaN,-0,2**54,[],1.1,BigInt(1),{[Symbol()]:1},new Array(2),{get k(){throw Error('getter')}}]){
    if(Array.isArray(input)&&input.length===0)Object.defineProperty(input,'extra',{value:2});
    assert.throws(()=>canonical(input),/Noncanonical|Invalid/);
  }
  const i=sample();assert.equal(validIntent(i),true);
  for(const field of Object.keys(i)){
    const x={...i};delete x[field];assert.equal(validIntent(x),false,field);
    assert.equal(validIntent({...i,[field]:null}),false,field);
  }
  assert.equal(validIntent({...i,unreviewed:true}),false);
  assert.throws(()=>intent(principal,{...subject,attempt:0},'agent.launch',target,resource,fingerprint));
});
test('C09 no correlation, negative status text or incomplete capability proves nonexecution',()=>{
  const i=sample(),a=allow(i);
  assert.equal(capability(i,a).state,'authorized');
  for(const k of Object.keys(a)){
    const changed={...a};delete changed[k];
    assert.equal(capability(i,changed).state,'read-only');
    assert.equal(capability(i,{...a,[k]:false}).state,'read-only');
  }
  const good={intent:i,requestId:'real-original',revision:1,state:'not-started',executionStarted:false,retrySafe:true,objectExists:false,effects:0};
  assert.equal(classify(i,good).state,'not-started');
  for(const k of Object.keys(good)){const x={...good};delete x[k];assert.equal(classify(i,x).state,'unknown',k)}
  for(const patch of [{objectExists:true},{effects:1},{executionStarted:0},{executionStarted:true},{retrySafe:'true'},{id:1},{intent:sample({operationId:'other'})},{intent:sample({},'worker.start',{...principal,runtimeId:'B'})},{requestId:'--bad'}])
    assert.equal(classify(i,{...good,...patch}).state,'unknown');
  for(const blocked of [{finish_reason:'safety'},{nested:{kind:'content_filter'}},{refusal:'明确拒绝'},{error:{blocked:true}},{replayDenied:true}]){
    assert.equal(classify(i,{...good,...blocked}).state,'refused');
  }
  assert.equal(classify(i,{...good,code:'terminal_handle_stale'}).state,'unknown');
});
test('C16 provider history requires exact turn, endpoint and usage, with nested rejection first',()=>{
 const route={provider:'synthetic',model:'m',modelVersion:'1',endpointSHA256:canonicalHash('test'),operationId:'original',turnId:'turn',sessionId:'session',runtimeId:'A',queueScope:'scope'};
 const q={...route,protocol:ENVELOPE,providerRequestId:'provider-receipt',usage:77,resetAt:200,at:100,kind:'quota',source:'provider-operation-history',turnClosed:true};
 assert.deepEqual(quotaEvidence(route,q),{state:'confirmed',provider:'synthetic',requestId:'provider-receipt',retryAt:200,usage:77});
 for(const k of Object.keys(q)){const copy={...q};delete copy[k];assert.equal(quotaEvidence(route,copy).state,'unknown',k)}
 for(const change of [{turnId:'prior'},{usage:-1},{usage:'1'},{resetAt:99},{turnClosed:false},{source:'assistant'},{kind:'429'},{endpointSHA256:canonicalHash('else')}]){
   assert.equal(quotaEvidence(route,{...q,...change}).state,'unknown');
 }
 const refused=quotaEvidence(route,{...q,error:{kind:'safety_refusal',message:'请停止 Bearer secret-token，确认'}});
 assert.equal(refused.state,'refused');assert.match(refused.detail,/请停止/);assert.doesNotMatch(refused.detail,/secret-token/);
 assert.equal(rejection({refusal:'原样保留'}),'原样保留');
});
test('C15 complete stop proof rejects all partial or conflicting identities and helper records',()=>{
 const b={runtimeId:'A',runId:'r',dispatchId:'d',workerId:'w',sessionId:'s',stopRequestId:'k'};
 const complete={...b,stage:'process_stopped',lastError:null,helpersComplete:true,helpers:[{id:'child',outcome:'exited',lastError:null}]};
 assert(stopped(b,complete));assert(stopped(b,{...complete,helpers:[]}));
 for(const field of Object.keys(complete)){const x={...complete};delete x[field];assert(!stopped(b,x),field)}
 for(const patch of [{sessionId:'another'},{stopRequestId:'b'},{runtimeId:'B'},{stage:'already_stopped'},{helpers:null},{helpersComplete:false},{lastError:'x'},
   {helpers:[...complete.helpers,...complete.helpers]},{helpers:[{id:'h',outcome:'exited',lastError:'lost'}]},{helpers:[{id:'h',outcome:'unknown',lastError:null}]}])assert(!stopped(b,{...complete,...patch}));
});

for(const fault of ['gone','expired-grant','target','different-body','weak-ack','failed-status','stale-runtime','nested-veto','success'])
test('C10 original receiver key, admission, history and single effect / '+fault,async t=>{
  const {store,other,peer,i}=setup(t);let owner=true;peer.rejectFirst=true;
  const rules=policy({allowRetry:true,current:()=>owner});
  const invoke=()=>operate(store,i,peer,rules);
  let checks=0;
  peer.before=()=>{
    const states=other.history(i.taskId,30,'receiver_operation_v2').map(r=>r.payload.step);
    assert.equal(states.at(-1),checks++?'retry-admitted':'admitted');
  };
  if(fault==='target')peer.rejectTarget=canonicalHash('other target');
  if(fault==='stale-runtime')peer.before=()=>{peer.runtime='B'};
  const mutate=peer.mutate.bind(peer);
  peer.mutate=async (...args)=>{
    const r=await mutate(...args);
    if(fault==='gone')throw Error('lost response');
    if(fault==='expired-grant')owner=false;
    if(fault==='weak-ack')delete r.proof.effects;
    if(fault==='different-body')r.proof.intent=sample({operationId:'changed'});
    if(fault==='nested-veto')r.proof.error={finish_reason:'safety',message:'stop here'};
    return r;
  };
  if(fault==='failed-status')peer.status=async()=>{throw Error('lost status')};
  const outcome=await invoke();
  const ok=fault==='success';
  assert.equal(outcome.state==='applied',ok);
  assert.equal(peer.calls().length,ok?2:1);
  assert.equal(peer.count(),Number(ok));
  if(ok){
    assert.equal(checks,2);
    assert.deepEqual(other.history(i.taskId,30,'receiver_operation_v2').map(r=>r.payload.step),['prepared','admitted','not-started','retry-admitted','applied']);
    assert.deepEqual(peer.calls().map(c=>c.key),[null,'receipt-dispatch-A']);
    assert.equal(provenOperation(other,i,outcome.result),true);
    assert.equal(matchingReadback(i,(await peer.status(i)).proof,(await peer.status(i)).proof,{marker:'changed'}).state,'unknown');
    await invoke();assert.equal(peer.calls().length,2);
  }else{
    assert.equal(pendingOperations(other).length,1);
    await assert.rejects(operate(other,sample({operationId:'b',dispatchKey:'b',attempt:2}),peer,policy()));
    assert.equal(peer.calls().length,1);
  }
});
test('V2 lost receipt reconciles from separate durable history with no resend or new target',async t=>{
 const {store,other,peer,dir,i}=setup(t);
 peer.afterCommit=()=>{throw Error('reply lost')};
 const r=await operate(store,i,peer,policy());
 assert.equal(r.state,'unknown');assert.equal(peer.count(),1);
 assert.equal(pendingOperations(other)[0].state,'unknown');
 const alt=sample({taskId:'A-002',operationId:'new',dispatchKey:'fresh'},'agent.launch',{...principal,runtimeId:'B'},['other'],resource);
 const peerB=new Peer(dir,{...principal,runtimeId:'B'});
 await assert.rejects(operate(other,alt,peerB,policy()));peerB.close();
 const restart=new Peer(dir);
 try{
  const observed=await operate(other,i,restart,policy({current:()=>false}),true);
  assert.equal(observed.state,'applied');assert.equal(restart.calls().length,1);
  assert.equal(restart.count(),1);assert.deepEqual(pendingOperations(store),[]);
 }finally{restart.close()}
});
test('V2 same-key races never reach a second transport and stale grants cannot settle',async t=>{
 const {store,other,peer,i}=setup(t);
 const gate=Promise.withResolvers(),started=Promise.withResolvers();
 const mutate=peer.mutate.bind(peer);let alive=true;
 peer.mutate=async (...args)=>{started.resolve();await gate.promise;return mutate(...args)};
 const p=operate(store,i,peer,policy({observer:()=>alive}));
 await started.promise;
 const second=await operate(other,i,peer,policy());
 assert.equal(second.state,'unknown');assert.equal(peer.count(),0);
 alive=false;gate.resolve();assert.equal((await p).state,'unknown');
 assert.equal(peer.calls().length,1);
 assert.equal((await operate(other,i,peer,policy(),true)).state,'applied');
 assert.equal(peer.count(),1);
});
test('V2 conflicting original keys, malformed history and foreign capability fail closed',async t=>{
 const {store,peer,i}=setup(t);peer.capability=async()=>({...allow(i),runtimeId:'other'});
 assert.equal((await operate(store,i,peer,policy())).state,'read-only');
 assert.equal(peer.calls().length,0);
 await assert.rejects(operate(store,sample({operationId:'different'}),peer,policy()));
 store.statement("UPDATE events SET payload='{}' WHERE kind='receiver_operation_v2'").run();
 await assert.rejects(operate(store,i,peer,policy()));assert.equal(peer.calls().length,0);
});
test('C16 a later authenticated refusal of the same operation is permanent even after it was observed applied',async t=>{
 const {store,peer,i}=setup(t);
 const first=await operate(store,i,peer,policy());
 assert.equal(first.state,'applied');assert.equal(peer.count(),1);
 const read=peer.status.bind(peer);
 peer.status=async request=>{const r=await read(request);return {...r,proof:{...r.proof,error:{kind:'content_filter',message:'Original explicit refusal'}}}};
 const refused=await operate(store,i,peer,policy(),true);
 assert.deepEqual(refused,{state:'refused',reason:'Original explicit refusal'});
 assert.equal(provenOperation(store,i,first.result),false);
 peer.status=read;
 assert.equal((await operate(store,i,peer,policy(),true)).state,'refused');
 assert.equal(peer.calls().length,1);assert.equal(peer.count(),1);
});
