import {createHash,createPublicKey,verify} from 'node:crypto'
import type SyncDatabase from '../../sqlite/sync-database'
import {canonicalRunV2 as canon} from '../../runtime/orchestration/db/runs/super-agent-native-run-create'
import {parseNativeWorkerIntent,type NativeWorkerIntent} from '../../runtime/orchestration/db/worker-dispatch/native-worker-preparation'
import {provisionDaemonOriginalStopLedger,type DaemonTarget} from '../terminal-host/daemon-original-stop-receiver'
export const EFFECT_SEND='originalWorkerStopEffectV1'
export const EFFECT_READ='originalWorkerStopReadV1'
export const EFFECT_MAIN_DOMAIN='orca.original-stop-effect/approved-main/v1'
export const EFFECT_SEND_CLAIM_DOMAIN='orca.original-stop-effect/approved-main-after-durable-send/v1'
export const EFFECT_DAEMON_DOMAIN='orca.original-stop-effect/approved-daemon/v1'
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)
const id=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(x)
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const pos=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0
const exact=(x:unknown,ks:readonly string[]):x is Record<string,unknown>=>!!x&&typeof x==='object'&&
  Object.getPrototypeOf(x)===Object.prototype&&Reflect.ownKeys(x).length===ks.length&&ks.every(k=>{
    const d=Object.getOwnPropertyDescriptor(x,k);return !!d?.enumerable&&'value' in d})
export type EffectPeer=Readonly<{clientId:string;connectionGeneration:number;launchNonce:string}>
type Signer=Readonly<{domain:string;pin:string;der:Uint8Array;epoch:number;from:number;to:number}>
export type EffectGrantBinding=Readonly<{
  db:SyncDatabase;role:'main'|'daemon';ledgerId:string;peerFingerprint:string;daemonGeneration:string
  // Pinned identities must be independently enrolled by project release/host authority (not
  // Github commit signers, wire-selected keys, or the legacy shared socket token). No defaults.
  currentSigners(peer:EffectPeer):{main:Signer;daemon:Signer}|null
  currentWire(i:NativeWorkerIntent,peer:EffectPeer):string|null
  currentAnchor(i:NativeWorkerIntent,t:DaemonTarget):string|null
  // Both are startup-injected private authorities. No sign operation is exposed through RPC.
  signMainSendWitness?(canonicalBytes:Uint8Array):string|null
  // Authenticated private read against the actual sender's original durable ledger. Same grant/hash;
  // never substitute a client assertion. Missing or unreachable is fail-closed for effect admission.
  currentMainSendClaim?(i:NativeWorkerIntent,epoch:number,peer:EffectPeer,grantSHA:string):boolean
}>
export type VerifiedEffect=Readonly<{i:NativeWorkerIntent;t:DaemonTarget;peer:EffectPeer;sha:string;wire:string;
  epoch:number;mainPin:string;mainEpoch:number;providerId:string;daemonGeneration:string;senderLedgerId:string;receiverLedgerId:string;peerFingerprint:string}>
const trusted=new WeakMap<VerifiedEffect,{db:SyncDatabase;role:'main'|'daemon';binding:EffectGrantBinding}>()
function verifyAt(key:Signer,domain:string,data:unknown,sig:unknown,issued:number,expires:number,keyDomain=domain){
  if(!key||key.domain!==keyDomain||!pos(key.epoch)||!pos(key.from)||!pos(key.to)||key.from>issued||key.to<expires||
    !hex(key.pin)||!(key.der instanceof Uint8Array)||key.der.length>128||sha(key.der)!==key.pin||typeof sig!=='string')return false
  const der=Buffer.from(key.der),k=createPublicKey({key:der,format:'der',type:'spki'}),bytes=Buffer.from(sig,'base64')
  return k.asymmetricKeyType==='ed25519'&&k.export({format:'der',type:'spki'}).equals(der)&&bytes.length===64&&
    bytes.toString('base64')===sig&&verify(null,Buffer.from(domain+'\0'+canon(data)),k,bytes)
}
export function checkEffectGrant(b:EffectGrantBinding|null,input:unknown,epoch:number,peer:EffectPeer):VerifiedEffect|null {
  try{
    const i=parseNativeWorkerIntent(input),now=Date.now()
    if(!b||!i||i.kind!=='worker.stop'||!pos(epoch)||!uuid(peer.clientId)||!uuid(peer.launchNonce)||!pos(peer.connectionGeneration)||
      !hex(b.peerFingerprint)||!uuid(b.daemonGeneration)||!uuid(b.ledgerId))return null
    const keys=b.currentSigners(peer),wire=b.currentWire(i,peer)
    if(!keys||keys.main.pin===keys.daemon.pin||typeof wire!=='string'||Buffer.byteLength(wire)>32768)return null
    const v:unknown=JSON.parse(wire)
    if(!exact(v,['payload','mainSignature','daemonSignature'])||canon(v)!==wire)return null
    const p=v.payload
    if(!exact(p,['scope','intent','target','peer','peerFingerprint','epoch','issuedAt','expiresAt','mainPin','mainEpoch','daemonPin','daemonEpoch',
      'daemonGeneration','senderLedgerId','receiverLedgerId','providerId'])||p.scope!=='one-owned-local-stop-with-original-effect-time-guards/v1'||
      canon(p.intent)!==canon(i)||canon(p.peer)!==canon(peer)||p.epoch!==epoch||p.peerFingerprint!==b.peerFingerprint||
      p.mainPin!==keys.main.pin||p.daemonPin!==keys.daemon.pin||p.mainEpoch!==keys.main.epoch||p.daemonEpoch!==keys.daemon.epoch||
      p.daemonGeneration!==b.daemonGeneration||!uuid(p.senderLedgerId)||!uuid(p.receiverLedgerId)||p.senderLedgerId===p.receiverLedgerId||
      b.ledgerId!==(b.role==='main'?p.senderLedgerId:p.receiverLedgerId)||!hex(p.providerId)||!pos(p.issuedAt)||!pos(p.expiresAt)||
      p.issuedAt>now||p.expiresAt<=now||p.expiresAt-p.issuedAt>300000)return null
    const t=p.target
    if(!exact(t,['nativeId','fencePinSHA256','mainFenceSHA256','helpersSHA256','runId','taskId','dispatchId','worktreeId','terminalHandle','sessionId','incarnationId'])||
      !id(t.nativeId)||!t.nativeId.startsWith('stopf_')||!uuid(t.nativeId.slice(6))||!hex(t.fencePinSHA256)||!hex(t.mainFenceSHA256)||
      t.helpersSHA256!==sha(canon([]))||![t.runId,t.taskId,t.dispatchId,t.worktreeId,t.terminalHandle,t.sessionId].every(id)||!uuid(t.incarnationId)||
      !verifyAt(keys.main,EFFECT_MAIN_DOMAIN,p,v.mainSignature,p.issuedAt,p.expiresAt)||
      !verifyAt(keys.daemon,EFFECT_DAEMON_DOMAIN,p,v.daemonSignature,p.issuedAt,p.expiresAt))return null
    // Only the signed JSON primitives belong to this original. A live enrollment object can
    // rotate in place across the trusted currentAnchor callback, even in a synchronous turn.
    const mainPin=p.mainPin as string,mainEpoch=p.mainEpoch as number
    const target=Object.freeze(t as DaemonTarget)
    if(b.currentAnchor(i,target)!==target.mainFenceSHA256)return null
    const r=Object.freeze({i,t:target,peer:Object.freeze({...peer}),sha:sha(wire),wire,epoch,mainPin,mainEpoch,providerId:p.providerId,
      daemonGeneration:b.daemonGeneration,senderLedgerId:p.senderLedgerId,receiverLedgerId:p.receiverLedgerId,peerFingerprint:b.peerFingerprint})
    trusted.set(r,{db:b.db,role:b.role,binding:b});return r
  }catch{return null}
}
export const sameEffect=(a:VerifiedEffect|null,b:VerifiedEffect|null):boolean=>!!a&&!!b&&trusted.has(a)&&trusted.has(b)&&
  trusted.get(a)?.binding===trusted.get(b)?.binding&&a.sha===b.sha&&a.i.requestSHA256===b.i.requestSHA256
const witnessPayload=(v:VerifiedEffect)=>({mode:'send',kind:'durable-main-effect-claim',epoch:v.epoch,grantSHA:v.sha,
  senderLedgerId:v.senderLedgerId,receiverLedgerId:v.receiverLedgerId,peer:v.peer,requestSHA256:v.i.requestSHA256,
  targetSHA:sha(canon(v.t)),nativeId:v.t.nativeId,providerId:v.providerId})
function witnessValid(b:EffectGrantBinding,v:VerifiedEffect,sig:unknown):boolean{
  try{const key=b.currentSigners(v.peer)?.main,now=Date.now();return !!key&&key.pin===v.mainPin&&key.epoch===v.mainEpoch&&typeof sig==='string'&&sig.length===88&&
    verifyAt(key,EFFECT_SEND_CLAIM_DOMAIN,witnessPayload(v),sig,now,now,EFFECT_MAIN_DOMAIN)}catch{return false}
}
// Can be called only through the enrolled sender's own source; attest only after COMMIT.
export function attestMainEffectSend(b:EffectGrantBinding,v:VerifiedEffect):string|null{
  try{const still=()=>trusted.get(v)?.binding===b&&b.role==='main'&&!b.db.isTransaction&&
     sameEffect(v,checkEffectGrant(b,v.i,v.epoch,v.peer))&&readCommittedClaim(b.db,v,'main')
    if(!still()||!b.signMainSendWitness)return null
    const sig=b.signMainSendWitness(Buffer.from(EFFECT_SEND_CLAIM_DOMAIN+'\0'+canon(witnessPayload(v))))
    return sig&&witnessValid(b,v,sig)&&still()?sig:null
  }catch{return null}
}
export function readDurableMainEffectSend(b:EffectGrantBinding,i:NativeWorkerIntent,epoch:number,peer:EffectPeer,grantSHA:string):boolean{
  try{if(b.role!=='main'||b.db.isTransaction)return false
    const v=checkEffectGrant(b,i,epoch,peer);return !!v&&v.sha===grantSHA&&readCommittedClaim(b.db,v,'main')&&
      sameEffect(v,checkEffectGrant(b,i,epoch,peer))}catch{return false}
}
export function checkCommittedSendWitness(b:EffectGrantBinding,v:VerifiedEffect,sig:unknown):boolean{
  try{return b.role==='daemon'&&trusted.get(v)?.binding===b&&witnessValid(b,v,sig)&&
    b.currentMainSendClaim?.(v.i,v.epoch,v.peer,v.sha)===true}catch{return false}
}
export const effectWire=(v:VerifiedEffect,mode:'send'|'read',sendClaim:string|null=null)=>({intent:v.i,epoch:v.epoch,grantWire:v.wire,mode,sendClaim})
export function parseEffectRequest(x:unknown,mode:'send'|'read'){
  return exact(x,['intent','epoch','grantWire','mode','sendClaim'])&&x.mode===mode&&
    (mode==='read'?x.sendClaim===null:typeof x.sendClaim==='string'&&x.sendClaim.length===88)&&pos(x.epoch)&&typeof x.grantWire==='string'&&
    Buffer.byteLength(x.grantWire)<=32768?{intent:x.intent,epoch:x.epoch,wire:x.grantWire,sendClaim:x.sendClaim}:null
}
const schema=`CREATE TABLE IF NOT EXISTS daemon_original_stop_effect_claims(
  principal TEXT NOT NULL, dispatch_key TEXT NOT NULL, operation_id TEXT NOT NULL, native_id TEXT NOT NULL UNIQUE,
  grant_sha TEXT NOT NULL, target_sha TEXT NOT NULL, role TEXT NOT NULL, request_sha TEXT NOT NULL,
  PRIMARY KEY(principal,dispatch_key), UNIQUE(principal,operation_id)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS daemon_effect_no_replace BEFORE INSERT ON daemon_original_stop_effect_claims
WHEN EXISTS(SELECT 1 FROM daemon_original_stop_effect_claims WHERE (principal=NEW.principal AND
  (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id)) OR native_id=NEW.native_id)
BEGIN SELECT RAISE(ABORT,'original effect retained'); END;
CREATE TRIGGER IF NOT EXISTS daemon_effect_no_update BEFORE UPDATE ON daemon_original_stop_effect_claims BEGIN SELECT RAISE(ABORT,'effect immutable'); END;
CREATE TRIGGER IF NOT EXISTS daemon_effect_no_delete BEFORE DELETE ON daemon_original_stop_effect_claims BEGIN SELECT RAISE(ABORT,'effect retained'); END;`
export function provisionOriginalEffectLedger(db:SyncDatabase):string{
  const id=provisionDaemonOriginalStopLedger(db)
  db.exec(schema);return id
}
function ready(db:SyncDatabase,v:VerifiedEffect,role:'main'|'daemon'){
  const q=trusted.get(v);return q?.db===db&&q.role===role&&!!q.binding&&
    db.prepare('SELECT ledger_id FROM daemon_original_stop_identity WHERE singleton=1').get()?.ledger_id===(role==='main'?v.senderLedgerId:v.receiverLedgerId)&&
    Number(db.prepare('PRAGMA synchronous').get()?.synchronous)>=2&&['wal','delete','persist','truncate'].includes(String(db.prepare('PRAGMA journal_mode').get()?.journal_mode))&&
    db.prepare('PRAGMA database_list').all().some(r=>r.name==='main'&&typeof r.file==='string'&&r.file.length>0)
}
function claim(db:SyncDatabase,v:VerifiedEffect,role:'main'|'daemon',guard:()=>boolean){
  let open=false
  try{
    if(db.isTransaction||!ready(db,v,role)||!guard())return false
    db.exec('BEGIN IMMEDIATE');open=true
    const p=canon([v.i.receiverId,v.i.queueScope,v.i.runtimeId])
    if(!ready(db,v,role)||!guard()||Number(db.prepare('SELECT count(*) AS n FROM daemon_original_stop_effect_claims').get()?.n)>=8192)throw Error('unavailable')
    if(role==='daemon'){
      const slot=db.prepare('SELECT * FROM daemon_original_stop_slots WHERE principal=? AND dispatch_key=?').get(p,v.i.dispatchKey)
      if(!slot||slot.operation_id!==v.i.operationId||slot.native_id!==v.t.nativeId||slot.peer!==v.peerFingerprint||
        slot.daemon_generation!==v.daemonGeneration||slot.request!==canon(v.i)||slot.target!==canon(v.t))throw Error('no exact prior original')
    }
    db.prepare('INSERT INTO daemon_original_stop_effect_claims(principal,dispatch_key,operation_id,native_id,grant_sha,target_sha,role,request_sha) VALUES(?,?,?,?,?,?,?,?)')
      .run(p,v.i.dispatchKey,v.i.operationId,v.t.nativeId,v.sha,sha(canon(v.t)),role,v.i.requestSHA256)
    if(!guard())throw Error('authority changed')
    db.exec('COMMIT');open=false;return true
  }catch{if(open){try{db.exec('ROLLBACK')}catch{}}return false}
}
export function claimEffectSend(db:SyncDatabase,v:VerifiedEffect):boolean{
  return claim(db,v,'main',()=>{const b=trusted.get(v)?.binding;return !!b&&sameEffect(v,checkEffectGrant(b,v.i,v.epoch,v.peer))})
}
export function claimEffectExecution(db:SyncDatabase,v:VerifiedEffect,guard:()=>boolean):boolean{
  return claim(db,v,'daemon',guard)
}
export const hasOriginalEffectClaim=(db:SyncDatabase,v:VerifiedEffect):boolean=>readCommittedClaim(db,v,'daemon')
// DatabaseSync.isTransaction is not exposed by every supported Node 22 runtime. Never accept
// an uncommitted view from another caller: BEGIN must succeed on this exact captured connection.
function readCommittedClaim(db:SyncDatabase,v:VerifiedEffect,role:'main'|'daemon'):boolean{
  let opened=false
  try{db.exec('BEGIN');opened=true;return hasExactClaim(db,v,role)}catch{return false}
  finally{if(opened)db.exec('ROLLBACK')}
}
function hasExactClaim(db:SyncDatabase,v:VerifiedEffect,role:'main'|'daemon'):boolean{
  try{
    if(!ready(db,v,role))return false
    const p=canon([v.i.receiverId,v.i.queueScope,v.i.runtimeId])
    const r=db.prepare('SELECT * FROM daemon_original_stop_effect_claims WHERE principal=? AND dispatch_key=?').get(p,v.i.dispatchKey)
    return !!r&&r.operation_id===v.i.operationId&&r.native_id===v.t.nativeId&&r.grant_sha===v.sha&&r.target_sha===sha(canon(v.t))&&r.role===role&&r.request_sha===v.i.requestSHA256
  }catch{return false}
}
