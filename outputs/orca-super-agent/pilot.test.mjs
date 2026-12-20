import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Controller, Store } from './controller.mjs';

const workers = ['a', 'b', 'c'].map(id => ({ id, family:id, agent:'fixture', roles:['investigate','implement','verify'] }));
const base = { maxParallel:2, maxAttempts:8, workers, staleMs:60000 };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'pilot-'));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, {recursive:true, force:true}); });
  return store;
}

test('dispatch intent is durable before side effects, ambiguous supervised exits never relaunch', async t => {
  const store = fixture(t);
  const { id } = store.create('test receipt', {requestId:'retry-123'});
  store.change(id,{acceptance:[{id:'C1',text:'must remain'}]});
  for (const acceptance of [null, [], [{id:'C1',text:'replaced'}]]) {
    assert.throws(() => store.change(id,{acceptance}), /Frozen/);
  }
  let launches = 0;
  const executor = {
    async launch({task}) {
      launches++;
      assert.equal(store.history(id,1,'dispatch_intent')[0].payload.dispatchKey,task.intent.dispatchKey);
      throw new Error('timeout');
    },
    async recover() { return {}; },
    async inspect() { return {state:'idle'}; }
  };
  for (let i=0;i<5;i++) {
    const c = new Controller(base,store,executor);
    c.start();
    await c.tick();
    c.close();
    if (i===1) {
      assert.equal(store.get(id).state,'attention');
      executor.recover = async () => ({kind:'supervised',taskId:id,version:1,attempt:1,dispatchId:'original'});
    }
  }
  assert.equal(launches,1);
  assert.equal(store.get(id).state,'report_pending');
  assert.equal(store.get(id).run.dispatchId,'original');
  assert.equal(store.history(id,9,'launch_recovered').length,1);
});

import { teamSize } from './task-plan.mjs';
import { applyDependency, dependencyProposal } from './collaboration.mjs';

test('24 independent goals retain their exact criteria; costly or conflicting teams shrink', async t => {
  const store = fixture(t);
  const teamPlanning = {enabled:true};
  for (let i=0;i<24;i++) {
    const clauses = ['检查 module'+i+'.js 的输入','核对 page'+i+'.html 的布局'];
    const parent = store.create('分别'+clauses.join('；'));
    assert.deepEqual(parent.childIds.map(id=>store.get(id).acceptance[0].text),clauses);
    const [a,b] = parent.childIds;
    const proposal = dependencyProposal({outcome:'blocked',collaboration:{criterionId:'C1',reason:'need evidence'}});
    store.change(a,task=>applyDependency(store,task,proposal,teamPlanning));
    const assistant = store.get(store.get(a).dependencies[0]);
    assert.equal(assistant.readOnly,true);
    assert.deepEqual(assistant.acceptance,store.get(a).acceptance);
    store.change(b,task=>applyDependency(store,task,{taskId:a},teamPlanning));
    store.change(a,task=>applyDependency(store,task,proposal,teamPlanning));
    assert.equal(store.get(parent.id).replans,2);
    assert.equal(store.get(a).state,'needs_input');
    assert.equal(store.get(parent.id).childIds.length,3);
  }
  assert.equal(store.create('分别检查 a.js；核对 a.js').childIds,undefined);
  assert.equal(teamSize([{durationMs:8},{durationMs:10}],8),1);
  assert.equal(teamSize([{durationMs:8},{durationMs:10}],7),2);
  assert.equal(teamSize([{durationMs:8,writes:['A']},{durationMs:10,writes:['a']}],1),1);
});

test('automatic planning applies actual seat limit while keeping independent groups running',async t=>{
  const store=fixture(t), calls=[];
  for(let i=0;i<2;i++) store.create('分别检查 a.js；核对 b.css');
  const c=new Controller({...base,maxParallel:4,teamPlanning:{enabled:true,overheadMs:65000}},
    store,{async launch({task}){calls.push(task.parentId);return {sessionId:task.id};}});
  c.start(); await c.tick(); c.close();
  assert.deepEqual(calls.sort(),['A-001','A-002']);
});

import { experienceKey, recallRepair } from './self-heal.mjs';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Approvals } from './approvals.mjs';

test('generated property catches old behavior, checks repair, rejects unrelated incidents and changed patches',async t=>{
  const store=fixture(t);
  const root=mkdtempSync(join(tmpdir(),'oracle-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=NUL','-c','commit.gpgsign=false',...args],
    {cwd:root,encoding:'utf8'}).trim();
  git('init','-q');
  const write=(name,body)=>writeFileSync(join(root,name),body);
  write('inc.mjs','export const inc=x=>x;\n');
  write('inc.test.mjs',"import assert from 'node:assert/strict';import {inc} from './inc.mjs';assert.equal(inc(1),2);");
  git('add','.');
  git('-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','-qm','baseline');
  const commit=git('rev-parse','HEAD');
  mkdirSync(join(root,'work'));
  const patch=['diff --git a/inc.mjs b/inc.mjs','--- a/inc.mjs','+++ b/inc.mjs','@@ -1 +1 @@',
    '-export const inc=x=>x;','+export const inc=x=>x+1;',''].join('\n');
  write('work/adapter.mjs','export const repair=()=>'+JSON.stringify(patch)+';export const review=()=>({approved:true,details:"inspected"})');
  const profile={revision:1,test:'inc.test.mjs',sourcePaths:['inc.mjs'],regression:['inc.test.mjs'],risk:'high',
    property:{module:'inc.mjs',export:'inc',cases:[10,-1,0,1].map(x=>({args:[x],expected:x+1}))}};
  const config={projectPath:root,approvals:true,selfHeal:{enabled:true,adapter:'work/adapter.mjs',
    repair:{family:'a'},review:{family:'b'},profiles:{p:profile}}};
  const c=new Controller(config,store,null);
  const failure={kind:'ci',profile:'p',commit};
  const result=await c.selfHealFailure(failure);
  assert.equal(result.status,'pending',result.reason);
  assert.equal(JSON.parse(readFileSync(join(result.directory,'property-after.json'))).code,0);
  const key=experienceKey(profile,failure);
  assert.ok(recallRepair(store,key,commit));
  for(const changed of [{revision:2},{test:'other.mjs'},{sourcePaths:['other.mjs']}])
    assert.equal(recallRepair(store,experienceKey({...profile,...changed},failure),commit),null);
  assert.equal((await c.selfHealFailure(failure)).reused,true);
  assert.equal(readFileSync(join(root,'inc.mjs'),'utf8').trim(),'export const inc=x=>x;');
  const task=store.create('repair');
  const a=new Approvals(store,config);
  const card=a.register({id:'patch',taskId:task.id,version:1,kind:'self_heal_apply',status:'pending',
    directory:result.directory,patchHash:result.patchHash},task,'review');
  assert.equal(a.snapshot().approvals[0].card.id,card.id);
  writeFileSync(join(result.directory,'repair.patch'),'changed');
  assert.throws(()=>a.decide(card.id,'approve'),/补丁/);
  assert.equal(a.decide(card.id,'reject').status,'rejected');
});

import { budgetQuote, normalizeBudget, providerUsage } from './quota.mjs';

test('root budget is atomic across siblings, holds review reserve, and supports shadow routing',async t=>{
  const store=fixture(t);
  const modelBudget={dailyUnits:20,taskUnits:10,rootUnits:5,defaultUnits:3,workerUnits:{verify:1}};
  const parent=store.create('分别检查 a.js；核对 b.css');
  const launches=[];
  const c=new Controller({...base,modelBudget},store,{async launch({task}){
    launches.push(task.id);return {sessionId:task.id};
  }});
  c.start(); await c.tick(); c.close();
  assert.equal(launches.length,1);
  const quote=(phase,budget=modelBudget)=>budgetQuote(store,budget,parent.childIds[1],{id:'verify'},'low',new Date(),phase);
  assert.equal(quote('verify').root,3);
  store.event(parent.childIds[0],'budget_reserved',{units:1});
  assert.equal(quote('verify').blocked,false);
  assert.equal(quote('implement').blocked,true);
  const shadow=quote('implement',{...modelBudget,mode:'shadow'});
  assert.ok(shadow.wouldBlock && !shadow.blocked);
  assert.throws(()=>normalizeBudget({...modelBudget,reviewPercent:100}));
  assert.deepEqual(providerUsage({inputTokens:3,outputTokens:-1,text:'private'}),{inputTokens:3});
  const before=Date.now();
  c.pauseProvider('gemini',2000);
  const until=store.statement("SELECT until_ms FROM quota_pauses WHERE provider='gemini'").get().until_ms;
  assert.ok(until>=before+2000 && until<=Date.now()+2000);
  assert.equal(store.quotaPaused('a'),false);
});

test('paid router is optional, reserved once, decisions retain original criteria',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
    action:'dispatch',phase:'investigate',workerId:'b',reason:'qualified'})}}]})));
  for (const routerUnits of [undefined,1]){
    const store=fixture(t);
    const task=store.create('检查接口');
    const c=new Controller({...base,router:{endpoint:'http://127.0.0.1:9999/v1/chat/completions',model:'fixture'},
      modelBudget:{dailyUnits:10,taskUnits:10,routerUnits,defaultUnits:1}},store,{async launch(){return {sessionId:'id'};}});
    c.start(); await c.tick(); c.close();
    assert.equal(fetch.mock.callCount(),routerUnits??0);
    assert.equal(store.get(task.id).acceptance,task.acceptance);
    assert.equal(store.history(task.id,5,'budget_reserved').length,routerUnits?2:1);
    assert.equal(store.history(task.id,1,'decision')[0].payload.source,routerUnits?'model':'local');
  }
});

test('an old client sees its original event stream while receipts and usage survive reopen',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ledger-'));
  let store=new Store(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const {id}=store.create('核对输入');
  const c=new Controller(base,store,{
    async launch(){return {dispatchId:'first',worktreeId:'original'};},
    async inspect(){return {state:'idle',usage:{inputTokens:27,privateText:'exclude'},
      report:{taskId:id,version:1,attempt:1,outcome:'blocked',summary:'test',question:'which?' }};}
  });
  c.start();await c.tick();await c.observe(store.get(id));c.close();store.close();
  store=new Store(dir);
  const task=store.get(id);
  store.settleDispatch(task,'failed',{inputTokens:1000});
  const [{intent,receipt,usage}]=store.audit(id);
  assert.equal(receipt.dispatchId,'first');
  assert.equal(receipt.worktreeId,'original');
  assert.equal(usage.dispatchKey,intent.dispatchKey);
  assert.deepEqual(usage.usage,{inputTokens:27});
  assert.equal(usage.outcome,'blocked');
  assert.equal(store.history(id).some(e=>e.kind==='dispatch_intent'||e.kind==='dispatch_usage'),false);
  assert.equal(task.intent,undefined);
  assert.equal(store.history(id,1,'dispatch_usage')[0].payload.dispatchKey,intent.dispatchKey);
});
