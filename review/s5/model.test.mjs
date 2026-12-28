import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rig} from './native-peer.mjs';
import {Controller} from '../../outputs/orca-super-agent/controller.mjs';
import {CONTRACT,ENVELOPE,bytesHash,canonicalHash} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {pendingOperations} from '../../outputs/orca-super-agent/operation-journal.mjs';
import {decide} from '../../outputs/orca-super-agent/router.mjs';

function fixture(t,{edit=r=>r,respond='dispatch',gateway=true}={}){
  const f=rig(t,{started:false});
  const config={...f.config,modelBudget:{mode:'enforce',routerUnits:2,taskUnits:20,dailyUnits:100,defaultUnits:1},
    router:{contract:CONTRACT,provider:'synthetic',model:'router',modelVersion:'r1',endpoint:'https://model.invalid/route',
      apiKeyEnv:'UNSET_SYNTHETIC_ONLY',policy:'always',retention:'none',maxCalls:1,maxCostMicros:20,
      accountId:'budget-A',authorizationId:'permit-one',authorizationExpiresAt:Date.now()+300000}};
  const requests=[],original=f.peer.makeResult;
  f.peer.makeResult=(i,key,p)=>{
    if(i.kind!=='model.route')return original(i,key,p);
    const {target,content,argv}=p;
    const {system,input}=JSON.parse(Buffer.from(content).toString('utf8'));
    requests.push({target,content,argv,system,input,i,key});
    const decision=respond==='dispatch'?{...input.defaultDecision,instructions:'Only synthetic work'}:
      {action:'needs_input',phase:'implement',workerId:null,reason:'Manual check',instructions:'Please confirm the target'};
    return edit({protocol:ENVELOPE,source:'provider-operation-history',target,contentSHA256:i.contentSHA256,
      budgetSHA256:i.budgetSHA256,receiverRequestId:key,providerRequestId:'provider-1',
      usage:{inputTokens:11,outputTokens:6,costMicros:7},decision});
  };
  const current=()=>f.store.get(f.task.id);
  const tick=async(peer=gateway?f.peer:null)=>{
    const c=new Controller(config,f.store,f.adapter,{modelReceiver:peer});
    c.start();
    try{await c.tick()}finally{await c.drain();c.close()}
  };
  const events=(kind,id=f.task.id)=>f.store.statement('SELECT payload FROM events WHERE task_id=? AND kind=? ORDER BY seq')
    .all(id,kind).map(r=>JSON.parse(r.payload));
  return {...f,config,requests,current,tick,events,pending:()=>pendingOperations(f.store)};
}
test('Paid routing records one exact request, corroborated usage and a separate Worker dispatch',async t=>{
  const f=fixture(t);await f.tick();
  const row=f.current();
  assert.equal(row.state,'running',JSON.stringify({row,events:f.events('router_error')}));
  assert.equal(row.attempt,1);assert.equal(row.routerIntent,undefined);
  assert.equal(f.requests.length,1);assert.equal(f.peer.count(),2);
  assert.deepEqual(f.peer.actions.map(a=>a.kind),['model.route','worker.start']);
  const {target,system,input,argv,content,i,key}=f.requests[0];
  assert.deepEqual(argv,['model','route','synthetic','router','r1']);
  assert.equal(target.endpointSHA256,bytesHash(f.config.router.endpoint));
  assert.equal(target.retention,'none');assert.equal(target.remainingMicros,20);assert.equal(target.call,1);
  assert.equal(input.goal,f.task.goal);assert(system.length>10);
  assert.equal(bytesHash(content),i.contentSHA256);
  const reserved=f.events('budget_reserved');assert.equal(reserved.length,2);
  assert.equal(canonicalHash(reserved[0]),i.budgetSHA256);
  assert.equal(reserved[0].operationId,target.operationId);assert.equal(reserved[0].units,2);
  const [charge]=f.events('router_usage_v2');
  assert.equal(charge.key,i.operationId);assert.equal(charge.requestSHA256,i.requestSHA256);
  assert.equal(charge.providerRequestId,'provider-1');assert.equal(charge.receiverRequestId,key);
  assert.deepEqual(charge.usage,{inputTokens:11,outputTokens:6,costMicros:7});
  assert.equal(f.events('router_receipt')[0].receiptSHA256,charge.receiptSHA256);
  assert.equal(f.events('router_intent').length,1);assert.deepEqual(f.pending(),[]);
  assert(!JSON.stringify(f.events('router_intent')).includes('UNSET_SYNTHETIC_ONLY'));
});
test('Paid router lost ACK is read back once across controller handoff, never dispatches the stale suggestion',async t=>{
  const f=fixture(t);f.peer.afterCommit=()=>{throw Error('503 lost reply')};
  await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.pending()[0].state,'unknown');
  const original=f.current().routerIntent.key;
  assert.equal(f.peer.count(),1);assert.equal(f.events('router_usage_v2').length,0);
  f.peer.runtime='foreign';await f.tick();
  assert.equal(f.current().routerIntent.key,original);assert.equal(f.events('router_usage_v2').length,0);
  f.peer.runtime='A';await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.current().routerIntent,undefined);
  assert.equal(f.events('router_usage_v2').length,1);assert.equal(f.events('router_reconciled')[0].key,original);
  assert.equal(f.events('router_receipt').length,0);assert.equal(f.current().attempt,0);assert.deepEqual(f.pending(),[]);
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
});
test('Provider 503 before delivery cannot prove nonexecution or unlock an alternative invocation',async t=>{
  const f=fixture(t);f.peer.before=()=>{throw Error('503 temporarily unavailable')};
  await f.tick();assert.equal(f.peer.count(),0);
  const original=f.current().routerIntent.key;
  f.config.router.provider='alternate';
  f.store.change(f.task.id,r=>{r.state='queued';r.version++});
  await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.current().routerIntent.key,original);
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),0);
  assert.deepEqual(f.pending().map(x=>x.state),['unknown']);assert.equal(f.events('budget_reserved').length,1);
});
for(const lost of [false,true])test('C16 typed provider refusal overrides quota and stops, lost ACK '+lost,async t=>{
  const f=fixture(t,{edit:r=>({...r,quota:true,error:{code:'content_filter',message:'Blocked by safety policy Bearer synthetic-test-value'}})});
  if(lost)f.peer.afterCommit=()=>{throw Error('lost')};
  await f.tick();await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.current().detail,'Blocked by safety policy Bearer [redacted]');
  assert.equal(f.pending()[0].state,'refused');assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
  assert.equal(f.events('router_usage_v2').length,0);assert.equal(f.current().attempt,0);
  assert(!JSON.stringify(f.store.history(f.task.id,100)).includes('synthetic-test-value'));
});
for(const [name,edit] of Object.entries({
  'other endpoint':r=>({...r,target:{...r.target,endpointSHA256:canonicalHash('another')}}),
  'other model':r=>({...r,target:{...r.target,modelVersion:'r2'}}),
  'other request':r=>({...r,receiverRequestId:'other'}),
  'only local key':r=>({...r,providerRequestId:r.target.operationId}),
  'different budget':r=>({...r,budgetSHA256:canonicalHash(0)}),
  'different input':r=>({...r,contentSHA256:bytesHash('wrong')}),
  'missing usage':r=>({...r,usage:null}),
  'overcharge':r=>({...r,usage:{...r.usage,costMicros:21}}),
  'negative tokens':r=>({...r,usage:{...r.usage,inputTokens:-1}}),
  'standalone usage':r=>({...r,source:'local-counter'}),
  'different operation':r=>({...r,target:{...r.target,operationId:'other'}}),
  'undeclared fields':r=>({...r,additionalCall:true})
}))test('Qualified model receipt rejects '+name+' without a retry',async t=>{
  const f=fixture(t,{edit});await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.peer.calls().length,1);
  assert.equal(f.peer.count(),1);assert.equal(f.pending()[0].state,'conflict');
  assert.equal(f.events('router_usage_v2').length,0);assert.equal(f.events('router_receipt').length,0);
});
for(const [name,update] of Object.entries({
  'missing paid peer':()=>{},'missing price cap':f=>delete f.config.router.maxCostMicros,
  'missing version':f=>delete f.config.router.modelVersion,'missing retention':f=>delete f.config.router.retention,
  'legacy request':f=>delete f.config.router.contract,'shadow budget':f=>f.config.modelBudget.mode='shadow',
  'missing budget':f=>delete f.config.modelBudget,
  'unexpected URL credentials':f=>f.config.router.endpoint='https://unused:synthetic@model.invalid/',
  'excess query':f=>f.config.router.endpoint='https://model.invalid/?unexpected=true'
}))test('Paid route refuses '+name+' before transport or credential access',async t=>{
  const f=fixture(t,{gateway:name!=='missing paid peer'});update(f);await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.peer.calls().length,0);
  assert.deepEqual(f.events('router_intent'),[]);assert.deepEqual(f.events('budget_reserved'),[]);
});
test('Versioned stand-alone routing cannot construct a provider from environment or endpoint',async t=>{
  const f=fixture(t);
  await assert.rejects(decide({config:f.config,workers:f.config.workers,task:f.task}),/原请求/);
  assert.equal(f.peer.calls().length,0);
});
test('Router policy changes after capability are checked again at admission, no new request after handoff',async t=>{
  const f=fixture(t);
  f.peer.onCapability=()=>{f.config.router.maxCostMicros=1};
  await f.tick();await f.tick();
  assert.equal(f.peer.calls().length,0);assert.equal(f.pending()[0].state,'prepared');
  assert.equal(f.current().state,'needs_input');assert.equal(f.events('budget_reserved').length,1);
});
test('A second task cannot settle an already attributed provider request ID',async t=>{
  const f=fixture(t,{respond:'needs_input'});f.config.router.maxCalls=2;await f.tick();
  assert.equal(f.events('router_usage_v2').length,1);
  const second=f.store.create('Synthetic second task');
  await f.tick();await f.tick();
  assert.equal(f.store.get(second.id).state,'needs_input');assert(f.store.get(second.id).routerIntent);
  assert.equal(f.events('router_usage_v2',second.id).length,0);
  assert.equal(f.store.pendingReceiverOperations().find(r=>r.taskId===second.id)?.state,'unsettled');
  assert.equal(f.events('router_receipt',second.id).length,0);assert.equal(f.events('router_usage_v2').length,1);
  assert.equal(f.peer.calls().length,2);
});
test('Paid call cap persists across separate tasks sharing one authorization',async t=>{
  const f=fixture(t,{respond:'needs_input'});await f.tick();
  const next=f.store.create('A different task with the same payment authorization');
  await f.tick();
  assert.equal(f.store.get(next.id).state,'needs_input');assert.equal(f.peer.calls().length,1);
  assert.equal(f.events('router_intent',next.id).length,0);
});
test('Billing scope cannot change terms under one approval or charge beyond accumulated value',async t=>{
  const f=fixture(t,{respond:'needs_input',edit:r=>({...r,providerRequestId:'provider-'+r.target.call})});
  Object.assign(f.config.router,{maxCalls:4,maxCostMicros:14});await f.tick();
  const second=f.store.create('Synthetic task two');await f.tick();
  assert.equal(f.events('router_usage_v2',second.id).length,1);
  assert.deepEqual(f.requests.map(x=>[x.target.call,x.target.remainingMicros]),[[1,14],[2,7]]);
  const third=f.store.create('Cost cap reached');await f.tick();
  f.config.router.maxCostMicros=1000;
  const fourth=f.store.create('Changed approval limits');await f.tick();
  assert.equal(f.events('router_intent',third.id).length,0);assert.equal(f.events('router_intent',fourth.id).length,0);
  assert.equal(f.peer.calls().length,2);
});
test('An unknown charge holds the billing account across a new task, provider and authorization ID',async t=>{
  const f=fixture(t);f.peer.before=()=>{throw Error('503')};await f.tick();
  const id=f.current().routerIntent.key;
  Object.assign(f.config.router,{authorizationId:'changed',provider:'alternate'});
  const next=f.store.create('Independent task on the same billing account');await f.tick();
  assert.equal(f.events('router_intent',next.id).length,0);
  assert.equal(f.current().routerIntent.key,id);assert.equal(f.peer.calls().length,1);
});
test('Simultaneous requests on a single paid grant cannot reserve the last slot twice',async t=>{
  const f=fixture(t,{respond:'needs_input'});const second=f.store.create('A simultaneous request');
  await f.tick();assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
  for(const k of ['budget_reserved','router_intent','router_usage_v2'])
    assert.equal(f.events(k).length+f.events(k,second.id).length,1);
});
for(const [key,value]of Object.entries({accountId:'',authorizationId:null,authorizationExpiresAt:1}))
  test('Model preflight requires a valid '+key,async t=>{
    const f=fixture(t);f.config.router[key]=value;await f.tick();
    assert.equal(f.current().state,'needs_input');assert.equal(f.peer.calls().length,0);
    assert.equal(f.events('budget_reserved').length,0);
  });
test('Paid call cap persists across changed task versions',async t=>{
  const f=fixture(t,{respond:'needs_input'});await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.events('router_usage_v2').length,1);
  f.store.change(f.task.id,r=>{r.version++;r.state='queued'});
  await f.tick();assert.equal(f.current().state,'needs_input');
  assert.equal(f.peer.calls().length,1);assert.equal(f.events('budget_reserved').length,1);
});
