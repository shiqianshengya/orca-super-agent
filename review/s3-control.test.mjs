// Offline control boundary checks. No native Orca, network, accounts or production DB.
import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import {Store,Controller} from '../outputs/orca-super-agent/controller.mjs';
import {Orca} from '../outputs/orca-super-agent/orca.mjs';
const config={projectPath:process.cwd(),repoId:'fixture',orcaRunId:'run_fixture',orcaCoordinatorHandle:'term_old'};
function rig(t,intercept=()=>{}) {
 const dir=mkdtempSync(join(tmpdir(),'s3-boundary-')), store=new Store(dir);
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})});
 const mutations=[], reads=[];
 const execute=(_bin,args,_opts,cb)=>{
  const [a,b]=args; const write=['create','run-use','run-create','worker-stop'].includes(b);
  (write?mutations:reads).push([a,b,...args.slice(2)]);
  try{
   const inRun=args.includes('term_new');
   const result=intercept(args,mutations,store)??(a==='repo'?{repo:{id:'fixture',path:config.projectPath}}:a==='worktree'?{worktree:{id:'fixture::'+config.projectPath}}:b==='run-show'?{run:{id:'run_fixture'}}:b==='run-current'?{runId:inRun?'run_fixture':null}:b==='run-create'?{runId:'run_fixture'}:b==='create'?{terminal:{handle:'term_new'}}:b==='run-use'?{}:null);
   if(!result)throw Error('unknown fixture operation: '+b);
   cb(null,JSON.stringify({ok:true,result,_meta:{runtimeId:'generation-2'}}));
  }catch(e){cb(e,'')}
 };
 return {dir,store,execute,mutations,reads,adapter:new Orca(config,{execute})};
}
for(const [scenario,record] of [
 ['previous runtime with no terminal receipt',{runtimeId:'generation-1'}],
 ['previous generation with a lost bind',{runtimeId:'generation-1',handle:'term_owned',requestId:'correlation-only'}],
 ['current runtime with unverified bind',{runtimeId:'generation-2',handle:'term_owned',requestId:'correlation-only'}],
 ['legacy terminal with unknown bind phase',{runtimeId:'generation-2',handle:'term_owned'}],
]){
 test('S3 reconcile only: '+scenario,async t=>{
  const {store,adapter,mutations}=rig(t);
  store.setCoordinatorRecovery('run_fixture',record);
  const first=await adapter.ensureCoordinator(store).then(()=>false,()=>true);
  const second=await adapter.ensureCoordinator(store).then(()=>false,()=>true);
  assert.deepEqual(mutations,[],'a correlation ID or a new runtime is not permission to send');
  assert.ok(first&&second);assert.deepEqual(store.coordinatorRecovery('run_fixture'),record);
 });
}
test('S3 installer lost run-create ID is not authority to repeat',async t=>{
 const {store,execute,mutations}=rig(t); const record={handle:'term_owned',runStarted:true,requestId:'only-an-id',runtimeId:'generation-2'};
 store.setCoordinatorRecovery('initial-supervision',record);
 const a=new Orca({projectPath:config.projectPath,repoId:'fixture'},{execute});
 await a.setupCoordinator(undefined,store).catch(()=>{});await a.setupCoordinator(undefined,store).catch(()=>{});
 assert.deepEqual(mutations,[]);assert.deepEqual(store.coordinatorRecovery('initial-supervision'),record);
});
test('S3 two coordinators from one empty record admit one terminal and one bind',async t=>{
 const {store,execute,mutations}=rig(t);
 const result=await Promise.allSettled([new Orca(config,{execute}).ensureCoordinator(store),new Orca(config,{execute}).ensureCoordinator(store)]);
 assert.ok(result.some(r=>r.status==='fulfilled'));assert.deepEqual(mutations.map(x=>x[1]),['create','run-use']);
});
test('S3 revoke during coordinator lookup fences terminal transport',async t=>{
 const {store,adapter,mutations}=rig(t); const c=new Controller({...config,approvals:false,staleMs:30000,maxParallel:1},store,adapter);
 c.start();const exec=adapter.execute;adapter.execute=(bin,args,opts,cb)=>{if(args[0]==='worktree'&&args[1]==='show')c.close();return exec(bin,args,opts,cb)};
 await c.tick().catch(()=>{});assert.deepEqual(mutations,[]);assert.equal(store.controller()?.owner==null,true);
});
for(const [label,receipt,expected] of [['boolean',true,false],['bare',{confirmed:true},false],['wrong',{confirmed:true,dispatchId:'alien'},false],['matching',{confirmed:true,dispatchId:'disp'},true]]){
 test('S3 receiver-bound cancellation: '+label,async t=>{
  const {store}=rig(t);const a={stopReceiptProtocol:()=> 'dispatch-v1',async stop(_r,{issue}){return issue(()=>receipt)}};
  const c=new Controller({},store,a);c.start();
  const task=store.create('synthetic cancel');store.change(task.id,s=>Object.assign(s,{state:'cancel_pending',runVersion:s.version,workerId:'w',attempt:1,launchToken:'t',run:{kind:'supervised',taskId:s.id,version:s.version,attempt:1,workerId:'w',dispatchId:'disp',sessionId:'session'}}));
  const seed=store.get(task.id);await c.observeCancellation(seed,{state:'running',dispatchId:'disp',sessionId:'session'});
  assert.equal(store.get(task.id).state,expected?'cancelled':'cancel_pending');c.close();
 });
}
test('S3 native supervised stop forwards only verified dispatch identity',async t=>{
 const {adapter}=rig(t,args=>args[1]==='worker-stop'?{dispatchId:'disp',state:'stopped',processAction:'closed_agent_terminal',helpers:[]}:undefined);
 const run={kind:'supervised',dispatchId:'disp'};const result=await adapter.stop(run);
 assert.equal(result.confirmed,true);assert.equal(result.dispatchId,'disp');assert.equal(adapter.stopReceiptProtocol(run),'dispatch-v1');
});
test('S3 stale read before another completed rebind cannot acquire a second terminal after ABA',async t=>{
 const {store,execute,mutations}=rig(t);let release;
 const stale=new Orca(config,{execute:(bin,args,opts,cb)=>{if(args[1]==='run-show'){release=()=>cb(null,JSON.stringify({ok:true,result:{run:{id:'run_fixture'}},_meta:{runtimeId:'generation-2'}}));return}return execute(bin,args,opts,cb)}});
 const slow=stale.ensureCoordinator(store).catch(()=>null);assert.ok(release);
 await new Orca(config,{execute}).ensureCoordinator(store);release();await slow;
 assert.deepEqual(mutations.map(x=>x[1]),['create','run-use']);
});
test('S3 unacknowledged stop never re-emits on a later clock or owner; original receiver read may close it',async t=>{
 const {store}=rig(t);let sent=0,clock=Date.now();t.mock.method(Date,'now',()=>clock);
 const ex={stopReceiptProtocol:()=> 'dispatch-v1',async stop(_run,{issue}){return issue(()=>{sent++;throw Error('response lost')})}};
 const c=new Controller({},store,ex);c.start();const task=store.create('cancel original');store.change(task.id,s=>Object.assign(s,{state:'cancel_pending',runVersion:s.version,workerId:'w',attempt:1,launchToken:'t',run:{kind:'supervised',taskId:s.id,version:s.version,attempt:1,workerId:'w',dispatchId:'disp',sessionId:'sess'}}));
 const read={state:'running',dispatchId:'disp',sessionId:'sess'};await c.observeCancellation(store.get(task.id),read);const key=store.get(task.id).stopRequest.requestId;c.close();const next=new Controller({},store,ex);next.start();clock+=200000;await next.observeCancellation(store.get(task.id),read);assert.equal(sent,1);assert.equal(store.get(task.id).stopRequest.requestId,key);await next.observeCancellation(store.get(task.id),{state:'exited',dispatchId:'disp',sessionId:'sess'});assert.equal(store.get(task.id).state,'cancel_pending');assert.equal(sent,1);await next.observeCancellation(store.get(task.id),{state:'exited',dispatchId:'disp',sessionId:'sess',cancelProof:'process_stopped'});assert.equal(store.get(task.id).state,'cancelled');assert.equal(sent,1);next.close();
});
test('S3 delayed tick cannot borrow a new grant on the same Controller instance',async t=>{
 const {store}=rig(t);const goal=store.create('Update fixture file');let release,entered;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);let launches=0;
 const ex={async ensureCoordinator(){entered();await wait},async launch(){launches++;throw Error('unexpected future grant')}};
 const c=new Controller({projectPath:process.cwd(),repoId:'fixture',maxAttempts:3,maxParallel:1,staleMs:60000,workers:[{id:'writer',agent:'fixture',roles:['any']}]},store,ex);
 c.start();const tick=c.tick().catch(()=>{});await ready;c.close();c.start();const events=store.history(goal.id,100);release();await tick;
 assert.equal(launches,0);assert.equal(store.get(goal.id).state,'queued');assert.deepEqual(store.history(goal.id,100),events);c.close();
});
test('S3 installer cannot adopt unrelated run just because it currently occupies the former terminal',async t=>{
 const {store,execute,mutations}=rig(t,args=>args[1]==='run-current'?{runId:'run_alien'}:args[1]==='run-show'?{run:{id:'run_alien',coordinator_handle:'term_owned',objective:'different objective'}}:undefined);
 const record={op:'original-op',phase:'bind-pending',handle:'term_owned',runtimeId:'generation-2'};store.setCoordinatorRecovery('initial-supervision',record);
 const a=new Orca({projectPath:config.projectPath,repoId:'fixture'},{execute});const result=await a.setupCoordinator(undefined,store).catch(()=>null);
 assert.equal(result,null);assert.equal(mutations.length,0);assert.deepEqual(store.coordinatorRecovery('initial-supervision'),record);
});
test('S3 installer adopts a lost create only when the receiver shows its tagged original Run and terminal',async t=>{
 let objective;const {store,execute,mutations}=rig(t,args=>{
  if(args[1]==='run-create'){objective=args[args.indexOf('--objective')+1];throw Error('lost reply')}
  if(args[1]==='run-current')return {runId:'run_created'};
  if(args[1]==='run-show')return {run:{id:'run_created',coordinator_handle:'term_new',objective}};
 });const a=new Orca({projectPath:config.projectPath,repoId:'fixture'},{execute});
 await assert.rejects(a.setupCoordinator(undefined,store));const binding=await a.setupCoordinator(undefined,store);assert.equal(binding.orcaRunId,'run_created');
 assert.deepEqual(await a.setupCoordinator(undefined,store),binding);assert.deepEqual(mutations.map(v=>v[1]),['create','run-create']);assert.match(objective,/\[orca-supervision:/);
});
for(const observedId of ['disp','alien'])test('S3 native read-only stopped dispatch reconciles frozen cancellation: '+observedId,async t=>{
 const {store,adapter,mutations}=rig(t,args=>args[1]==='worker-show'?{dispatch:{id:observedId,status:'stopped'},worker:{dispatchId:observedId,state:'stopped',stage:'process_stopped',helpers:[]},projection:{liveness:{verdict:'exited'}}}:args[1]==='worker-read'?{}:undefined);
 const c=new Controller({},store,adapter);c.start();const task=store.create('frozen original stop');store.change(task.id,s=>Object.assign(s,{state:'cancel_pending',runVersion:s.version,attempt:1,workerId:'w',launchToken:'t',stopAttempted:true,stopRequest:{requestId:'old',frozen:true},run:{kind:'supervised',taskId:s.id,version:s.version,attempt:1,workerId:'w',dispatchId:'disp'}}));
 await c.observe(store.get(task.id));assert.equal(store.get(task.id).state,observedId==='disp'?'cancelled':'cancel_pending');assert.equal(mutations.length,0);c.close();
});
test('S3 first stop response arriving after a run replacement never settles or redirects to the replacement',async t=>{
 const {store}=rig(t);let count=0,release,accepted;const wire=new Promise(r=>accepted=r),delay=new Promise(r=>release=r);const id=store.create('original').id;
 const run={kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'original',sessionId:'sess'};
 const ex={stopReceiptProtocol:()=> 'dispatch-v1',async stop(actual,{issue}){return issue(async()=>{count++;assert.equal(actual.dispatchId,'original');accepted();await delay;return {confirmed:true,dispatchId:'original'}})}};
 const c=new Controller({},store,ex);c.start();store.change(id,s=>Object.assign(s,{state:'cancel_pending',runVersion:1,attempt:1,workerId:'w',launchToken:'t1',run}));
 const noAck=c.observeCancellation(store.get(id),{state:'running',dispatchId:'original'});await wire;
 store.change(id,s=>Object.assign(s,{launchToken:'t2',run:{...run,dispatchId:'replacement'}}));release();await noAck;
 await c.observeCancellation(store.get(id),{state:'running',dispatchId:'replacement'});assert.equal(count,1);assert.equal(store.get(id).state,'cancel_pending');assert.equal(store.get(id).run.dispatchId,'replacement');assert.equal(store.history(id,10,'stop_confirmed').length,0);c.close();
});
for(const kind of ['foreign-id','unbound','foreign-objective','verified'])test('S3 fresh create ACK and both readbacks must attest original binding: '+kind,async t=>{
 let objective;const {store,execute,mutations}=rig(t,args=>{
  if(args[1]==='run-create'){objective=args[args.indexOf('--objective')+1];return {runId:kind==='foreign-id'?'run_other':'run_real'}}
  if(args[1]==='run-current')return {runId:kind==='unbound'?null:'run_real'};
  if(args[1]==='run-show')return {run:{id:'run_real',coordinator_handle:'term_new',objective:kind==='foreign-objective'?'other':objective}};
 });const a=new Orca({projectPath:config.projectPath,repoId:config.repoId},{execute});const original=await a.setupCoordinator(undefined,store).catch(()=>null);
 assert.equal(original?.orcaRunId??null,kind==='verified'?'run_real':null);await a.setupCoordinator(undefined,store).catch(()=>null);assert.deepEqual(mutations.map(r=>r[1]),['create','run-create']);
});

for(const scenario of ['helper-error','helper-unconfirmed','helper-starting','helper-missing','unknown-helper-outcome','no-stage','projection-only','worker-id-missing','exact-report','other-report','report-with-helper-error','worker-done','synthetic-completion'])test('S3 cancellation requires verified receiver end evidence: '+scenario,async t=>{
 let goalId;
 const {store,adapter,mutations}=rig(t,args=>{
  const endReport=['exact-report','other-report','report-with-helper-error'].includes(scenario);
  const completion=['worker-done','synthetic-completion'].includes(scenario);
  if(args[1]==='worker-show'){
   const worker={dispatchId:'disp',state:endReport||completion?'succeeded':'stopped',stage:endReport||completion?'done':'process_stopped',helpers:[]};
   if(scenario==='helper-error'||scenario==='report-with-helper-error')worker.helperStopError='synthetic unknown helper';
   if(scenario==='helper-unconfirmed')worker.helpers=[{outcome:'unconfirmed'}];
   if(scenario==='helper-starting')worker.helpers=[{outcome:'starting'}];
   if(scenario==='unknown-helper-outcome')worker.helpers=[{outcome:'unknown'}];
   if(scenario==='helper-missing')delete worker.helpers;
   if(scenario==='no-stage')delete worker.stage;
   if(scenario==='projection-only'){worker.state='running';worker.stage='input_accepted'}
   if(scenario==='worker-id-missing')delete worker.dispatchId;
   return {dispatch:{id:'disp',status:endReport||completion?'completed':'stopped',runId:'run_fixture',taskId:'native_task'},worker,projection:{liveness:{verdict:'exited'}}};
  }
  if(args[1]==='worker-read')return endReport?{source:'transcript',dispatchId:'disp',sourceExact:true,transcript:{messages:[{role:'assistant',blocks:[{type:'text',text:'SUPER_AGENT_REPORT\n'+JSON.stringify({taskId:scenario==='other-report'?'alien':goalId,version:1,attempt:1,outcome:'success',summary:'done'})}]}]}}:{};
  if(args[1]==='inbox')return {messages:scenario==='worker-done'?[{type:'worker_done',id:'done-message',run_id:'run_fixture',from_handle:'structworker_fixture',payload:{taskId:'native_task',dispatchId:'disp',outcome:'succeeded'}}]:[]};
 });
 const c=new Controller({},store,adapter);c.start();try{goalId=store.create('frozen original with receiver evidence').id;
 const request={requestId:'never-reissue',frozen:true,count:1,retryAt:0};
 store.change(goalId,s=>Object.assign(s,{state:'cancel_pending',runVersion:s.version,attempt:1,workerId:'w',launchToken:'t',stopAttempted:true,stopRequest:request,run:{kind:'supervised',taskId:s.id,version:s.version,attempt:1,workerId:'w',dispatchId:'disp',orcaRunId:'run_fixture',handle:'structworker_fixture'}}));
 const finished=['exact-report','worker-done'].includes(scenario);
 await c.observe(store.get(goalId));await c.observe(store.get(goalId));
 const current=store.get(goalId);
 assert.equal(current.state,finished?'cancelled':'cancel_pending');
 assert.equal(mutations.length,0);
 assert.equal(store.history(goalId,10,'stop_confirmed').length,finished?1:0);
 if(!finished){assert.deepEqual(current.stopRequest,request);assert.equal(current.run.dispatchId,'disp')}
 }finally{c.close()}
});

for(const scenario of ['missing','unknown','error','verified'])test('S3 native worker-stop ACK requires complete helper proof: '+scenario,async t=>{
 const {store,adapter,mutations}=rig(t,args=>{
  if(args[1]==='worker-show')return {dispatch:{id:'disp',status:'dispatched'},worker:{dispatchId:'disp',state:'running'},projection:{liveness:{verdict:'live'}}};
  if(args[1]==='worker-stop'){const receipt={dispatchId:'disp',state:'stopped',processAction:'closed_agent_terminal',helpers:[]};if(scenario==='missing')delete receipt.helpers;if(scenario==='unknown')receipt.helpers=[{outcome:'unknown'}];if(scenario==='error')receipt.helperStopError='unknown helper';return receipt}
 });
 const c=new Controller({},store,adapter);c.start();try{const id=store.create('cancel once').id;
 store.change(id,s=>Object.assign(s,{state:'cancel_pending',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp'}}));
 await c.observe(store.get(id));await c.observe(store.get(id));assert.equal(store.get(id).state,scenario==='verified'?'cancelled':'cancel_pending');assert.equal(mutations.filter(x=>x[1]==='worker-stop').length,1);
 if(scenario!=='verified'){assert.equal(store.get(id).stopRequest.frozen,true);assert.equal(store.get(id).run.dispatchId,'disp')}
 }finally{c.close()}
});
for(const scenario of ['missing','unknown','error','verified'])test('S3 quota stop requires complete receiver stop proof before reassignment: '+scenario,async t=>{
 const {store,adapter,mutations}=rig(t,args=>{
  if(args[1]==='worker-show'){const worker={dispatchId:'disp',state:'stopped',stage:'process_stopped',helpers:[]};if(scenario==='missing')delete worker.helpers;if(scenario==='unknown')worker.helpers=[{outcome:'unknown'}];if(scenario==='error')worker.helperStopError='unknown helper';return {dispatch:{id:'disp',status:'failed'},worker,projection:{liveness:{verdict:'exited'}}}}
  if(args[1]==='worker-read')return {};
 });
 const c=new Controller({workers:[{id:'w',family:'first',roles:['any']},{id:'backup',family:'backup',roles:['any']}],maxAttempts:3},store,adapter);c.start();try{const id=store.create('quota withdrawal').id;
 const stop={at:1,retryAt:Date.now()+600000};store.change(id,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp',quotaStop:stop}}));
 await c.observe(store.get(id));await c.observe(store.get(id));const row=store.get(id),verified=scenario==='verified';
 assert.equal(row.state,verified?'queued':'running');assert.equal(store.history(id,20,'worker_reassign').length,Number(verified));assert.equal(mutations.length,0);if(!verified){assert.equal(row.run.dispatchId,'disp');assert.deepEqual(row.run.quotaStop,stop)}
 }finally{c.close()}
});

for(const verified of [false,true])test('S3 strong quota stop ACK cannot override weaker receiver readback: '+verified,async t=>{
 let issued=false;
 const {store,adapter,mutations}=rig(t,args=>{
  if(args[1]==='worker-show')return {dispatch:{id:'disp',runId:'run_fixture',taskId:'native_task',status:issued?'failed':'dispatched'},worker:{dispatchId:'disp',state:issued?'stopped':'ready',stage:issued?'process_stopped':'input_accepted',orcaSessionId:'sess_fixture',...(issued&&verified?{helpers:[]}:{})},projection:{stage:{activity:'idle'}}};
  if(args[1]==='show')return {places:[{state:'idle'}]};
  if(args[1]==='read')return {state:'done',orcaSessionId:args[2],entries:[{kind:'error',text:'Individual quota reached.'}]};
  if(args[1]==='worker-read')return {dispatchId:'disp',source:'transcript',sourceExact:true,transcript:{messages:[]}};
  if(args[1]==='inbox')return {messages:[]};
  if(args[1]==='worker-stop'){issued=true;return {dispatchId:'disp',state:'stopped',processAction:'closed_agent_session',helpers:[]}};
 });
 const c=new Controller({workers:[{id:'w',family:'first',roles:['any']},{id:'backup',family:'backup',roles:['any']}],maxAttempts:3},store,adapter);c.start();try{const id=store.create('quota withdrawal admission').id;
 store.change(id,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp',orcaRunId:'run_fixture',handle:'structworker_fixture',sessionId:'orca_session_id:sess_fixture'}}));
 await c.observe(store.get(id));await c.observe(store.get(id));const row=store.get(id);assert.equal(mutations.filter(x=>x[1]==='worker-stop').length,1);
 assert.equal(store.history(id,20,'worker_reassign').length,Number(verified));
 assert.equal(row.state,verified?'queued':'running');if(!verified)assert.equal(row.run.dispatchId,'disp');
 }finally{c.close()}
});

test('S3 lost quota stop survives controller handoff and only actual receiver proof reassigns once',async t=>{
 let issued=false,verified=false;
 const {dir,store,adapter,mutations}=rig(t,args=>{
  if(args[1]==='worker-show')return {dispatch:{id:'disp',runId:'run_fixture',taskId:'native_task',status:issued?'failed':'dispatched'},worker:{dispatchId:'disp',state:issued?'stopped':'ready',stage:issued?'process_stopped':'input_accepted',orcaSessionId:'sess_fixture',helpers:verified?[]:[{outcome:'unconfirmed'}]},projection:{stage:{activity:'idle'}}};
  if(args[1]==='show')return {places:[{state:'idle'}]};
  if(args[1]==='read')return {state:'done',orcaSessionId:args[2],entries:[{kind:'error',text:'Individual quota reached.'}]};
  if(args[1]==='worker-read')return {dispatchId:'disp',source:'transcript',sourceExact:true,transcript:{messages:[]}};
  if(args[1]==='inbox')return {messages:[]};
  if(args[1]==='worker-stop'){issued=true;throw Error('lost original stop acknowledgement')};
 });
 const settings={workers:[{id:'w',family:'first',roles:['any']},{id:'backup',family:'backup',roles:['any']}],maxAttempts:3};
 const id=store.create('quota stop handoff').id;store.change(id,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp',orcaRunId:'run_fixture',handle:'structworker_fixture',sessionId:'orca_session_id:sess_fixture'}}));
 const c=new Controller(settings,store,adapter);c.start();try{const row=store.get(id);await Promise.all([c.observe(row),c.observe(row)]);assert.equal(store.get(id).state,'running');assert.ok(store.get(id).run.quotaStop);assert.equal(mutations.filter(x=>x[1]==='worker-stop').length,1)}finally{c.close()}
 const peer=new Store(dir),next=new Controller(settings,peer,adapter);next.start();try{
  const pinned=peer.get(id);await next.observe(pinned);assert.equal(peer.get(id).state,'running');assert.equal(peer.get(id).run.dispatchId,'disp');
  verified=true;await Promise.all([next.observe(pinned),next.observe(pinned)]);
  assert.equal(peer.get(id).state,'queued');assert.equal(peer.history(id,20,'worker_reassign').length,1);assert.equal(mutations.filter(x=>x[1]==='worker-stop').length,1);
 }finally{next.close();peer.close()}
});

for(const scenario of ['report','completion','refusal','malformed','strong-old-report'])test('S3 stale native observation cannot overtake committed unknown quota stop: '+scenario,async t=>{
 let issued=false,verified=scenario==='strong-old-report',goalId,release,started,first=true;
 const waiting=new Promise(r=>started=r);
 const fixture=rig(t,args=>{
  if(args[1]==='worker-show')return {dispatch:{id:'disp',runId:'run_fixture',taskId:'native_task',status:scenario==='completion'?'completed':'failed'},worker:{dispatchId:'disp',state:'stopped',stage:'process_stopped',orcaSessionId:'sess_fixture',helpers:verified?[]:[{outcome:'unconfirmed'}]},projection:{liveness:{verdict:'exited'}}};
  if(args[1]==='show')return {places:[{state:'idle'}]};
  if(args[1]==='read'){
   const entry=!issued?{kind:'error',text:'Individual quota reached.'}:['report','strong-old-report'].includes(scenario)?{kind:'message',role:'assistant',text:'SUPER_AGENT_REPORT\n'+JSON.stringify({taskId:goalId,version:1,attempt:1,outcome:'success',summary:'original report'})}:scenario==='refusal'?{kind:'error',text:'user sensitive words detected: fixture'}:scenario==='malformed'?{kind:'message',role:'assistant',text:'SUPER_AGENT_REPORT\n{"quota":false}'}:{kind:'message',role:'assistant',text:'done'};
   return {state:'done',orcaSessionId:args[2],entries:[entry]};
  }
  if(args[1]==='worker-read')return {dispatchId:'disp',source:'transcript',sourceExact:true,transcript:{messages:[]}};
  if(args[1]==='inbox')return {messages:scenario==='completion'?[{type:'worker_done',run_id:'run_fixture',from_handle:'structworker_fixture',id:'original-message',payload:{taskId:'native_task',dispatchId:'disp',outcome:'succeeded'}}]:[]};
  if(args[1]==='worker-stop'){issued=true;throw Error('lost ACK')}
 });
 const {dir,store,execute,mutations}=fixture,adapter=new Orca(config,{execute(bin,args,opts,cb){
  if(first&&args[1]==='worker-show'){first=false;release=()=>execute(bin,args,opts,cb);started();return}return execute(bin,args,opts,cb)
 }});
 const settings={workers:[{id:'w',family:'first',roles:['any']},{id:'backup',family:'backup',roles:['any']}],maxAttempts:3};
 const c=new Controller(settings,store,adapter);c.start();const peer=new Store(dir);
 try{
 goalId=store.create('stale observer snapshot').id;
 store.change(goalId,s=>Object.assign(s,{state:'running',phase:'implement',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:{kind:'supervised',taskId:goalId,version:1,attempt:1,workerId:'w',dispatchId:'disp',orcaRunId:'run_fixture',handle:'structworker_fixture',sessionId:'orca_session_id:sess_fixture'}}));
 const old=store.get(goalId),stale=c.observe(old);await waiting;
 await c.stopLimitedWorker(old,{quota:true,dispatchId:'disp',sessionId:'orca_session_id:sess_fixture'},c.grant);
 assert.ok(peer.get(goalId).run.quotaStop);release();await stale;
 const pinned=peer.get(goalId);assert.equal(pinned.state,'running');assert.equal(pinned.run.dispatchId,'disp');assert.ok(pinned.run.quotaStop);
 assert.equal(peer.history(goalId,20,'worker_reassign').length,0);assert.equal(mutations.filter(x=>x[1]==='worker-stop').length,1);
 if(['report','strong-old-report'].includes(scenario)){
  assert.equal(peer.history(goalId,20,'worker_report').length,1);
  verified=true;await Promise.all([c.observe(pinned),c.observe(pinned)]);
  assert.equal(peer.get(goalId).run,null);assert.equal(peer.history(goalId,20,'worker_report').length,1);
  assert.equal(mutations.filter(x=>x[1]==='worker-stop').length,1);
 }
 }finally{c.close();peer.close()}
});
for(const state of ['report_pending','late_report'])test('S3 user cancellation cannot drop a durable unknown quota stop: '+state,t=>{
 const {store}=rig(t);const id=store.create('cancel while quota stop unknown').id;
 const run={kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp',quotaStop:{at:1}};
 store.change(id,s=>Object.assign(s,{state:state==='late_report'?'needs_input':state,runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:state==='late_report'?null:run,...(state==='late_report'&&{lateReport:{run,until:0,checkAfter:0}})}));
 store.cancel(id);const row=store.get(id);assert.equal(row.state,'cancel_pending');assert.deepEqual(row.run.quotaStop,run.quotaStop);assert.equal(row.run.dispatchId,'disp');
});

for(const action of ['revise','expired-readback'])test('S3 parked legacy quota stop cannot disappear on '+action,async t=>{
 const {store,adapter,mutations}=rig(t);const id=store.create('old quota freeze').id;
 const run={kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp',quotaStop:{at:1}};
 store.change(id,s=>Object.assign(s,{state:'needs_input',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run:null,lateReport:{run,until:0,checkAfter:0}}));
 if(action==='revise')store.update(id,'new instruction cannot erase prior receipt');else{
  const c=new Controller({},store,adapter);c.start();try{await c.recoverLateReport(store.get(id))}finally{c.close()}
 }
 const row=store.get(id);assert.equal(row.state,'running');assert.equal(row.run.dispatchId,'disp');assert.deepEqual(row.run.quotaStop,run.quotaStop);assert.ok(!row.lateReport);assert.equal(mutations.length,0);
});
