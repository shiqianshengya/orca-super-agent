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
test('original bindRun changes target and prior generations, preserves postcommit topology notification order, same binding remains stable',()=>{
 const f=fixture()
 try{
  const result=f.db.bindRun(f.params),prior=f.db.getRun(f.prior.id)
  assert.equal(result.id,f.target.id);assert.equal(result.coordinator_handle,'term_new');assert.equal(result.coordinator_pane_key,'pane_new')
  assert.equal(result.consumer_generation,f.target.consumer_generation+1)
  assert.equal(prior.coordinator_handle,null);assert.equal(prior.coordinator_pane_key,null);assert.equal(prior.consumer_generation,f.prior.consumer_generation+1)
  assert.equal(f.notification.length,2)
  assert.equal(f.notification[0].transaction,false);assert.equal(f.notification[1].transaction,false)
  assert.deepEqual(f.notification[0].facets,['topology'])
  assert.ok(f.notification[0].traffic.includes('run:'+f.target.id));assert.ok(f.notification[0].traffic.includes('run:'+f.prior.id))
  assert.equal(f.notification[1].id,f.target.id)
  f.notification.length=0
  assert.equal(f.db.bindRun(f.params).consumer_generation,result.consumer_generation)
  assert.deepEqual(f.notification,[])
 }finally{f.close()}
})
test('original bindRun rolls back DB transition and topology callbacks on late failure, but already scheduled question edge survives rollback',async()=>{
 const f=fixture(),edges=[],before=f.snapshot()
 const off=listenForQuestionEdges(edge=>edges.push(edge))
 try{
  const prepare=f.db.db.prepare.bind(f.db.db)
  f.db.db.prepare=sql=>sql.includes('SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?')?{run(){throw Error('injected target update failure')}}:prepare(sql)
  try{assert.throws(()=>f.db.bindRun(f.params),/injected target update failure/)}finally{f.db.db.prepare=prepare}
  assert.deepEqual(f.snapshot(),before)
  assert.deepEqual(f.notification,[])
  assert.equal(f.db.db.isTransaction,false)
  await Promise.resolve()
  assert.ok(edges.some(edge=>edge.kind==='mailbox'&&edge.mailbox==='run:'+f.prior.id),'actual question edge scheduled within old transaction still executes after rollback')
 }finally{off();f.close()}
})
test('original bindRun missing or inspect-only target and illegal ordinary-run legacy takeover retain strict no-write boundary',()=>{
 const f=fixture(),before=f.snapshot()
 try{
  assert.equal(f.db.bindRun({...f.params,runId:'run_missing'}),undefined)
  assert.throws(()=>f.db.bindRun({...f.params,takeoverLegacy:true}),/Legacy takeover is only available/)
  assert.deepEqual(f.snapshot(),before);assert.deepEqual(f.notification,[])
 }finally{f.close()}
})