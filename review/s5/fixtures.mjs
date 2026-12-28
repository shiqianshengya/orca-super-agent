// Test inputs only, in a disposable Git archive. L0 never imports this file.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
export const hash=b=>createHash('sha256').update(b).digest('hex');
const inserts={
 "outputs/orca-super-agent/acceptance.test.mjs": [
  [
   483,
   63,
   "",
   ",runtimeId:'fresh-runtime'"
  ],
  [
   501,
   54,
   "",
   ",_meta:{runtimeId:'fresh-runtime'}"
  ]
 ],
 "outputs/orca-super-agent/dsh-continuity.test.mjs": [
  [
   206,
   78,
   "",
   ",_meta:{runtimeId:'fresh-runtime'}"
  ]
 ],
 "outputs/orca-super-agent/orca-recovery.test.mjs": [
  [
   19,
   89,
   "",
   ",_meta:{runtimeId:'fresh-runtime'}"
  ],
  [
   199,
   36,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   219,
   36,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   229,
   29,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   241,
   36,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   266,
   36,
   "",
   "runtimeId:'fresh-runtime',"
  ]
 ],
 "outputs/orca-super-agent/worker-failure.test.mjs": [
  [
   18,
   21,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   502,
   16,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   795,
   30,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   865,
   18,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   931,
   18,
   "",
   "runtimeId:'fresh-runtime',"
  ],
  [
   1057,
   18,
   "",
   "runtimeId:'fresh-runtime',"
  ]
 ],
 "review/s3-control.test.mjs": [
  [
   62,
   193,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   68,
   29,
   "",
   "args[1]==='worker-show'?{dispatch:{id:'disp'},worker:{dispatchId:'disp'}}:"
  ],
  [
   69,
   30,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   82,
   237,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   109,
   308,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   114,
   30,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   152,
   186,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   169,
   135,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   180,
   190,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   197,
   146,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   215,
   193,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   245,
   150,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   261,
   30,
   "",
   "runtimeId:'generation-2',"
  ],
  [
   268,
   30,
   "",
   "runtimeId:'generation-2',"
  ]
 ]
};
const edits={
 'mobile/test/fixture.mjs':[
  ["cards.put({taskId:a.id,id:'review-123'", "store.transaction(()=>cards.register({taskId:a.id,id:'review-123'"],
  ["expected:'b'.repeat(40),description:'1 file changed'})","expected:'b'.repeat(40),method:'fast-forward',description:'1 file changed'},a,'合成桌面审批'))"]
 ],
 'outputs/orca-super-agent/invariants.test.mjs':[
  ["const readers = [new Approvals(store, {}), new Approvals(other, {})];",
    "const readers = [new Approvals(store,{projectPath:process.cwd()}),new Approvals(other,{projectPath:process.cwd()})];"],
  ['    readers[0].put(card);', `    store.transaction(()=>readers[0].register({...card,source:'a'.repeat(40),expected:kind==='merge'?'b'.repeat(40):null,
      target:kind==='handoff'?'refs/heads/super-agent/accepted/'+id.toLowerCase()+'-v1':'refs/heads/contract-'+id,method:kind==='merge'?'fast-forward':undefined},store.get(id),'合成桌面审批'));`]
 ],
 'outputs/orca-super-agent/nodes.test.mjs':[
  ["sites[id]={id,coordinator:'desk',keyFile,trusted,", "sites[id]={id,queueScope:store.queueIdentity(),contract:'node-lease/v2',authorityEpoch:1,coordinator:'desk',keyFile,trusted,"],
  ['  const packet=issue();','  cfg.ttlMs=5000; const packet=issue();delete cfg.ttlMs;'],
  ['  store.change(task.id,current=>{current.nodeLease.until=0;});',
    "  await new Promise(resolve=>setTimeout(resolve,Math.max(0,packet.body.until-Date.now()+5)));"]
 ]
};
export const fixtures=[...Object.keys(inserts),...Object.keys(edits)];
export function adapt(path,input){
 const original=input.replaceAll('\r\n','\n');
 const lines=original.split('\n');
 for(const [line,pos,removed,extra] of inserts[path]??[]){
   assert.equal(removed,'');
   assert(!lines[line-1].includes('assert.'));
   lines[line-1]=lines[line-1].slice(0,pos)+extra+lines[line-1].slice(pos);
 }
 let text=lines.join('\n');
 for(const [before,after]of edits[path]??[]){
   assert.equal(text.split(before).length,2,path+': missing or ambiguous fixture edit');
   text=text.replace(before,()=>after);
 }
 const assertions=s=>s.split('\n').filter(l=>/\bassert\b/.test(l));
 assert.deepEqual(assertions(text),assertions(original));
 assert.notEqual(text,original);
 return {text,record:{path,sourceSHA256:hash(input),derivedSHA256:hash(text),assertionLines:assertions(original).length,
   insertions:inserts[path],edits:edits[path]}};
}
