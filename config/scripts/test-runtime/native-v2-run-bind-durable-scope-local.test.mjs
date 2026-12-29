import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as nodeModule from 'node:module'
import {existsSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
if(typeof nodeModule.registerHooks==='function')nodeModule.registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL)for(const suffix of ['.ts','/index.ts']){
  const u=new URL(specifier+suffix,context.parentURL);if(existsSync(u))return next(u.href,context)
 }return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {prepareScopedBindEffects}=await import('../../../src/main/runtime/orchestration/db/runs/run-binding.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const hash=v=>createHash('sha256').update(v).digest('hex'),callerFingerprint=hash('ISOLATED synthetic registered native caller only')
const ledger='super_agent_native_scoped_bind_admissions'
const original=hash('ISOLATED original bound request proof')
const unknown={state:'unknown'}
function setup(path){
 const db=new OrchestrationDb(path)
 db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',callerFingerprint)
 const one=db.createRun({objective:'fixture original target',coordinatorHandle:'term_old',coordinatorPaneKey:'pane_old',coordinatorOrcaSessionId:null})
 const two=db.createRun({objective:'fixture independent target',coordinatorHandle:'term_second_old',coordinatorPaneKey:'pane_second_old',coordinatorOrcaSessionId:null})
 return {db,one:one.id,two:two.id}
}
function scoped(db,id,handle,pane,requestSHA256=original,caller=callerFingerprint){
 const params={runId:id,coordinatorHandle:handle,coordinatorPaneKey:pane,coordinatorOrcaSessionId:null}
 const target=db.getRunRaw(id),coordinator={terminalHandle:handle,paneKey:pane,orcaSessionId:null}
 const runs=[...new Map([target,...db.runsBoundToCoordinator(coordinator)].map(r=>[r.id,r])).values()].sort((a,b)=>a.id<b.id?-1:1)
 const mailboxes=[...new Set([...runs.map(r=>'run:'+r.id),handle,...runs.map(r=>r.coordinator_handle).filter(Boolean)])].sort()
 const scope={params,runs:runs.map(r=>({id:r.id,terminalHandle:r.coordinator_handle,paneKey:r.coordinator_pane_key,
  orcaSessionId:r.coordinator_orca_session_id,consumerGeneration:r.consumer_generation,sessionGeneration:r.coordinator_orca_session_id_generation})),mailboxes}
 const owner={runtimeId:'runtime_fixture',callerFingerprint:caller,grantEpoch:1,requestSHA256,scopeSHA256:hash(canonicalRunV2(scope)),
  signerPin:hash('ISOLATED signer fixture only'),signerEpoch:1,ownerProofSHA256:hash('ISOLATED owner authority only'),grantSHA256:hash('ISOLATED grant')}
 // Fixture current authority is explicit; this never creates a production signer or receipt.
 const authority={currentDb:()=>db,isCurrent:b=>canonicalRunV2(b)===canonicalRunV2(owner),canEmitQuestionEdge:()=>true}
 return {scope,owner,stage:()=>prepareScopedBindEffects(db,scope,owner,authority)}
}
const visible=db=>db.db.prepare('SELECT id,coordinator_handle,coordinator_pane_key,consumer_generation FROM runs ORDER BY id').all()
const exists=db=>!!db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(ledger)
const count=db=>exists(db)?Number(db.db.prepare('SELECT COUNT(*) AS n FROM '+ledger).get().n):0
function fileFixture(fn){
 const dir=mkdtempSync(join(tmpdir(),'orca-scope-ledger-')),path=join(dir,'original.sqlite')
 try{return fn(path)}finally{for(const name of ['original.sqlite','original.sqlite-wal','original.sqlite-shm']){const p=join(dir,name);if(existsSync(p))unlinkSync(p)}rmdirSync(dir)}
}
if(process.argv[2]==='scope-restart-child'){
 const [path,one,two,mode]=process.argv.slice(3),db=new OrchestrationDb(path)
 try{
  const before=visible(db)
  const candidate=mode==='same'?scoped(db,one,'term_new','pane_new'):scoped(db,two,'term_second_new','pane_second_new',hash('different scoped request'))
  assert.deepEqual(candidate.stage(),unknown)
  assert.deepEqual(visible(db),before)
  assert.equal(count(db),1)
  console.log('independent process original unknown binding remains closed: '+mode)
 }finally{db.close()}
 process.exit(0)
}
for(const mode of ['same','different'])test('actual process restart: '+mode+' scope remains unknown after committed original without complete lifecycle',()=>fileFixture(path=>{
 const f=setup(path),originalScope=scoped(f.db,f.one,'term_new','pane_new')
 const exec=f.db.db.exec.bind(f.db.db)
 try{
  f.db.db.exec=sql=>{const result=exec(sql);if(sql==='COMMIT')throw Error('ISOLATED lost commit response');return result}
  assert.deepEqual(originalScope.stage(),unknown)
  assert.equal(f.db.getRunRaw(f.one).coordinator_handle,'term_new','actual SQLite original committed before lost result')
 }finally{f.db.db.exec=exec;f.db.close()}
 const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),'scope-restart-child',path,f.one,f.two,mode],
  {encoding:'utf8',timeout:20000})
 assert.equal(child.status,0,child.stderr+'\n'+child.stdout)
 assert.match(child.stdout,/independent process original unknown binding remains closed/)
}))
test('same-DB caller identity required and immutable original scope admission is not a V2 receipt',()=>fileFixture(path=>{
 const f=setup(path)
 try{
  const before=visible(f.db)
  assert.deepEqual(scoped(f.db,f.one,'term_new','pane_new',original,hash('wrong actual caller')).stage(),unknown)
  assert.deepEqual(visible(f.db),before);assert.equal(count(f.db),0)
  const a=scoped(f.db,f.one,'term_new','pane_new'),staged=a.stage()
  assert.equal(staged.state,'db-commit-confirmed')
  assert.equal(staged.flush(),true,'only legacy collector effects, not complete native lifecycle')
  const row=f.db.db.prepare('SELECT * FROM '+ledger+' WHERE request_sha256=?').get(original)
  assert.equal(row.request_sha256,original);assert.equal(row.owner,canonicalRunV2(a.owner))
  assert.equal(row.scope,canonicalRunV2(a.scope));assert.equal(row.state,'lifecycle-unverified')
  assert.equal(count(f.db),1)
  for(const sql of ['UPDATE '+ledger+' SET state=\'applied\'','DELETE FROM '+ledger,'INSERT OR REPLACE INTO '+ledger+' SELECT * FROM '+ledger])
   assert.throws(()=>f.db.db.exec(sql),/immutable|retained|already claimed/)
  const after=visible(f.db)
  assert.deepEqual(scoped(f.db,f.two,'term_second_new','pane_second_new',hash('fresh request while lifecycle unknown')).stage(),unknown)
  assert.deepEqual(visible(f.db),after);assert.equal(count(f.db),1)
 }finally{f.db.close()}
}))
test('known SQLite rollback does not invent a committed original; original-mode restoration failure keeps actual commit unknown',()=>fileFixture(path=>{
 const f=setup(path)
 try{
  const a=scoped(f.db,f.one,'term_new','pane_new'),before=visible(f.db)
  const prepare=f.db.db.prepare.bind(f.db.db)
  f.db.db.prepare=sql=>sql.includes('SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?')?{run(){throw Error('ISOLATED original target update refusal')}}:prepare(sql)
  try{assert.deepEqual(a.stage(),unknown)}finally{f.db.db.prepare=prepare}
  assert.deepEqual(visible(f.db),before);assert.equal(count(f.db),0)
  assert.equal(f.db.db.prepare('PRAGMA synchronous').get().synchronous,1)
  const exec=f.db.db.exec.bind(f.db.db);let failed=false
  f.db.db.exec=sql=>{if(sql==='PRAGMA synchronous=1'){failed=true;throw Error('ISOLATED mode restore failure')}return exec(sql)}
  try{assert.deepEqual(a.stage(),unknown);assert.equal(failed,true)}finally{f.db.db.exec=exec;exec('PRAGMA synchronous=1')}
  assert.equal(f.db.getRunRaw(f.one).coordinator_handle,'term_new');assert.equal(count(f.db),1)
  assert.deepEqual(scoped(f.db,f.two,'term_second_new','pane_second_new',hash('second')).stage(),unknown)
 }finally{f.db.close()}
}))

test('actual file database with unsafe original journal refuses even a local scoped commit',()=>fileFixture(path=>{
 const f=setup(path)
 try{
  // Node24/26 native defensive mode refuses OFF, retaining WAL. MEMORY is
  // an actual unsafe file journal on all supported test versions, not a stub.
  assert.equal(f.db.db.prepare('PRAGMA journal_mode=MEMORY').get().journal_mode,'memory')
  assert.equal(f.db.db.prepare('PRAGMA journal_mode').get().journal_mode,'memory')
  const before=visible(f.db)
  assert.deepEqual(scoped(f.db,f.one,'term_new','pane_new').stage(),unknown)
  assert.deepEqual(visible(f.db),before);assert.equal(count(f.db),0)
 }finally{f.db.close()}
}))