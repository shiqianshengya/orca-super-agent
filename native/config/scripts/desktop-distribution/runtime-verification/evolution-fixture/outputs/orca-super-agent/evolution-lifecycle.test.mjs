import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const base=process.env.ORCA_LIFECYCLE_BASE;
const mod=(n)=>base?pathToFileURL(join(base,n)).href:new URL(n,import.meta.url).href;
const {Store,Controller}=await import(mod('controller.mjs'));
const {evolutionStatus}=await import(mod('evolution.mjs'));
const hash=(v)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const opt={enabled:true,repairLifecycle:true,batchSize:128,maxTickMs:50,minSignals:2};
test('actual controller isolated patch and property failure yield durable read-only L3 candidate; original remains unchanged',async t=>{
 const root=mkdtempSync(join(tmpdir(),'orca-real-l3-'));
 let store,controller;
 t.after(()=>{try{controller?.close()}finally{store?.close();rmSync(root,{recursive:true,force:true,maxRetries:8})}});
 const git=(...args)=>execFileSync('git',['-c','commit.gpgsign=false','-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),...args],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
 const write=(name,content)=>writeFileSync(join(root,name),content);
 git('init','-q');write('.gitignore','/work/\n');write('answer.mjs','export function answer(n){return n+1}\n');
 write('answer.test.mjs',"import test from 'node:test';import assert from 'node:assert/strict';import {answer} from './answer.mjs';test('original defect',()=>assert.equal(answer(5),7));\n");
 write('extra.test.mjs',"import test from 'node:test';test('other regression',()=>{});\n");
 git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');const original=git('rev-parse','HEAD');
 mkdirSync(join(root,'work'));mkdirSync(join(root,'work','state'));
 write('work/adapter.mjs',[
 "export function repair(){return ['diff --git a/answer.mjs b/answer.mjs','--- a/answer.mjs','+++ b/answer.mjs','@@ -1 +1 @@','-export function answer(n){return n+1}','+export function answer(n){return n+2}',''].join('\\n')}",
 "export function review({patch}){return {approved:patch.includes('n+2'),details:'fixture reviewed exact patch'}}"
 ].join('\n'));
 const settings={projectPath:root,dataDir:join(root,'work','state'),mode:'orca',pollMs:1000,staleMs:60000,maxParallel:1,maxAttempts:2,workers:[],evolution:opt,
 selfHeal:{enabled:true,adapter:'work/adapter.mjs',repair:{family:'fixture-repair'},review:{family:'fixture-review'},profiles:{answer:{test:'answer.test.mjs',regression:['answer.test.mjs','extra.test.mjs'],sourcePaths:['answer.mjs'],risk:'high',property:{module:'answer.mjs',export:'answer',cases:[{args:[0],expected:2},{args:[5],expected:7}]}}}}};
 store=new Store(settings.dataDir);controller=new Controller(settings,store,{async launch(){throw Error('not authorized')},async inspect(){throw Error('not authorized')}});controller.start();
 const result=await controller.selfHealFailure({kind:'ci',profile:'answer',commit:original,signalId:'real-fixture1'});
 assert.equal(result.status,'pending',result.reason);
 assert(result.validation,'real prior source lacked exact validation evidence');
 const read=(n)=>JSON.parse(readFileSync(join(result.directory,n+'.json'),'utf8'));
 assert.equal(result.validation.baselineHash,hash(read('baseline')));
 assert.equal(result.validation.targetedHash,hash(read('regression').targeted));
 assert.equal(result.validation.counterexampleHash,read('property').counterexample);
 assert.equal(result.validation.propertyHash,hash(read('property-after')));
 assert.equal(git('rev-parse','HEAD'),original);assert.equal(git('status','--porcelain'),'');
 assert.equal(git('worktree','list','--porcelain').match(/^worktree /gm).length,1);
 let l=evolutionStatus(store,opt).repairLifecycle;
 assert.equal(l.authority,'none');assert.equal(l.canApply,false);assert.equal(l.reviewTrust,'local-adapter-observed-not-formally-enrolled');
 const r=l.records[0];assert.equal(r.state,'property-validated-awaiting-owner');assert.equal(r.patch_hash,result.patchHash);assert.equal(r.proposal_id,null);
 const {recordEvolutionRepair}=await import(mod('evolution-lifecycle.mjs'));
 const ev=store.statement('SELECT payload FROM events WHERE seq=?').get(r.source_seq);const {key,originalFailureRef}=JSON.parse(ev.payload);
 assert.equal(recordEvolutionRepair(store,controller.grant,opt,r.source_seq,key,result,originalFailureRef).state,'already-observed');
 assert.throws(()=>store.statement('UPDATE evolution_repair_candidates SET state=? WHERE source_seq=?').run('active',r.source_seq),/immutable/);
 assert.throws(()=>store.statement('DELETE FROM evolution_repair_candidates WHERE source_seq=?').run(r.source_seq),/retain/);
 // Exercise the genuine original failure identity across actual repeated CI repair runs.
 for(let i=0;i<3;i++)await controller.tick();
 await controller.selfHealFailure({kind:'ci',profile:'answer',commit:original,signalId:'real-fixture1'});await controller.tick();
 assert(!evolutionStatus(store,opt).proposals.some(p=>p.category==='repair-review'),'same original signal cannot create a recurring proposal');
 await controller.selfHealFailure({kind:'ci',profile:'answer',commit:original,signalId:'real-fixture2'});await controller.tick();
 const proposals=evolutionStatus(store,opt).proposals.filter(p=>p.category==='repair-review');assert.equal(proposals.length,1);
 // A distinct candidate tree for the same exact failure key/base can link only that original proposal.
 write('work/adapter2.mjs',readFileSync(join(root,'work','adapter.mjs'),'utf8').replaceAll('n+2','2+n'));
 settings.selfHeal.adapter='work/adapter2.mjs';
 const second=await controller.selfHealFailure({kind:'ci',profile:'answer',commit:original,signalId:'real-fixture3'});
 assert.equal(second.status,'pending',second.reason);assert.notEqual(second.validation.tree,result.validation.tree);
 const candidates=evolutionStatus(store,opt).repairLifecycle.records;assert.equal(candidates.length,2);
 assert.equal(candidates.find(x=>x.patch_hash===second.patchHash).proposal_id,proposals[0].id);
 assert.equal(candidates.find(x=>x.patch_hash===second.patchHash).contextState,'proposal-review-pending');
 const oldPolicy=store.routingPolicy('disabled');const changed=store.changeRoutingPolicy('disabled',oldPolicy.revision,'shadow');assert.notEqual(changed.revision,oldPolicy.revision);
 assert(evolutionStatus(store,opt).repairLifecycle.records.every(x=>x.contextState==='revision-stale'&&x.canApply===false));
 assert.equal(git('rev-parse','HEAD'),original);
 const old=controller.grant;controller.close();store.close();store=new Store(settings.dataDir);controller=new Controller(settings,store,{async launch(){throw Error('not authorized')}});controller.start();
 assert.equal(recordEvolutionRepair(store,old,opt,r.source_seq,key,result,originalFailureRef).state,'blocked');
 assert.equal(evolutionStatus(store,opt).repairLifecycle.records.length,2);
 store.statement("UPDATE events SET payload='{}' WHERE seq=?").run(r.source_seq);
 assert.equal(evolutionStatus(store,opt).repairLifecycle.state,'blocked');
 assert.equal(evolutionStatus(store,{...opt,repairLifecycle:false}).repairLifecycle,undefined);
});
