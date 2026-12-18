import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './fixture.mjs';

test('owner must retype exact target; manual result stays distinct and is idempotent',async t=>{
  const f=await fixture(t,{}, {enabled:true,ttlMs:60000});
  const token=await f.pair();
  const {id}=f.store.change(f.store.create('cleanup demo').id,{state:'needs_input'});
  assert.throws(()=>f.cards.prepareManual(id,1,'destructive_write','demo'),/备份/);
  const pending=f.cards.prepareManual(id,1,'destructive_write','demo',{backup:'a'.repeat(64),description:'one fixture'});
  const {body:{card}}=await f.api({op:'detail',id},token);
  assert.ok(card.confirmTarget);
  const q={op:'decide',id,version:1,cardId:card.id,fingerprint:card.fingerprint,decision:'approve'};
  for (const confirmation of [undefined,'demo2','demo ']) assert.notEqual((await f.api({...q,confirmation},token)).status,200);
  assert.equal((await f.api({...q,confirmation:'demo'},token)).status,200);
  assert.equal(f.cards.get(pending.id).execution,undefined);
  const record=status=>f.cards.recordExecution(card.id,status,'c'.repeat(64));
  record('unknown');
  assert.equal(f.store.get(id).state,'needs_input');
  assert.deepEqual(record('applied'),record('applied'));
  assert.throws(()=>record('failed'),/终态/);
  assert.equal(f.store.history(id,10,'manual_execution_recorded').length,2);
  assert.equal(f.launches.length,0);
});

test('expired, changed-policy and retargeted approvals cannot execute',async t=>{
  const f=await fixture(t,{}, {enabled:true,ttlMs:60000});
  const {id}=f.store.change(f.store.create('test').id,{state:'needs_input'});
  const card=f.cards.prepareManual(id,1,'deploy','fixture');
  for(const patch of [{target:'elsewhere'},{expiresAt:0}]) {
    f.cards.put({...card,...patch});
    assert.throws(()=>f.cards.decide(card.id,'approve'),/旧批准/);
  }
  f.cards.put(card);
  f.config.actionPolicy={mode:'enforce',version:'new',rules:{deploy:'deny'}};
  assert.throws(()=>f.cards.decide(card.id,'approve'),/旧批准/);
  assert.equal(f.cards.decide(card.id,'reject').status,'rejected');
});
