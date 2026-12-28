import test from 'node:test';import assert from 'node:assert/strict';import{mkdtempSync,rmSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';
import{fixture,result}from'./history-memory-fixture.mjs';import{Store}from'../../outputs/orca-super-agent/controller.mjs';import{pendingOperations,matchingOperation,unresolvedEffects}from'../../outputs/orca-super-agent/operation-journal.mjs';
test('Read snapshot retains all reservations, pending keys, canonical order and exact original proof',t=>{
 const dir=mkdtempSync(join(tmpdir(),'history-memory-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:8}));const f=fixture(join(dir,'queue'),35,31);
 const db=new Store(f.config.dataDir);try{
  const raw=Store.readPendingEffects(f.config),expected=[...f.pending.filter(p=>p.state==='unknown'),...f.pending.filter(p=>p.state!=='unknown')];assert.deepEqual(raw.map(r=>({state:r.state,id:r.taskId})),expected);
  assert.equal(new Set(raw.map(r=>r.operationId)).size,31);assert(raw.every(r=>r.queueScope===f.scope));assert.deepEqual(db.transaction(()=>unresolvedEffects(db,f.scope),{deferred:true}),raw);
  const {i,d}=f.known[0];assert(matchingOperation(db,i,result,d));assert(!matchingOperation(db,i,{marker:'other'},d));assert(!matchingOperation(db,i,result,{...d,revision:2}));
  assert.equal(pendingOperations(db).length,11);
 }finally{db.close()}
});
test('Streamed projection still rejects a broken unrelated historical chain before proving another operation',t=>{
 const dir=mkdtempSync(join(tmpdir(),'history-memory-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:8}));const f=fixture(join(dir,'queue'),25,10),db=new Store(f.config.dataDir);try{
  const {i,d}=f.known[0];assert(matchingOperation(db,i,result,d));db.statement("UPDATE events SET payload=json_set(payload,'$.prior','other') WHERE task_id='closed-24' AND json_extract(payload,'$.step')='applied'").run();
  assert.throws(()=>Store.readPendingEffects(f.config),/停止新请求/);assert.throws(()=>pendingOperations(db),/停止新请求/);assert(!matchingOperation(db,i,result,d));
 }finally{db.close()}
});
