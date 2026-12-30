import {createHash,createPublicKey,randomUUID,verify} from 'node:crypto'
import type SyncDatabase from '../../sqlite/sync-database'
import {canonicalRunV2 as canonical} from '../../runtime/orchestration/db/runs/super-agent-native-run-create'
import {parseNativeWorkerIntent,type NativeWorkerIntent} from '../../runtime/orchestration/db/worker-dispatch/native-worker-preparation'

const domain='orca.daemon-original-stop-entry/v1'
const rights='reserve-single-original-daemon-stop-only'
const hash=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex')
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(v)
const pos=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)
const exact=(x:unknown,ks:readonly string[]):x is Record<string,unknown>=>!!x&&typeof x==='object'&&
  Object.getPrototypeOf(x)===Object.prototype&&Reflect.ownKeys(x).length===ks.length&&ks.every(k=>{
    const d=Object.getOwnPropertyDescriptor(x,k);return !!d?.enumerable&&'value' in d
  })
export type DaemonTarget=Readonly<{nativeId:string;fencePinSHA256:string;mainFenceSHA256:string;helpersSHA256:string;
  runId:string;taskId:string;dispatchId:string;worktreeId:string;terminalHandle:string;sessionId:string;incarnationId:string}>
export interface DaemonOriginalStopBinding {
  // Already open, provider-owned durable store. No lazy database creation on a request or read.
  readonly db:SyncDatabase
  readonly peerFingerprint:string
  readonly daemonGeneration:string
  readonly ledgerId:string
  readonly authority:{
    // Product-approved main-to-daemon registration: neither RPC bytes nor GitHub signing keys.
    currentSigner():Readonly<{domain:string;peerFingerprint:string;daemonGeneration:string;ledgerId:string;epoch:number;
      pin:string;der:Uint8Array;from:number;to:number}>|null
    currentGrantWire(i:NativeWorkerIntent):string|null
    // Independently verify the main's committed original fence, worker ownership, exact native
    // dispatch/PTY/worktree, exclusion of helpers, and the registered pair, not a bare DB row.
    currentMainFenceAnchor(i:NativeWorkerIntent,t:DaemonTarget):string|null
  }
}
export const DAEMON_ORIGINAL_STOP_SCHEMA=`
CREATE TABLE IF NOT EXISTS daemon_original_stop_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1),ledger_id TEXT NOT NULL UNIQUE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS daemon_stop_identity_no_replace BEFORE INSERT ON daemon_original_stop_identity
WHEN EXISTS(SELECT 1 FROM daemon_original_stop_identity) BEGIN SELECT RAISE(ABORT,'daemon ledger identity retained'); END;
CREATE TRIGGER IF NOT EXISTS daemon_stop_identity_no_update BEFORE UPDATE ON daemon_original_stop_identity
BEGIN SELECT RAISE(ABORT,'daemon ledger identity immutable'); END;
CREATE TRIGGER IF NOT EXISTS daemon_stop_identity_no_delete BEFORE DELETE ON daemon_original_stop_identity
BEGIN SELECT RAISE(ABORT,'daemon ledger identity retained'); END;
CREATE TABLE IF NOT EXISTS daemon_original_stop_slots(
  principal TEXT NOT NULL, dispatch_key TEXT NOT NULL, operation_id TEXT NOT NULL,
  native_id TEXT NOT NULL UNIQUE, daemon_generation TEXT NOT NULL, peer TEXT NOT NULL,
  session_id TEXT NOT NULL, incarnation_id TEXT NOT NULL, request TEXT NOT NULL,
  grant_sha TEXT NOT NULL, target TEXT NOT NULL, epoch INTEGER NOT NULL,
  PRIMARY KEY(principal,dispatch_key), UNIQUE(principal,operation_id),
  UNIQUE(daemon_generation,session_id,incarnation_id)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS daemon_stop_slot_no_replace BEFORE INSERT ON daemon_original_stop_slots
WHEN EXISTS(SELECT 1 FROM daemon_original_stop_slots WHERE
  (principal=NEW.principal AND (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id))
  OR native_id=NEW.native_id OR (daemon_generation=NEW.daemon_generation AND session_id=NEW.session_id AND incarnation_id=NEW.incarnation_id))
BEGIN SELECT RAISE(ABORT,'daemon original retained'); END;
CREATE TRIGGER IF NOT EXISTS daemon_stop_slot_no_update BEFORE UPDATE ON daemon_original_stop_slots
BEGIN SELECT RAISE(ABORT,'daemon original immutable'); END;
CREATE TRIGGER IF NOT EXISTS daemon_stop_slot_no_delete BEFORE DELETE ON daemon_original_stop_slots
BEGIN SELECT RAISE(ABORT,'daemon original retained'); END;`
function durableLocalStore(db:SyncDatabase):boolean {
  return Number(db.prepare('PRAGMA synchronous').get()?.synchronous)>=2&&
    ['wal','delete','persist','truncate'].includes(String(db.prepare('PRAGMA journal_mode').get()?.journal_mode))&&
    db.prepare('PRAGMA database_list').all().some(r=>r.name==='main'&&typeof r.file==='string'&&r.file.length>0)
}
// Provision only in trusted owner setup, never from RPC or a read/missing receipt. A replaced
// database receives a different random ID and cannot use an earlier signed registration.
export function provisionDaemonOriginalStopLedger(db:SyncDatabase):string {
  if(!durableLocalStore(db))throw Error('durable provider-owned store required')
  db.exec('BEGIN IMMEDIATE')
  try{db.exec(DAEMON_ORIGINAL_STOP_SCHEMA)
    let row=db.prepare('SELECT ledger_id FROM daemon_original_stop_identity WHERE singleton=1').get()
    if(!row){db.prepare('INSERT INTO daemon_original_stop_identity(singleton,ledger_id) VALUES(1,?)').run(randomUUID())
      row=db.prepare('SELECT ledger_id FROM daemon_original_stop_identity WHERE singleton=1').get()}
    if(!uuid(row?.ledger_id))throw Error('invalid ledger identity')
    db.exec('COMMIT');return row.ledger_id
  }catch(error){db.exec('ROLLBACK');throw error}
}
const denied=Object.freeze({state:'unknown',reason:'denied-or-unavailable'})
function registration(b:DaemonOriginalStopBinding,i:NativeWorkerIntent,epoch:number){
  const now=Date.now(),s=b.authority.currentSigner()
  if(!s||s.domain!==domain||s.peerFingerprint!==b.peerFingerprint||!hex(b.peerFingerprint)||!uuid(b.daemonGeneration)||
    s.daemonGeneration!==b.daemonGeneration||!uuid(b.ledgerId)||s.ledgerId!==b.ledgerId||!pos(s.epoch)||!pos(s.from)||!pos(s.to)||now<s.from||now>=s.to||
    !(s.der instanceof Uint8Array)||s.der.length>128||hash(s.der)!==s.pin||!pos(epoch))return null
  const der=Buffer.from(s.der),key=createPublicKey({key:der,format:'der',type:'spki'})
  if(key.asymmetricKeyType!=='ed25519'||!key.export({format:'der',type:'spki'}).equals(der))return null
  const wire=b.authority.currentGrantWire(i)
  if(typeof wire!=='string'||Buffer.byteLength(wire)>32768)return null
  const envelope:unknown=JSON.parse(wire)
  if(!exact(envelope,['payload','signature'])||canonical(envelope)!==wire||typeof envelope.signature!=='string')return null
  const p=envelope.payload
  if(!exact(p,['domain','rights','peerFingerprint','daemonGeneration','ledgerId','signerPin','signerEpoch','epoch','issuedAt','expiresAt','intent','target'])||
    p.domain!==domain||p.rights!==rights||p.peerFingerprint!==b.peerFingerprint||p.daemonGeneration!==b.daemonGeneration||
    p.ledgerId!==b.ledgerId||p.signerPin!==s.pin||p.signerEpoch!==s.epoch||p.epoch!==epoch||!pos(p.issuedAt)||!pos(p.expiresAt)||p.issuedAt<s.from||
    p.issuedAt>now||p.expiresAt<=now||p.expiresAt>s.to||p.expiresAt-p.issuedAt>86400000||canonical(p.intent)!==canonical(i))return null
  const t=p.target
  if(!exact(t,['nativeId','fencePinSHA256','mainFenceSHA256','helpersSHA256','runId','taskId','dispatchId','worktreeId','terminalHandle','sessionId','incarnationId'])||
    !id(t.nativeId)||!t.nativeId.startsWith('stopf_')||!uuid(t.nativeId.slice(6))||!hex(t.fencePinSHA256)||!hex(t.mainFenceSHA256)||
    t.helpersSHA256!==hash(canonical([]))||![t.runId,t.taskId,t.dispatchId,t.worktreeId,t.terminalHandle,t.sessionId].every(id)||!uuid(t.incarnationId))return null
  const bytes=Buffer.from(envelope.signature,'base64')
  if(bytes.length!==64||bytes.toString('base64')!==envelope.signature||
    !verify(null,Buffer.from(domain+'\0'+canonical(p)),key,bytes))return null
  const target=Object.freeze(t as DaemonTarget)
  if(b.authority.currentMainFenceAnchor(i,target)!==target.mainFenceSHA256)return null
  return {target,sha:hash(wire)}
}
// Observe the exact signed prior slot under its independently revocable authority. This reads only,
// including while the caller holds the effect ledger transaction; no lazy admission or nested BEGIN.
export function currentOriginalStopReservation(b:DaemonOriginalStopBinding,i:NativeWorkerIntent,epoch:number,t:DaemonTarget,current:()=>boolean):boolean{
  try{if(!current())return false
    const db=b.db,g=registration(b,i,epoch),p=canonical([i.receiverId,i.queueScope,i.runtimeId]),target=canonical(t)
    if(!g||canonical(g.target)!==target||!durableLocalStore(db)||db.prepare('SELECT ledger_id FROM daemon_original_stop_identity WHERE singleton=1').get()?.ledger_id!==b.ledgerId)return false
    const r=db.prepare('SELECT * FROM daemon_original_stop_slots WHERE principal=? AND dispatch_key=?').get(p,i.dispatchKey)
    return !!r&&r.operation_id===i.operationId&&r.native_id===t.nativeId&&r.daemon_generation===b.daemonGeneration&&r.peer===b.peerFingerprint&&
      r.request===canonical(i)&&r.session_id===t.sessionId&&r.incarnation_id===t.incarnationId&&r.grant_sha===g.sha&&r.target===target&&r.epoch===epoch&&
      registration(b,i,epoch)?.sha===g.sha&&b.db===db&&current()
  }catch{return false}
}
export type DaemonStopSessionView=Readonly<{sessionId:string;incarnationId:string;terminalHandle:string|null;isAlive:boolean;isTerminating:boolean}>
export function matchesDaemonStopSession(t:DaemonTarget,sessions:ReadonlyMap<string,DaemonStopSessionView>,
  pendingTeardown:(id:string)=>boolean,pendingCreation:(id:string)=>boolean):boolean{
  const s=sessions.get(t.sessionId)
  return !!s&&s.sessionId===t.sessionId&&s.incarnationId===t.incarnationId&&s.terminalHandle===t.terminalHandle&&
    s.isAlive&&!s.isTerminating&&!pendingTeardown(t.sessionId)&&!pendingCreation(t.sessionId)
}
export function receiveFromDaemonStopOwner(b:DaemonOriginalStopBinding,input:unknown,epoch:number,enter:boolean,current:()=>boolean,
  sessions:ReadonlyMap<string,DaemonStopSessionView>,pendingTeardown:(id:string)=>boolean,pendingCreation:(id:string)=>boolean){
  return receiveDaemonOriginalStop(b,input,epoch,enter,current,t=>matchesDaemonStopSession(t,sessions,pendingTeardown,pendingCreation))
}
// An actual daemon-side admission ledger. This phase accepts/readbacks an original number only;
// it does not call native kill or return physical effects. The ordinary daemon wire cannot call it.
function receiveDaemonOriginalStop(b:DaemonOriginalStopBinding,input:unknown,epoch:number,
  enter:boolean,current:()=>boolean,matchLive:(target:DaemonTarget)=>boolean) {
  let open=false
  try{
    const i=parseNativeWorkerIntent(input)
    if(!i||i.kind!=='worker.stop'||!current())return denied
    const g=registration(b,i,epoch);if(!g||!current())return denied
    const t=g.target,p=canonical([i.receiverId,i.queueScope,i.runtimeId]),intent=canonical(i),target=canonical(t),db=b.db
    const currentGrant=()=>current()&&registration(b,i,epoch)?.sha===g.sha&&current()
    const row=()=>db.prepare('SELECT * FROM daemon_original_stop_slots WHERE principal=? AND dispatch_key=?').get(p,i.dispatchKey)
    db.exec(enter?'BEGIN IMMEDIATE':'BEGIN');open=true
    if(!durableLocalStore(db)||db.prepare('SELECT ledger_id FROM daemon_original_stop_identity WHERE singleton=1').get()?.ledger_id!==b.ledgerId||!currentGrant())throw Error('grant or durable store no longer current')
    let r=row();const freshEntry=!r&&enter
    if(freshEntry){
      if(!matchLive(t)||Number(db.prepare('SELECT COUNT(*) AS n FROM daemon_original_stop_slots').get()?.n)>=8192)throw Error('unavailable')
      db.prepare('INSERT INTO daemon_original_stop_slots(principal,dispatch_key,operation_id,native_id,daemon_generation,peer,session_id,incarnation_id,request,grant_sha,target,epoch) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(p,i.dispatchKey,i.operationId,t.nativeId,b.daemonGeneration,b.peerFingerprint,t.sessionId,t.incarnationId,intent,g.sha,target,epoch)
      if(!currentGrant()||!matchLive(t))throw Error('entry changed')
      r=row()
    }
    if(!r||r.operation_id!==i.operationId||r.native_id!==t.nativeId||r.daemon_generation!==b.daemonGeneration||r.peer!==b.peerFingerprint||
      r.request!==intent||r.session_id!==t.sessionId||r.incarnation_id!==t.incarnationId||r.grant_sha!==g.sha||r.target!==target||
      r.epoch!==epoch||!currentGrant()||(freshEntry&&!matchLive(t)))throw Error('not original')
    db.exec('COMMIT');open=false
    if(!currentGrant())return denied
    return {state:'unknown',daemonEntry:'original-slot-reserved',physicalOutcome:'unknown',requestSHA256:i.requestSHA256}
  }catch{if(open){try{b.db.exec('ROLLBACK')}catch{/* fail closed */}}return denied}
}
