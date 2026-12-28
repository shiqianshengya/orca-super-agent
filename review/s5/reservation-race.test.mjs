import test from'node:test';import assert from'node:assert/strict';import{mkdtempSync,rmSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';import{Store}from'../../outputs/orca-super-agent/controller.mjs';import{fixture}from'./history-memory-fixture.mjs';import{Peer,sample,policy,allow}from'./peer.mjs';import{operate,pendingOperations}from'../../outputs/orca-super-agent/operation-journal.mjs';
test('Duplicate unissued reservation key on unrelated tasks freezes original read-only projection',t=>{
 const dir=mkdtempSync(join(tmpdir(),'duplicate-pins-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:8}));const f=fixture(join(dir,'queue'),2,12),db=new Store(f.config.dataDir);try{assert.equal(Store.readPendingEffects(f.config).length,12);
 const get=id=>JSON.parse(db.statement('SELECT data FROM tasks WHERE id=?').get(id).data),a=get('pending-0002'),b=get('pending-0008');assert(a.routerIntent&&b.routerIntent);assert.notEqual(a.routerIntent.key,b.routerIntent.key);b.routerIntent.key=a.routerIntent.key;b.routerIntent.target.operationId=a.routerIntent.key;assert.equal(db.statement('UPDATE tasks SET data=? WHERE id=?').run(JSON.stringify(b),b.id).changes,1);
 assert.throws(()=>Store.readPendingEffects(f.config),/停止新请求/);
 assert.equal(get(a.id).routerIntent.key,get(b.id).routerIntent.key);
 }finally{db.close()}
});
for(const branch of ['capability-refused','capability-approved','observer-revoked'])test('Current original refusal wins while retry capability is pending / '+branch,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'retry-capability-veto-')),db=new Store(dir),other=new Store(dir),peer=new Peer(dir),i=sample();peer.rejectFirst=true;
 t.after(()=>{db.close();other.close();peer.close();rmSync(dir,{recursive:true,force:true,maxRetries:8});});let evidence,checks=0,observer=true;const read=peer.status.bind(peer),veto={state:'refused',reason:'Stop original while waiting for retry capability.'};
 peer.capability=async req=>{checks++;if(checks===2){const raw=await read(req);const r={...raw,proof:{...raw.proof,revision:2,error:{kind:'content_filter',message:veto.reason}}};peer.status=async()=>r;evidence=await operate(other,i,peer,policy(),true);assert.deepEqual(evidence,veto);if(branch==='observer-revoked')observer=false;return branch==='capability-approved'?allow(req):null;}return allow(req);};
 const result=await operate(db,i,peer,policy({allowRetry:true,observer:()=>observer}));assert.deepEqual(result,branch==='observer-revoked'?{state:'unknown',reason:'observer-revoked'}:veto);
 assert.equal(peer.calls().length,1);assert.equal(peer.count(),0);assert.equal(checks,2);assert.deepEqual(pendingOperations(other).map(x=>[x.state,x.reason]),[['refused',veto.reason]]);
});
