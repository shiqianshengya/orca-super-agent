import test from 'node:test';import assert from'node:assert/strict';import{mkdtempSync,mkdirSync,writeFileSync,rmSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{Store}from'./controller.mjs';import{Approvals}from'./approvals.mjs';
function setup(t,policy){
 const root=mkdtempSync(join(tmpdir(),'delivery-history-')),config={dataDir:join(root,'queue'),projectPath:join(root,'project'),configPath:join(root,'project.json'),mode:'orca',approvals:true};mkdirSync(config.projectPath);writeFileSync(config.configPath,JSON.stringify(config));const store=new Store(config.dataDir),cards=new Approvals(store,config);t.after(()=>{store.close();rmSync(root,{recursive:true,force:true,maxRetries:10})});
 if(policy)writeFileSync(join(root,'delivery-policy.json'),JSON.stringify({schema:1,mode:'delivery',project:config.projectPath,queue:config.dataDir,afterEvent:0}));
 const complete=goal=>{const task=store.create(goal);store.change(task.id,{state:'completed',worktreePath:config.projectPath,result:{version:task.version,summary:'Synthetic local delivery fixture'}});return store.get(task.id)};
 return {store,cards,complete};
}
test('Requested handoff cannot be accepted as delivered while original action is absent',t=>{
 const {store,cards,complete}=setup(t,true),task=complete('完成后创建本地交接分支');let err=null;try{cards.review(task.id,task.version)}catch(e){err=e}
 assert.equal(store.history(task.id,100,'human_review_accepted').length,0);
 assert.match(err?.message??'',/交付流程尚未完成/);
 assert.equal(cards.byTask(task.id,task.version,'review')??null,null);
 assert.equal(store.get(task.id).state,'completed');
});
test('Completed synthetic result without requested handoff keeps idempotent review',t=>{
 const {store,cards,complete}=setup(t,true),task=complete('检查合成静态文档');const first=cards.review(task.id,task.version);assert.equal(first.status,'accepted');assert.deepEqual(cards.review(task.id,task.version),first);assert.equal(store.history(task.id,100,'human_review_accepted').length,1);
});
