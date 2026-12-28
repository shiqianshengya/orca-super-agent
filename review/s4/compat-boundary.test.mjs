
import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {execFileSync} from 'node:child_process';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {Approvals} from '../../outputs/orca-super-agent/approvals.mjs';
import {computeNode,coordinate} from '../../outputs/orca-super-agent/nodes.mjs';
import {fixture} from '../../mobile/test/fixture.mjs';

for(const kind of ['inspect','stop-before','stop-receipt'])test('S4 stored native Run generation forbids foreign stop or result '+kind,async()=>{
 const sends=[];const run={kind:'supervised',dispatchId:'D',orcaRunId:'R',runtimeId:'original-runtime',sessionId:'orca_session_id:S'};
 const adapter=new Orca({}, {execute(_bin,args,_opts,done){
  if(args[1]==='worker-show'){
   return done(null,JSON.stringify({ok:true,result:{dispatch:{id:'D',runId:'R',status:'stopped'},worker:{dispatchId:'D',orcaSessionId:'S',state:'stopped',stage:'process_stopped',helpers:[]},projection:{liveness:{verdict:'exited'}}},_meta:{runtimeId:kind==='stop-receipt'?'original-runtime':'other-runtime'}}));
  }
  if(args[1]==='worker-read')return done(null,JSON.stringify({ok:true,result:{},_meta:{runtimeId:'other-runtime'}}));
  if(args[1]==='worker-stop'){sends.push(args);return done(null,JSON.stringify({ok:true,result:{dispatchId:'D',state:'stopped',processAction:'closed_agent_session',helpers:[]},_meta:{runtimeId:'other-runtime'}}))}
  done(null,JSON.stringify({ok:true,result:{places:[{state:'idle'}]},_meta:{runtimeId:'other-runtime'}}));
 }});
 if(kind==='inspect'){const observed=await adapter.inspect(run);assert.equal(observed.state,'unknown');assert.ok(!observed.cancelProof)}
 else {const receipt=await adapter.stop(run);assert.equal(receipt.confirmed,false)}
 assert.equal(sends.length,kind==='stop-receipt'?1:0);
});
test('S4 legacy Git approved card with no scope cannot start any mutation',async t=>{
 const root=mkdtempSync(join(tmpdir(),'s4-approval-scope-')),project=join(root,'project'),workspace=join(root,'workspace'),data=join(root,'state');mkdirSync(project);
 const git=(dir,...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd:dir,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(project,'init','-q','-b','main');writeFileSync(join(project,'base.txt'),'base\n');git(project,'add','.');git(project,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','base');git(project,'branch','release');const target=git(project,'rev-parse','release');git(project,'worktree','add','-b','feature',workspace);writeFileSync(join(workspace,'feature.txt'),'feature\n');git(workspace,'add','.');git(workspace,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','feature');const source=git(workspace,'rev-parse','HEAD');
 const db=new Store(data),a=new Approvals(db,{projectPath:project,dataDir:data});try{
 const task=db.create('Synthetic merge');db.change(task.id,row=>Object.assign(row,{state:'completed',worktreePath:workspace,result:{version:1,summary:'verified',verifiedCommit:source}}));
 const card=await a.prepareMerge(task.id,1,'release');assert.match(card.scope,/^[0-9a-f]{64}$/);
 a.put({...card,scope:undefined,expiresAt:undefined,status:'approved'});
 await a.execute();await a.execute();assert.equal(git(project,'rev-parse','release'),target);assert.ok(!a.get(card.id).gitClaim);assert.equal(a.get(card.id).status,'approved');assert.equal(a.get(card.id).scopeBlocked,true);assert.equal(db.history(task.id,10,'approval_scope_unconfirmed').length,1);assert.match(db.get(task.id).detail,/人工核对/);
 }finally{db.close();rmSync(root,{recursive:true,force:true,maxRetries:6})}
});
test('S4 changed dataDir freezes cached mobile queue and every push entry',async t=>{
 const f=await fixture(t,{pushIntervalMs:0});f.store.create('Old queue only');
 const other=new Store(join(f.root,'alternate'));try{
 other.create('Other queue only');writeFileSync(join(f.root,'project.json'),JSON.stringify({...f.config,dataDir:join(f.root,'alternate')}));
 for(const access of [()=>f.queue.request({op:'home'}),()=>f.queue.syncNotifications(),()=>f.queue.lastNotice(),()=>f.queue.pushSubscriptions(),()=>f.queue.vapidKeys(),()=>f.queue.usage(),()=>f.queue.recordUsage({id:'fake'},'home')])
   assert.throws(access,/绑定|队列/);
 assert.equal(f.store.list().length,1);assert.equal(other.list().length,1);
 }finally{other.close()}
});
test('S4 unscoped old node configuration cannot emit a lease or packet',t=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-node-noscope-')),db=new Store(dir);
 try{
 const cfg={id:'node',coordinator:'owner',profiles:{},trusted:{},keyFile:join(dir,'no-key')};
 assert.throws(()=>computeNode(cfg,['heartbeat']),/queue scope/i);
 assert.throws(()=>coordinate(db,{id:'owner',trusted:{}},['heartbeat',join(dir,'no-packet')]),/queue scope/i);
 assert.equal(db.history(null,10).length,0);
 }finally{db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});

test('S4 freshly scoped desktop merge is approved only by mobile owner and applies once',async t=>{
 const f=await fixture(t,{pushIntervalMs:0}),project=f.config.projectPath,workspace=join(f.root,'scoped-worktree');
 const git=(dir,...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd:dir,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(project,'init','-q','-b','main');writeFileSync(join(project,'base.txt'),'base\n');git(project,'add','.');git(project,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','base');git(project,'branch','release');git(project,'worktree','add','-b','feature',workspace);writeFileSync(join(workspace,'feature.txt'),'feature\n');git(workspace,'add','.');git(workspace,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','feature');const source=git(workspace,'rev-parse','HEAD');
 const task=f.store.create('Scoped mobile approval');f.store.change(task.id,row=>Object.assign(row,{state:'completed',worktreePath:workspace,result:{version:1,verifiedCommit:source,summary:'verified'}}));
 const prepared=await f.cards.prepareMerge(task.id,1,'release');assert.match(prepared.scope,/^[0-9a-f]{64}$/);
 const owner=await f.pair(),{body:{code}}=await f.api({op:'issue_pair',role:'member'},owner),{cookie:member}=await f.api({op:'pair',code});
 const {body:{card}}=await f.api({op:'detail',id:task.id},member);
 const action={op:'decide',id:task.id,version:1,cardId:card.id,fingerprint:card.fingerprint,decision:'approve'};
 assert.equal((await f.api(action,member)).status,403);const response=await f.api(action,owner);assert.equal(response.status,200,JSON.stringify(response.body));
 assert.equal(f.cards.get(prepared.id).status,'approved');
 await f.cards.execute();await f.cards.execute();
 assert.equal(git(project,'rev-parse','release'),source);assert.equal(f.cards.get(prepared.id).status,'applied');
 assert.equal(f.store.history(task.id,20,'approval_applied').length,1);
 const audit=(await f.api({op:'audit',page:0},owner)).body;assert.ok(audit.items.some(x=>x.action==='decide'));
});
