import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createECDH,randomBytes} from 'node:crypto';
import {fixture} from '../../mobile/test/fixture.mjs';
import {connectQueue} from '../../mobile/queue.mjs';
import {Approvals} from '../../outputs/orca-super-agent/approvals.mjs';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const policy=(projectPath,version='rule1',mode='enforce')=>({projectPath,actionPolicy:{mode,version,rules:{local_handoff:'allow'}}});
function repository(t){
 const root=mkdtempSync(join(tmpdir(),'approval-v2-')),project=join(root,'project'),workspace=join(root,'worktree');
 mkdirSync(project);git(project,'init','-b','main');
 git(project,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','--allow-empty','-m','base');
 git(project,'worktree','add','-b','test-source',workspace);
 const head=git(workspace,'rev-parse','HEAD'),store=new Store(join(root,'queue'));
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true,maxRetries:6})});
 const ready=(verifiedCommit=head)=>store.change(store.create('完成后创建本地交接分支').id,row=>{
   row.state='completed';row.worktreePath=workspace;
   row.result={taskId:row.id,version:row.version,phase:'verify',outcome:'success',verifiedCommit,checks:[{name:'Fixture check',status:'passed'}]};
 });
 return {store,ready,head,project,original:new Approvals(store,policy(project)),changed:new Approvals(store,policy(project,'rule2'))};
}
test('C05 a changed rule is visible before execution, original decision survives verified no-effect closure',async t=>{
 const {store,ready,project,original,changed,head}=repository(t);
 const shadow=new Approvals(store,policy(project,'rule1','shadow'));
 const preview=await shadow.prepare(ready().id,1);
 assert.deepEqual([preview.status,preview.policy.wouldDecide],['pending','allow']);
 const card=await original.prepare(ready().id,1);
 assert.equal(card.status,'approved');assert.equal(card.contract,'approval-card/v2');
 const view=changed.snapshot().approvals.find(r=>r.id===card.taskId).card;
 assert.equal(view.status,'approved');assert.equal(view.authorityStatus,'expired');
 assert.equal(view.canExecute,false);assert.equal(view.executionStatus,'notAdmitted');assert.match(view.reason,/禁止执行/);
 await changed.execute();await changed.execute();
 const closed=original.get(card.id);
 assert.equal(closed.status,'stale');assert.equal(closed.decision.status,'approved');
 assert.equal(closed.closure,'stale-no-effect');
 assert.equal(store.history(card.taskId,20,'approval_closed_no_effect').length,1);
 assert.throws(()=>git(project,'show-ref','--verify',card.target));
 const replacement=await changed.prepare(card.taskId,1);
 assert.notEqual(replacement.id,card.id);assert.equal(original.get(card.id).status,'stale');
 assert.equal((await original.prepare(ready('f'.repeat(40)).id,1)).status,'pending');
 const approved=await original.prepare(ready().id,1);assert.equal(approved.decidedBy,'project-policy');
 await original.execute();await original.execute();
 assert.equal(git(project,'rev-parse',approved.target),head);
 assert.equal(store.history(approved.taskId,30,'approval_applied').length,1);
 assert.deepEqual(store.history(approved.taskId,30,'approval_step_v2').map(r=>[r.payload.step,r.payload.phase]),[['update-ref','admitted'],['update-ref','ack']]);
});
for (const fault of ['missing','scope','claimed','observed','swapped'])test('C05 no implicit no-effect release on '+fault,async t=>{
 const {store,ready,project,original,changed,head}=repository(t);
 const card=await original.prepare(ready().id,1);
 if(fault==='missing')store.statement("DELETE FROM events WHERE kind='approval_prepared_v2' AND task_id=?").run(card.taskId);
 if(fault==='scope')original.put({...card,scope:undefined});
 if(fault==='swapped')original.put({...card,target:'refs/heads/other'});
 if(fault==='claimed')original.put({...card,status:'applying',gitClaim:{id:'prior',steps:{'update-ref':'admitted'}}});
 if(fault==='observed')git(project,'update-ref',card.target,head);
 await changed.execute();
 assert.ok(['approved','applying'].includes(original.get(card.id).status));
 assert.equal(store.history(card.taskId,30,'approval_closed_no_effect').length,0);
 assert.equal(store.history(card.taskId,30,'approval_applied').length,0);
 assert.equal(changed.snapshot().approvals[0].card.canExecute,false);
});
test('C01 legacy merge card cannot acquire scope or an owner approval from mobile',async t=>{
 const f=await fixture(t,{pushIntervalMs:0}),{a}=f.seed(),token=await f.pair();
 const {card}=(await f.api({op:'detail',id:a.id},token)).body;
 assert.equal(card.canApprove,false);assert.equal(card.authorityStatus,'unconfirmed');
 const decision={op:'decide',id:a.id,version:1,cardId:card.id,decision:'approve',fingerprint:card.fingerprint};
 assert.equal((await f.api(decision,token)).status,409);
 assert.equal(f.store.history(a.id,10,'approval_decided').length,0);
 assert.equal(f.cards.get(card.id).scope,undefined);
 assert.equal((await f.api({...decision,decision:'reject'},token)).status,200);
});
test('C02 rejected mobile approval records one sanitized refusal and zero successful actions',async t=>{
 const f=await fixture(t,{pushIntervalMs:0}),{a}=f.seed(),token=await f.pair();
 const {card}=(await f.api({op:'detail',id:a.id},token)).body;
 const outcome=await f.api({op:'decide',id:a.id,cardId:card.id,fingerprint:card.fingerprint,version:1,decision:'approve',text:'ordinary-sensitive-body'},token);
 assert.equal(outcome.status,409);
 const records=(await f.api({op:'audit',page:0},token)).body.items.filter(x=>x.action==='decide');
 assert.equal(records.length,1);assert.equal(records[0].outcome,'refused');assert.equal(records[0].cardId,card.id);
 assert.doesNotMatch(JSON.stringify(records),/ordinary-sensitive-body/);
 assert.equal(f.store.history(a.id,20,'approval_decided').length,0);
});
function scoped(f){
 const task=f.store.change(f.store.create('approve scoped merge').id,{state:'awaiting_approval'});
 return f.store.transaction(()=>f.cards.register({taskId:task.id,id:'scope-'+task.id,kind:'merge',version:task.version,status:'pending',
  source:'a'.repeat(40),target:'refs/heads/test-'+task.id,expected:'b'.repeat(40),method:'fast-forward',description:'synthetic'},task,'pending'));
}
test('C04 owner and member roles are checked on the same scoped mobile card across revocation',async t=>{
 const f=await fixture(t,{pushIntervalMs:0}),card=scoped(f),owner=await f.pair();
 const {body:{code}}=await f.api({op:'issue_pair',role:'member'},owner);
 const {cookie:member}=await f.api({op:'pair',code,role:'owner'});
 const view=(await f.api({op:'detail',id:card.taskId},owner)).body.card;
 assert.equal(view.contract,'approval-card/v2');assert.equal(view.canApprove,true);
 const d={op:'decide',id:card.taskId,version:1,decision:'approve',cardId:card.id,fingerprint:view.fingerprint};
 assert.equal((await f.api(d,member)).status,403);
 const session=(await f.api({op:'session'},member)).body;
 await f.api({op:'revoke',id:session.id},owner);
 assert.equal((await f.api(d,member)).status,401);
 assert.deepEqual((await Promise.all([f.api(d,owner),f.api(d,owner)])).map(x=>x.status).sort(),[200,409]);
 assert.equal(f.store.history(card.taskId,10,'approval_decided').length,1);
});
test('C06 altered operation, scope, missing desktop intent and stale card cannot be approved',async t=>{
 const f=await fixture(t,{pushIntervalMs:0});
 for(const patch of [{operationId:'different'},{scope:null},{target:'refs/heads/other'},{contract:'approval-card/v1'},{expiresAt:0},{queueScope:'another'}]){
   const card=scoped(f);f.cards.put({...card,...patch});
   assert.throws(()=>f.cards.decide(card.id,'approve'));
   assert.equal(f.store.history(card.taskId,10,'approval_decided').length,0);
 }
});

for(const [label,response,outcome]of [
 ['503',{ok:false,status:503},'unknown'],['lying-503',{ok:true,status:503},'unknown'],
 ['malformed',{ok:true},'unknown'],['expired',{ok:false,status:410},'expired'],
 ['gone',{ok:false,status:404},'expired'],['accepted',{ok:true,status:201},'provider-accepted'],
 ['lost',null,'unknown']])test('C03 foreground and concurrent delivery / '+label,async t=>{
 let posts=0;
 const f=await fixture(t,{pushIntervalMs:0,fetchImpl:async()=>{posts++;if(!response)throw Error('lost');return response}});
 const token=await f.pair(),sub={endpoint:'https://push.example.invalid/original',keys:{p256dh:createECDH('prime256v1').generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
 const subscribe=subscription=>f.api({op:'push_subscribe',subscription},token);
 assert.equal((await subscribe(sub)).status,200);
 const id=f.store.create('notice').id;
 f.store.change(id,{state:'completed'});
 const note=f.queue.request({op:'notifications'}).items.find(n=>n.taskId===id);
 assert.ok(note);
 await Promise.all(Array.from({length:3},()=>f.service.dispatchPush()));
 assert.equal(posts,1);
 const row=f.store.statement('SELECT * FROM mobile_push_attempts').get();
 assert.equal(row.state,outcome);
 assert.equal(f.queue.contract,'mobile-queue/v2');
 assert.equal(f.queue.pushSubscriptions().length,Number(outcome!=='expired'));
 assert.equal(f.queue.request({op:'notifications'}).items.find(n=>n.taskId===id).id,note.id);
 if(outcome==='unknown'){
   const other={...sub,endpoint:'https://push.example.invalid/other'};
   assert.equal((await subscribe(other)).status,200);
   const restart=await connectQueue(f.root,{pushHosts:new Set(['push.example.invalid'])});
   try{
    for(const registered of restart.pushSubscriptions())assert.equal(restart.reservePush(registered,note.id),null);
   }finally{restart.close()}
 }
 await f.service.dispatchPush();assert.equal(posts,1);
});

test('legacy and malformed approval cards remain visible in board but never gain approval authority', t=>{
 const root=mkdtempSync(join(tmpdir(),'approval-view-v2-')),store=new Store(join(root,'queue'));
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true,maxRetries:6})});
 const cards=new Approvals(store,{});
 for(const [label,body] of [
  ['missing', {status:'pending'}],
  ['orphan', {kind:'handoff',status:'pending',taskId:'A-999',version:1}],
  ['unscoped',{kind:'handoff',status:'pending'}]
 ]){
  const task=store.change(store.create(label).id,{state:'awaiting_approval'});
  const data=label==='unscoped'?{...body,taskId:task.id,version:task.version}:body;
  store.statement('INSERT INTO approval_cards VALUES (?,?,?,?,?)').run(label,task.id,task.version,'handoff',JSON.stringify(data));
 }
 const before=store.statement('SELECT id,data FROM approval_cards ORDER BY id').all();
 const board=cards.snapshot();
 assert.equal(board.approvals.length,3);
 for(const {card} of board.approvals){
  assert.equal(card.status,'pending');assert.equal(card.authorityStatus,'unconfirmed');
  assert.equal(card.canApprove,false);assert.equal(card.canExecute,false);
 }
 assert.deepEqual(store.statement('SELECT id,data FROM approval_cards ORDER BY id').all(),before);
});

test('C05 persisted approval binds the original project directory descriptor, not a missing volume',async t=>{
 const {openSync,closeSync,fstatSync,realpathSync}=await import('node:fs');
 const {createHash}=await import('node:crypto');
 const {project,original,ready}=repository(t),card=await original.prepare(ready().id,1);
 const real=realpathSync(project),fd=openSync(real,'r');
 try{
   const st=fstatSync(fd,{bigint:true}),path=process.platform==='win32'?real.toLowerCase():real;
   const expected=createHash('sha256').update(JSON.stringify([path,String(st.dev),String(st.ino),String(st.birthtimeNs)])).digest('hex');
   assert.equal(card.projectIdentity,expected);
 }finally{closeSync(fd)}
});
