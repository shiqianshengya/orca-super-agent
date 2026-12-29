import {createHash,createPublicKey,verify} from 'node:crypto'
import type {OrchestrationDb} from '../orchestration-db'
import {canonicalRunV2} from '../runs/super-agent-native-run-create'

export const WORKER_PREPARE_DOMAIN='orca.native-worker-preparation/v1'
export const WORKER_STOP_FENCE_DOMAIN='orca.native-worker-stop-fence/v1'
const rights='record-and-read-original-intent-only'
const stopRights='fence-single-ready-local-worker-without-provider-effects'
const hashes=['targetSHA256','resourceSHA256','grantSHA256','budgetSHA256','argumentsSHA256','contentSHA256','contextSHA256'] as const
const ids=['receiverId','queueScope','runtimeId','taskId','launchToken','operationId','dispatchKey'] as const
export type NativeWorkerIntent = Readonly<Record<(typeof ids)[number]|(typeof hashes)[number]|'requestSHA256',string>&{
  protocol:'receiver-envelope/v2';kind:'worker.start'|'worker.stop';attempt:number;runVersion:number
}>
type Intent=NativeWorkerIntent
export type NativeMapping={method:'orchestration.workerStart'|'orchestration.workerStop';requestId:string;payloadHash:string;
  runId:string;taskId:string;dispatchId:string|null;stopPinSHA256:string|null}
type Signer={domain:typeof WORKER_PREPARE_DOMAIN|typeof WORKER_STOP_FENCE_DOMAIN;runtimeId:string;callerFingerprint:string;signerEpoch:number;
  signerPin:string;publicKeyDer:Uint8Array;notBefore:number;notAfter:number}
export interface NativeWorkerPreparationAuthority {
  // Private qualified host registry, never request parameters or an application config key.
  currentSigner():Readonly<Signer>|null
  // Non-mutating, independently current registration for these exact canonical intent bytes.
  currentGrantWire(intent:Readonly<Intent>):string|null
}
export interface BoundNativeWorkerPreparation {
  db:OrchestrationDb;runtimeId:string;callerFingerprint:string;authority:NativeWorkerPreparationAuthority
}
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const id=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(x)
const pos=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0
const exact=(x:unknown,fields:readonly string[]):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&
  Object.getPrototypeOf(x)===Object.prototype&&Reflect.ownKeys(x).length===fields.length&&fields.every(k=>{
    const d=Object.getOwnPropertyDescriptor(x,k);return !!d?.enumerable&&'value' in d
  })
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
const denied=Object.freeze({state:'unknown',reason:'denied-or-unavailable'})
const MAX_PREPARATIONS=8192
export const NATIVE_WORKER_PREPARATION_SCHEMA=`
CREATE TABLE IF NOT EXISTS native_worker_preparations (
 principal TEXT NOT NULL, dispatch_key TEXT NOT NULL, operation_id TEXT NOT NULL, intent TEXT NOT NULL,
 caller_fingerprint TEXT NOT NULL, grant_epoch INTEGER NOT NULL, grant_wire_sha TEXT NOT NULL,
 runtime_id TEXT NOT NULL, native_method TEXT NOT NULL, native_request_id TEXT NOT NULL,
 native_payload_hash TEXT NOT NULL, native_run_id TEXT NOT NULL, native_task_id TEXT NOT NULL,
 native_stop_id TEXT, native_stop_pin TEXT, entry_target_hash TEXT,
 PRIMARY KEY(principal,dispatch_key), UNIQUE(principal,operation_id), UNIQUE(caller_fingerprint,native_request_id)
) WITHOUT ROWID;`

export function parseNativeWorkerIntent(input:unknown):Intent|null{
  if(!exact(input,['protocol','kind','attempt','runVersion',...ids,...hashes,'requestSHA256'])||
    input.protocol!=='receiver-envelope/v2'||(input.kind!=='worker.start'&&input.kind!=='worker.stop')||
    !ids.every(k=>id(input[k]))||!hashes.every(k=>hex(input[k]))||!pos(input.attempt)||!pos(input.runVersion))return null
  const {requestSHA256,...body}=input
  return hex(requestSHA256)&&sha(canonicalRunV2(body))===requestSHA256?
    Object.freeze(JSON.parse(canonicalRunV2(input)) as Intent):null
}
function approvedSigner(b:BoundNativeWorkerPreparation,now:number,domain:Signer['domain']=WORKER_PREPARE_DOMAIN){
  const s=b.authority.currentSigner()
  if(!s||s.domain!==domain||s.callerFingerprint!==b.callerFingerprint||s.runtimeId!==b.runtimeId||
    !hex(s.signerPin)||!pos(s.signerEpoch)||!pos(s.notBefore)||!pos(s.notAfter)||now<s.notBefore||now>=s.notAfter||
    !(s.publicKeyDer instanceof Uint8Array)||s.publicKeyDer.length>128)return null
  const der=Buffer.from(s.publicKeyDer)
  if(sha(der)!==s.signerPin)return null
  const key=createPublicKey({key:der,format:'der',type:'spki'})
  if(key.asymmetricKeyType!=='ed25519'||!key.export({format:'der',type:'spki'}).equals(der))return null
  return {key,pin:s.signerPin,epoch:s.signerEpoch,from:s.notBefore,to:s.notAfter}
}
export function hasWorkerPreparationSigner(b:BoundNativeWorkerPreparation):boolean{
  try{return !!approvedSigner(b,Date.now())}catch{return false}
}
function verified(b:BoundNativeWorkerPreparation,i:Intent,epoch:number,domain:Signer['domain']=WORKER_PREPARE_DOMAIN){
  const now=Date.now(),s=approvedSigner(b,now,domain)
  if(!s||!pos(epoch)||!hex(b.callerFingerprint)||b.runtimeId!==i.runtimeId)return null
  const wire=b.authority.currentGrantWire(i)
  if(typeof wire!=='string'||Buffer.byteLength(wire)>32768)return null
  const v:unknown=JSON.parse(wire)
  if(canonicalRunV2(v)!==wire||!exact(v,['payload','signature'])||typeof v.signature!=='string')return null
  const p=v.payload
  if(!exact(p,['domain','rights','callerFingerprint','signerPin','signerEpoch','grantEpoch','issuedAt','expiresAt','intent','native'])||
    p.domain!==domain||p.rights!==(domain===WORKER_PREPARE_DOMAIN?rights:stopRights)||p.callerFingerprint!==b.callerFingerprint||
    p.signerPin!==s.pin||p.signerEpoch!==s.epoch||p.grantEpoch!==epoch||!pos(p.issuedAt)||!pos(p.expiresAt)||
    p.issuedAt<s.from||p.issuedAt>now||p.expiresAt<=now||p.expiresAt>s.to||p.expiresAt-p.issuedAt>86400000||
    canonicalRunV2(p.intent)!==canonicalRunV2(i))return null
  const n=p.native
  if(!exact(n,['method','requestId','payloadHash','runId','taskId','dispatchId','stopPinSHA256'])||
    !id(n.requestId)||[i.operationId,i.dispatchKey,i.launchToken].includes(n.requestId)||
    !hex(n.payloadHash)||!id(n.runId)||!id(n.taskId)||
    (i.kind==='worker.start'?n.method!=='orchestration.workerStart'||n.dispatchId!==null||n.stopPinSHA256!==null:
    n.method!=='orchestration.workerStop'||!id(n.dispatchId)||!hex(n.stopPinSHA256)))return null
  const sig=Buffer.from(v.signature,'base64')
  if(sig.length!==64||sig.toString('base64')!==v.signature||
    !verify(null,Buffer.from(domain+'\0'+canonicalRunV2(p)),s.key,sig))return null
  const local=b.db.db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?').get('local_authenticated_transport')
  if(local?.caller_fingerprint!==b.callerFingerprint)return null
  return {wireSHA:sha(wire),n:n as NativeMapping}
}

// Private native transaction only. Never accept preparation rights in place of this scope.
export function verifyNativeWorkerStopFenceGrant(b:BoundNativeWorkerPreparation,i:Intent,epoch:number){
  if(i.kind!=='worker.stop')return null
  const g=verified(b,i,epoch,WORKER_STOP_FENCE_DOMAIN)
  if(!g||!/^stopf_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(g.n.requestId))return null
  return g
}

// This intentionally has no worker effect port. A prepared intent is neither an admission
// nor evidence of non-execution. Legacy native receipts cannot mint this record.
export function nativeWorkerPreparation(b:BoundNativeWorkerPreparation,input:unknown,epoch:number,prepare:boolean,current:()=>boolean){
  let open=false
  try{
    const i=parseNativeWorkerIntent(input)
    if(!i||!current())return denied
    const principal=canonicalRunV2([i.receiverId,i.queueScope,i.runtimeId]),intent=canonicalRunV2(i)
    const db=b.db.db;db.exec(prepare?'BEGIN IMMEDIATE':'BEGIN');open=true
    const g=verified(b,i,epoch)
    if(!g||!current())throw Error('unqualified preparation')
    const read=()=>db.prepare(`SELECT intent,grant_epoch,grant_wire_sha,entry_target_hash,caller_fingerprint,runtime_id,
      native_method,native_request_id,native_payload_hash,native_run_id,native_task_id,native_stop_id,native_stop_pin
      FROM native_worker_preparations WHERE principal=? AND dispatch_key=?`).get(principal,i.dispatchKey)
    let row=read()
    if(!row&&prepare){
      const n=g.n
      // No retroactive attribution. A pruned receipt is still UNKNOWN, never non-execution.
      if(db.prepare('SELECT 1 FROM native_worker_stop_fences WHERE (principal=? AND (dispatch_key=? OR operation_id=?)) OR native_id=?')
        .get(principal,i.dispatchKey,i.operationId,n.requestId)||
        db.prepare('SELECT 1 FROM mutation_receipts WHERE caller_fingerprint=? AND request_id=?').get(b.callerFingerprint,n.requestId)||
        Number(db.prepare('SELECT COUNT(*) AS n FROM native_worker_preparations').get()?.n)>=MAX_PREPARATIONS)
        throw Error('existing native request or capacity')
      db.prepare(`INSERT INTO native_worker_preparations (principal,dispatch_key,operation_id,intent,caller_fingerprint,
        grant_epoch,grant_wire_sha,runtime_id,native_method,native_request_id,native_payload_hash,native_run_id,native_task_id,
        native_stop_id,native_stop_pin) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(principal,i.dispatchKey,i.operationId,
        intent,b.callerFingerprint,epoch,g.wireSHA,i.runtimeId,n.method,n.requestId,n.payloadHash,n.runId,n.taskId,n.dispatchId,n.stopPinSHA256)
      row=read()
    }
    if(!row||row.intent!==intent||row.grant_epoch!==epoch||row.grant_wire_sha!==g.wireSHA||
      row.caller_fingerprint!==b.callerFingerprint||row.runtime_id!==i.runtimeId||
      row.native_method!==g.n.method||row.native_request_id!==g.n.requestId||row.native_payload_hash!==g.n.payloadHash||
      row.native_run_id!==g.n.runId||row.native_task_id!==g.n.taskId||row.native_stop_id!==g.n.dispatchId||
      row.native_stop_pin!==g.n.stopPinSHA256||verified(b,i,epoch)?.wireSHA!==g.wireSHA||!current())throw Error('unbound preparation')
    const observed = hex(row.entry_target_hash) && (i.kind==='worker.start'||g.n.stopPinSHA256===row.entry_target_hash) &&
      !!db.prepare(`SELECT 1 FROM native_worker_entry_checkpoints WHERE caller_fingerprint=? AND request_id=?
        AND method=? AND payload_hash=? AND target_hash=?`).get(b.callerFingerprint,g.n.requestId,g.n.method,g.n.payloadHash,row.entry_target_hash)
    db.exec('COMMIT');open=false
    if(!current()||verified(b,i,epoch)?.wireSHA!==g.wireSHA||!current())return denied
    return {state:'unknown',preparation:'recorded',nativeEntry:observed?
      i.kind==='worker.start'?'start-claimed':'stop-fenced':null,physicalOutcome:'unknown',requestSHA256:i.requestSHA256}
  }catch{if(open){try{b.db.db.exec('ROLLBACK')}catch{/* no recovery write */}}return denied}
}