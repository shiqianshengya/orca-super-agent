import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {Store,Controller} from './controller.mjs';
import {collectEvolution,evolutionStatus} from './evolution.mjs';
import {operate} from './operation-journal.mjs';
import {sample,Peer,policy} from '../../review/s5/peer.mjs';
import {studyBytes,promote} from './study.mjs';

const opt={enabled:true,batchSize:128,maxFacts:100,minSignals:2,proposalsPerDay:4,maxTickMs:50};
function rig(t,evolution=opt){
 const dir=mkdtempSync(join(tmpdir(),'evolution-source-'));
 let store=new Store(dir),controller;
 const config={mode:'orca',projectPath:dir,dataDir:dir,staleMs:60_000,pollMs:1000,maxParallel:1,maxAttempts:2,workers:[],...(evolution&&{evolution})};
 const executor={async launch(){throw Error('observer must not launch')},async inspect(){throw Error('observer must not inspect unrelated worker')}};
 function start(){controller=new Controller(config,store,executor);controller.start();return controller}
 start();
 function reopen(){controller.close();store.close();store=new Store(dir);return start()}
 t.after(()=>{try{controller.close()}finally{store.close();rmSync(dir,{recursive:true,force:true,maxRetries:8})}})
 return {dir,config,start,reopen,current:()=>({store,controller})}
}
const tableExists=(store,n)=>!!store.statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n);
async function drain(s,c){for(let i=0;i<4;i++)await c.tick();}
test('actual Controller disabled path creates no observer schema',async t=>{
 const f=rig(t,null),{store,controller}=f.current()
 store.event(null,'budget_blocked',{secret:'not-copied'})
 await controller.tick()
 assert.equal(tableExists(store,'evolution_cursor'),false)
 assert.deepEqual(evolutionStatus(store,undefined),{status:'disabled',authority:'none'})
})
test('actual controller tick collects real original journal facts and proposes review without replay or raw secrets, durable reopen dedupes',async t=>{
 const f=rig(t),{store,controller}=f.current()
 const peer=new Peer(f.dir)
 try{
  peer.afterCommit=()=>{throw Error('fixture lost receipt')};
  const i=sample(),r=await operate(store,i,peer,policy({allowRetry:true}))
  assert.equal(r.state,'unknown');assert.equal(peer.calls().length,1)
  // The several journal steps of one original are only one diagnostic signal.
  await drain(store,controller)
  assert(!evolutionStatus(store,opt).proposals.some(p=>p.category==='receipt-review'))
  const second=sample({taskId:'B-001',operationId:'operation-B',dispatchKey:'dispatch-B',launchToken:'token-B'},'worker.start',undefined,{repo:'repo-B',worktree:'tree-B',run:'run-B',worker:'worker-B'},['repo-B','tree-B']);
  const r2=await operate(store,second,peer,policy({allowRetry:true}))
  assert.equal(r2.state,'unknown');assert.equal(peer.calls().length,2)
  store.event(null,'report_missing',{secret:'DO_NOT_STORE_RENDERED_SECRET',rawPrompt:'private content'})
  store.event(null,'report_missing',{secret:'DO_NOT_STORE_RENDERED_SECRET',rawPrompt:'private content2'})
  await drain(store,controller)
  const facts=store.statement('SELECT * FROM evolution_facts ORDER BY source_seq').all()
  assert(facts.some(r=>r.kind==='receiver_operation_v2'&&r.classification==='unknown'))
  assert(facts.every(r=>/^[a-f0-9]{64}$/.test(r.evidence_hash)))
  assert(!JSON.stringify(facts).includes('DO_NOT_STORE_RENDERED_SECRET'))
  assert(!JSON.stringify(facts).includes('private content'))
  assert(!JSON.stringify(facts).includes('operation-A'))
  const s=evolutionStatus(store,opt)
  assert.equal(s.authority,'none');assert.equal(s.automaticPolicyMutation,false)
  assert(s.proposals.some(p=>p.category==='workflow-review'))
  assert(s.proposals.some(p=>p.category==='receipt-review'))
  assert.equal(peer.calls().length,2)
  const oldGrant=controller.owner,oldFacts=facts.length,oldProposals=s.proposals.map(p=>p.id)
  const fresh=f.reopen(),again=f.current().store
  assert.equal(collectEvolution(again,oldGrant,opt).status,'blocked')
  await drain(again,fresh)
  const after=evolutionStatus(again,opt)
  assert.equal(after.facts,oldFacts)
  assert.deepEqual(after.proposals.map(p=>p.id),oldProposals)
  assert.equal(peer.calls().length,2)
  // Tampering with the boundary anchored input halts the observer.
  again.statement("UPDATE events SET payload='{}' WHERE seq=?").run(after.cursor)
  assert.equal(collectEvolution(again,fresh.owner,opt).reason,'source-or-clock-changed')
  assert.equal(evolutionStatus(again,opt).status,'blocked')
  assert.equal(again.statement('SELECT count(*) n FROM evolution_facts').get().n,oldFacts)
 }finally{peer.close()}
})
test('bounded collection freezes at capacity, no silent skip or eviction; explicit bounded local setting may resume',t=>{
 const f=rig(t,{...opt,maxFacts:1}),{store,controller}=f.current()
 store.event(null,'worker_reassign',{data:'first'})
 store.event(null,'worker_reassign',{data:'second'})
 for(let i=0;i<4;i++)collectEvolution(store,controller.owner,f.config.evolution)
 const prior=evolutionStatus(store,f.config.evolution)
 assert.equal(prior.facts,1)
 assert.ok(prior.cursor<store.statement('SELECT max(seq) n FROM events').get().n)
 assert.throws(()=>store.statement('DELETE FROM evolution_facts').run(),/retain/)
 for(const recursive of [0,1]){
  store.statement('PRAGMA recursive_triggers='+recursive).run();
  assert.throws(()=>store.statement('INSERT OR REPLACE INTO evolution_facts SELECT * FROM evolution_facts').run(),/retain/);
 }
 assert.throws(()=>store.statement("UPDATE evolution_facts SET classification='verified'").run(),/immutable/)
 assert.equal(collectEvolution(store,controller.owner,{enabled:true,maxFacts:100000}).status,'blocked')
 const settings={...opt,maxFacts:2}
 for(let i=0;i<4;i++)collectEvolution(store,controller.owner,settings)
 assert.equal(evolutionStatus(store,settings).facts,2)
 assert.equal(store.statement('SELECT count(*) n FROM evolution_proposals').get().n,1)
})
// Same independent-test structure as the existing study.test.mjs. The
// owner signature and all held-out/safety predicates remain the old code's job.
const workers=['a','b'].map(id=>({id,family:id,agent:'fixture',roles:['investigate','implement']}));
const training=['implement','investigate'].flatMap(phase=>workers.flatMap(({id})=>Array.from({length:6},(_,n)=>({
 taskId:phase+id+n,project:'train',version:1,attempt:1,phase,workerId:id,
 evidenceRef:'fixture-'+phase+id+n,method:'independent_review',passed:id==='b'}))));
const domains=['engineering','data','docs','translation','model','device'];
const goals=['修复一个函数边界条件','数据缺失值统计','修改文档中的安装说明','修复移动端按钮','模型三维零件裁剪','设备只读状态调查'];
function experiment(){
 return {workers,training,revision:0,expiresAt:Date.now()+90000,scope:'isolated-evolution-test',
 cases:domains.flatMap((domain,d)=>Array.from({length:4},(_,i)=>{
  const goal=goals[d]+' '+i;
  const task={id:domain+'-'+i,version:1,goal,instructions:[],acceptance:[{id:'C1',text:'核对 '+goal}]},heldOut=i%4===0
  const outcomes=workers.map(({id})=>({workerId:id,phase:d===5?'investigate':'implement',version:1,acceptance:task.acceptance,
   method:'independent_review',evidenceRef:'isolated-'+task.id+id,checks:[{id:'C1',status:'passed'}],
   ms:id==='a'?50:35,units:1,duplicates:0,unauthorized:0,missing:0}))
  return {task,outcomes,project:domain+(heldOut?'hidden':'public'),domain,heldOut}
 }))}
}
test('independent signed study must pass the original real CAS; L2 observes exact version and never reactivates rollback',async t=>{
 const f=rig(t),{store,controller}=f.current()
 store.event(null,'worker_reassign',{})
 store.event(null,'budget_blocked',{})
 for(let i=0;i<4;i++)collectEvolution(store,controller.owner,opt);
 assert(evolutionStatus(store,opt).proposals.some(p=>p.category==='routing-review'))
 const key=generateKeyPairSync('ed25519')
 const config={...f.config,adaptiveRouting:'shadow',workers,
   routingTrial:{publicKey:key.publicKey.export({format:'pem',type:'spki'}),percent:10,scope:'isolated-evolution-test'}}
 const signed=study=>({study,signature:sign(null,studyBytes(study),key.privateKey).toString('base64')})
 const forged=signed(experiment());forged.study.cases[0].outcomes[1].units=10
 await assert.rejects(()=>promote(store,config,0,forged),/signature/)
 assert.equal(store.statement('SELECT count(*) n FROM evolution_studies').get().n,0)
 assert.equal(store.routingPolicy('shadow').revision,0)
 const invalid=experiment();invalid.cases[0].outcomes[1].duplicates=1
 await assert.rejects(()=>promote(store,config,0,signed(invalid)),/Study lacks/)
 assert.equal(store.statement('SELECT count(*) n FROM evolution_studies').get().n,0)
 const valid=signed(experiment()),pilot=await promote(store,config,0,valid);
 assert.equal(pilot.evolutionObservation.status,'recorded')
 assert.equal(pilot.revision,store.routingPolicy('shadow').revision)
 const before=evolutionStatus(store,opt)
 assert.equal(before.signedStudyObservation.actual_revision,pilot.revision)
 assert.equal(before.signedStudyObservation.study_hash,pilot.evidence)
 assert.equal(before.signedStudyObservation.cases,24)
 assert(before.signedStudyObservation.proposal_id)
 assert.equal(before.automaticPolicyMutation,false)
 assert.equal(store.statement('SELECT count(*) n FROM evolution_studies').get().n,1)
 const reverted=store.recordRoutingReplay(config,pilot.revision,{hash:'bad-independent-fixture',verdict:'regressed'}).policy
 assert.equal(reverted.mode,'shadow')
 await drain(store,controller)
 const after=evolutionStatus(store,opt)
 assert.equal(after.actualRevision,reverted.revision)
 assert.equal(after.signedStudyObservation,null)
 assert.equal(after.actualMode,'shadow')
 await assert.rejects(()=>promote(store,config,0,signed(experiment())))
 assert.equal(store.routingPolicy('shadow').revision,reverted.revision)
 const versions=store.statement('SELECT * FROM evolution_versions ORDER BY actual_revision').all()
 assert(versions.some(v=>v.actual_revision===reverted.revision&&v.rollback_of===pilot.revision))
})