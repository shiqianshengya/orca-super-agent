import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as mod from 'node:module'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
mod.registerHooks?.({resolve(s,c,n){if(s.startsWith('.')&&c.parentURL)for(const ext of ['.ts','/index.ts']){const u=new URL(s+ext,c.parentURL);if(existsSync(u))return n(u.href,c)}return n(s,c)}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2:c}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {registerNativeHostRpc}=await import('../../../src/main/runtime/rpc/super-agent-native-host-rpc.ts')
const {WORKER_PREPARE_DOMAIN:domain}=await import('../../../src/main/runtime/orchestration/db/worker-dispatch/native-worker-preparation.ts')
const prep='superAgentV2.workerIntentPrepare',status='superAgentV2.workerIntentStatus'
const hash=x=>createHash('sha256').update(x).digest('hex')
const callerFingerprint=hash('synthetic private host fixture only'),runtimeId='native_fixture'
const kinds={'worker.start':'orchestration.workerStart','worker.stop':'orchestration.workerStop'}
const denied={state:'unknown',reason:'denied-or-unavailable'}
function makeIntent(kind,extra={}){
 const body={protocol:'receiver-envelope/v2',kind,runtimeId,receiverId:'reader_fixture',queueScope:'queue_fixture',taskId:'task_external',attempt:1,runVersion:1,launchToken:'launch_fixture',operationId:'op_'+kind,dispatchKey:'key_'+kind,...Object.fromEntries(['targetSHA256','resourceSHA256','grantSHA256','budgetSHA256','argumentsSHA256','contentSHA256','contextSHA256'].map(k=>[k,hash(k)])),...extra}
 return {...body,requestSHA256:hash(c(body))}
}
function fixture(db,keys=generateKeyPairSync('ed25519')){
 const publicKeyDer=keys.publicKey.export({format:'der',type:'spki'}),signerPin=hash(publicKeyDer),now=Date.now()
 const signer={domain,runtimeId,callerFingerprint,signerPin,signerEpoch:7,publicKeyDer,notBefore:now-100000,notAfter:now+100000}
 const a={signer,wire:null,epoch:8,current:true,loseAck:false,switchAfterRead:0}
 const binding={db,runtimeId,callerFingerprint,authority:{currentSigner:()=>a.signer,currentGrantWire(){if(a.switchAfterRead>0&&--a.switchAfterRead===0)return null;return a.wire}}}
 function bind(withOwner=true){
  return registerNativeHostRpc({readContext:{db:db.db,runtimeId},readSource:{current:()=>null},...(withOwner?{workerPreparation:binding}:{}),channel:{callerFingerprint,withCurrentLease(b,f){f({callerFingerprint,grantEpoch:a.epoch,requestSHA256:b.requestSHA256,isCurrent:()=>a.current,commitIfCurrent(bytes){if(!a.current||a.loseAck)return false;a.reply=JSON.parse(Buffer.from(bytes));return true}})}}})
 }
 let rpc=bind()
 function call(method,intent){a.reply=null;const sent=rpc.dispatch(c({id:'request',method,params:intent}));return sent?a.reply.result:null}
 function grant(intent,native,changes={},sigDomain=domain){
  const payload={domain,rights:'record-and-read-original-intent-only',callerFingerprint,signerPin,signerEpoch:7,grantEpoch:8,issuedAt:now-100,expiresAt:now+80000,intent,native,...changes}
  return c({payload,signature:sign(null,Buffer.from(sigDomain+'\0'+c(payload)),keys.privateKey).toString('base64')})
 }
 return {a,call,grant,keys,bind,reset(){rpc=bind()},count:()=>db.db.prepare('SELECT count(*) AS n FROM native_worker_preparations').get().n}
}
function setup(db){db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',callerFingerprint)
 const run=db.createRun({objective:'synthetic local target',coordinatorHandle:'term_parent',coordinatorPaneKey:'pane_parent',coordinatorOrcaSessionId:null})
 const task=db.createTask({runId:run.id,spec:'fixture'})
 return {run,task}}
function makeNative(i,runId,taskId,dispatchId=null,stopPinSHA256=null){return {method:kinds[i.kind],requestId:'native_'+i.kind,payloadHash:hash(i.kind),runId,taskId,dispatchId,stopPinSHA256}}
const receipt=n=>({method:n.method,requestId:n.requestId,callerFingerprint,payloadHash:n.payloadHash})
test('private prepare/status correlate real native transactions without issuing any provider verdict; lost response recovers the original',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-worker-prep-')),file=join(dir,'orchestration.sqlite')
 let db=new OrchestrationDb(file)
 try{
  const {run,task}=setup(db),f=fixture(db),i=makeIntent('worker.start'),n=makeNative(i,run.id,task.id)
  f.a.wire=f.grant(i,n)
  assert.deepEqual(f.call(status,i),denied);assert.equal(f.count(),0)
  f.a.loseAck=true;assert.equal(f.call(prep,i),null);f.a.loseAck=false
  assert.equal(f.count(),1);const before=f.call(status,i)
  assert.deepEqual(before,{state:'unknown',preparation:'recorded',nativeEntry:null,physicalOutcome:'unknown',requestSHA256:i.requestSHA256})
  assert.deepEqual(f.call(prep,i),before);assert.equal(f.count(),1)
  assert.equal(db.getMutationReceipt(callerFingerprint,n.requestId),undefined,'prepare is not native admission')
  const id=db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:2,mutationReceipt:receipt(n)}).dispatch.id
  assert.deepEqual(f.call(status,i),{...before,nativeEntry:'start-claimed'})
  db.prepareStartingWorkerAuthority({dispatchId:id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'inc_fixture',worktreeId:'worktree_fixture',effects:[],setupState:'ready',terminalOwnership:'external'})
  db.markWorkerDispatchReady(id)
  const d=db.getDispatchContextById(id),w=db.getWorkerDispatch(id),stop=makeIntent('worker.stop')
  const expectedNativeTarget=hash(JSON.stringify([runtimeId,d.run_id,d.task_id,id,d.contract_version,d.consumer_generation,d.assignee_handle,d.assignee_pane_key,d.assignee_orca_session_id,d.process_incarnation,w.worktree_id,w.runtime_epoch]))
  const sn=makeNative(stop,run.id,task.id,id,expectedNativeTarget);f.a.wire=f.grant(stop,sn)
  assert.equal(f.call(prep,stop).nativeEntry,null)
  db.beginMutationReceipt(receipt(sn));assert.equal(db.beginWorkerStop(id,runtimeId,receipt(sn)).disposition,'stopping')
  assert.equal(f.call(status,stop).nativeEntry,'stop-fenced')
  const wire=f.a.wire;db.close();db=new OrchestrationDb(file);const g=fixture(db,f.keys);g.a.wire=wire
  const observed=g.call(status,stop);assert.equal(observed.state,'unknown');assert.equal(observed.nativeEntry,'stop-fenced')
  assert.ok(!('retrySafe'in observed)&&!('effects'in observed)&&!('receiptId'in observed));g.a.wire=null
  assert.deepEqual(g.call(status,stop),denied)
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
test('scope/signer/lease, conflicts, and old native receipts cannot create a new V2 preparation',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {run,task}=setup(db),f=fixture(db),i=makeIntent('worker.start'),n=makeNative(i,run.id,task.id)
  const noSigner=f.a.signer;f.a.signer=null;assert.ok(!f.bind().registeredMethods.includes(prep));f.a.signer=noSigner
  assert.ok(!f.bind(false).registeredMethods.includes(status))
  for(const [changes,sigDomain] of [[{rights:'execute'},domain],[{grantEpoch:9},domain],[{signerPin:hash('wrong')},domain],[{callerFingerprint:hash('foreign')},domain],[{expiresAt:Date.now()-1},domain],[{},'orca.native-run-owner-grant/v1']]){
   f.a.wire=f.grant(i,n,changes,sigDomain);assert.deepEqual(f.call(prep,i),denied);assert.equal(f.count(),0)
  }
  f.a.wire=f.grant(i,{...n,method:kinds['worker.stop']});assert.deepEqual(f.call(prep,i),denied)
  f.a.wire=f.grant(i,n);f.a.switchAfterRead=2;assert.deepEqual(f.call(prep,i),denied);assert.equal(f.count(),0)
  assert.equal(f.call(prep,i).preparation,'recorded')
  const other=makeIntent('worker.start',{attempt:2});f.a.wire=f.grant(other,n)
  assert.deepEqual(f.call(prep,other),denied);assert.equal(f.count(),1)
  const late=makeIntent('worker.stop'),sn=makeNative(late,run.id,task.id,'ctx_fixture',hash('stop pin'))
  db.beginMutationReceipt(receipt(sn));f.a.wire=f.grant(late,sn);assert.deepEqual(f.call(prep,late),denied);assert.equal(f.count(),1)
  f.a.epoch++;assert.deepEqual(f.call(status,i),denied)
 }finally{db.close()}
})

test('only the previously bound original can contribute entry evidence; generic receipt fields and wrong target do not',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {run,task}=setup(db),f=fixture(db),i=makeIntent('worker.start'),n=makeNative(i,run.id,task.id)
  f.a.wire=f.grant(i,n);assert.equal(f.call(prep,i).nativeEntry,null)
  const other=db.createTask({runId:run.id,spec:'not the original target'})
  db.createStartingWorkerDispatch({taskId:other.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:2,mutationReceipt:receipt(n)})
  assert.equal(f.call(status,i).nativeEntry,null)
  db.db.prepare('UPDATE native_worker_preparations SET entry_target_hash=?').run(hash('unmatched'))
  assert.equal(f.call(status,i).nativeEntry,null)
  db.db.prepare('UPDATE native_worker_preparations SET native_task_id=?').run(other.id)
  assert.deepEqual(f.call(status,i),denied)
 }finally{db.close()}
})

const {nativeWorkerStopFence,isConsumedPrivateWorkerFenceId}=await import('../../../src/main/runtime/orchestration/db/worker-dispatch/native-worker-stop-fence.ts')
const {WORKER_STOP_FENCE_DOMAIN:fenceDomain}=await import('../../../src/main/runtime/orchestration/db/worker-dispatch/native-worker-preparation.ts')
const fenceRights='fence-single-ready-local-worker-without-provider-effects'
const executionId='stopf_e5b46a7a-02ef-4f04-a0e8-dca414f8e764'
function stopScene(db,base,keys,physical={}){
 const {run,task}=base??setup(db),f=fixture(db,keys),i=makeIntent('worker.stop'),st=makeIntent('worker.start')
 const id=db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator:physical.creator??{kind:'system'},maxDepth:2}).dispatch.id
 if(physical.beforeAuthority)physical.beforeAuthority(id)
 db.prepareStartingWorkerAuthority({dispatchId:id,handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:physical.incarnation??'inc_fixture',worktreeId:'worktree_fixture',effects:[],setupState:'ready',terminalOwnership:physical.ownership??'external'})
 db.markWorkerDispatchReady(id)
 const d=db.getDispatchContextById(id),w=db.getWorkerDispatch(id)
 const pin=hash(JSON.stringify([runtimeId,d.run_id,d.task_id,id,d.contract_version,d.consumer_generation,d.assignee_handle,d.assignee_pane_key,d.assignee_orca_session_id,d.process_incarnation,w.worktree_id,w.runtime_epoch]))
 const n={...makeNative(i,run.id,task.id,id,pin),requestId:executionId}
 f.a.signer={...f.a.signer,domain:fenceDomain};f.a.fresh=true
 const b={db,runtimeId,callerFingerprint,authority:{currentSigner:()=>f.a.signer,currentGrantWire:()=>f.a.wire},currentFirstHandoff:()=>f.a.fresh}
 const g=(n2=n,over={})=>f.grant(i,n2,{domain:fenceDomain,rights:fenceRights,...over},fenceDomain)
 f.a.wire=g()
 const call=(write=true)=>nativeWorkerStopFence(b,i,f.a.epoch,()=>f.a.current,write)
 return {f,i,st,n,id,b,g,call,run,task}
}
const {bindWorkerTerminal,unbindWorkerTerminal}=await import('../../../src/main/runtime/orchestration/db/worker-terminal/worker-bound-terminals.ts')
test('private single Job stop does not fence a worker with another bound terminal resource',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {id,call,n}=stopScene(db)
  bindWorkerTerminal(db,{dispatchId:id,terminalHandle:'setup_owned',paneKey:'pane_setup',role:'setup'})
  assert.deepEqual(call(),denied);assert.equal(db.getWorkerDispatch(id).state,'ready')
  assert.equal(isConsumedPrivateWorkerFenceId(db,n.requestId),false)
 }finally{db.close()}
})
test('a reused original terminal with resources bound to its historical origin cannot fence under singleton scope',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  const olderTask=db.createTask({runId:z.run.id,spec:'separate prior owner'})
  const origin=db.createStartingWorkerDispatch({taskId:olderTask.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:2}).dispatch.id
  assert.ok(db.getWorkerTerminalResourceByOwner(z.id))
  // Stored custody transfer shape: current worker/owner remains z.id, terminal resource origin
  // is the earlier dispatch (the actual worker_bound_terminals table keys by origin).
  db.db.prepare('UPDATE worker_terminal_resources SET origin_dispatch_id=? WHERE owner_dispatch_id=?').run(origin,z.id)
  bindWorkerTerminal(db,{dispatchId:origin,terminalHandle:'original_setup',paneKey:'old_pane',role:'setup'})
  assert.equal(db.getWorkerTerminalResourceByOwner(z.id).origin_dispatch_id,origin)
  assert.deepEqual(z.call(),denied)
  assert.equal(db.getWorkerDispatch(z.id).state,'ready')
  assert.equal(isConsumedPrivateWorkerFenceId(db,z.n.requestId),false)
  unbindWorkerTerminal(db,'original_setup')
  assert.deepEqual(z.call(),denied,'reused terminal still outside singleton scope after a bound row disappears')
 }finally{db.close()}
})
test('separately signed private stop fence enters the real native CAS exactly once, without a physical verdict',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-stop-fence-')),file=join(dir,'orchestration.sqlite')
 let db=new OrchestrationDb(file)
 try{
  const {f,b,n,i,id,call}=stopScene(db)
  assert.deepEqual(call(false),denied)
  assert.equal(isConsumedPrivateWorkerFenceId(db,n.requestId),false)
  const result=call()
  assert.deepEqual(result,{state:'unknown',nativeEntry:'stop-fenced',physicalOutcome:'unknown',requestSHA256:i.requestSHA256})
  assert.equal(db.getWorkerDispatch(id).state,'stopping')
  assert.equal(db.getMutationReceipt(callerFingerprint,n.requestId),undefined)
  assert.equal(isConsumedPrivateWorkerFenceId(db,n.requestId),true)
  assert.throws(()=>db.beginMutationReceipt(receipt(n)),/private native stop fence/)
  assert.throws(()=>db.db.exec('DELETE FROM native_worker_stop_fences'),/retained/)
  assert.throws(()=>db.db.exec("UPDATE native_worker_stop_fences SET grant_epoch=100"),/immutable/)
  assert.equal(isConsumedPrivateWorkerFenceId(db,'other'),false)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM native_worker_stop_fences').get().n,1)
  f.a.fresh=false;assert.deepEqual(call(),result)
  db.close();db=new OrchestrationDb(file);b.db=db;assert.deepEqual(call(false),result)
  f.a.signer={...f.a.signer,signerEpoch:99};assert.deepEqual(call(false),denied)
  assert.equal(isConsumedPrivateWorkerFenceId(db,n.requestId),true)
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
test('no first-use, preparation-only rights, mismatched dispatch pin, revoked lease, and failed native transition never fence',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {f,b,n,id,g,call,i}=stopScene(db),check=()=>{assert.deepEqual(call(),denied);assert.equal(db.getWorkerDispatch(id).state,'ready');assert.equal(isConsumedPrivateWorkerFenceId(db,n.requestId),false)}
  f.a.fresh=false;check();f.a.fresh=true
  f.a.wire=f.grant(i,n);check()
  f.a.wire=g(n,{rights:'record-and-read-original-intent-only'});check()
  f.a.wire=g({...n,stopPinSHA256:hash('wrong original process')});check()
  f.a.wire=g({...n,requestId:'arbitrary-legacy-id'});check()
  f.a.wire=g();let seen=0;b.currentFirstHandoff=()=>++seen===1;check()
  b.currentFirstHandoff=()=>true
  db.db.exec(`CREATE TRIGGER test_stop_abort BEFORE UPDATE ON worker_dispatches WHEN NEW.state='stopping' BEGIN SELECT RAISE(ABORT,'native CAS failed'); END`);check()
  db.db.exec('DROP TRIGGER test_stop_abort')
  db.beginMutationReceipt(receipt(n));check()
 }finally{db.close()}
})

test('a retained fence rejects INSERT OR REPLACE for every original key even with recursive triggers off',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {call}=stopScene(db);assert.equal(call().nativeEntry,'stop-fenced')
  db.db.exec('PRAGMA recursive_triggers=OFF')
  const before=db.db.prepare('SELECT * FROM native_worker_stop_fences').get()
  const names=Object.keys(before), sql='INSERT OR REPLACE INTO native_worker_stop_fences('+names.join(',')+') VALUES('+names.map(()=>'?').join(',')+')'
  const base={...before,dispatch_key:'d2',operation_id:'o2',native_id:'n2',original_target_hash:hash('other'),grant_sha:hash('not original')}
  for(const changes of [{dispatch_key:before.dispatch_key},{operation_id:before.operation_id},{native_id:before.native_id},{original_target_hash:before.original_target_hash}]){
   const row={...base,...changes};assert.throws(()=>db.db.prepare(sql).run(...names.map(k=>row[k])),/retained/)
   assert.deepEqual(db.db.prepare('SELECT * FROM native_worker_stop_fences').get(),before)
  }
 }finally{db.close()}
})
test('a recorded native stop fence bars an observing preparation under its original operation, dispatch key, or private native ID',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {call,f,n,i}=stopScene(db);assert.equal(call().nativeEntry,'stop-fenced')
  f.a.signer={...f.a.signer,domain};f.reset()
  for(const [ids,native] of [[{operationId:'different_op'}, {...n,requestId:'different_id'}],[{dispatchKey:'different_key'}, {...n,requestId:'different_id'}],[{operationId:'other',dispatchKey:'different_key'},n]]){
   const other=makeIntent('worker.stop',ids);f.a.wire=f.grant(other,native);assert.deepEqual(f.call(prep,other),denied)
   assert.equal(f.count(),0)
  }
 }finally{db.close()}
})

test('changing an existing preparation or ordinary receipt cannot reclaim a private original',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const {f,call,i,n}=stopScene(db);assert.equal(call().nativeEntry,'stop-fenced')
  f.a.signer={...f.a.signer,domain};f.reset()
  const other=makeIntent('worker.stop',{operationId:'other_op',dispatchKey:'other_key'})
  const otherNative={...n,requestId:'ordinary_other'}
  f.a.wire=f.grant(other,otherNative);assert.equal(f.call(prep,other).preparation,'recorded')
  for(const [field,value] of [['dispatch_key',i.dispatchKey],['operation_id',i.operationId],['native_request_id',n.requestId]]){
   assert.throws(()=>db.db.prepare('UPDATE native_worker_preparations SET '+field+'=?').run(value),/already bound/)
  }
  db.beginMutationReceipt(receipt(otherNative))
  assert.throws(()=>db.db.prepare('UPDATE mutation_receipts SET request_id=? WHERE request_id=?').run(n.requestId,otherNative.requestId),/private native stop fence/)
 }finally{db.close()}
})

const {default:NativeStore}=await import('../../../src/main/sqlite/sync-database.ts')
const {provisionDaemonOriginalStopLedger,receiveFromDaemonStopOwner}=await import('../../../src/main/daemon/terminal-host/daemon-original-stop-receiver.ts')
const {readMainDaemonStopAnchor}=await import('../../../src/main/runtime/orchestration/db/worker-dispatch/native-worker-stop-main-anchor.ts')
function daemonSetup(db,disk,ownership='created'){
 const incarnationId='587fd201-b806-419c-8253-02f8ab9c2ec8',sessionId='pty_fixture',terminalHandle='term_fixture',processIncarnation=sessionId+':'+incarnationId
 const {b,i,n,call}=stopScene(db,undefined,undefined,{incarnation:processIncarnation,ownership})
 assert.equal(call().nativeEntry,'stop-fenced')
 const runtime={getRuntimeId:()=>runtimeId,getExistingOrchestrationDb:()=>db,getTerminalPtyIdForHandle:()=>sessionId,
   getTerminalPaneKey:()=>'pane_fixture',getTerminalProcessIncarnation:()=>processIncarnation}
 const empty=hash(c([])),target={nativeId:n.requestId,fencePinSHA256:n.stopPinSHA256,helpersSHA256:empty,runId:n.runId,taskId:n.taskId,
  dispatchId:n.dispatchId,worktreeId:'worktree_fixture',terminalHandle,sessionId,incarnationId}
 const getAnchor=(_i,t)=>readMainDaemonStopAnchor(b,_i,8,t,runtime,()=>true)
 const anchor=getAnchor(i,target)
 const localTarget={...target,mainFenceSHA256:anchor??hash('unbound')}
 const domain='orca.daemon-original-stop-entry/v1',rights='reserve-single-original-daemon-stop-only',keys=generateKeyPairSync('ed25519')
 const der=keys.publicKey.export({format:'der',type:'spki'}),now=Date.now(),peerFingerprint=hash('synthetic distinct daemon peer')
 const daemonGeneration='4f0d546d-d0e4-4cbf-bd41-0a44e5d549a7',ledgerId=provisionDaemonOriginalStopLedger(disk)
 const a={current:true,inCreation:false,signer:{domain,peerFingerprint,daemonGeneration,ledgerId,epoch:5,pin:hash(der),der,from:now-60000,to:now+120000},wire:null}
 const binding={db:disk,ledgerId,daemonGeneration,peerFingerprint,authority:{currentSigner:()=>a.signer,currentGrantWire:()=>a.wire,currentMainFenceAnchor:getAnchor}}
 function issue(extra={},t=localTarget,sigDomain=domain){const payload={domain,rights,peerFingerprint,daemonGeneration,ledgerId,signerPin:hash(der),signerEpoch:5,epoch:6,issuedAt:now-500,expiresAt:now+90000,intent:i,target:t,...extra}
  return c({payload,signature:sign(null,Buffer.from(sigDomain+'\0'+c(payload)),keys.privateKey).toString('base64')})}
 a.wire=issue()
 const s={sessionId,terminalHandle,incarnationId,isAlive:true,isTerminating:false}
 const sessions=new Map([[sessionId,s]]),busy=new Set()
 const receive=mode=>receiveFromDaemonStopOwner(binding,i,6,mode,()=>a.current,sessions,id=>busy.has(id),()=>a.inCreation)
 return {a,binding,busy,receive,s,sessions,issue,anchor,i,localTarget,runtime,mainBinding:b}
}
test('a late bound terminal invalidates the original singleton main anchor before any provider entry',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-bound-stop-')),db=new OrchestrationDb(':memory:'),disk=new NativeStore(join(dir,'daemon.sqlite'))
 try {
  const z=daemonSetup(db,disk);assert.match(z.anchor,/^[a-f0-9]{64}$/)
  bindWorkerTerminal(db,{dispatchId:z.localTarget.dispatchId,terminalHandle:'late_created',paneKey:'late_pane',role:'created'})
  assert.equal(z.binding.authority.currentMainFenceAnchor(z.i,z.localTarget),null)
  assert.deepEqual(z.receive(true),denied)
 }finally{disk.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('signed main fence maps the exact owned native PTY to one durable provider slot, not a physical stop',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-daemon-slot-')),file=join(dir,'daemon.sqlite'),db=new OrchestrationDb(':memory:')
 let store=new NativeStore(file)
 try{
  const {anchor,receive,s,sessions,busy,a,binding,localTarget}=daemonSetup(db,store)
  assert.match(anchor,/^[a-f0-9]{64}$/)
  assert.deepEqual(receive(false),denied)
  s.isTerminating=true;assert.deepEqual(receive(true),denied);s.isTerminating=false
  a.inCreation=true;assert.deepEqual(receive(true),denied);a.inCreation=false
  busy.add(s.sessionId);assert.deepEqual(receive(true),denied);busy.clear()
  sessions.delete(s.sessionId);assert.deepEqual(receive(true),denied);sessions.set(s.sessionId,s)
  s.incarnationId='other';assert.deepEqual(receive(true),denied);s.incarnationId=localTarget.incarnationId
  const entered=receive(true);assert.equal(entered.daemonEntry,'original-slot-reserved');assert.equal(entered.state,'unknown')
  assert.equal(s.isAlive,true);assert.equal(s.isTerminating,false)
  s.isAlive=false;assert.deepEqual(receive(false),entered);assert.deepEqual(receive(true),entered)
  assert.equal(store.prepare('SELECT COUNT(*) AS n FROM daemon_original_stop_slots').get().n,1)
  assert.throws(()=>store.exec('INSERT OR REPLACE INTO daemon_original_stop_slots SELECT * FROM daemon_original_stop_slots'),/retained/)
  assert.throws(()=>store.exec('DELETE FROM daemon_original_stop_slots'),/retained/)
  store.close();store=new NativeStore(file);binding.db=store;assert.deepEqual(receive(false),entered)
  const replacement=new NativeStore(join(dir,'replacement.sqlite'))
  try{assert.notEqual(provisionDaemonOriginalStopLedger(replacement),binding.ledgerId);binding.db=replacement;assert.deepEqual(receive(true),denied)}finally{replacement.close()}
 }finally{store.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('daemon refuses ordinary evidence, wrong signer, unseen helper, mixed owner, and unqualified physical target',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-daemon-no-')),file=join(dir,'daemon.sqlite'),db=new OrchestrationDb(':memory:'),store=new NativeStore(file)
 try{
  const {a,issue,receive,localTarget,runtime}=daemonSetup(db,store)
  for(const w of [issue({rights:'stop'}),issue({},localTarget,'orca.native-worker-stop-fence/v1'),issue({ledgerId:'replacement'}),
    issue({peerFingerprint:hash('another caller')}),issue({}, {...localTarget,helpersSHA256:hash('has helper')}),
    issue({}, {...localTarget,sessionId:'other'}),issue({}, {...localTarget,mainFenceSHA256:hash('legacy receipt')})]){
    a.wire=w;assert.deepEqual(receive(true),denied)
  }
  a.wire=issue();a.current=false;assert.deepEqual(receive(true),denied);a.current=true
  runtime.getTerminalProcessIncarnation=()=>null;assert.deepEqual(receive(true),denied)
  assert.equal(store.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{store.close();db.close();rmSync(dir,{recursive:true,force:true})}
})

test('an externally reused terminal cannot gain a main owner anchor or a daemon slot',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-daemon-external-')),db=new OrchestrationDb(':memory:'),store=new NativeStore(join(dir,'daemon.sqlite'))
 try{const {anchor,receive}=daemonSetup(db,store,'external');assert.equal(anchor,null);assert.deepEqual(receive(true),denied)
   assert.equal(store.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{store.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
for(const drift of ['consumer-generation','coordinated-new-session']){
 test('main rejects an apparently self-consistent daemon target after original '+drift+' drift',()=>{
  const dir=mkdtempSync(join(tmpdir(),'orca-daemon-origin-')),db=new OrchestrationDb(':memory:'),store=new NativeStore(join(dir,'daemon.sqlite'))
  try{
   const q=daemonSetup(db,store),n=q.localTarget
   assert.match(q.anchor,/^[a-f0-9]{64}$/)
   let candidate=n
   if(drift==='consumer-generation'){
    db.db.prepare('UPDATE dispatch_contexts SET consumer_generation=consumer_generation+1 WHERE id=?').run(n.dispatchId)
   }else{
    const h='term_replacement',sid='other_pty',inc='923ead59-38fc-4bf2-a9cc-4ee81373583b',proc=sid+':'+inc
    db.db.prepare('UPDATE dispatch_contexts SET assignee_handle=?,process_incarnation=? WHERE id=?').run(h,proc,n.dispatchId)
    db.db.prepare('UPDATE worker_dispatches SET agent_terminal_handle=? WHERE dispatch_id=?').run(h,n.dispatchId)
    db.db.prepare('UPDATE worker_terminal_resources SET terminal_handle=?,process_incarnation=? WHERE owner_dispatch_id=?').run(h,proc,n.dispatchId)
    q.runtime.getTerminalPtyIdForHandle=()=>sid;q.runtime.getTerminalProcessIncarnation=()=>proc
    candidate={...n,sessionId:sid,incarnationId:inc,terminalHandle:h}
   }
   assert.equal(readMainDaemonStopAnchor(q.mainBinding,q.i,8,candidate,q.runtime,()=>true),null)
  }finally{store.close();db.close();rmSync(dir,{recursive:true,force:true})}
 })
}

test('a teardown that becomes active during the final grant recheck rolls back the new daemon slot',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-daemon-late-')),db=new OrchestrationDb(':memory:'),store=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const q=daemonSetup(db,store);let calls=0
  q.binding.authority.currentGrantWire=()=>{if(++calls===4)q.busy.add(q.s.sessionId);return q.a.wire}
  assert.deepEqual(q.receive(true),denied)
  assert.equal(store.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{store.close();db.close();rmSync(dir,{recursive:true,force:true})}
})

const {EFFECT_SEND,EFFECT_READ,EFFECT_MAIN_DOMAIN,EFFECT_DAEMON_DOMAIN,provisionOriginalEffectLedger,
  checkEffectGrant,effectWire}=await import('../../../src/main/daemon/server/daemon-original-stop-effect-contract.ts')
const {spawnSync}=await import('node:child_process')
const {readDurableMainEffectSend,attestMainEffectSend,checkCommittedSendWitness}=await import('../../../src/main/daemon/server/daemon-original-stop-effect-contract.ts')
const {routeOriginalDaemonEffect}=await import('../../../src/main/daemon/server/daemon-original-stop-effect-route.ts')
const {dispatchOriginalDaemonStop}=await import('../../../src/main/daemon/transport/client/daemon-original-stop-client.ts')
const {matchesDaemonStopSession}=await import('../../../src/main/daemon/terminal-host/daemon-original-stop-receiver.ts')
function transportFixture(db,main,daemon){
 const q=daemonSetup(db,daemon),senderLedgerId=provisionOriginalEffectLedger(main),receiverLedgerId=provisionOriginalEffectLedger(daemon)
 const peer={clientId:'62c98963-a096-4851-b57e-50f193996252',connectionGeneration:2,launchNonce:'d20e7496-6cd2-4d86-92c6-558a2cc05b79'}
 const mk=domain=>{const k=generateKeyPairSync('ed25519'),der=k.publicKey.export({format:'der',type:'spki'}),now=Date.now()
  return {key:k.privateKey,s:{domain,der,pin:hash(der),epoch:2,from:now-100000,to:now+100000}}}
 const m=mk(EFFECT_MAIN_DOMAIN),d=mk(EFFECT_DAEMON_DOMAIN),now=Date.now(),providerId=hash('synthetic registered provider: records only; no OS action')
 const payload={scope:'one-owned-local-stop-with-original-effect-time-guards/v1',intent:q.i,target:q.localTarget,
  peer:{...peer},peerFingerprint:q.binding.peerFingerprint,epoch:9,issuedAt:now-200,expiresAt:now+60000,
  mainPin:m.s.pin,mainEpoch:m.s.epoch,daemonPin:d.s.pin,daemonEpoch:d.s.epoch,daemonGeneration:q.binding.daemonGeneration,senderLedgerId,receiverLedgerId,providerId}
 const issue=(pl=payload,mainKey=m.key,daemonKey=d.key)=>c({payload:pl,
  mainSignature:sign(null,Buffer.from(EFFECT_MAIN_DOMAIN+'\0'+c(pl)),mainKey).toString('base64'),
  daemonSignature:sign(null,Buffer.from(EFFECT_DAEMON_DOMAIN+'\0'+c(pl)),daemonKey).toString('base64')})
 const a={wire:issue(),current:true,endpointLive:true,physicalCalls:0,sends:0,reads:0,loseAck:false,disabled:false,rollAfterClaim:false,generation:2}
 const bind=(role,db,ledgerId)=>({role,db,ledgerId,peerFingerprint:q.binding.peerFingerprint,daemonGeneration:q.binding.daemonGeneration,
  currentSigners:()=>({main:m.s,daemon:d.s}),currentWire:()=>a.wire,currentAnchor:q.binding.authority.currentMainFenceAnchor})
 const mainBinding=bind('main',main,senderLedgerId),receiver=bind('daemon',daemon,receiverLedgerId)
 mainBinding.signMainSendWitness=bytes=>sign(null,bytes,m.key).toString('base64')
 receiver.currentMainSendClaim=(i,epoch,peer,sha)=>readDurableMainEffectSend(mainBinding,i,epoch,peer,sha)
 const con={peer,binding:receiver,reservation:q.binding,reservationEpoch:6,current:()=>a.current,provider:{providerId,
  isCurrent:()=>!a.disabled,async issueOriginal(v,guard){assert.equal(guard(),true);a.physicalCalls++;if(a.loseAck)throw Error('test driver lost reply') }}}
 let lastReply=null
 const socket={destroyed:false,write(buffer){lastReply=JSON.parse(String(buffer))}},stream={destroyed:false}
 const pair={authenticatedPairEstablished:true,controlSocket:socket,streamSocket:stream}
 const enrollment={resolve:(ctl,str,id)=>ctl===socket&&str===stream&&id===peer.clientId?con:null}
 const host={matchesLiveOriginalStopTarget:(g,t)=>g===q.binding.daemonGeneration&&matchesDaemonStopSession(t,q.sessions,id=>q.busy.has(id),()=>q.a.inCreation),
  receiveOriginalWorkerStop:(b,i,e,enter,cur)=>receiveFromDaemonStopOwner(b,i,e,enter,cur,q.sessions,id=>q.busy.has(id),()=>q.a.inCreation)}
 const client={clientId:peer.clientId,isConnected:()=>true,getAuthenticatedConnectionGeneration(){return a.generation},
  getDaemonIdentity:()=>({launchNonce:peer.launchNonce}),async request(type,wire){if(type===EFFECT_SEND){a.sends++;a.lastSend=wire}else if(type===EFFECT_READ)a.reads++;else assert.fail('legacy route attempted')
   lastReply=null;await routeOriginalDaemonEffect(host,enrollment,peer.launchNonce,peer.clientId,socket,()=>pair,{id:'42',type,payload:wire},()=>a.endpointLive)
   if(a.loseAck)throw Error('synthetic disconnected');return lastReply?.payload}}
 const call=mode=>dispatchOriginalDaemonStop(client,mainBinding,q.i,9,mode,()=>a.current)
 return {q,con,client,call,a,mainBinding,receiver,peer,payload,issue,pair,host,enrollment,socket,stream,reply:()=>lastReply}
}
test('dual signed qualified transport hands off one original once; lost ACK never retries; separate original read never invokes a driver',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-effect-ipc-')),db=new OrchestrationDb(':memory:')
 const main=new NativeStore(join(dir,'main.sqlite')),daemon=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=transportFixture(db,main,daemon),u={state:'unknown',physicalOutcome:'unknown'}
  assert.deepEqual(await z.call('read'),u);assert.equal(z.a.reads,1);assert.equal(z.a.physicalCalls,0)
  z.a.loseAck=true;assert.deepEqual(await z.call('send'),u);assert.equal(z.a.sends,1);assert.equal(z.a.physicalCalls,1)
  assert.equal(z.q.s.isAlive,true,'fixture provider is not a physical stop')
  z.a.loseAck=false;assert.deepEqual(await z.call('send'),u);assert.equal(z.a.sends,1);assert.equal(z.a.physicalCalls,1)
  assert.deepEqual(await z.call('read'),u);assert.equal(z.a.reads,2);assert.equal(z.reply().payload.daemonEntry,'effect-handoff-recorded')
  // These ledgers are independent files. A new OS process can see the exact immutable original
  // on each side after ACK loss, without importing application code or invoking a provider.
  const inspect=spawnSync(process.execPath,['--input-type=module','-e',
   "import {DatabaseSync} from 'node:sqlite'; const got=process.argv.slice(1).map(p=>{const d=new DatabaseSync(p,{readOnly:true});const x=d.prepare('SELECT native_id,request_sha,role FROM daemon_original_stop_effect_claims').all();d.close();return x});process.stdout.write(JSON.stringify(got))",
   join(dir,'main.sqlite'),join(dir,'daemon.sqlite')],{encoding:'utf8',env:{...process.env,NODE_OPTIONS:''}})
  assert.equal(inspect.status,0,inspect.stderr)
  assert.deepEqual(JSON.parse(inspect.stdout),['main','daemon'].map(role=>[{native_id:z.q.localTarget.nativeId,request_sha:z.q.i.requestSHA256,role}]))
  // Direct duplicate authenticated wire, independent of sender dedup: it cannot call the receiver's driver twice.
  const original=checkEffectGrant(z.mainBinding,z.q.i,9,z.peer);await z.client.request(EFFECT_SEND,effectWire(original,'send',attestMainEffectSend(z.mainBinding,original)))
  assert.equal(z.a.physicalCalls,1)
  for(const store of [main,daemon]){assert.equal(store.prepare('SELECT COUNT(*) AS n FROM daemon_original_stop_effect_claims').get().n,1)
   assert.throws(()=>store.exec('DELETE FROM daemon_original_stop_effect_claims'),/retained/)}
 }finally{main.close();daemon.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('deferred driver guard rejects a changed daemon incarnation or joined foreign stop before any physical action',async()=>{
 for(const change of ['incarnation','foreign stop','reservation revoked','endpoint retired','receiver ledger occupied']){
  const dir=mkdtempSync(join(tmpdir(),'orca-effect-delayed-')),db=new OrchestrationDb(':memory:')
  const main=new NativeStore(join(dir,'main.sqlite')),daemon=new NativeStore(join(dir,'daemon.sqlite'))
  try{
   const z=transportFixture(db,main,daemon);let attempted=false,guarded=false,effects=0
   z.con.provider.issueOriginal=async(v,guard)=>{
    attempted=true;await Promise.resolve()
    if(change==='incarnation')z.q.sessions.set(v.t.sessionId,{...z.q.s,incarnationId:'7f7a4abf-cc08-4ae6-be98-8df0ba974651'})
    else if(change==='foreign stop')z.q.busy.add(v.t.sessionId)
    else if(change==='reservation revoked')z.q.a.wire=null
    else if(change==='endpoint retired')z.a.endpointLive=false
    else daemon.exec('BEGIN')
    try{guarded=guard();if(guarded)effects++}finally{if(change==='receiver ledger occupied')daemon.exec('ROLLBACK')}
   }
   assert.deepEqual(await z.call('send'),{state:'unknown',physicalOutcome:'unknown'})
   assert.equal(attempted,true);assert.equal(guarded,false,change);assert.equal(effects,0,change)
   await z.call('send');assert.equal(z.a.sends,1)
  }finally{main.close();daemon.close();db.close();rmSync(dir,{recursive:true,force:true})}
 }
})
test('an enrolled peer cannot turn read bytes into an original send or bypass the durable main send latch',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-effect-before-')),db=new OrchestrationDb(':memory:')
 const main=new NativeStore(join(dir,'main.sqlite')),daemon=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=transportFixture(db,main,daemon),v=checkEffectGrant(z.mainBinding,z.q.i,9,z.peer)
  const read=effectWire(v,'read');await z.client.request(EFFECT_READ,read)
  await z.client.request(EFFECT_SEND,{...read,mode:'send'});assert.equal(z.a.physicalCalls,0)
  assert.equal(main.prepare('SELECT count(*) AS n FROM daemon_original_stop_effect_claims').get().n,0)
  assert.equal(daemon.prepare('SELECT count(*) AS n FROM daemon_original_stop_effect_claims').get().n,0)
  assert.equal(daemon.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{main.close();daemon.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('a signed SEND still needs a current independent main latch, current endpoint and original reservation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-effect-witness-')),db=new OrchestrationDb(':memory:')
 const main=new NativeStore(join(dir,'main.sqlite')),daemon=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=transportFixture(db,main,daemon),check=z.receiver.currentMainSendClaim,previous=z.q.a.wire
  z.a.endpointLive=false;await z.call('send');const original=z.a.lastSend;assert.equal(typeof original.sendClaim,'string')
  z.a.endpointLive=true;z.receiver.currentMainSendClaim=()=>false;await z.client.request(EFFECT_SEND,original)
  z.receiver.currentMainSendClaim=check;await z.client.request(EFFECT_SEND,{...original,sendClaim:'A'.repeat(88)})
  z.q.a.wire=null;await z.client.request(EFFECT_SEND,original)
  assert.equal(z.a.physicalCalls,0);assert.equal(daemon.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
  assert.equal(main.prepare('SELECT count(*) AS n FROM daemon_original_stop_effect_claims').get().n,1)
  z.q.a.wire=previous;await z.client.request(EFFECT_READ,{...original,mode:'read'});assert.equal(z.a.physicalCalls,0)
  assert.equal(daemon.prepare('SELECT count(*) AS n FROM daemon_original_stop_effect_claims').get().n,0)
 }finally{main.close();daemon.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('the committed main witness must use the immutable original approved main pin AND epoch',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-effect-rotate-')),db=new OrchestrationDb(':memory:')
 const main=new NativeStore(join(dir,'main.sqlite')),daemon=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=transportFixture(db,main,daemon),signOriginal=z.mainBinding.signMainSendWitness;let bytes=null
  z.mainBinding.signMainSendWitness=b=>{bytes=Buffer.from(b);return signOriginal(b)}
  z.a.endpointLive=false;await z.call('send');assert.ok(bytes)
  const original=checkEffectGrant(z.receiver,z.q.i,9,z.peer),keys=z.receiver.currentSigners(z.peer),k=generateKeyPairSync('ed25519')
  const der=k.publicKey.export({format:'der',type:'spki'}),sig=sign(null,bytes,k.privateKey).toString('base64')
  z.receiver.currentSigners=()=>({...keys,main:{...keys.main,der,pin:hash(der),epoch:keys.main.epoch+1}})
  assert.equal(checkCommittedSendWitness(z.receiver,original,sig),false,'replacement signer cannot attest the prior grant')
  z.receiver.currentSigners=()=>({...keys,main:{...keys.main,epoch:keys.main.epoch+1}})
  assert.equal(checkCommittedSendWitness(z.receiver,original,z.a.lastSend.sendClaim),false,'same SPKI under another epoch is not the original grant')
  const mutable={...keys,main:{...keys.main}},anchor=z.receiver.currentAnchor
  z.receiver.currentSigners=()=>mutable;z.receiver.currentAnchor=(...args)=>{const result=anchor(...args);mutable.main.epoch++;return result}
  const raced=checkEffectGrant(z.receiver,z.q.i,9,z.peer);assert.ok(raced)
  assert.equal(raced.mainEpoch,z.payload.mainEpoch,'original epoch comes from signed bytes, not a registry object changed by the anchor callback')
  assert.equal(checkCommittedSendWitness(z.receiver,raced,z.a.lastSend.sendClaim),false)
 }finally{main.close();daemon.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('ordinary paired socket, wrong capability, rotated connection or missing qualified driver cannot produce a provider effect',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-effect-dont-')),db=new OrchestrationDb(':memory:')
 const main=new NativeStore(join(dir,'main.sqlite')),daemon=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=transportFixture(db,main,daemon),valid=z.a.wire
  z.a.wire=valid.replace(/"mainSignature":"[^"]+"/,'"mainSignature":"AA=="');await z.call('send');assert.equal(z.a.sends,0)
  z.a.wire=z.issue({...z.payload,scope:'reserve-single-original-daemon-stop-only'});await z.call('send');assert.equal(z.a.sends,0)
  z.a.wire=valid;z.a.generation++;await z.call('send');assert.equal(z.a.sends,0);z.a.generation--
  z.a.disabled=true;await z.call('send');assert.equal(z.a.sends,1);assert.equal(z.a.physicalCalls,0)
  assert.equal(daemon.prepare('SELECT COUNT(*) AS n FROM daemon_original_stop_effect_claims').get().n,0)
  assert.equal(main.prepare('SELECT COUNT(*) AS n FROM daemon_original_stop_effect_claims').get().n,1)
  z.a.disabled=false;await z.call('send');assert.equal(z.a.sends,1,'already-sent original is never retried')
 }finally{main.close();daemon.close();db.close();rmSync(dir,{recursive:true,force:true})}
})

test('a removed bound terminal is not proof that this original ever had only its root Job',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db)
  bindWorkerTerminal(db,{dispatchId:z.id,terminalHandle:'bound_unknown',paneKey:'pane_unknown',role:'created'})
  assert.equal(unbindWorkerTerminal(db,'bound_unknown'),true)
  assert.deepEqual(z.call(),denied,'unbinding is not an observed provider termination')
  assert.equal(db.getWorkerDispatch(z.id).state,'ready')
 }finally{db.close()}
})
test('a late bound terminal cannot erase its impact on a committed original scope by unbinding',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-bound-history-')),db=new OrchestrationDb(':memory:'),disk=new NativeStore(join(dir,'daemon.sqlite'))
 try {
  const z=daemonSetup(db,disk);assert.match(z.anchor,/^[a-f0-9]{64}$/)
  bindWorkerTerminal(db,{dispatchId:z.localTarget.dispatchId,terminalHandle:'bound_late_unknown',paneKey:'late_pane',role:'created'})
  assert.equal(unbindWorkerTerminal(db,'bound_late_unknown'),true)
  assert.deepEqual(z.receive(true),denied,'former bound row is still a potentially unobserved resource')
  assert.equal(disk.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 } finally {disk.close();db.close();rmSync(dir,{recursive:true,force:true})}
})

const {admitTerminalFromCallingWorker,bindTerminalToCallingWorker}=await import('../../../src/main/runtime/orchestration/workers/lifecycle/worker-created-terminal-owner.ts')
function workerTerminalRuntime(db){
 const panes=new Map([['term_fixture','pane_fixture'],['term_added','pane_added']])
 return {getExistingOrchestrationDb:()=>db,getTerminalPaneKey:h=>panes.get(h)??null,
   getTerminalHandleForPaneKey:p=>[...panes].find(([,v])=>v===p)?.[0]??null,panes}
}
const ownedCaller={caller:{kind:'local-cli'},orchestrationCompatibilityEvidence:{terminalHandle:'term_fixture'}}
test('worker terminal creation admitted before an asynchronous provider outcome prevents a singleton fence after process restart',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-worker-admission-')),file=join(dir,'orchestration.sqlite')
 let db=new OrchestrationDb(file)
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),runtime=workerTerminalRuntime(db)
  assert.ok(admitTerminalFromCallingWorker(runtime,ownedCaller,false,'terminal-create'))
  // Provider request may have created a process but never answered (no binding exists).
  assert.deepEqual(z.call(),denied)
  db.close();db=new OrchestrationDb(file);z.b.db=db
  assert.deepEqual(z.call(),denied)
  assert.equal(db.getWorkerDispatch(z.id).state,'ready')
  const event=db.db.prepare("SELECT * FROM native_worker_scope_events WHERE dispatch_id=? AND kind='terminal-create'").get(z.id)
  assert.ok(event)
  db.db.exec('PRAGMA recursive_triggers=OFF')
  assert.throws(()=>db.db.prepare('INSERT OR REPLACE INTO native_worker_scope_events(id,dispatch_id,kind,resource_key) VALUES(?,?,?,?)').run(event.id,z.id,'other',null),/retained/)
  assert.throws(()=>db.db.prepare('DELETE FROM native_worker_scope_events WHERE id=?').run(event.id),/retained/)
  assert.throws(()=>db.db.prepare("UPDATE native_worker_scope_events SET kind='other' WHERE id=?").run(event.id),/immutable/)
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
test('committed singleton scope bars new terminal creates/splits from its original worker but not unrelated or explicitly kept terminals',()=>{
 const db=new OrchestrationDb(':memory:')
 try {
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),runtime=workerTerminalRuntime(db)
  assert.equal(admitTerminalFromCallingWorker(runtime,{caller:{kind:'desktop'}},false,'terminal-create'),null)
  assert.equal(admitTerminalFromCallingWorker(runtime,ownedCaller,true,'terminal-create'),null)
  assert.equal(z.call().nativeEntry,'stop-fenced')
  for(const kind of ['terminal-create','terminal-split']){
    assert.throws(()=>admitTerminalFromCallingWorker(runtime,ownedCaller,false,kind),e=>e.code==='consumer_fenced')
  }
  assert.equal(admitTerminalFromCallingWorker(runtime,{caller:{kind:'desktop'}},false,'terminal-split'),null)
  assert.equal(admitTerminalFromCallingWorker(runtime,ownedCaller,true,'terminal-split'),null)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM native_worker_scope_events').get().n,0)
 }finally{db.close()}
})
test('real worker terminal admission binds only to its original owner after the provider returns',()=>{
 const db=new OrchestrationDb(':memory:')
 try {
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),runtime=workerTerminalRuntime(db)
  const admission=admitTerminalFromCallingWorker(runtime,ownedCaller,false,'terminal-split')
  assert.ok(admission)
  bindTerminalToCallingWorker(runtime,ownedCaller,'term_added',false,admission)
  assert.equal(db.db.prepare('SELECT dispatch_id FROM worker_bound_terminals WHERE terminal_handle=?').get('term_added').dispatch_id,z.id)
  unbindWorkerTerminal(db,'term_added')
  db.db.prepare('UPDATE worker_terminal_resources SET process_incarnation=? WHERE owner_dispatch_id=?').run('replacement',z.id)
  bindTerminalToCallingWorker(runtime,ownedCaller,'term_added',false,admission)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM worker_bound_terminals').get().n,0,'late result cannot bind to a replacement')
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('opening an old database never silently manufactures a clean scope for its existing worker',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-worker-legacy-scope-')),file=join(dir,'orchestration.sqlite')
 let db=new OrchestrationDb(file)
 try{
  const z=stopScene(db)
  // Fixture representing an existing database predating the tracking table. This is not migration of production data.
  db.db.exec('DROP TABLE native_worker_scope_tracks')
  db.close();db=new OrchestrationDb(file);z.b.db=db
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM native_worker_scope_tracks').get().n,0)
  assert.deepEqual(z.call(),denied)
  assert.equal(db.getWorkerDispatch(z.id).state,'ready')
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
function originalCreator(db,z){const d=db.getDispatchContextById(z.id);return {kind:'terminal',handle:d.assignee_handle,paneKey:d.assignee_pane_key,
 processIncarnation:d.process_incarnation,orcaSessionId:d.assignee_orca_session_id}}
test('real helper dispatch admission is retained even if the current graph edge later disappears',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  const h=db.createStartingWorkerDispatch({taskSpec:'helper pending provider',taskRunId:z.run.id,startOptions:{},runtimeEpoch:runtimeId,
   creator:originalCreator(db,z),requiredCreatorDispatchId:z.id,maxDepth:3}).dispatch
  assert.equal(h.creator_dispatch_id,z.id);assert.deepEqual(z.call(),denied)
  db.db.prepare('UPDATE dispatch_contexts SET creator_dispatch_id=NULL WHERE id=?').run(h.id)
  assert.equal(db.listHelperDispatchIds(z.id).length,0)
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('real worker and context-only helper admissions cannot escape an original closed scope by becoming an apparent root',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),creator=originalCreator(db,z)
  const task=db.createTask({runId:z.run.id,spec:'late helper'})
  assert.equal(z.call().nativeEntry,'stop-fenced')
  assert.throws(()=>db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator,maxDepth:3}),e=>e.code==='consumer_fenced')
  assert.throws(()=>db.createDispatchContext({taskId:task.id,assigneeHandle:'late_helper',creator,maxDepth:3}),e=>e.code==='consumer_fenced')
  assert.equal(db.getTask(task.id).status,'ready')
  assert.equal(db.listHelperDispatchIds(z.id).length,0)
  // Unrelated coordinator remains able to do new work.
  assert.equal(db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:3}).worker.state,'starting')
 }finally{db.close()}
})
const {openRemoteRunLink}=await import('../../../src/main/runtime/orchestration/db/remote-owned/remote-run-links.ts')
const {reserveRemotePlacement,releaseRemotePlacement}=await import('../../../src/main/runtime/orchestration/db/remote-owned/remote-placements.ts')
test('real remote reservation precedes its provider send; releasing an unobserved attempt cannot make the local scope singleton',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  const link=openRemoteRunLink(db,z.run.id,{environmentId:'env_fixture',name:'fixture',peerFingerprint:'peer_fp',homePeerFingerprint:'home_fp',pairingRevision:1})
  const params={link,taskId:'remote_task_fixture',requestKey:'remote_request_fixture',creator:originalCreator(db,z),create:{spec:'remote resource'}}
  assert.equal(reserveRemotePlacement(db,params).placement.state,'reserved')
  releaseRemotePlacement(db,params.taskId,params.requestKey)
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('closed original native identity cannot create a remote reservation or provider send',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),creator=originalCreator(db,z)
  const link=openRemoteRunLink(db,z.run.id,{environmentId:'env_fixture',name:'fixture',peerFingerprint:'peer_fp',homePeerFingerprint:'home_fp',pairingRevision:1})
  assert.equal(z.call().nativeEntry,'stop-fenced')
  assert.throws(()=>reserveRemotePlacement(db,{link,taskId:'remote_late',requestKey:'remote_late_req',creator,create:{spec:'must not start'}}),e=>e.code==='consumer_fenced')
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM remote_placements').get().n,0)
  assert.equal(db.db.isTransaction,false,'failed remote reservation really rolled back')
  assert.equal(reserveRemotePlacement(db,{link,taskId:'unrelated_remote',requestKey:'independent_req',creator:{kind:'system'},create:{spec:'allowed unrelated work'}}).placement.state,'reserved')
 }finally{db.close()}
})

test('worktree creation admission precedes setup/default-tab provider launches even when none survive its later listing',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created',beforeAuthority:id=>db.recordWorkerStage({dispatchId:id,stage:'worktree_creating'})})
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM worker_bound_terminals').get().n,0)
  assert.deepEqual(z.call(),denied)
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM native_worker_scope_events WHERE dispatch_id=? AND kind='worker-worktree-provision'").get(z.id).n,1)
 }finally{db.close()}
})
test('an early unresolved terminal caller is retained and can still bind normally when the same worker custody appears later',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const runtime=workerTerminalRuntime(db)
  const admission=admitTerminalFromCallingWorker(runtime,ownedCaller,false,'terminal-create')
  assert.equal(admission,null)
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM native_worker_scope_events WHERE dispatch_id='' AND caller_handle='term_fixture'").get().n,1)
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  assert.deepEqual(z.call(),denied)
  bindTerminalToCallingWorker(runtime,ownedCaller,'term_added',false,admission)
  assert.equal(db.db.prepare('SELECT dispatch_id FROM worker_bound_terminals WHERE terminal_handle=?').get('term_added').dispatch_id,z.id)
 }finally{db.close()}
})
test('temporarily invisible original resource still blocks creation; a known replacement process is not the old worker',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),runtime=workerTerminalRuntime(db)
  assert.equal(z.call().nativeEntry,'stop-fenced')
  runtime.panes.delete('term_fixture')
  assert.throws(()=>admitTerminalFromCallingWorker(runtime,ownedCaller,false,'terminal-create'),e=>e.code==='consumer_fenced')
  runtime.panes.set('term_fixture','pane_fixture')
  runtime.getTerminalProcessIncarnation=()=>'new_process'
  assert.equal(admitTerminalFromCallingWorker(runtime,ownedCaller,false,'terminal-create'),null)
  bindTerminalToCallingWorker(runtime,ownedCaller,'term_added',false,null)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM worker_bound_terminals').get().n,0,'replacement process must not acquire old worker custody')
 }finally{db.close()}
})
test('the reminted original process remains fenced even without its old handle or session',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),creator=originalCreator(db,z)
  const task=db.createTask({runId:z.run.id,spec:'reminted helper'})
  assert.equal(z.call().nativeEntry,'stop-fenced')
  for(const remint of [{...creator,handle:'remint',orcaSessionId:undefined},
    {...creator,handle:'remint',orcaSessionId:undefined,processIncarnation:undefined}]){
    assert.throws(()=>db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator:remint,maxDepth:3}),e=>e.code==='consumer_fenced')
  }
  assert.equal(db.getTask(task.id).status,'ready')
 }finally{db.close()}
})
const {ClaudeAgentTeamsService}=await import('../../../src/main/runtime/terminal/agent-teams/claude-agent-teams-service.ts')
function agentTeamApi(db,runtime){
 const invoked={split:0,admitted:0}
 const unused=()=>{throw Error('unused API')}
 const api={admitTeammateSplit:handle=>{invoked.admitted++;admitTerminalFromCallingWorker(runtime,
   {caller:{kind:'local-cli'},orchestrationCompatibilityEvidence:{terminalHandle:handle}},false,'agent-team-split')},
  allocateTerminalHandle:()=> 'term_team_child',splitTerminal:async()=>{invoked.split++;return {handle:'term_team_child',tabId:'tab',paneRuntimeId:-1,leafId:'leaf'}},
  readTerminal:unused,sendTerminal:unused,focusTerminal:unused,closeTerminal:unused,showTerminal:unused}
 return {api,invoked}
}
function startTeam(service){const t=service.createLaunchEnv({leaderHandle:'term_fixture',baseEnv:{},shimDir:'C:/synthetic',shimBin:null})
 return {teamId:t.teamId,token:t.token,envPane:t.leaderPane,argv:['split-window','claude']}}
test('authenticated AgentTeams teammate split records actual leader admission before the provider, and cannot be forgotten after return',async()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),runtime=workerTerminalRuntime(db),service=new ClaudeAgentTeamsService()
  const {api,invoked}=agentTeamApi(db,runtime),request=startTeam(service)
  const deniedTeam=await service.handleTmuxCompat({...request,token:'wrong'},api)
  assert.equal(deniedTeam.ok,false);assert.deepEqual(invoked,{split:0,admitted:0})
  assert.equal((await service.handleTmuxCompat(request,api)).ok,true)
  assert.deepEqual(invoked,{split:1,admitted:1})
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('sealed or retired actual AgentTeams leader cannot invoke the teammate provider',async()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),runtime=workerTerminalRuntime(db),service=new ClaudeAgentTeamsService()
  const {api,invoked}=agentTeamApi(db,runtime),request=startTeam(service)
  assert.equal(z.call().nativeEntry,'stop-fenced')
  assert.equal((await service.handleTmuxCompat(request,api)).ok,false)
  assert.deepEqual(invoked,{split:0,admitted:1})
  const fresh=new ClaudeAgentTeamsService(),r=startTeam(fresh),pending=fresh.handleTmuxCompat(r,api)
  fresh.releaseTeam(r.teamId)
  assert.equal((await pending).ok,false)
  assert.deepEqual(invoked,{split:0,admitted:1},'revoked team is checked again after dispatch import await')
 }finally{db.close()}
})

test('self-created local context without a helper graph edge still retains the actual creator admission',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const creator={kind:'terminal',handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'inc_fixture'}
  const z=stopScene(db,undefined,undefined,{ownership:'created',creator})
  const h=db.createStartingWorkerDispatch({taskSpec:'self-created context work',taskRunId:z.run.id,startOptions:{},runtimeEpoch:runtimeId,creator,maxDepth:3}).dispatch
  assert.equal(h.creator_dispatch_id,null)
  assert.equal(db.listHelperDispatchIds(z.id).length,0)
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM native_worker_scope_events WHERE dispatch_id=? AND kind='local-worker-start' AND resource_key=?").get(z.id,h.id).n,1)
  assert.deepEqual(z.call(),denied,'no current graph edge is not evidence of no new worker')
 }finally{db.close()}
})
test('reminted original pane with no available incarnation still retains remote admission under existing native identity lookup',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  const link=openRemoteRunLink(db,z.run.id,{environmentId:'env_fixture',name:'fixture',peerFingerprint:'peer_fp',homePeerFingerprint:'home_fp',pairingRevision:1})
  const creator={kind:'terminal',handle:'reminted',paneKey:'pane_fixture'}
  const p={link,taskId:'remote_remint_task',requestKey:'remote_remint_req',creator,create:{spec:'remote'}}
  assert.equal(reserveRemotePlacement(db,p).placement.state,'reserved')
  releaseRemotePlacement(db,p.taskId,p.requestKey)
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('private scope seal survives SQLite replacement and ordinary release; no second admission can erase original scope',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  assert.equal(z.call().nativeEntry,'stop-fenced')
  db.db.exec('PRAGMA recursive_triggers=OFF')
  assert.throws(()=>db.db.exec('INSERT OR REPLACE INTO native_worker_scope_seals SELECT * FROM native_worker_scope_seals'),/retained/)
  assert.throws(()=>db.db.exec('DELETE FROM native_worker_scope_seals'),/retained/)
  assert.throws(()=>db.db.exec("UPDATE native_worker_scope_seals SET terminal_handle='other'"),/immutable/)
  assert.throws(()=>db.db.exec('INSERT OR REPLACE INTO native_worker_scope_tracks SELECT * FROM native_worker_scope_tracks'),/retained/)
  assert.throws(()=>db.db.exec('DELETE FROM native_worker_scope_tracks'),/retained/)
  assert.throws(()=>db.db.exec("UPDATE native_worker_scope_tracks SET dispatch_id='other'"),/immutable/)
 }finally{db.close()}
})

test('actual SQLite transaction observation distinguishes idle, existing write, nested savepoint and rollback without assuming Node API availability',()=>{
 const store=new NativeStore(':memory:')
 try{
  store.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY)')
  assert.equal(store.isTransaction,false)
  store.exec('BEGIN IMMEDIATE')
  assert.equal(store.isTransaction,true)
  store.exec('INSERT INTO sample VALUES(1); SAVEPOINT inside; INSERT INTO sample VALUES(2)')
  assert.equal(store.isTransaction,true)
  store.exec('ROLLBACK TO inside; RELEASE inside')
  assert.equal(store.isTransaction,true)
  assert.equal(store.prepare('SELECT count(*) AS n FROM sample').get().n,1)
  store.exec('ROLLBACK')
  assert.equal(store.isTransaction,false)
  assert.equal(store.prepare('SELECT count(*) AS n FROM sample').get().n,0)
  store.exec('SAVEPOINT only; INSERT INTO sample VALUES(3)')
  assert.equal(store.isTransaction,true)
  store.exec('RELEASE only')
  assert.equal(store.isTransaction,false)
  assert.equal(store.prepare('SELECT count(*) AS n FROM sample').get().n,1)
 }finally{store.close()}
 assert.throws(()=>store.isTransaction)
})
test('runtime epoch movement never restores original resource coverage by restoring the visible epoch',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  assert.equal(db.db.prepare('SELECT runtime_id FROM native_worker_scope_tracks WHERE dispatch_id=?').get(z.id).runtime_id,runtimeId)
  db.db.prepare('UPDATE worker_dispatches SET runtime_epoch=? WHERE dispatch_id=?').run('different_runtime',z.id)
  db.db.prepare('UPDATE worker_dispatches SET runtime_epoch=? WHERE dispatch_id=?').run(runtimeId,z.id)
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('a changed and restored primary terminal incarnation cannot recover an original daemon anchor',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-previous-root-resource-')),db=new OrchestrationDb(':memory:'),disk=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=daemonSetup(db,disk),id=z.localTarget.dispatchId,r=db.getWorkerTerminalResourceByOwner(id)
  assert.match(z.anchor,/^[a-f0-9]{64}$/)
  db.db.prepare('UPDATE worker_terminal_resources SET process_incarnation=? WHERE id=?').run('other_process',r.id)
  db.db.prepare('UPDATE worker_terminal_resources SET process_incarnation=? WHERE id=?').run(r.process_incarnation,r.id)
  assert.deepEqual(z.receive(true),denied)
  assert.equal(disk.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{disk.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('primary worker custody replacement cannot hide previous ownership even with implicit SQLite DELETE triggers disabled',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-replaced-root-resource-')),db=new OrchestrationDb(':memory:'),disk=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=daemonSetup(db,disk),id=z.localTarget.dispatchId
  assert.match(z.anchor,/^[a-f0-9]{64}$/)
  db.db.exec('PRAGMA recursive_triggers=OFF')
  db.db.prepare('INSERT OR REPLACE INTO worker_terminal_resources SELECT * FROM worker_terminal_resources WHERE owner_dispatch_id=?').run(id)
  assert.ok(db.getWorkerTerminalResourceByOwner(id))
  assert.deepEqual(z.receive(true),denied)
  assert.equal(disk.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{disk.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('an unattached native creator is not erased when it later becomes a worker with the same original identity',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const base=setup(db),other=db.createTask({runId:base.run.id,spec:'context before main owner attachment'})
  db.createDispatchContext({taskId:other.id,assigneeHandle:'different_assignee',creator:{kind:'terminal',handle:'term_fixture',paneKey:'pane_fixture',processIncarnation:'inc_fixture'},maxDepth:3})
  const z=stopScene(db,base,undefined,{ownership:'created'})
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM native_worker_scope_events WHERE dispatch_id='' AND kind='context-dispatch' AND caller_handle='term_fixture'").get().n,1)
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})

test('a deferred ordinary auto-release is not an original nonexecution proof for the root Job',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'}),root=db.getWorkerTerminalResourceByOwner(z.id)
  // Fixture restoring a potentially interrupted/recovered persisted state after a prior release claim.
  // The normal private ready gate still applies; this tests that restored visible state is not historical proof.
  db.db.prepare("UPDATE worker_dispatches SET state='succeeded' WHERE dispatch_id=?").run(z.id)
  db.armWorkerTerminalAutoReleaseStatement(z.id,0)
  assert.equal(db.claimDueWorkerTerminalAutoReleases(Date.now()),1)
  assert.equal(db.getWorkerTerminalResource(root.id).release_state,'requested')
  db.deferWorkerTerminalAutoRelease(root.id)
  assert.equal(db.getWorkerTerminalResource(root.id).release_state,'not_requested')
  db.db.prepare("UPDATE worker_dispatches SET state='ready' WHERE dispatch_id=?").run(z.id)
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})
test('endpoint/host custody change and restoration cannot make the original daemon root authoritative again',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-endpoint-history-')),db=new OrchestrationDb(':memory:'),disk=new NativeStore(join(dir,'daemon.sqlite'))
 try{
  const z=daemonSetup(db,disk),id=z.localTarget.dispatchId,r=db.getWorkerTerminalResourceByOwner(id)
  assert.match(z.anchor,/^[a-f0-9]{64}$/)
  db.db.prepare('UPDATE worker_terminal_resources SET endpoint_id=?,host_scope=? WHERE id=?').run('other_endpoint','other_host',r.id)
  db.db.prepare('UPDATE worker_terminal_resources SET endpoint_id=?,host_scope=? WHERE id=?').run(r.endpoint_id,r.host_scope,r.id)
  assert.deepEqual(z.receive(true),denied)
  assert.equal(disk.prepare('SELECT count(*) AS n FROM daemon_original_stop_slots').get().n,0)
 }finally{disk.close();db.close();rmSync(dir,{recursive:true,force:true})}
})
test('pure user Keep and Allow Auto-Close preserve existing behavior without pretending any release was applied',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  assert.equal(db.keepWorkerTerminalOpen('pane_fixture'),1)
  assert.deepEqual(z.call(),denied)
  assert.equal(db.allowWorkerTerminalAutoClose('pane_fixture',()=>null),1)
  assert.equal(z.call().nativeEntry,'stop-fenced','ordinary Keep/Allow alone did not admit a provider close')
 }finally{db.close()}
})
test('worker dispatch same-ID replacement cannot erase its original tracking coverage',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  db.db.exec('PRAGMA recursive_triggers=OFF')
  db.db.prepare('INSERT OR REPLACE INTO worker_dispatches SELECT * FROM worker_dispatches WHERE dispatch_id=?').run(z.id)
  assert.equal(db.getWorkerDispatch(z.id).state,'ready')
  assert.deepEqual(z.call(),denied)
 }finally{db.close()}
})

test('opening the preliminary tracking schema adds runtime_id without manufacturing historical coverage',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-preliminary-scope-epoch-')),file=join(dir,'orchestration.sqlite')
 let db=new OrchestrationDb(file)
 try{
  const z=stopScene(db,undefined,undefined,{ownership:'created'})
  // Previous isolation phase's real table shape lacked runtime_id. Preserve its historical dispatch key.
  db.db.exec('DROP TABLE native_worker_scope_tracks; CREATE TABLE native_worker_scope_tracks(dispatch_id TEXT PRIMARY KEY) WITHOUT ROWID')
  db.db.prepare('INSERT INTO native_worker_scope_tracks(dispatch_id) VALUES(?)').run(z.id)
  db.close();db=new OrchestrationDb(file);z.b.db=db
  const columns=db.db.prepare('PRAGMA table_info(native_worker_scope_tracks)').all()
  assert.ok(columns.some(c=>c.name==='runtime_id'))
  assert.equal(db.db.prepare('SELECT runtime_id FROM native_worker_scope_tracks WHERE dispatch_id=?').get(z.id).runtime_id,null)
  assert.deepEqual(z.call(),denied,'old coverage must remain unproven')
  const freshTask=db.createTask({runId:z.run.id,spec:'fresh runtime tracked'})
  const fresh=db.createStartingWorkerDispatch({taskId:freshTask.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:3}).dispatch
  assert.equal(db.db.prepare('SELECT runtime_id FROM native_worker_scope_tracks WHERE dispatch_id=?').get(fresh.id).runtime_id,runtimeId)
  db.close();db=new OrchestrationDb(file);z.b.db=db
  assert.equal(db.db.prepare('SELECT runtime_id FROM native_worker_scope_tracks WHERE dispatch_id=?').get(z.id).runtime_id,null)
  assert.equal(db.db.prepare('SELECT runtime_id FROM native_worker_scope_tracks WHERE dispatch_id=?').get(fresh.id).runtime_id,runtimeId)
  assert.deepEqual(z.call(),denied)
 } finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
test('fresh native scope schema remains nonnullable and rejects null epoch at insert',()=>{
 const db=new OrchestrationDb(':memory:')
 try{
  const columns=db.db.prepare('PRAGMA table_info(native_worker_scope_tracks)').all()
  assert.equal(columns.find(c=>c.name==='runtime_id').notnull,1)
  assert.throws(()=>db.db.prepare('INSERT INTO native_worker_scope_tracks(dispatch_id,runtime_id) VALUES(?,NULL)').run('missing_epoch'),/NOT NULL/)
 }finally{db.close()}
})
