import test from'node:test';import assert from'node:assert/strict';import{mkdtempSync,rmSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{Store,Controller}from'./controller.mjs';
test('Real dispatcher tick with an eligible queue does not materialize the entire history twice',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'dispatch-history-')),store=new Store(dir),config={dataDir:dir,maxParallel:0,maxAttempts:8,staleMs:60000,workers:[]},calls=[];const dummy={async launch(){calls.push('launch');throw Error('zero local slots must not invoke an adapter')},async inspect(){calls.push('inspect');throw Error('no original run exists')}},c=new Controller(config,store,dummy);
 t.after(()=>{c.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:10})});for(let k=0;k<80;k++){const x=store.create('Synthetic closed '+k);store.change(x.id,task=>{task.state='completed';task.result={version:x.version,summary:'Synthetic result'}});}const ready=store.create('Synthetic queue candidate'),list=store.list.bind(store),wide=[];
 store.list=(...args)=>{const rows=list(...args);if(args.length===0)wide.push(rows.length);return rows;};c.start();await c.tick();
 assert(wide.length<=1,JSON.stringify(wide));
 assert.deepEqual(calls,[]);assert.equal(store.get(ready.id).state,'queued');assert.equal(list().length,81);
});
