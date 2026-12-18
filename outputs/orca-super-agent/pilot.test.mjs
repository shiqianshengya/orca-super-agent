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
