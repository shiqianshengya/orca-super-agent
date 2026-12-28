import assert from 'node:assert/strict';import test from 'node:test';import {join} from 'node:path';import {tmpdir} from 'node:os';import {mkdtempSync,rmSync} from 'node:fs';import {createECDH,randomBytes} from 'node:crypto';
import {Store,Controller} from '../outputs/orca-super-agent/controller.mjs';import {fixture as mobile} from '../mobile/test/fixture.mjs';
for(const kind of ['lost','refusal','handoff','http-text','http-secret']){
test('S3 external model '+kind+' does not launch another model or worker',async t=>{
 const root=mkdtempSync(join(tmpdir(),'router-synthetic-')),db=new Store(root);
 const cfg={projectPath:root,dataDir:root,repoId:'fixture',maxAttempts:3,maxParallel:1,staleMs:60000,workers:[{id:'writer',agent:'fixture',family:'synthetic',roles:['any']}],router:{endpoint:'https://model.invalid/never',model:'synthetic',policy:'always'}};
 let sent=0,workers=0;
 const ex={async launch(){workers++;throw Error('unexpected worker')}};
 const task=db.create('Update one synthetic file');const c=new Controller(cfg,db,ex);c.start();let next;let seen;
 t.after(()=>{next?.close();c.close();db.close();rmSync(root,{recursive:true,force:true,maxRetries:5})});
 t.mock.method(globalThis,'fetch',async()=>{
  sent++;seen=db.get(task.id).routerIntent;
  if(kind==='handoff'){await new Promise(r=>setImmediate(r));c.close();next??=new Controller(cfg,db,ex);next.start()}
  if(kind==='http-text')return new Response('Safety policy blocked this request.',{status:403});
  if(kind==='http-secret')return new Response('Safety policy blocked it. Bearer synthetic-token',{status:403});
  if(kind==='refusal')return {ok:true,json:async()=>({choices:[{finish_reason:'content_filter',message:{refusal:'Safety policy declined this synthetic request.'}}]})};
  throw Error('lost after provider accepted');
 });
 await c.tick().catch(()=>{});if(!next){c.close();next=new Controller(cfg,db,ex);next.start()}
 await next.tick().catch(()=>{});
 assert.equal(workers,0);assert.equal(sent,1);assert.ok(seen?.key);assert.equal(db.get(task.id).routerIntent?.key,seen.key);assert.equal(db.get(task.id).state,'needs_input');
 if(kind==='http-text')assert.equal(db.get(task.id).detail,'Safety policy blocked this request.');
 if(kind==='http-secret')assert.equal(db.get(task.id).detail,'Safety policy blocked it. Bearer [redacted]');
 if(kind==='refusal')assert.match(db.get(task.id).detail,/Safety policy declined this synthetic request\./);
});
}
for(const outcome of ['timeout','503'])test('S3 push '+outcome+' freezes original endpoint and preserves in-app notice',async t=>{
 let sends=0;const f=await mobile(t,{pushIntervalMs:0,fetchImpl:async()=>{sends++;if(outcome==='timeout')throw Error('receiver accepted, response lost');return {ok:false,status:503}}});
 const token=await f.pair(),url='https://push.example.invalid/unknown',sub={endpoint:url,keys:{p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
 assert.equal((await f.api({op:'push_subscribe',subscription:sub},token)).status,200);
 const {id}=f.store.create('synthetic notice');f.store.change(id,{state:'completed'});
 assert.equal((await f.service.dispatchPush()).sent,0);await f.service.dispatchPush();assert.equal(sends,1);
 assert.ok(f.queue.request({op:'notifications'}).items.some(n=>n.taskId===id));
 const rows=f.store.statement('SELECT state FROM mobile_push_attempts').all();assert.deepEqual(rows.map(r=>r.state),['unknown']);
});

import {connectQueue} from '../mobile/queue.mjs';
test('S3 durable push admission survives reopen, endpoint rotation and revocation',async t=>{
 const f=await mobile(t,{pushIntervalMs:0,fetchImpl:async()=>{throw Error('transport must not run')}}),token=await f.pair();
 const origin='https://push.example.invalid/',sub={endpoint:origin+'first',keys:{p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
 await f.api({op:'push_subscribe',subscription:sub},token);const {id}=f.store.create('synthetic');f.store.change(id,{state:'completed'});f.queue.syncNotifications();
 const note=f.queue.request({op:'notifications'}).items.find(n=>n.taskId===id);const registered=f.queue.pushSubscriptions()[0];
 const key=f.queue.reservePush(registered,note.id);assert.ok(key);
 const reader=await connectQueue(f.root,{pushHosts:new Set(['push.example.invalid'])});
 try{
  assert.equal(reader.reservePush(registered,note.id),null);
  if(process.platform==='win32'){const alias=await connectQueue(f.root.toUpperCase(),{pushHosts:new Set(['push.example.invalid'])});try{assert.equal(alias.reservePush(registered,note.id),null)}finally{alias.close()}}
  await f.api({op:'push_unsubscribe',endpoint:registered.endpoint},token);assert.equal(reader.reservePush(registered,'other'),null);
  await f.api({op:'push_subscribe',subscription:{...sub,endpoint:origin+'replacement'}},token);
  assert.equal(reader.reservePush(reader.pushSubscriptions()[0],note.id),null);
  reader.settlePush(key,'unknown');assert.equal(reader.reservePush(reader.pushSubscriptions()[0],note.id),null);
 }finally{reader.close()}
});

import {providerRefusalText} from '../outputs/orca-super-agent/control-flow.mjs';
test('S3 CLI refusal after log prefix survives, unrelated lines and secrets stay out',()=>{assert.equal(providerRefusalText('progress line\n[stderr] user sensitive words detected: fixture\nfinished'),'[stderr] user sensitive words detected: fixture');assert.equal(providerRefusalText('ordinary diagnostics'),undefined)});
for(const variant of ['object-refusal','empty-refusal','structured-code','plain-secret'])test('S3 structured refusal dominates valid routing payload: '+variant,async t=>{
 const root=mkdtempSync(join(tmpdir(),'s3-provider-')),db=new Store(root),key='synthetic-credential-test-43213',old=process.env.S3_TEST_MODEL_KEY;process.env.S3_TEST_MODEL_KEY=key;
 const config={projectPath:root,dataDir:root,maxParallel:1,maxAttempts:2,staleMs:60000,workers:[{id:'writer',agent:'fixture',roles:['any']}],router:{endpoint:'https://model.invalid/mock',model:'synthetic',policy:'always',apiKeyEnv:'S3_TEST_MODEL_KEY'}};
 let calls=0,workers=0;const c=new Controller(config,db,{async launch(){workers++;throw Error('unexpected worker')}});c.start();t.after(()=>{c.close();db.close();rmSync(root,{recursive:true,force:true,maxRetries:5});if(old==null)delete process.env.S3_TEST_MODEL_KEY;else process.env.S3_TEST_MODEL_KEY=old});
 const goal=db.create('Update one synthetic file');t.mock.method(globalThis,'fetch',async(_url,req)=>{
  calls++;const d=JSON.parse(JSON.parse(req.body).messages[1].content).defaultDecision;const content=JSON.stringify({...d,reason:'valid fixture decision'});const choice={message:{content},finish_reason:'stop'};
  let data={choices:[choice]};
  if(variant==='object-refusal')choice.message.refusal={private:'not displayable'};
  if(variant==='empty-refusal'){choice.message.refusal='';choice.finish_reason='content_filter'}
  if(variant==='structured-code')data.error={code:'content_policy_violation'};
  if(variant==='plain-secret')choice.message.content='user sensitive words detected: fixture '+key;
  return new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
 });
 await c.tick();await c.tick();const row=db.get(goal.id);assert.equal(calls,1);assert.equal(workers,0);assert.equal(row.state,'needs_input');assert.ok(row.routerIntent?.key);assert.ok(!row.detail.includes(key));assert.match(row.detail,/拒绝|sensitive words/);
});
