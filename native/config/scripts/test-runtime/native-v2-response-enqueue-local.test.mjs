import assert from 'node:assert/strict'
import {test} from 'node:test'
import {registerHooks} from 'node:module'
import {existsSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}}
 return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {createNativeResponseEnqueueLease}=await import('../../../src/main/runtime/rpc/super-agent-native-response-enqueue.ts')
const sha=v=>createHash('sha256').update(v).digest('hex'),digest=v=>sha(canonicalRunV2(v))
const callerFingerprint=sha('unsigned local fixture caller'),principal={receiverId:'receiver_fixture',queueScope:'queue_fixture',runtimeId:'runtime_fixture'}
const key={...principal,operationId:'op_read',dispatchKey:'op_read',requestSHA256:sha('original V2 request')}
const readMethod='superAgentV2.originalNativeRead',runMethod='superAgentV2.runCreateAdmit'
const reply=id=>Buffer.from(canonicalRunV2({id,result:{state:'unknown',reason:'fixture only, not delivery proof'}}))
const competingRevokeScript=`const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);try{db.exec('PRAGMA busy_timeout=0');db.prepare('UPDATE super_agent_native_original_read_grants SET revoked=1').run();process.exitCode=0}catch(e){if(/busy|locked/i.test(String(e)))process.exitCode=17;else throw e}finally{db.close()}`
function setup({kind='read',file=false,source=true,grantCaller=callerFingerprint,grantEpoch=1,authEpoch=1}={}){
 const dir=file?mkdtempSync(join(tmpdir(),'orca-native-response-')):null,path=dir?join(dir,'db.sqlite'):':memory:'
 const db=new OrchestrationDb(path)
 db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',callerFingerprint)
 const readGrant={key,epoch:grantEpoch,expiresAt:Date.now()+120000,ownerProofSHA256:sha('UNSIGNED test source only'),callerFingerprint:grantCaller,method:'orchestration.runCreate',requestId:'native_fixture',payloadHash:sha('native payload'),dispatch:null}
 const target={scope:'initial-supervision',handle:'term_fixture',objective:'Local Super-agent durable worker management [orca-supervision:op_run]',operationId:'op_run'}
 const argv=['orchestration','run-create','--from',target.handle,'--objective',target.objective],content=Buffer.from(JSON.stringify(argv))
 const body={protocol:'receiver-envelope/v2',...principal,kind:'run.create',taskId:'coordinator',runVersion:1,attempt:1,launchToken:'op_run-run.create',operationId:'op_run-run.create',dispatchKey:'op_run-run.create',grantSHA256:digest('fixture grant'),budgetSHA256:digest(null),targetSHA256:digest(target),resourceSHA256:digest(['coordinator','initial-supervision']),argumentsSHA256:sha(JSON.stringify(argv)),contentSHA256:sha(content),contextSHA256:digest(['run.create','op_run-run.create',target,['coordinator','initial-supervision']])}
 const intent={...body,requestSHA256:digest(body)}
 const runGrant={principal,callerFingerprint:grantCaller,grantSHA256:body.grantSHA256,target,coordinator:{terminalHandle:target.handle,paneKey:'pane_fixture',orcaSessionId:null},epoch:grantEpoch,expiresAt:Date.now()+120000,ownerProofSHA256:sha('UNSIGNED test source only'),processIncarnation:'process_fixture',workspaceId:'workspace_fixture'}
 db.db.prepare('INSERT INTO super_agent_native_original_read_grants(identity,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(canonicalRunV2(key),grantEpoch,readGrant.expiresAt,canonicalRunV2(readGrant))
 db.db.prepare('INSERT INTO super_agent_run_v2_owner_grants(principal,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(canonicalRunV2(principal),grantEpoch,runGrant.expiresAt,canonicalRunV2(runGrant))
 const params=kind==='read'?key:{intent,argv,contentBase64:content.toString('base64'),target}
 const method=kind==='read'?readMethod:runMethod,id='request_fixture',requestWire=canonicalRunV2({id,method,params})
 const authenticatedBinding={callerFingerprint,grantEpoch:authEpoch,requestSHA256:sha(requestWire),method}
 let channelCurrent=true,onEnqueue=()=>true,readCalls=0,runCalls=0;const queued=[]
 // Explicit unsigned fixture-only channel/signed-source stand-ins. The actual
 // native SQLite DB and locks are real. This does NOT authenticate or deliver.
 const sink={isChannelCurrent(binding){return channelCurrent&&binding.callerFingerprint===callerFingerprint&&binding.requestSHA256===authenticatedBinding.requestSHA256&&binding.grantEpoch===authEpoch&&binding.method===method},enqueueIfChannelCurrent(binding,bytes){if(!this.isChannelCurrent(binding)||binding.notAfter<=Date.now())return false;assert.equal(binding.responseSHA256,sha(bytes));const accepted=onEnqueue();if(accepted)queued.push(Buffer.from(bytes));return accepted}}
 const input={db,runtimeId:principal.runtimeId,authenticatedBinding,requestWire,sink,...(source?{readSource:{current(k){readCalls++;assert.deepEqual(k,key);return readGrant}},runSource:{current(i){runCalls++;assert.deepEqual(i,intent);return runGrant}}}:{})}
 return {db,input,readGrant,runGrant,id,path,queued,lease:(override={})=>createNativeResponseEnqueueLease({...input,...override}),onEnqueue:fn=>onEnqueue=fn,closeChannel:()=>channelCurrent=false,counts:()=>({readCalls,runCalls}),revoke:()=>db.db.prepare(`UPDATE ${kind==='read'?'super_agent_native_original_read_grants':'super_agent_run_v2_owner_grants'} SET revoked=1`).run(),close(){db.close();if(dir){for(const name of ['db.sqlite','db.sqlite-wal','db.sqlite-shm']){const f=join(dir,name);if(existsSync(f))unlinkSync(f)}rmdirSync(dir)}}}
}
const effects=a=>({receipts:a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,lifecycle:a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_waiter_lifecycle').get().n,mutations:a.db.db.prepare('SELECT COUNT(*) AS n FROM mutation_receipts').get().n})
const revokeElsewhere=a=>spawnSync(process.execPath,['--no-warnings','-e',competingRevokeScript,a.path],{encoding:'utf8',timeout:5000})
test('required actual SQLite grant and source: no source, cross caller/epoch or wrong request hash fail closed',()=>{
 for(const options of [{source:false},{grantCaller:sha('other caller')},{grantEpoch:2},{authEpoch:2}]){const a=setup(options);try{assert.equal(a.lease(),null);assert.deepEqual(effects(a),{receipts:0,lifecycle:0,mutations:0})}finally{a.close()}}
 const a=setup();try{assert.equal(a.lease({authenticatedBinding:{...a.input.authenticatedBinding,requestSHA256:sha('wrong wire')}}),null);assert.equal(a.lease({requestWire:' '+a.input.requestWire}),null);assert.equal(a.queued.length,0)}finally{a.close()}
})
test('actual SQLite BEGIN IMMEDIATE serializes a competing process revoke through synchronous enqueue',()=>{
 const a=setup({file:true});try{const before=a.db.db.prepare('SELECT total_changes() AS n').get().n;const lease=a.lease();assert.ok(lease);a.onEnqueue(()=>{const competing=revokeElsewhere(a);assert.equal(competing.status,17,competing.stderr);return true});assert.equal(lease.commitIfCurrent(reply(a.id)),true);assert.equal(a.queued.length,1);assert.equal(a.db.db.prepare('SELECT total_changes() AS n').get().n,before);assert.deepEqual(effects(a),{receipts:0,lifecycle:0,mutations:0});const after=revokeElsewhere(a);assert.equal(after.status,0,after.stderr);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,1);assert.equal(a.lease(),null)}finally{a.close()}
})
test('revoked after lease acquisition but before enqueue, expired or persisted body changed all deny',()=>{
 const a=setup({file:true});try{const lease=a.lease();assert.ok(lease);assert.equal(revokeElsewhere(a).status,0);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,0)}finally{a.close()}
 for(const mutate of [a=>a.db.db.prepare('UPDATE super_agent_native_original_read_grants SET expires_at=1').run(),a=>a.db.db.prepare('UPDATE super_agent_native_original_read_grants SET body=?').run('{}'),a=>a.db.db.prepare('DELETE FROM mutation_caller_identities').run()]){const b=setup();try{const lease=b.lease();assert.ok(lease);mutate(b);assert.equal(lease.commitIfCurrent(reply(b.id)),false);assert.equal(b.queued.length,0)}finally{b.close()}}
})
test('run grant uses exact caller, epoch, target digest, current original DB and not a native mutation',()=>{
 const a=setup({kind:'run'});try{const before=effects(a);const lease=a.lease();assert.ok(lease);assert.equal(lease.commitIfCurrent(reply(a.id)),true);assert.equal(a.queued.length,1);assert.deepEqual(effects(a),before);assert.equal(a.counts().readCalls,0);assert.ok(a.counts().runCalls>0)}finally{a.close()}
 const b=setup({kind:'run'});try{const lease=b.lease();assert.ok(lease);b.revoke();assert.equal(lease.commitIfCurrent(reply(b.id)),false);assert.equal(b.queued.length,0)}finally{b.close()}
})
test('wrong request response id consumes one-shot lease; cross-request replay, invalid response bytes, and async sink reject',()=>{
 const a=setup();try{const lease=a.lease();assert.ok(lease);assert.equal(lease.commitIfCurrent(reply('other_request')),false);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,0);const invalid=a.lease();assert.ok(invalid);assert.equal(invalid.commitIfCurrent(Buffer.from([0xff])),false);assert.equal(a.lease({sink:{...a.input.sink,async enqueueIfChannelCurrent(){return true}}}),null)}finally{a.close()}
})
test('closed channel, false or throw from synchronous enqueue never retries nor claims delivery',()=>{
 const a=setup();try{const lease=a.lease();assert.ok(lease);a.closeChannel();assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,0)}finally{a.close()}
 for(const outcome of [()=>false,()=>{throw Error('unknown channel failure')}]){const b=setup();try{const lease=b.lease();assert.ok(lease);let calls=0;b.onEnqueue(()=>{calls++;return outcome()});assert.equal(lease.commitIfCurrent(reply(b.id)),false);assert.equal(lease.commitIfCurrent(reply(b.id)),false);assert.equal(calls,1);assert.equal(b.queued.length,0)}finally{b.close()}}
})
test('COMMIT uncertainty after enqueue remains false, no second enqueue; nested transaction is not rolled back',()=>{
 const a=setup();try{const lease=a.lease();assert.ok(lease);const exec=a.db.db.exec.bind(a.db.db);a.db.db.exec=sql=>{exec(sql);if(sql==='COMMIT')throw Error('uncertain commit result fixture')};assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,1);a.db.db.exec=exec;const nested=a.lease();assert.ok(nested);a.db.db.exec('BEGIN');assert.equal(nested.commitIfCurrent(reply(a.id)),false);assert.doesNotThrow(()=>a.db.db.exec('ROLLBACK'));assert.equal(a.queued.length,1);assert.deepEqual(effects(a),{receipts:0,lifecycle:0,mutations:0})}finally{a.close()}
})

test('matching persisted expired grant and source denies; sink throws after enqueue is permanently unknown for this lease',()=>{
 const a=setup();try{const lease=a.lease();assert.ok(lease);a.readGrant.expiresAt=Date.now()-1;a.db.db.prepare('UPDATE super_agent_native_original_read_grants SET expires_at=?,body=?').run(a.readGrant.expiresAt,canonicalRunV2(a.readGrant));assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,0);assert.equal(a.lease(),null)}finally{a.close()}
 const b=setup();try{const sink={...b.input.sink,enqueueIfChannelCurrent(binding,bytes){assert.equal(binding.responseSHA256,sha(bytes));b.queued.push(Buffer.from(bytes));throw Error('fixture enqueue result unknown')}};const lease=b.lease({sink});assert.ok(lease);assert.equal(lease.commitIfCurrent(reply(b.id)),false);assert.equal(lease.commitIfCurrent(reply(b.id)),false);assert.equal(b.queued.length,1)}finally{b.close()}
})

test('same-epoch read grant source and durable replacement cannot authorize already accepted request',()=>{
 for(const change of [g=>{g.requestId='other_native_request'},g=>{g.payloadHash=sha('other native payload')},g=>{g.dispatch={dispatchId:'other_dispatch',runId:'other_run',taskId:'other_task',contractVersion:1,consumerGeneration:2,terminalHandle:null,paneKey:null,orcaSessionId:null,processIncarnation:null,worktreeId:null,workerRuntimeEpoch:null}},g=>{g.expiresAt+=120000}]){
  const a=setup();try{const lease=a.lease();assert.ok(lease);change(a.readGrant);a.db.db.prepare('UPDATE super_agent_native_original_read_grants SET body=?,expires_at=?').run(canonicalRunV2(a.readGrant),a.readGrant.expiresAt);assert.equal(lease.isCurrent(),false);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,0);assert.deepEqual(effects(a),{receipts:0,lifecycle:0,mutations:0})}finally{a.close()}
 }
})
test('same-epoch run grant source and durable coordinator/incarnation/owner replacement cannot authorize original reply',()=>{
 for(const change of [g=>{g.coordinator.paneKey='pane_rebound'},g=>{g.processIncarnation='reminted_incarnation'},g=>{g.ownerProofSHA256=sha('different owner proof')},g=>{g.workspaceId='other_workspace'},g=>{g.expiresAt+=120000}]){
  const a=setup({kind:'run'});try{const lease=a.lease();assert.ok(lease);change(a.runGrant);a.db.db.prepare('UPDATE super_agent_run_v2_owner_grants SET body=?,expires_at=?').run(canonicalRunV2(a.runGrant),a.runGrant.expiresAt);assert.equal(lease.isCurrent(),false);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,0);assert.deepEqual(effects(a),{receipts:0,lifecycle:0,mutations:0})}finally{a.close()}
 }
})

test('reentrant same-connection lease creation/commit is refused while original synchronous enqueue holds lock',()=>{
 const a=setup();try{const first=a.lease(),other=a.lease();assert.ok(first&&other);a.onEnqueue(()=>{assert.equal(a.lease(),null);assert.equal(other.isCurrent(),false);assert.equal(other.commitIfCurrent(reply(a.id)),false);return true});assert.equal(first.commitIfCurrent(reply(a.id)),true);assert.equal(other.commitIfCurrent(reply(a.id)),false);assert.equal(a.queued.length,1);assert.deepEqual(effects(a),{receipts:0,lifecycle:0,mutations:0})}finally{a.close()}
})
test('Promise-returning non-async channel sink never counts as synchronous acceptance or allows second call',()=>{
 const a=setup();try{let calls=0;const lease=a.lease({sink:{...a.input.sink,enqueueIfChannelCurrent(){calls++;return Promise.resolve(true)}}});assert.ok(lease);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(lease.commitIfCurrent(reply(a.id)),false);assert.equal(calls,1);assert.equal(a.queued.length,0)}finally{a.close()}
})
