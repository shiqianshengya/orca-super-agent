import assert from 'node:assert/strict'
import {test} from 'node:test'
import {registerHooks} from 'node:module'
import {existsSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash,createPublicKey,generateKeyPairSync,sign} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){
  for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}
 }
 return next(specifier,context)
}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {canonicalRunV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-create.ts')
const {createNativeRunGrantWriter,NATIVE_RUN_GRANT_PROTOCOL}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-grant-writer.ts')
const {nativeRuntimeRunCreateV2}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-owner.ts')
const {RuntimeMessageWaiters}=await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
const sha=v=>createHash('sha256').update(v).digest('hex'), d=v=>sha(canonicalRunV2(v))
const callerFingerprint=sha('SYNTHETIC untrusted local caller only')
const principal={receiverId:'receiver_fixture',queueScope:'queue_fixture',runtimeId:'runtime_fixture'}
const handle='term_fixture',paneKey='pane_fixture',processIncarnation='pty:fixture',workspaceId='repo::fixture'
const principalKey=canonicalRunV2(principal)
const table='super_agent_native_run_owner_signed_grants'
function hasProofTable(db){return !!db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)}
const row=db=>db.db.prepare('SELECT epoch,expires_at,revoked,body FROM super_agent_run_v2_owner_grants WHERE principal=?').get(principalKey)
const count=(db,t)=>Number(db.db.prepare('SELECT COUNT(*) AS n FROM '+t).get().n)
function fixture(db=new OrchestrationDb(':memory:'),options={}){
 // Ephemeral test-only Ed25519 key: no private file, no trust store, no real registration or network.
 const keys=options.keys??generateKeyPairSync('ed25519')
 const publicKeyDer=keys.publicKey.export({format:'der',type:'spki'})
 const now=options.now??Date.now()
 const approved={protocol:NATIVE_RUN_GRANT_PROTOCOL,runtimeId:principal.runtimeId,callerFingerprint,
  signerPin:sha(publicKeyDer),signerEpoch:1,publicKeyDer,notBefore:now-1000,notAfter:now+3600000}
 if(options.initialize!==false)db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)')
  .run('local_authenticated_transport',callerFingerprint)
 const target={scope:'initial-supervision',handle,objective:'Local Super-agent durable worker management [orca-supervision:op_1]',operationId:'op_1'}
 const operationId='op_1-run.create',argv=['orchestration','run-create','--from',handle,'--objective',target.objective],content=Buffer.from(JSON.stringify(argv))
 const body={protocol:'receiver-envelope/v2',...principal,kind:'run.create',taskId:'coordinator',runVersion:1,attempt:1,launchToken:operationId,operationId,dispatchKey:operationId,grantSHA256:d(['fixture-grant']),budgetSHA256:d(null),targetSHA256:d(target),resourceSHA256:d(['coordinator','initial-supervision']),argumentsSHA256:sha(JSON.stringify(argv)),contentSHA256:sha(content),contextSHA256:d(['run.create',operationId,target,['coordinator','initial-supervision']])}
 const intent={...body,requestSHA256:d(body)},packet={argv,content,target}
 const fields={grantSHA256:body.grantSHA256,target,coordinator:{terminalHandle:handle,paneKey,orcaSessionId:null},processIncarnation,workspaceId}
 let currentDb=db,host=true,signer=options.noSigner?null:approved,requestHash=null,registered=null,pinned={runtimeId:principal.runtimeId,handle,paneKey,processIncarnation,workspaceId},requestCalls=0,requestPolicy=()=>true
 const authority={
  currentDb:()=>currentDb,
  isHostCurrent:(runtime,caller)=>host&&runtime===principal.runtimeId&&caller===callerFingerprint,
  currentSigner:()=>signer,
  isRegistrationCurrent:b=>requestPolicy(++requestCalls)&&b.runtimeId===principal.runtimeId&&b.callerFingerprint===callerFingerprint&&b.signerPin===approved.signerPin&&b.signerEpoch===approved.signerEpoch&&b.requestSHA256===requestHash,
  isGrantCurrent:b=>registered!==null&&b.ownerProofSHA256===registered.proofSHA256&&b.grantEpoch===registered.epoch&&b.signerPin===approved.signerPin&&b.signerEpoch===approved.signerEpoch&&b.callerFingerprint===callerFingerprint&&canonicalRunV2(b.principal)===principalKey&&b.grantSHA256===fields.grantSHA256,
  readPinnedTerminalIdentity:h=>h===handle?pinned:null
 }
 const composition={db,runtimeId:principal.runtimeId,callerFingerprint,authority}
 let writer=createNativeRunGrantWriter(composition)
 function wire(overrides={},signerKey=keys.privateKey){
  const payload={protocol:NATIVE_RUN_GRANT_PROTOCOL,action:'grant',principal,runtimeId:principal.runtimeId,callerFingerprint,signerPin:approved.signerPin,signerEpoch:approved.signerEpoch,
    epoch:1,previousEpoch:0,previousProofSHA256:null,issuedAt:now,expiresAt:now+120000,grant:fields,...overrides}
  const signature=sign(null,Buffer.from(NATIVE_RUN_GRANT_PROTOCOL+'\x00'+canonicalRunV2(payload)),signerKey).toString('base64')
  return canonicalRunV2({payload,signature})
 }
 function register(value){requestHash=sha(value);return writer.register(value)}
 function attest(value){const parsed=JSON.parse(value).payload;registered={proofSHA256:sha(value),epoch:parsed.epoch}}
 return {db,keys,now,approved,authority,composition,fields,intent,packet,wire,register,attest,
  get writer(){return writer},reopenWriter(){writer=createNativeRunGrantWriter(composition);return writer},
  setSigner:v=>signer=v,setHost:v=>host=v,setDb:v=>currentDb=v,setPin:v=>pinned=v,
  setRequestPolicy:v=>{requestCalls=0;requestPolicy=v},unattest:()=>registered=null,
  close(){writer?.close();db.close()}
 }
}
if(process.argv[2]==='verify-signed-restart-child'){
 const [filename,publicDerBase64,nowText,wireBase64]=process.argv.slice(3)
 const publicKey=createPublicKey({key:Buffer.from(publicDerBase64,'base64'),format:'der',type:'spki'})
 const wire=Buffer.from(wireBase64,'base64').toString('utf8')
 // This child receives ONLY the public key and signed evidence, no private key.
 const f=fixture(new OrchestrationDb(filename),{keys:{publicKey},now:Number(nowText),initialize:false})
 try{
  assert.equal(f.writer.source.current(f.intent),null)
  f.attest(wire)
  assert.equal(f.writer.source.current(f.intent).ownerProofSHA256,sha(wire))
  assert.equal(f.register(wire),'refused')
  assert.equal(count(f.db,table),1)
  console.log('child exact public proof verified; repeated signed epoch refused; no private key')
 }finally{f.close()}
 process.exit(0)
}
test('missing real composition/signer, wrong authority, unsigned DB row do not register or create schema',()=>{
 assert.equal(createNativeRunGrantWriter(),null)
 const missing=fixture(undefined,{noSigner:true})
 try{assert.equal(missing.writer,null);assert.equal(hasProofTable(missing.db),false);assert.equal(row(missing.db),undefined)}finally{missing.close()}
 const f=fixture()
 try{
  const unsigned={...f.fields,principal,callerFingerprint,epoch:1,expiresAt:f.now+120000,ownerProofSHA256:d('unsigned fixture')}
  f.db.db.prepare('INSERT INTO super_agent_run_v2_owner_grants(principal,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)')
   .run(principalKey,1,unsigned.expiresAt,canonicalRunV2(unsigned))
  assert.equal(f.writer.source.current(f.intent),null)
  assert.equal(f.register(f.wire()),'refused')
  assert.equal(hasProofTable(f.db),false)
  assert.equal(row(f.db).body,canonicalRunV2(unsigned))
 }finally{f.close()}
})
test('signed registration persists exact proof and current grant; independent current authority required; actual native owner applies once in fixture',()=>{
 const f=fixture(),waiters=new RuntimeMessageWaiters()
 try{
  const wire=f.wire()
  assert.equal(f.register(wire),'committed')
  assert.equal(count(f.db,table),1)
  assert.equal(row(f.db).epoch,1)
  assert.equal(f.writer.source.current(f.intent),null,'no external current registration evidence')
  f.attest(wire)
  const grant=f.writer.source.current(f.intent)
  assert.equal(grant.ownerProofSHA256,sha(wire))
  assert.equal(grant.epoch,1)
  assert.equal(canonicalRunV2(grant),row(f.db).body)
  const owner={getOrchestrationDb:()=>f.db,getRuntimeId:()=>principal.runtimeId,getLiveTerminalPaneKey:()=>paneKey,
   getTerminalProcessIncarnation:()=>processIncarnation,getTerminalWorktreeIdForHandle:()=>workspaceId,captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)}
  const port=nativeRuntimeRunCreateV2(owner,f.writer.source,{callerFingerprint,epoch:1})
  const applied=port.admit(f.intent,undefined,f.packet)
  assert.equal(applied.proof.state,'applied')
  assert.deepEqual(port.admit(f.intent,undefined,f.packet),applied)
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  assert.equal(f.register(wire),'refused','same signed registration epoch cannot be replayed')
  f.unattest()
  assert.throws(()=>port.status(f.intent),/super-agent native run creation denied/,'existing native status refuses without live independent grant authority')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
 }finally{for(const k of [...waiters.map.keys()])waiters.cancel(k);f.close()}
})
test('forgery wrong signer/wire/caller/lifetime and malformed target all refuse without schema',()=>{
 const f=fixture()
 try{
  const other=generateKeyPairSync('ed25519')
  const valid=f.wire(),parsed=JSON.parse(valid),badSig=Buffer.from(parsed.signature,'base64');badSig[0]^=1
  for(const wire of [
    canonicalRunV2({...parsed,signature:badSig.toString('base64')}),
    f.wire({},other.privateKey),
    valid+' ',
    f.wire({signerPin:sha('wrong signer')}),
    f.wire({callerFingerprint:sha('wrong caller')}),
    f.wire({issuedAt:f.now+100000}),
    f.wire({issuedAt:f.now-800,expiresAt:f.now-1}),
    f.wire({expiresAt:f.now+86400001}),
    f.wire({grant:{...f.fields,target:{...f.fields.target,objective:'wrong'}}}),
    f.wire({epoch:2,previousEpoch:1,previousProofSHA256:sha('nonexistent')}),
    f.wire({epoch:8193,previousEpoch:8192,previousProofSHA256:sha('history cap')})
  ])assert.equal(f.register(wire),'refused')
  assert.equal(hasProofTable(f.db),false);assert.equal(row(f.db),undefined)
 }finally{f.close()}
})
test('owner graph mismatch, absent existing local identity, or private registration lease lost deny',()=>{
 for(const config of [
  f=>f.setPin(null),
  f=>f.setPin({runtimeId:principal.runtimeId,handle,paneKey,processIncarnation:'other',workspaceId}),
  f=>f.db.db.prepare('DELETE FROM mutation_caller_identities WHERE transport=?').run('local_authenticated_transport'),
  f=>f.setRequestPolicy(()=>false),
  f=>f.setRequestPolicy(n=>n<3),
  f=>f.setRequestPolicy(n=>n<4)
 ]){
  const f=fixture()
  try{config(f);assert.equal(f.register(f.wire()),'refused');assert.equal(hasProofTable(f.db),false);assert.equal(row(f.db),undefined)}
  finally{f.close()}
 }
})
test('replacement and revoke require monotonic epoch + exact prior proof, durable denial even if old source replayed',()=>{
 const f=fixture()
 try{
  const first=f.wire()
  assert.equal(f.register(first),'committed');f.attest(first)
  assert.equal(f.register(f.wire({grant:{...f.fields,grantSHA256:d('different same epoch')}})),'refused')
  const bad=f.wire({epoch:2,previousEpoch:1,previousProofSHA256:sha('bad previous proof')})
  assert.equal(f.register(bad),'refused');assert.equal(count(f.db,table),1)
  const next=f.wire({epoch:2,previousEpoch:1,previousProofSHA256:sha(first)})
  assert.equal(f.register(next),'committed');f.attest(next)
  assert.equal(f.writer.source.current(f.intent).epoch,2)
  const revoke=f.wire({action:'revoke',grant:null,epoch:3,previousEpoch:2,previousProofSHA256:sha(next)})
  f.setPin(null) // revocation does not require live process/pane
  assert.equal(f.register(revoke),'committed')
  assert.equal(row(f.db).revoked,1);assert.equal(row(f.db).epoch,3);assert.equal(count(f.db,table),3)
  f.attest(next)
  assert.equal(f.writer.source.current(f.intent),null)
  assert.equal(f.register(first),'refused');assert.equal(f.register(next),'refused')
  assert.equal(count(f.db,table),3)
 }finally{f.close()}
})
test('current signed source rejects mismatched durable body/proof and external current/revoked signer',()=>{
 const f=fixture()
 try{
  const wire=f.wire();assert.equal(f.register(wire),'committed');f.attest(wire)
  const justified=row(f.db)
  f.db.db.prepare('UPDATE super_agent_run_v2_owner_grants SET body=? WHERE principal=?').run('{}',principalKey)
  assert.equal(f.writer.source.current(f.intent),null)
  f.db.db.prepare('UPDATE super_agent_run_v2_owner_grants SET body=? WHERE principal=?').run(justified.body,principalKey)
  f.db.db.prepare('UPDATE '+table+' SET proof_sha256=? WHERE principal=?').run(sha('forged'),principalKey)
  assert.equal(f.writer.source.current(f.intent),null)
  f.db.db.prepare('UPDATE '+table+' SET proof_sha256=? WHERE principal=?').run(sha(wire),principalKey)
  f.setSigner(null);assert.equal(f.writer.source.current(f.intent),null)
  f.setSigner(f.approved);assert.equal(f.writer.source.current(f.intent),null,'retired signer cannot ABA reopen old source')
 }finally{f.close()}
})
test('lost owner DB or host permanently closes old grant source; new object cannot revive by ABA',()=>{
 const f=fixture(),other=new OrchestrationDb(':memory:')
 try{
  const wire=f.wire();assert.equal(f.register(wire),'committed');f.attest(wire)
  f.setDb(other);assert.equal(f.writer.source.current(f.intent),null)
  f.setDb(f.db);assert.equal(f.writer.source.current(f.intent),null)
  assert.equal(f.register(wire),'refused');assert.equal(hasProofTable(other),false)
 }finally{other.close();f.close()}
 const g=fixture()
 try{g.setHost(false);assert.equal(g.register(g.wire()),'refused');g.setHost(true);assert.equal(g.register(g.wire()),'refused');assert.equal(hasProofTable(g.db),false)}finally{g.close()}
})
test('same DB reentrant registration denies; close listener denies old source',()=>{
 const f=fixture()
 try{
  const wire=f.wire();let nested
  f.setRequestPolicy(n=>{if(n===1)nested=f.writer.register(wire);return true})
  assert.equal(f.register(wire),'committed');assert.equal(nested,'refused')
  f.attest(wire);assert.ok(f.writer.source.current(f.intent))
  f.writer.close();assert.equal(f.writer.source.current(f.intent),null);assert.equal(f.writer.register(wire),'refused')
 }finally{f.close()}
})
test('durable pending registration commit outcome remains unknown, no duplicate retry',()=>{
 const f=fixture()
 try{
  const wire=f.wire(),exec=f.db.db.exec.bind(f.db.db)
  f.db.db.exec=sql=>{const result=exec(sql);if(sql==='COMMIT')throw new Error('SYNTHETIC unknown after commit');return result}
  assert.equal(f.register(wire),'unknown')
  f.db.db.exec=exec
  assert.equal(count(f.db,table),1);assert.equal(row(f.db).epoch,1)
  assert.equal(f.register(wire),'refused')
  assert.equal(count(f.db,table),1)
  assert.ok(f.reopenWriter());f.attest(wire)
  assert.equal(f.writer.source.current(f.intent).ownerProofSHA256,sha(wire))
  assert.equal(f.register(wire),'refused');assert.equal(count(f.db,table),1)
 }finally{f.close()}
})
test('real SQLite close/reopen retains signed proof and refuses unsigned/replayed epoch, no private key on disk',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-run-grant-')),filename=join(dir,'grant.db')
 const first=fixture(new OrchestrationDb(filename));const wire=first.wire(),keys=first.keys,now=first.now
 try{assert.equal(first.register(wire),'committed');first.attest(wire);assert.ok(first.writer.source.current(first.intent))}finally{first.close()}
 const next=fixture(new OrchestrationDb(filename),{keys,now,initialize:false})
 try{
  assert.equal(next.writer.source.current(next.intent),null)
  next.attest(wire);assert.equal(next.writer.source.current(next.intent).ownerProofSHA256,sha(wire))
  assert.equal(next.register(wire),'refused')
  assert.equal(count(next.db,table),1)
 }finally{next.close();for(const name of ['grant.db','grant.db-wal','grant.db-shm']){const path=join(dir,name);if(existsSync(path))unlinkSync(path)}rmdirSync(dir)}
})

test('missing signed predecessor history cannot authorize current grant or a fresh replacement',()=>{
 const f=fixture()
 try{
  const first=f.wire();assert.equal(f.register(first),'committed')
  const next=f.wire({epoch:2,previousEpoch:1,previousProofSHA256:sha(first)})
  assert.equal(f.register(next),'committed');f.attest(next)
  assert.ok(f.writer.source.current(f.intent))
  f.db.db.prepare('DELETE FROM '+table+' WHERE principal=? AND epoch=1').run(principalKey)
  assert.equal(f.writer.source.current(f.intent),null)
  const third=f.wire({epoch:3,previousEpoch:2,previousProofSHA256:sha(next)})
  assert.equal(f.register(third),'refused')
  assert.equal(row(f.db).epoch,2)
 }finally{f.close()}
})

test('independent process reopen after uncertain registration COMMIT verifies public proof and refuses replay',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-grant-unknown-child-')),filename=join(dir,'grant.db')
 const f=fixture(new OrchestrationDb(filename)),wire=f.wire(),publicDer=f.approved.publicKeyDer,now=f.now
 try{
  const exec=f.db.db.exec.bind(f.db.db)
  f.db.db.exec=sql=>{const result=exec(sql);if(sql==='COMMIT')throw new Error('SYNTHETIC uncertain commit');return result}
  assert.equal(f.register(wire),'unknown')
  f.db.db.exec=exec
  assert.equal(count(f.db,table),1)
  f.close()
  const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),
    'verify-signed-restart-child',filename,Buffer.from(publicDer).toString('base64'),String(now),Buffer.from(wire).toString('base64')],{
      encoding:'utf8',timeout:15000,windowsHide:true
    })
  assert.equal(child.status,0,child.stderr)
  assert.match(child.stdout,/child exact public proof verified; repeated signed epoch refused; no private key/)
  console.log(child.stdout.trim())
 }finally{
  try{f.close()}catch{}
  for(const name of ['grant.db','grant.db-wal','grant.db-shm']){const path=join(dir,name);if(existsSync(path))unlinkSync(path)}
  rmdirSync(dir)
 }
})

test('unapproved algorithm, altered/trailing SPKI DER or signer pin refuse writer construction',()=>{
 const f=fixture()
 try{
  const wrong=generateKeyPairSync('x25519').publicKey.export({format:'der',type:'spki'})
  const trailing=Buffer.concat([f.approved.publicKeyDer,Buffer.from([0])])
  for(const candidate of [
    {...f.approved,publicKeyDer:wrong,signerPin:sha(wrong)},
    {...f.approved,publicKeyDer:trailing,signerPin:sha(trailing)},
    {...f.approved,signerPin:sha('wrong pin')}
  ])assert.equal(createNativeRunGrantWriter({...f.composition,authority:{...f.authority,currentSigner:()=>candidate}}),null)
  assert.equal(hasProofTable(f.db),false);assert.equal(row(f.db),undefined)
 }finally{f.close()}
})
test('writer never nests or alters an already active native DB transaction',()=>{
 const f=fixture()
 try{
  f.db.db.exec('BEGIN IMMEDIATE')
  try{assert.equal(f.register(f.wire()),'refused');assert.equal(f.db.db.isTransaction,true);assert.equal(row(f.db),undefined)}
  finally{f.db.db.exec('ROLLBACK')}
  assert.equal(hasProofTable(f.db),false)
 }finally{f.close()}
})
function fourSignedEpochs(f,unique=true){
 // Existing table may predate strict epoch checks. Never migrate or rewrite it.
 f.db.db.exec('CREATE TABLE '+table+' (principal TEXT NOT NULL, epoch INTEGER NOT NULL CHECK(epoch>0), proof_sha256 TEXT NOT NULL, wire TEXT NOT NULL'+(unique?', PRIMARY KEY(principal,epoch)':'')+')')
 let previous=null
 for(let epoch=1;epoch<=4;epoch++){
  const wire=f.wire({epoch,previousEpoch:epoch-1,previousProofSHA256:previous===null?null:sha(previous)})
  assert.equal(f.register(wire),'committed');previous=wire
 }
 f.attest(previous);assert.ok(f.writer.source.current(f.intent))
 return previous
}
test('legacy SQLite REAL middle epoch cannot pass contiguous signed history read or new registration',()=>{
 const f=fixture()
 try{
  const previous=fourSignedEpochs(f)
  assert.equal(f.db.db.prepare('UPDATE '+table+' SET epoch=2.5 WHERE principal=? AND epoch=2').run(principalKey).changes,1)
  const altered=f.db.db.prepare('SELECT epoch,typeof(epoch) as storage FROM '+table+' WHERE epoch=2.5').get()
  assert.equal(altered.epoch,2.5);assert.equal(altered.storage,'real')
  assert.equal(f.writer.source.current(f.intent),null)
  assert.equal(f.register(f.wire({epoch:5,previousEpoch:4,previousProofSHA256:sha(previous)})),'refused')
  assert.equal(count(f.db,table),4);assert.equal(row(f.db).epoch,4)
 }finally{f.close()}
})
test('legacy unconstrained duplicate middle epoch cannot substitute for missing integer epoch',()=>{
 const f=fixture()
 try{
  const previous=fourSignedEpochs(f,false)
  assert.equal(f.db.db.prepare('UPDATE '+table+' SET epoch=1 WHERE principal=? AND epoch=2').run(principalKey).changes,1)
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE epoch=1').get().n,2)
  assert.equal(f.writer.source.current(f.intent),null)
  assert.equal(f.register(f.wire({epoch:5,previousEpoch:4,previousProofSHA256:sha(previous)})),'refused')
  assert.equal(count(f.db,table),4);assert.equal(row(f.db).epoch,4)
 }finally{f.close()}
})
test('new signed proof schema refuses REAL epoch at storage boundary',()=>{
 const f=fixture()
 try{
  assert.equal(f.register(f.wire()),'committed')
  assert.throws(()=>f.db.db.prepare('UPDATE '+table+' SET epoch=1.5 WHERE principal=? AND epoch=1').run(principalKey),/CHECK constraint failed/)
  assert.equal(f.db.db.prepare('SELECT epoch FROM '+table).get().epoch,1)
 }finally{f.close()}
})

test('one original physical coordinator slot cannot be registered for two independent scheduler scopes',()=>{
 const f=fixture(),waiters=new RuntimeMessageWaiters()
 try{
  const other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  const originalWire=f.wire(),secondWire=f.wire({principal:other})
  const registered=new Map([originalWire,secondWire].map(w=>{const x=JSON.parse(w).payload;return [canonicalRunV2(x.principal),{proof:sha(w),epoch:x.epoch}]}))
  f.authority.isGrantCurrent=b=>{const entry=registered.get(canonicalRunV2(b.principal));return !!entry&&entry.proof===b.ownerProofSHA256&&entry.epoch===b.grantEpoch&&b.callerFingerprint===callerFingerprint&&b.signerPin===f.approved.signerPin&&b.signerEpoch===f.approved.signerEpoch&&b.grantSHA256===f.fields.grantSHA256}
  assert.equal(f.register(originalWire),'committed')
  const duplicate=f.register(secondWire)
  // Prove the former bug through the actual native Run owner/receipts, not
  // merely acceptance of two signed registrations. Same physical terminal,
  // same operation/dispatch token and objective; only the scheduler scope differs.
  const {requestSHA256:_oldHash,...body}=f.intent
  const otherBody={...body,...other},otherIntent={...otherBody,requestSHA256:d(otherBody)}
  const owner={getOrchestrationDb:()=>f.db,getRuntimeId:()=>principal.runtimeId,getLiveTerminalPaneKey:()=>paneKey,
   getTerminalProcessIncarnation:()=>processIncarnation,getTerminalWorktreeIdForHandle:()=>workspaceId,captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)}
  const port=nativeRuntimeRunCreateV2(owner,f.writer.source,{callerFingerprint,epoch:1})
  const first=port.admit(f.intent,undefined,f.packet)
  assert.equal(first.proof.state,'applied')
  if(duplicate==='committed'){
   const second=port.admit(otherIntent,undefined,f.packet)
   assert.equal(second.proof.state,'applied')
   assert.notEqual(second.result.runId,first.result.runId)
   console.log('ACTUAL old duplicate coordinator authority: two different SQLite Run IDs; receipts='+count(f.db,'super_agent_run_v2_receipts')+'; no Worker launched')
  }
  assert.equal(duplicate,'refused','same original physical coordinator slot cannot be owned by a second scheduler scope')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  assert.equal(f.writer.source.current(otherIntent),null)
  assert.deepEqual(port.admit(f.intent,undefined,f.packet),first)
 }finally{for(const k of [...waiters.map.keys()])waiters.cancel(k);f.close()}
})
test('expired private scheduler grant is not retirement; explicit signed revoke before any effect permits sequential independent scope',()=>{
 const f=fixture(),previous=Date.now
 try{
  const first=f.wire({expiresAt:f.now+1000}),other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  assert.equal(f.register(first),'committed')
  Date.now=()=>f.now+2000 // process-local clock only; no system clock change
  const second=f.wire({principal:other,issuedAt:f.now+2000,expiresAt:f.now+120000})
  assert.equal(f.register(second),'refused','expiration must not transfer original slot')
  const revoke=f.wire({action:'revoke',grant:null,epoch:2,previousEpoch:1,previousProofSHA256:sha(first),issuedAt:f.now+2000,expiresAt:f.now+120000})
  assert.equal(f.register(revoke),'committed')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
  // Ordinary manual multiple Runs remain a legitimate original API. They
  // do not acquire a private scheduler scope or its native effect receipt.
  const manualA=f.db.createRun({objective:'Explicit manual A',coordinatorHandle:handle,coordinatorPaneKey:paneKey,coordinatorOrcaSessionId:null})
  const manualB=f.db.createRun({objective:'Explicit manual B',coordinatorHandle:handle,coordinatorPaneKey:paneKey,coordinatorOrcaSessionId:null})
  assert.notEqual(manualA.id,manualB.id)
  assert.equal(f.register(second),'committed','an exactly revoked, never-entered original slot can be reused sequentially')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{Date.now=previous;f.close()}
})
test('explicit revoke cannot transfer slot with a retained real native Run receipt',()=>{
 const f=fixture(),waiters=new RuntimeMessageWaiters()
 try{
  const first=f.wire();assert.equal(f.register(first),'committed');f.attest(first)
  const owner={getOrchestrationDb:()=>f.db,getRuntimeId:()=>principal.runtimeId,getLiveTerminalPaneKey:()=>paneKey,
   getTerminalProcessIncarnation:()=>processIncarnation,getTerminalWorktreeIdForHandle:()=>workspaceId,captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)}
  const port=nativeRuntimeRunCreateV2(owner,f.writer.source,{callerFingerprint,epoch:1})
  const original=port.admit(f.intent,undefined,f.packet);assert.equal(original.proof.state,'applied')
  const revoke=f.wire({action:'revoke',grant:null,epoch:2,previousEpoch:1,previousProofSHA256:sha(first)})
  assert.equal(f.register(revoke),'committed')
  const other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  assert.equal(f.register(f.wire({principal:other})),'refused','ready Run creation is not downstream retirement')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
  assert.equal(f.db.getRun(original.result.runId).id,original.result.runId)
 }finally{for(const k of [...waiters.map.keys()])waiters.cancel(k);f.close()}
})
test('explicit revoke does not discard a real entered unknown native receipt or transfer its original coordinator',()=>{
 const f=fixture()
 try{
  const first=f.wire();assert.equal(f.register(first),'committed');f.attest(first)
  const owner={getOrchestrationDb:()=>f.db,getRuntimeId:()=>principal.runtimeId,getLiveTerminalPaneKey:()=>paneKey,
   getTerminalProcessIncarnation:()=>processIncarnation,getTerminalWorktreeIdForHandle:()=>workspaceId,
   captureMessageWaiterCancellation:()=>()=>{throw Error('ISOLATED unknown actual original waiter effect')}}
  const port=nativeRuntimeRunCreateV2(owner,f.writer.source,{callerFingerprint,epoch:1})
  assert.equal(port.admit(f.intent,undefined,f.packet),null)
  const rows=f.db.db.prepare('SELECT reconciliation, ready FROM super_agent_run_v2_receipts').all()
  assert.equal(rows.length,1);assert.equal(rows[0].reconciliation,'entered');assert.equal(rows[0].ready,0)
  const revoke=f.wire({action:'revoke',grant:null,epoch:2,previousEpoch:1,previousProofSHA256:sha(first)})
  assert.equal(f.register(revoke),'committed')
  const other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  assert.equal(f.register(f.wire({principal:other})),'refused')
  assert.deepEqual(f.db.db.prepare('SELECT reconciliation, ready FROM super_agent_run_v2_receipts').all(),rows)
 }finally{f.close()}
})
test('different independently pinned physical coordinator slots may retain legitimate independent native grants',()=>{
 const f=fixture()
 try{
  const first=f.wire();assert.equal(f.register(first),'committed')
  const other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  const otherHandle='term_other',otherPane='pane_other',otherIncarnation='pty:other',otherWorkspace='repo::other'
  const read=f.authority.readPinnedTerminalIdentity
  f.authority.readPinnedTerminalIdentity=h=>h===otherHandle?{runtimeId:principal.runtimeId,handle:otherHandle,paneKey:otherPane,processIncarnation:otherIncarnation,workspaceId:otherWorkspace}:read(h)
  const second=f.wire({principal:other,grant:{...f.fields,
   target:{...f.fields.target,handle:otherHandle},coordinator:{terminalHandle:otherHandle,paneKey:otherPane,orcaSessionId:null},
   processIncarnation:otherIncarnation,workspaceId:otherWorkspace}})
  assert.equal(f.register(second),'committed')
  assert.equal(count(f.db,'super_agent_run_v2_owner_grants'),2)
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{f.close()}
})
test('legacy concurrent signed slot rows fail closed on current read without silently selecting or retiring one',()=>{
 const f=fixture()
 try{
  const first=f.wire();assert.equal(f.register(first),'committed')
  const other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  const second=f.wire({principal:other}),secondPayload=JSON.parse(second).payload
  const foreign={...f.fields,principal:other,callerFingerprint,epoch:1,expiresAt:secondPayload.expiresAt,ownerProofSHA256:sha(second)}
  const otherKey=canonicalRunV2(other)
  // Existing legacy durable signed rows (new writer correctly refuses creating them).
  // Both signed envelopes and SQLite rows are real; setup intentionally bypasses
  // the fixed writer just to model a previous schema snapshot.
  f.db.db.prepare('INSERT INTO '+table+'(principal,epoch,proof_sha256,wire) VALUES(?,?,?,?)').run(otherKey,1,sha(second),second)
  f.db.db.prepare('INSERT INTO super_agent_run_v2_owner_grants(principal,epoch,expires_at,revoked,body) VALUES(?,?,?,0,?)').run(otherKey,1,foreign.expiresAt,canonicalRunV2(foreign))
  const {requestSHA256:_oldHash,...body}=f.intent
  const otherBody={...body,...other},otherIntent={...otherBody,requestSHA256:d(otherBody)}
  const registered=new Map([[principalKey,sha(first)],[otherKey,sha(second)]])
  f.authority.isGrantCurrent=b=>registered.get(canonicalRunV2(b.principal))===b.ownerProofSHA256&&b.grantEpoch===1
  assert.equal(f.writer.source.current(f.intent),null)
  assert.equal(f.writer.source.current(otherIntent),null)
  assert.equal(count(f.db,'super_agent_run_v2_owner_grants'),2,'conflict is retained, never silently resolved')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),0)
 }finally{f.close()}
})
test('same retained original process cannot be split across moved-pane aliases, including after a real receipt and revocation',()=>{
 const f=fixture(),waiters=new RuntimeMessageWaiters()
 try{
  const first=f.wire();assert.equal(f.register(first),'committed');f.attest(first)
  const other={...principal,receiverId:'receiver_other',queueScope:'queue_other'}
  const movedHandle='term_moved',movedPane='pane_moved'
  const read=f.authority.readPinnedTerminalIdentity
  f.authority.readPinnedTerminalIdentity=h=>h===movedHandle?{runtimeId:principal.runtimeId,handle:movedHandle,paneKey:movedPane,processIncarnation,workspaceId}:read(h)
  const moved=f.wire({principal:other,grant:{...f.fields,target:{...f.fields.target,handle:movedHandle},coordinator:{terminalHandle:movedHandle,paneKey:movedPane,orcaSessionId:null}}})
  assert.equal(f.register(moved),'refused','same original process cannot acquire another private slot via pane alias')
  const owner={getOrchestrationDb:()=>f.db,getRuntimeId:()=>principal.runtimeId,getLiveTerminalPaneKey:()=>paneKey,
   getTerminalProcessIncarnation:()=>processIncarnation,getTerminalWorktreeIdForHandle:()=>workspaceId,captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)}
  const port=nativeRuntimeRunCreateV2(owner,f.writer.source,{callerFingerprint,epoch:1})
  assert.equal(port.admit(f.intent,undefined,f.packet).proof.state,'applied')
  const revoke=f.wire({action:'revoke',grant:null,epoch:2,previousEpoch:1,previousProofSHA256:sha(first)})
  assert.equal(f.register(revoke),'committed')
  assert.equal(f.register(moved),'refused','retained original signed history binds the receipt even after pane movement and revocation')
  assert.equal(count(f.db,'super_agent_run_v2_receipts'),1)
 }finally{for(const k of [...waiters.map.keys()])waiters.cancel(k);f.close()}
})