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
