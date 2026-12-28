import test from 'node:test';import assert from 'node:assert/strict';import{rig}from'./native-peer.mjs';import{bytesHash}from'../../outputs/orca-super-agent/contract-v2.mjs';import{workerMarker}from'../../outputs/orca-super-agent/dsh-continuity.mjs';import{boundRun}from'../../outputs/orca-super-agent/native-v2.mjs';
for(const supervised of [false,true])for(const edgeCase of ['edge-minus-one','edge','edge-plus-one','23999','24000','24001']){
 test('F04 V2 DSH exact original input and dispatch marker / '+(supervised?'supervised':'direct')+'/'+edgeCase,async t=>{
  const f=rig(t,{supervised}),args=f.prepare(),prefix=workerMarker(args.task)+'\n',edge=24000-prefix.length,size=({'edge-minus-one':edge-1,edge,'edge-plus-one':edge+1,'23999':23999,'24000':24000,'24001':24001})[edgeCase],prompt='界'.repeat(size),observed=[];
  args.worker={...args.worker,agent:'dsh'};args.prompt=prompt;const before=f.peer.before;
  f.peer.before=(i,p)=>{before(i,p);const exact=prefix+prompt;assert.equal(Buffer.from(p.content).toString('utf8'),exact);assert.equal(i.contentSHA256,bytesHash(exact));
    if(supervised)assert(p.argv.includes('--spec-file'));else assert.equal(p.argv.find(a=>a.startsWith('--prompt='))?.slice(9),exact);observed.push(exact.length);};
  if(size===24001){await assert.rejects(f.adapter.launch(args),{code:'invalid_argument'});assert.equal(observed.length,0);assert.equal(f.peer.count(),0);assert.equal(f.peer.calls().length,0);return;}
  const run=await f.adapter.launch(args);assert(boundRun(f.store,run));assert.equal(f.peer.count(),1);assert.equal(f.peer.calls().length,1);assert.deepEqual(observed,[prefix.length+size]);assert.equal(run.receiverIntent.contentSHA256,bytesHash(prefix+prompt));
 });
}
