import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as nodeModule from 'node:module'
import {existsSync} from 'node:fs'
// Node 22.13 uses the project existing external TypeScript loader.
if(typeof nodeModule.registerHooks==='function')nodeModule.registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){
  for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}
 }
 return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {listenForQuestionEdges}=await import('../../../src/main/runtime/orchestration/db/messages/question-edges.ts')
function fixture(){
 const db=new OrchestrationDb(':memory:')
 const target=db.createRun({objective:'target original',coordinatorHandle:'term_old',coordinatorPaneKey:'pane_old',coordinatorOrcaSessionId:null})
 const prior=db.createRun({objective:'new coordinator previous',coordinatorHandle:'term_new',coordinatorPaneKey:'pane_new',coordinatorOrcaSessionId:null})
 const params={runId:target.id,coordinatorHandle:'term_new',coordinatorPaneKey:'pane_new',coordinatorOrcaSessionId:null}
 const notification=[]
 const stop=db.crewChanges.subscribe(f=>notification.push({transaction:db.db.isTransaction,facets:[...f],traffic:f.trafficAddresses?[...f.trafficAddresses].sort():[]}))
 db.runCoordinatorBoundListener=id=>notification.push({id,transaction:db.db.isTransaction})
 const snapshot=()=>db.db.prepare('SELECT id,coordinator_handle,coordinator_pane_key,coordinator_orca_session_id,consumer_generation,coordinator_orca_session_id_generation FROM runs ORDER BY id').all()
 return {db,target,prior,params,notification,snapshot,close(){stop();db.close()}}
}
const {prepareScopedBindEffects}=await import('../../../src/main/runtime/orchestration/db/runs/run-binding.ts')
const {getRunMailboxAudienceCache}=await import('../../../src/main/runtime/orchestration/db/messages/run-mailbox-audience-cache.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {createHash}=await import('node:crypto')
const hash=v=>createHash('sha256').update(v).digest('hex')
function setup(){
 const f=fixture()
 const msg=f.db.insertMessage({runId:f.prior.id,from:'term_worker',to:'run:'+f.prior.id,subject:'prior message'})
 f.db.db.prepare('UPDATE messages SET to_handle=? WHERE id=?').run('term_new',msg.id)
 // The fixture insert itself announced traffic; only measure effects of the staged binding.
 assert.equal(f.notification.length,1);assert.deepEqual(f.notification[0].facets,['traffic']);f.notification.length=0
 const cache=getRunMailboxAudienceCache(f.db,'run:'+f.prior.id,'fixture-generation')
 cache.scannedThroughSequence=77
 const scope={params:f.params,runs:[f.target,f.prior].map(r=>({
  id:r.id,terminalHandle:r.coordinator_handle,paneKey:r.coordinator_pane_key,orcaSessionId:r.coordinator_orca_session_id,
  consumerGeneration:r.consumer_generation,sessionGeneration:r.coordinator_orca_session_id_generation
 })).sort((a,b)=>a.id<b.id?-1:1),mailboxes:['run:'+f.target.id,'run:'+f.prior.id,'term_new','term_old'].sort()}
 const owner={runtimeId:'runtime_fixture',callerFingerprint:hash('synthetic caller'),grantEpoch:1,
  requestSHA256:hash('synthetic original request'),scopeSHA256:hash(canonicalRunV2(scope)),signerPin:hash('synthetic signer'),signerEpoch:1,ownerProofSHA256:hash('synthetic owner proof'),grantSHA256:hash('synthetic grant')}
 // Existing fixture owner now carries the real exact local DB caller binding;
 // it is still an explicitly synthetic authorization source, never production.
 f.db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',owner.callerFingerprint)
 let authorized=true,notify=true,currentDb=f.db
 const edgeAuthority=[]
 // Old negative fixtures intentionally change a current policy's behavior at
 // flush time. Keep those actual callback/transaction assertions, but don't
 // swap the entrusted source itself (covered by separate replacement tests).
 const policy={currentDb:()=>currentDb,isCurrent:b=>authorized&&canonicalRunV2(b)===canonicalRunV2(owner),
  canEmitQuestionEdge(b,edge){edgeAuthority.push(edge);return notify&&authorized&&canonicalRunV2(b)===canonicalRunV2(owner)}}
 const authority={currentDb:(...args)=>policy.currentDb(...args),
  isCurrent:(...args)=>policy.isCurrent(...args),canEmitQuestionEdge:(...args)=>policy.canEmitQuestionEdge(...args)}
 const edges=[],off=listenForQuestionEdges(edge=>edges.push(edge))
 return {...f,msg,cache,scope,owner,authority,policy,edgeAuthority,edges,stage:()=>prepareScopedBindEffects(f.db,scope,owner,authority),
  revoke(){authorized=false},denyNotice(){notify=false},setDb:db=>currentDb=db,
  close(){off();f.close()}}
}
test('scoped binding commits actual DB transition, defers cache and edge until explicit authorized one-use flush',async()=>{
 const a=setup()
 try{
  const staged=a.stage()
  assert.equal(staged.state,'db-commit-confirmed')
  assert.equal(a.db.getRun(a.target.id).coordinator_handle,'term_new');assert.equal(a.db.getRun(a.prior.id).coordinator_handle,null)
  assert.equal(a.db.getMessageById(a.msg.id).to_handle,'run:'+a.prior.id)
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
  assert.equal(a.stage().state,'unknown','one pending scope blocks overlap')
  assert.equal(staged.flush(),true);assert.equal(a.cache.scannedThroughSequence,-1)
  assert.equal(staged.flush(),false,'never double flush')
  await Promise.resolve()
  assert.deepEqual(a.edges.filter(e=>e.kind==='mailbox').map(e=>e.mailbox).sort(),['run:'+a.prior.id,'run:'+a.target.id].sort())
  assert.deepEqual(a.notification,[],'old wrapper notifications are intentionally not emitted')
 }finally{a.close()}
})
test('scoped failed target UPDATE discards cache and original mailbox edge without leaking across rollback',async()=>{
 const a=setup(),before=a.snapshot()
 try{
  const prepare=a.db.db.prepare.bind(a.db.db)
  a.db.db.prepare=sql=>sql.includes('SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?')?{run(){throw Error('injected scoped target update failure')}}:prepare(sql)
  try{assert.equal(a.stage().state,'unknown')}finally{a.db.db.prepare=prepare}
  assert.deepEqual(a.snapshot(),before);assert.equal(a.db.getMessageById(a.msg.id).to_handle,'term_new')
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})
test('scope or authority mismatch refuses before any DB transition or deferred effects',async()=>{
 const a=setup(),before=a.snapshot()
 try{
  assert.equal(prepareScopedBindEffects(a.db,a.scope).state,'unknown')
  assert.equal(prepareScopedBindEffects(a.db,{...a.scope,runs:[a.scope.runs[0]]},a.owner,a.authority).state,'unknown')
  a.revoke();assert.equal(a.stage().state,'unknown')
  assert.deepEqual(a.snapshot(),before);assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})
test('COMMIT lost after actual SQLite completion stays unknown, no flush and no second scoped transaction',async()=>{
 const a=setup()
 try{
  const exec=a.db.db.exec.bind(a.db.db)
  a.db.db.exec=sql=>{const result=exec(sql);if(sql==='COMMIT')throw Error('synthetic uncertain COMMIT');return result}
  let result
  try{result=a.stage()}finally{a.db.db.exec=exec}
  assert.deepEqual(result,{state:'unknown'});assert.equal(a.db.getRun(a.target.id).coordinator_handle,'term_new')
  assert.equal(a.cache.scannedThroughSequence,77,'actual owner cache/read quarantine absent; production linkage prohibited')
  assert.equal(a.stage().state,'unknown')
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})
test('same authority and exact after-state required at one-use flush; revoked or notification-denied scope never flushes',async()=>{
 for(const deny of [a=>a.revoke(),a=>a.denyNotice(),a=>a.setDb(null),a=>{const replacement=a.db.createRun({objective:'replacement',coordinatorHandle:'term_new',coordinatorPaneKey:'pane_new',coordinatorOrcaSessionId:null});assert.deepEqual(a.notification,[{transaction:false,facets:['topology'],traffic:['run:'+replacement.id]}]);a.notification.length=0}]){
  const a=setup()
  try{
   const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed')
   deny(a);assert.equal(staged.flush(),false);assert.equal(staged.flush(),false)
   assert.equal(a.cache.scannedThroughSequence,77);assert.equal(a.stage().state,'unknown')
   await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
  }finally{a.close()}
 }
})
function addPriorQuestion(a){
 const task=a.db.createTask({runId:a.prior.id,spec:'fixture question'})
 const dispatch=a.db.createDispatchContext({taskId:task.id,assigneeHandle:'term_question_worker',creator:{kind:'system'},maxDepth:Number.MAX_SAFE_INTEGER})
 const q=a.db.createQuestion({runId:a.prior.id,dispatchId:dispatch.id,askerHandle:'term_question_worker',question:'fixture question'})
 // Setup notifications are separately measured before staging.
 assert.ok(a.notification.length>0);a.notification.length=0
 assert.equal(a.db.getQuestionRaw(q.message.id).taken_by,null)
 return q.message.id
}
test('actual readerless question take is collected, requires separate same-authority notice permission, never leaks on scope denial',async()=>{
 for(const allow of [true,false]){
  const a=setup(),question=addPriorQuestion(a)
  try{
   const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed')
   assert.equal(a.db.getQuestionRaw(question).taken_by,'dropped:no-reader')
   await Promise.resolve();assert.deepEqual(a.edges,[])
   if(!allow)a.policy.canEmitQuestionEdge=(_,edge)=>edge.kind!=='take'
   assert.equal(staged.flush(),allow)
   await Promise.resolve()
   if(allow)assert.ok(a.edges.some(e=>e.kind==='take'&&e.taker==='dropped:no-reader'))
   else assert.deepEqual(a.edges,[])
  }finally{a.close()}
 }
})
test('matching but stale scope hash and authority callback cannot authorize missing affected Run; reentry denied',()=>{
 const a=setup(),before=a.snapshot()
 try{
  const scope={...a.scope,runs:[a.scope.runs[0]]},owner={...a.owner,scopeSHA256:hash(canonicalRunV2(scope))}
  const permissive={...a.authority,isCurrent:()=>true}
  assert.equal(prepareScopedBindEffects(a.db,scope,owner,permissive).state,'unknown')
  assert.deepEqual(a.snapshot(),before)
  const original=a.authority.isCurrent
  let reentered=false
  a.authority.isCurrent=b=>{if(!reentered){reentered=true;assert.equal(a.stage().state,'unknown')}return original(b)}
  const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed');assert.ok(reentered);assert.equal(staged.flush(),true)
 }finally{a.close()}
})

test('grant loss inside actual bind transaction rolls back persisted rows and never emits deferred cache or question effects',async()=>{
 const a=setup(),question=addPriorQuestion(a),before=a.snapshot()
 try{
  const prepare=a.db.db.prepare.bind(a.db.db)
  a.db.db.prepare=sql=>{
   const statement=prepare(sql)
   if(!sql.includes('SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?'))return statement
   return {run(...args){const result=statement.run(...args);a.revoke();return result}}
  }
  try{assert.equal(a.stage().state,'unknown')}finally{a.db.db.prepare=prepare}
  assert.deepEqual(a.snapshot(),before)
  assert.equal(a.db.getQuestionRaw(question).taken_by,null)
  assert.equal(a.db.getMessageById(a.msg.id).to_handle,'term_new')
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})
test('commit-confirmed local request key is consumed in this process even if later scope matches a no-op; wrong signer rejected',()=>{
 const a=setup()
 try{
  assert.equal(prepareScopedBindEffects(a.db,a.scope,{...a.owner,signerPin:hash('other signer')},a.authority).state,'unknown')
  const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed');assert.equal(staged.flush(),true)
  const run=a.db.getRun(a.target.id)
  const scope={params:a.params,runs:[{id:run.id,terminalHandle:run.coordinator_handle,paneKey:run.coordinator_pane_key,
   orcaSessionId:run.coordinator_orca_session_id,consumerGeneration:run.consumer_generation,sessionGeneration:run.coordinator_orca_session_id_generation}],
   mailboxes:['run:'+run.id,'term_new'].sort()}
  const owner={...a.owner,scopeSHA256:hash(canonicalRunV2(scope))}
  assert.equal(prepareScopedBindEffects(a.db,scope,owner,{...a.authority,isCurrent:()=>true}).state,'unknown')
 }finally{a.close()}
})

for(const callback of ['currentDb','isCurrent','canEmitQuestionEdge']){
 test('scoped flush must not emit when '+callback+' opens an unowned transaction',async()=>{
  const a=setup()
  try{
   const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed')
   const original=a.policy[callback].bind(a.policy)
   let invoked=0
   a.policy[callback]=(...args)=>{if(++invoked===1)a.db.db.exec('BEGIN IMMEDIATE');return original(...args)}
   assert.equal(staged.flush(),false);assert.ok(invoked>0)
   assert.equal(a.db.db.isTransaction,true,'flush cannot roll back callback-owned transaction')
   assert.equal(a.cache.scannedThroughSequence,77)
   assert.equal(staged.flush(),false)
   await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
  }finally{if(a.db.db.isTransaction)a.db.db.exec('ROLLBACK');a.close()}
 })
}

test('scoped flush detects changed scope at each edge permission before a later callback could restore it',async()=>{
 const a=setup()
 try{
  const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed')
  const generation=a.db.getRun(a.target.id).consumer_generation
  let count=0
  a.policy.canEmitQuestionEdge=()=>{
   ++count
   a.db.db.prepare('UPDATE runs SET consumer_generation=? WHERE id=?').run(count===1?generation+1:generation,a.target.id)
   return true
  }
  assert.equal(staged.flush(),false);assert.equal(count,1)
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})

for(const phase of ['before-body','after-body']){
 test('scoped stage refuses and rolls back changed canonical '+phase+' snapshot from authority callback',async()=>{
  const a=setup(),before=a.snapshot()
  try{
   let count=0
   const original=a.authority.isCurrent
   a.authority.isCurrent=b=>{
    if(++count===(phase==='before-body'?2:3))
     a.db.db.prepare('UPDATE runs SET consumer_generation=consumer_generation+1 WHERE id=?').run(a.target.id)
    return original(b)
   }
   assert.equal(a.stage().state,'unknown');assert.equal(count,phase==='before-body'?2:3)
   assert.equal(a.db.db.isTransaction,false);assert.deepEqual(a.snapshot(),before)
   assert.equal(a.cache.scannedThroughSequence,77)
   await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
  }finally{a.close()}
 })
}

test('scoped stage does not perform transition outside transaction after authority callback rolls it back',async()=>{
 const a=setup(),before=a.snapshot()
 try{
  let count=0
  const original=a.authority.isCurrent
  a.authority.isCurrent=b=>{if(++count===2)a.db.db.exec('ROLLBACK');return original(b)}
  assert.equal(a.stage().state,'unknown');assert.equal(count,2)
  assert.equal(a.db.db.isTransaction,false);assert.deepEqual(a.snapshot(),before)
  assert.equal(a.db.getMessageById(a.msg.id).to_handle,'term_new')
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})

for(const action of ['open-transaction','change-scope']){
 test('scoped stage rejects postcommit '+action+' authority callback before handing off effects',async()=>{
  const a=setup()
  try{
   let count=0
   const original=a.authority.isCurrent
   a.authority.isCurrent=b=>{
    if(++count===4){
     if(action==='open-transaction')a.db.db.exec('BEGIN IMMEDIATE')
     else a.db.db.prepare('UPDATE runs SET consumer_generation=consumer_generation+1 WHERE id=?').run(a.target.id)
    }
    return original(b)
   }
   assert.equal(a.stage().state,'unknown');assert.equal(count,4)
   assert.equal(a.db.db.isTransaction,action==='open-transaction')
   assert.equal(a.db.getRun(a.target.id).coordinator_handle,'term_new','original commit occurred')
   assert.equal(a.cache.scannedThroughSequence,77);assert.equal(a.stage().state,'unknown')
   await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
  }finally{if(a.db.db.isTransaction)a.db.db.exec('ROLLBACK');a.close()}
 })
}

test('after scoped commit, replacing the original denied notification authority cannot enable a flush',async()=>{
 const a=setup()
 try{
  a.denyNotice()
  const staged=a.stage();assert.equal(staged.state,'db-commit-confirmed')
  let replaced=0
  a.authority.canEmitQuestionEdge=()=>{replaced++;return true}
  assert.equal(staged.flush(),false);assert.equal(replaced,0)
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})
test('original currentDb callback replacement during scope authorization cannot switch authority',async()=>{
 const a=setup(),before=a.snapshot()
 try{
  const initial=a.authority.currentDb
  a.authority.currentDb=()=>{
   a.authority.isCurrent=()=>true
   return initial()
  }
  assert.equal(a.stage().state,'unknown')
  assert.deepEqual(a.snapshot(),before)
  assert.equal(a.cache.scannedThroughSequence,77)
  await Promise.resolve();assert.deepEqual(a.edges,[]);assert.deepEqual(a.notification,[])
 }finally{a.close()}
})