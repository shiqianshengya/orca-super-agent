import assert from 'node:assert/strict'
import {test} from 'node:test'
import {registerHooks} from 'node:module'
import {existsSync,readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){
  for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}
 }
 return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {RuntimeMessageWaiters}=await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
const {registerNativeHostRpc}=await import('../../../src/main/runtime/rpc/super-agent-native-host-rpc.ts')
const {isSuperAgentHostOnlyMethod,SUPER_AGENT_HOST_ONLY_METHODS}=await import('../../../src/main/runtime/rpc/super-agent-host-only-methods.ts')
const sha=s=>createHash('sha256').update(s).digest('hex'),hash=v=>sha(canonicalRunV2(v))
const principal={receiverId:'receiver_fixture',queueScope:'queue_fixture',runtimeId:'runtime_fixture'}
const key={...principal,operationId:'op_read',dispatchKey:'op_read',requestSHA256:sha('original bytes')}
const callerFingerprint=sha('unsigned fixture caller'),payloadHash=sha('native payload'),requestId='native_request_fixture'
const readMethod='superAgentV2.originalNativeRead',admit='superAgentV2.runCreateAdmit',status='superAgentV2.runCreateStatus'
const wire=(method,params=key)=>canonicalRunV2({id:'fixture_1',method,params})
function setup({differentCaller=false,owner=false,ownerShape=null,identityOverride=null,otherDb=false,grantCaller=callerFingerprint,grantEpoch=1,leaseEpoch=1,leaseCaller=null,leaseRequestHash=null}={}){
 const db=new OrchestrationDb(':memory:'),waiters=new RuntimeMessageWaiters()
 db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',callerFingerprint)
 const grant={key,epoch:1,expiresAt:Date.now()+120000,ownerProofSHA256:sha('UNSIGNED fixture proof only'),callerFingerprint,method:'orchestration.runCreate',requestId,payloadHash,dispatch:null}
 db.db.prepare('INSERT INTO super_agent_native_original_read_grants(identity,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(canonicalRunV2(key),grant.epoch,grant.expiresAt,canonicalRunV2(grant))
 const target={scope:'initial-supervision',handle:'term_fixture',objective:'Local Super-agent durable worker management [orca-supervision:op_run]',operationId:'op_run'}
 const argv=['orchestration','run-create','--from',target.handle,'--objective',target.objective],content=Buffer.from(JSON.stringify(argv))
 const body={protocol:'receiver-envelope/v2',...principal,kind:'run.create',taskId:'coordinator',runVersion:1,attempt:1,launchToken:'op_run-run.create',operationId:'op_run-run.create',dispatchKey:'op_run-run.create',grantSHA256:hash('grant'),budgetSHA256:hash(null),targetSHA256:hash(target),resourceSHA256:hash(['coordinator','initial-supervision']),argumentsSHA256:sha(JSON.stringify(argv)),contentSHA256:sha(content),contextSHA256:hash(['run.create','op_run-run.create',target,['coordinator','initial-supervision']])}
 const intent={...body,requestSHA256:hash(body)}
 const runGrant={principal,callerFingerprint:grantCaller,grantSHA256:body.grantSHA256,target,coordinator:{terminalHandle:target.handle,paneKey:'pane_fixture',orcaSessionId:null},epoch:grantEpoch,expiresAt:Date.now()+120000,ownerProofSHA256:sha('UNSIGNED fixture proof only'),processIncarnation:'process_fixture',workspaceId:'workspace_fixture'}
 db.db.prepare('INSERT INTO super_agent_run_v2_owner_grants(principal,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(canonicalRunV2(principal),runGrant.epoch,runGrant.expiresAt,canonicalRunV2(runGrant))
 let allowed=true,active=true,commit=true,readCalls=0,ownerCalls=0,leaseCalls=0,late=null,twice=false,afterRead=()=>{},afterOwner=()=>{}
 const replies=[]
 const channel={callerFingerprint:differentCaller?sha('different caller'):callerFingerprint,withCurrentLease(binding,callback){
  leaseCalls++; assert.ok(isSuperAgentHostOnlyMethod(binding.method));assert.match(binding.requestSHA256,/^[a-f0-9]{64}$/)
  if(!allowed)return
  const lease={callerFingerprint:leaseCaller??channel.callerFingerprint,grantEpoch:leaseEpoch,requestSHA256:leaseRequestHash??binding.requestSHA256,isCurrent:()=>active,commitIfCurrent(bytes){if(!active||!commit)return false;replies.push(JSON.parse(Buffer.from(bytes)));return true}}
  late=()=>callback(lease);callback(lease);if(twice)callback(lease)
 }}
 // These are explicit UNSIGNED test-only transport/grant fixtures; actual upstream DB and native owner below.
 const readSource={current(){readCalls++;afterRead();return grant}}
 const boundOwner={callerFingerprint,runtimeId:principal.runtimeId,db,readPinnedTerminalIdentity(handle){ownerCalls++;const observation={runtimeId:principal.runtimeId,handle,paneKey:runGrant.coordinator.paneKey,processIncarnation:runGrant.processIncarnation,workspaceId:runGrant.workspaceId};return identityOverride?identityOverride(observation):observation},captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters),source:{current(){afterOwner();return runGrant}}}
 const separatelyOpened=otherDb?new OrchestrationDb(':memory:'):null
 const rpc=registerNativeHostRpc({channel,readContext:{runtimeId:principal.runtimeId,db:separatelyOpened?.db??db.db},readSource,...(owner?{runOwner:ownerShape?ownerShape(boundOwner):boundOwner}:{})})
 return {db,rpc,replies,grant,intent,packet:{intent,argv,contentBase64:content.toString('base64'),target},denial:()=>allowed=false,revoke:()=>active=false,rejectCommit:()=>commit=false,allowCommit:()=>commit=true,afterRead:fn=>afterRead=fn,afterOwner:fn=>afterOwner=fn,twice:()=>twice=true,late:()=>late?.(),counts:()=>({readCalls,ownerCalls,leaseCalls}),close(){rpc?.close();separatelyOpened?.close();db.close()}}
}
test('ordinary dispatcher explicitly refuses the exact private method namespace before lazy loading, even without configured host',()=>{
 assert.equal(registerNativeHostRpc(),null)
 for(const m of SUPER_AGENT_HOST_ONLY_METHODS)assert.equal(isSuperAgentHostOnlyMethod(m),true)
 assert.equal(isSuperAgentHostOnlyMethod('orchestration.requestShow'),false)
 const source=readFileSync(new URL('../../../src/main/runtime/rpc/dispatcher.ts',import.meta.url),'utf8')
 assert.ok(source.indexOf('if (isSuperAgentHostOnlyMethod(request.method))')<source.indexOf('const loadPending = this.lazyLoader.ensureMethodLoaded(request.method)'))
})
test('no authenticated lease, malformed wire, or unsupported method never invokes actual DB/owner',()=>{
 const a=setup({owner:true});try{a.denial();assert.equal(a.rpc.dispatch(wire(readMethod)),false);assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false);assert.equal(a.rpc.dispatch('{"id":"fixture_1","method":"'+readMethod+'","params":{},"caller":"forged"}'),false);assert.equal(a.rpc.dispatch(wire('orchestration.requestShow')),false);assert.deepEqual(a.counts(),{readCalls:0,ownerCalls:0,leaseCalls:2});assert.equal(a.replies.length,0)}finally{a.close()}
})
test('exact original native caller controls authorized diagnostic, absence and pending stay UNKNOWN',()=>{
 const a=setup();try{assert.deepEqual(a.rpc.registeredMethods,[readMethod]);assert.equal(a.rpc.dispatch(wire(readMethod)),true);assert.deepEqual(a.replies[0].result,{state:'unknown',reason:'native-absent'});a.db.beginMutationReceipt({callerFingerprint,requestId,method:a.grant.method,payloadHash});assert.equal(a.rpc.dispatch(wire(readMethod)),true);assert.equal(a.replies[1].result.state,'unknown');assert.equal(a.replies[1].result.reason,'native-pending');assert.equal(a.counts().ownerCalls,0)}finally{a.close()}
})
test('different authenticated caller cannot read original grant contents',()=>{
 const a=setup({differentCaller:true});try{assert.equal(a.rpc.dispatch(wire(readMethod)),true);assert.deepEqual(a.replies[0].result,{state:'unknown',reason:'denied-or-unavailable'})}finally{a.close()}
})
test('read response revocation and final commit rejection never expose diagnostic bytes',()=>{
 const a=setup();try{a.afterRead(()=>a.revoke());assert.equal(a.rpc.dispatch(wire(readMethod)),false);assert.equal(a.replies.length,0)}finally{a.close()}
 const b=setup();try{b.rejectCommit();assert.equal(b.rpc.dispatch(wire(readMethod)),false);assert.equal(b.replies.length,0)}finally{b.close()}
})
test('actual local native owner commits once, lost reply is not a second execution; status returns original receipt',()=>{
 const a=setup({owner:true});try{a.rejectCommit();a.twice();assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false);a.late();assert.equal(a.replies.length,0);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,1);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_waiter_lifecycle').get().n,1);a.allowCommit();assert.equal(a.rpc.dispatch(wire(status,a.intent)),true);assert.deepEqual(a.replies[0].result,JSON.parse(a.db.db.prepare('SELECT reply FROM super_agent_run_v2_receipts').get().reply));assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,1)}finally{a.close()}
})
test('late or duplicate lease callback and closed registration cannot re-enter native owner or publish',()=>{
 const a=setup({owner:true});try{a.twice();assert.equal(a.rpc.dispatch(wire(admit,a.packet)),true);assert.equal(a.replies.length,1);assert.equal(a.replies[0].result.proof.state,'applied');a.late();assert.equal(a.replies.length,1);a.rpc.close();assert.equal(a.rpc.dispatch(wire(status,a.intent)),false);assert.equal(a.replies.length,1);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,1)}finally{a.close()}
})

test('different authenticated caller is not registered for the run owner',()=>{
 const a=setup({differentCaller:true,owner:true});try{assert.deepEqual(a.rpc.registeredMethods,[readMethod]);assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false);assert.equal(a.counts().ownerCalls,0);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,0)}finally{a.close()}
})
test('lease revocation inside signed-source lookup denies native mutation before durable admission',()=>{
 const a=setup({owner:true});try{a.afterOwner(()=>a.revoke());assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false);assert.equal(a.replies.length,0);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,0);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_waiter_lifecycle').get().n,0)}finally{a.close()}
})
test('reentrant dispatch during authenticated source lookup is refused',()=>{
 const a=setup({owner:true});try{a.afterOwner(()=>assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false));assert.equal(a.rpc.dispatch(wire(admit,a.packet)),true);assert.equal(a.replies.length,1);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,1)}finally{a.close()}
})

test('generic runtime, lazy database, and missing no-mint identity capability cannot register the owner',()=>{
 let getterCalls=0
 for(const shape of [o=>({callerFingerprint:o.callerFingerprint,runtime:{getOrchestrationDb(){getterCalls++;return o.db}},source:o.source}),o=>{const {db,...rest}=o;return Object.defineProperty(rest,'db',{enumerable:true,get(){getterCalls++;return db}})},o=>{const {readPinnedTerminalIdentity,...rest}=o;return rest}]){
  const a=setup({owner:true,ownerShape:shape});try{assert.deepEqual(a.rpc.registeredMethods,[readMethod]);assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,0)}finally{a.close()}
 }
 assert.equal(getterCalls,0)
})
test('pinned identity from another handle/runtime or missing incarnation cannot admit native Run',()=>{
 for(const override of [o=>({...o,handle:'wrong'}),o=>({...o,runtimeId:'wrong'}),o=>({...o,processIncarnation:''}),()=>null]){
  const a=setup({owner:true,identityOverride:override});try{assert.equal(a.rpc.dispatch(wire(admit,a.packet)),true);assert.equal(a.replies[0].result.state,'unknown');assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,0)}finally{a.close()}
 }
})

test('same runtimeId on two distinct actual SQLite connections cannot register any host RPC',()=>{
 const a=setup({owner:true,otherDb:true});try{assert.equal(a.rpc,null);assert.equal(a.counts().ownerCalls,0);assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,0)}finally{a.close()}
})
test('same caller at channel but different original signed owner grant caller or source epoch denies native Run',()=>{
 for(const options of [{grantCaller:sha('other signed fixture caller')},{grantEpoch:2},{leaseEpoch:2}]){
  const a=setup({owner:true,...options});try{assert.equal(a.rpc.dispatch(wire(admit,a.packet)),true);assert.equal(a.replies[0].result.state,'unknown');assert.equal(a.db.db.prepare('SELECT COUNT(*) AS n FROM super_agent_run_v2_receipts').get().n,0);assert.equal(a.counts().ownerCalls,0)}finally{a.close()}
 }
})
test('lease scope mismatch caller or exact request hash refuses before native owner/read',()=>{
 for(const options of [{leaseCaller:sha('wrong transport principal')},{leaseRequestHash:sha('wrong request wire')}]){
  const a=setup({owner:true,...options});try{assert.equal(a.rpc.dispatch(wire(admit,a.packet)),false);assert.equal(a.rpc.dispatch(wire(readMethod)),false);assert.equal(a.replies.length,0);assert.equal(a.counts().ownerCalls,0);assert.equal(a.counts().readCalls,0)}finally{a.close()}
 }
})
test('original diagnostic source epoch mismatch remains minimal UNKNOWN, never replays',()=>{
 const a=setup({leaseEpoch:2});try{assert.equal(a.rpc.dispatch(wire(readMethod)),true);assert.deepEqual(a.replies[0].result,{state:'unknown',reason:'denied-or-unavailable'});assert.equal(a.counts().ownerCalls,0)}finally{a.close()}
})
