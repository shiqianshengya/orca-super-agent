import { createHash,randomUUID } from 'node:crypto'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import type { DeliveryRow, MessageRow } from '../orchestration-records'
import { beginLifecycleWriteTransaction,rollbackLifecycleWriteTransaction } from '../lifecycle-transition'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { PinnedTerminalIdentity } from '../../../rpc/super-agent-native-host-rpc'
import type { MailTaker } from './mail-taker'

// Narrow native diagnostic facts only: the signed receiver protocol and actual
// independent product enrollment remain separate. No absence is nonexecution.
export type OriginalKey=Readonly<{runtimeId:string;queueScope:string;operationId:string;dispatchKey:string;requestSHA256:string}>
type TerminalPin=Readonly<{handle:string;paneKey:string;processIncarnation:string;workspaceId:string;sessionId:null}>
type Target=TerminalPin&Readonly<{dispatchId:string;runId:string;taskId:string;contractVersion:number;consumerGeneration:number}>
export type NativeTerminalMailGrant=Readonly<{
 key:OriginalKey;grantSHA256:string;epoch:number;expiresAt:number;callerFingerprint:string;
 nativeRequestId:string;nativePayloadHash:string;receiverFingerprint:string;
 sender:TerminalPin;target:Target;kind:'status'|'question';bodySHA256:string;subjectSHA256:string;
 payloadSHA256:string;priority:'normal'|'high'
}>
// Only an independently verified, product-authorized signed mail grant source
// may implement this. An existing run.create/read grant is not a mail grant.
export interface VerifiedNativeTerminalMailSource {
 current(key:OriginalKey):NativeTerminalMailGrant|null
 /** Independent per-original-wire caller attestation, not shared local fingerprint or CLI environment. */
 currentCaller(mutation:NativeMailMutation,method:'orchestration.send'|'orchestration.check',payloadHash:string):TerminalPin|null
}
interface Binding {
 runtimeId:string;callerFingerprint:string;source:VerifiedNativeTerminalMailSource;
 current():boolean;readPinnedTerminalIdentity(handle:string):PinnedTerminalIdentity|null;
 /** A new independently enrolled Live/Worker owner chooses the strict native receiver mode. */
 commonEpochRequired?:true
}
export type NativeMailMutation=Readonly<{callerFingerprint:string;requestId:string}>
export type NativeTerminalMailAckWitness=Readonly<{
 mutation:NativeMailMutation;runId:string;dispatchId:string;generation:number;
 handle:string;paneKey:string;processIncarnation:string;sessionId:null
}>
export type SendShape=Readonly<{
 mutation:NativeMailMutation|undefined;from:string;senderSessionId:string|null;senderPaneKey:string|undefined;
 to:string;runId:string|undefined;kind:string;priority:string;body:string;subject:string;payload:string|undefined;
 interrupt:boolean;hasThread:boolean;hasSessionRequest:boolean
}>
type Fact=Readonly<{grant:NativeTerminalMailGrant;messageId:string;bindingSHA256:string}>
type GrantRow={body:string;message_id:string;binding_sha256:string}
const sha=(value:string)=>createHash('sha256').update(value).digest('hex')
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v)
const pos=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const currentTime=(g:NativeTerminalMailGrant)=>pos(g.expiresAt)&&g.expiresAt>Date.now()
const deny=()=>{throw new OrchestrationError('forbidden','Original native terminal mail authority unavailable. Preserve the original request.')}
const record=(v:unknown,keys:string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&
 Object.getPrototypeOf(v)===Object.prototype&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>{
 const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable&&'value'in d})
const keyFields=['runtimeId','queueScope','operationId','dispatchKey','requestSHA256']
const terminalFields=['handle','paneKey','processIncarnation','workspaceId','sessionId']
const targetFields=[...terminalFields,'dispatchId','runId','taskId','contractVersion','consumerGeneration']
const grantFields=['key','grantSHA256','epoch','expiresAt','callerFingerprint','nativeRequestId','nativePayloadHash',
 'receiverFingerprint','sender','target','kind','bodySHA256','subjectSHA256','payloadSHA256','priority']
const terminalValid=(p:TerminalPin)=>p.sessionId===null&&terminalFields.filter(k=>k!=='sessionId').every(k=>id(p[k as keyof TerminalPin]))
const keyValid=(k:OriginalKey)=>record(k,keyFields)&&[k.runtimeId,k.queueScope,k.operationId,k.dispatchKey].every(id)&&hex(k.requestSHA256)
const grantValid=(g:NativeTerminalMailGrant)=>record(g,grantFields)&&keyValid(g.key)&&hex(g.grantSHA256)&&pos(g.epoch)&&pos(g.expiresAt)&&
 [g.callerFingerprint,g.receiverFingerprint,g.nativePayloadHash,g.bodySHA256,g.subjectSHA256,g.payloadSHA256].every(hex)&&
 id(g.nativeRequestId)&&record(g.sender,terminalFields)&&terminalValid(g.sender)&&record(g.target,targetFields)&&terminalValid(g.target)&&g.sender.handle!==g.target.handle&&
 [g.target.dispatchId,g.target.runId,g.target.taskId].every(id)&&pos(g.target.contractVersion)&&pos(g.target.consumerGeneration)&&
 ['status','question'].includes(g.kind)&&['normal','high'].includes(g.priority)
const stable=(g:NativeTerminalMailGrant)=>JSON.stringify([keyFields.map(k=>g.key[k as keyof OriginalKey]),g.grantSHA256,g.epoch,g.expiresAt,
 g.callerFingerprint,g.nativeRequestId,g.nativePayloadHash,g.receiverFingerprint,terminalFields.map(k=>g.sender[k as keyof TerminalPin]),
 targetFields.map(k=>g.target[k as keyof Target]),g.kind,g.bodySHA256,g.subjectSHA256,g.payloadSHA256,g.priority])
// Separate append-only original, actual native insertion and actual consumer
// transaction facts. Unique conflict triggers also reject INSERT OR REPLACE.
const originalTable='native_terminal_mail_originals'
const acceptedTable='native_terminal_mail_acceptances'
const takeTable='native_terminal_mail_takes'
const ackTable='native_terminal_mail_acks'
const epochTable='native_terminal_mail_common_epochs'
const strictCallerTable='native_terminal_mail_strict_callers'
const retirementTable='native_terminal_mail_common_retirements'
const epochSchema=`
CREATE TABLE IF NOT EXISTS ${strictCallerTable}(caller TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS native_mail_strict_caller_no_replace BEFORE INSERT ON ${strictCallerTable}
 WHEN EXISTS(SELECT 1 FROM ${strictCallerTable} WHERE caller=NEW.caller)
 BEGIN SELECT RAISE(ABORT,'strict caller retained'); END;
CREATE TRIGGER IF NOT EXISTS native_mail_strict_caller_no_delete BEFORE DELETE ON ${strictCallerTable}
 BEGIN SELECT RAISE(ABORT,'strict caller retained'); END;
CREATE TRIGGER IF NOT EXISTS native_mail_strict_caller_no_update BEFORE UPDATE ON ${strictCallerTable}
 BEGIN SELECT RAISE(ABORT,'strict caller immutable'); END;
CREATE TABLE IF NOT EXISTS ${retirementTable}(
 caller TEXT NOT NULL,runtime_id TEXT NOT NULL,scope TEXT NOT NULL,operation_id TEXT NOT NULL,
 dispatch_key TEXT NOT NULL,request_sha256 TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN('owner','transport')),
 PRIMARY KEY(caller,runtime_id,scope,operation_id,dispatch_key,request_sha256,role)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS native_mail_common_retire_no_replace BEFORE INSERT ON ${retirementTable}
 WHEN EXISTS(SELECT 1 FROM ${retirementTable} WHERE caller=NEW.caller AND runtime_id=NEW.runtime_id AND scope=NEW.scope AND
 operation_id=NEW.operation_id AND dispatch_key=NEW.dispatch_key AND request_sha256=NEW.request_sha256 AND role=NEW.role)
 BEGIN SELECT RAISE(ABORT,'common original retirement retained'); END;
CREATE TRIGGER IF NOT EXISTS native_mail_common_retire_no_delete BEFORE DELETE ON ${retirementTable}
 BEGIN SELECT RAISE(ABORT,'common original retirement retained'); END;
CREATE TRIGGER IF NOT EXISTS native_mail_common_retire_no_update BEFORE UPDATE ON ${retirementTable}
 BEGIN SELECT RAISE(ABORT,'common original retirement immutable'); END;
CREATE TABLE IF NOT EXISTS ${epochTable} (
 message_id TEXT PRIMARY KEY, binding_sha256 TEXT NOT NULL, grant_sha256 TEXT NOT NULL,
 epoch INTEGER NOT NULL CHECK(epoch>0), incarnation TEXT NOT NULL,
 owner_retired INTEGER NOT NULL DEFAULT 0 CHECK(owner_retired IN(0,1)),
 transport_retired INTEGER NOT NULL DEFAULT 0 CHECK(transport_retired IN(0,1))
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS native_mail_common_epoch_no_replace BEFORE INSERT ON ${epochTable}
 WHEN EXISTS(SELECT 1 FROM ${epochTable} WHERE message_id=NEW.message_id)
 BEGIN SELECT RAISE(ABORT,'common native mail epoch already bound'); END;
CREATE TRIGGER IF NOT EXISTS native_mail_common_epoch_no_delete BEFORE DELETE ON ${epochTable}
 BEGIN SELECT RAISE(ABORT,'common native mail epoch retained'); END;
CREATE TRIGGER IF NOT EXISTS native_mail_common_epoch_no_revive BEFORE UPDATE ON ${epochTable}
 WHEN NEW.message_id IS NOT OLD.message_id OR NEW.binding_sha256 IS NOT OLD.binding_sha256 OR
 NEW.grant_sha256 IS NOT OLD.grant_sha256 OR NEW.epoch IS NOT OLD.epoch OR NEW.incarnation IS NOT OLD.incarnation OR
 NEW.owner_retired<OLD.owner_retired OR NEW.transport_retired<OLD.transport_retired
 BEGIN SELECT RAISE(ABORT,'common native mail epoch immutable'); END;
`
const schema=`
CREATE TABLE IF NOT EXISTS ${originalTable} (
 caller TEXT NOT NULL, native_id TEXT NOT NULL, scope TEXT NOT NULL, operation_id TEXT NOT NULL,
 dispatch_key TEXT NOT NULL, request_sha256 TEXT NOT NULL, body TEXT NOT NULL, binding_sha256 TEXT NOT NULL,
 message_id TEXT NOT NULL UNIQUE, PRIMARY KEY(caller,native_id),
 UNIQUE(scope,operation_id), UNIQUE(scope,dispatch_key), UNIQUE(scope,request_sha256)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS native_terminal_mail_original_no_replace BEFORE INSERT ON ${originalTable}
 WHEN EXISTS(SELECT 1 FROM ${originalTable} WHERE (caller=NEW.caller AND native_id=NEW.native_id) OR
 message_id=NEW.message_id OR (scope=NEW.scope AND (operation_id=NEW.operation_id OR dispatch_key=NEW.dispatch_key OR request_sha256=NEW.request_sha256)))
 BEGIN SELECT RAISE(ABORT,'original terminal mail already bound');END;
CREATE TABLE IF NOT EXISTS ${acceptedTable} (
 message_id TEXT PRIMARY KEY, message_sha256 TEXT NOT NULL, native_receipt_sha256 TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ${takeTable} (
 message_id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL, consumer_generation INTEGER NOT NULL,
 receiver_caller TEXT NOT NULL, receiver_request_id TEXT NOT NULL, receiver_payload_sha256 TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ${ackTable} (
 message_id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL, consumer_generation INTEGER NOT NULL,
 receiver_caller TEXT NOT NULL, receiver_request_id TEXT NOT NULL, receiver_payload_sha256 TEXT NOT NULL
) WITHOUT ROWID;
`+[originalTable,acceptedTable,takeTable,ackTable].map(t=>`
CREATE TRIGGER IF NOT EXISTS ${t}_immutable_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT,'native mail immutable');END;
CREATE TRIGGER IF NOT EXISTS ${t}_immutable_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT,'native mail immutable');END;
`+(t===originalTable?'':`
CREATE TRIGGER IF NOT EXISTS ${t}_immutable_insert BEFORE INSERT ON ${t}
 WHEN EXISTS(SELECT 1 FROM ${t} WHERE message_id=NEW.message_id) BEGIN SELECT RAISE(ABORT,'native mail immutable');END;`)).join('')
const has=(db:OrchestrationDb,t:string)=>!!db.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)
const lookup=(db:OrchestrationDb,m:NativeMailMutation):GrantRow|undefined=>has(db,originalTable)?
 db.db.prepare('SELECT body,message_id,binding_sha256 FROM '+originalTable+' WHERE caller=? AND native_id=?').get(m.callerFingerprint,m.requestId) as GrantRow|undefined:undefined
const originalByMessage=(db:OrchestrationDb,message:string):GrantRow|undefined=>has(db,originalTable)?
 db.db.prepare('SELECT body,message_id,binding_sha256 FROM '+originalTable+' WHERE message_id=?').get(message) as GrantRow|undefined:undefined
function saved(row:GrantRow):Fact {
 const g=JSON.parse(row.body) as NativeTerminalMailGrant;
 if(!grantValid(g)||sha(stable(g))!==row.binding_sha256||!id(row.message_id))return deny();
 return {grant:g,messageId:row.message_id,bindingSHA256:row.binding_sha256}
}
function terminalMatches(binding:Binding,p:TerminalPin):boolean {
 const actual=binding.readPinnedTerminalIdentity(p.handle);
 return !!actual&&actual.runtimeId===binding.runtimeId&&actual.handle===p.handle&&actual.paneKey===p.paneKey&&
 actual.processIncarnation===p.processIncarnation&&actual.workspaceId===p.workspaceId
}
function targetDatabaseMatches(db:OrchestrationDb,b:Binding,g:NativeTerminalMailGrant):boolean{
 const t=g.target,d=db.getDispatchContextById(t.dispatchId),w=db.getWorkerDispatch(t.dispatchId);
 return !!d&&!!w&&d.run_id===t.runId&&d.task_id===t.taskId&&d.contract_version===t.contractVersion&&
 d.consumer_generation===t.consumerGeneration&&d.assignee_handle===t.handle&&d.assignee_pane_key===t.paneKey&&
 d.assignee_orca_session_id===t.sessionId&&d.process_incarnation===t.processIncarnation&&d.creator_dispatch_id===null&&
 d.status==='dispatched'&&d.capability_revoked_at===null&&w.runtime_epoch===b.runtimeId&&w.state==='ready'&&
 w.agent_terminal_handle===t.handle&&w.worktree_id===t.workspaceId&&
 !db.getFederatedDispatch(t.dispatchId)&&!db.getRemoteDispatchAttachment(t.dispatchId);
}
function targetMatches(db:OrchestrationDb,b:Binding,g:NativeTerminalMailGrant):boolean{
 return targetDatabaseMatches(db,b,g)&&terminalMatches(b,g.target)&&targetDatabaseMatches(db,b,g)
}
function sameMutationReceipt(a:ReturnType<OrchestrationDb['getMutationReceipt']>,b:ReturnType<OrchestrationDb['getMutationReceipt']>):boolean{
 return !!a&&!!b&&a.caller_fingerprint===b.caller_fingerprint&&a.request_id===b.request_id&&
  a.method===b.method&&a.payload_hash===b.payload_hash&&a.state===b.state&&a.receipt===b.receipt
}
const MAX_PENDING_RETIREMENTS=1024
type RetirementRole='owner'|'transport'
type Active={binding:Binding;strict:boolean;incarnation:string;pending:Set<string>;stopAdmission():void;live():boolean;checked(key:OriginalKey):NativeTerminalMailGrant|null;attests(m:NativeMailMutation,method:'orchestration.send'|'orchestration.check',hash:string,p:TerminalPin):boolean;close():void}
const sources=new WeakMap<OrchestrationDb,Active>()
export type NativeTerminalMailHost=Readonly<{
 prepare(key:OriginalKey):boolean;
 /** Strict route: original independently authorized native grant and common
  * admission row are committed together by this real receiver. */
 prepareCommonEpoch(key:OriginalKey):boolean;
 retireCommonEpoch(key:OriginalKey,role:RetirementRole):boolean;
 observe(key:OriginalKey):unknown;close():void
}>
function strictCaller(db:OrchestrationDb,caller:string):boolean{
 return has(db,strictCallerTable)&&!!db.db.prepare('SELECT 1 FROM '+strictCallerTable+' WHERE caller=?').get(caller)
}
function full(db:OrchestrationDb):boolean{
 return Number(db.db.prepare('PRAGMA synchronous').get()?.synchronous)>=2
}
// Only the native receiver DB is authoritative. This last check performs SQL
// reads, not another independent or reentrant source callback. The old local
// diagnostic route must not consume a protected original belonging to a new
// common epoch (nor can strict registration use pre-epoch originals).
function originalEpochKey(caller:string,k:OriginalKey):[string,string,string,string,string,string]{
 return [caller,k.runtimeId,k.queueScope,k.operationId,k.dispatchKey,k.requestSHA256]
}
const epochWhere='caller=? AND runtime_id=? AND scope=? AND operation_id=? AND dispatch_key=? AND request_sha256=?'
function retiredKey(db:OrchestrationDb,a:Active,k:OriginalKey):boolean{
 const p=originalEpochKey(a.binding.callerFingerprint,k)
 return a.pending.has(JSON.stringify(p))||(has(db,retirementTable)&&!!db.db.prepare('SELECT 1 FROM '+retirementTable+' WHERE '+epochWhere+' LIMIT 1').get(...p))
}
function commonCurrent(db:OrchestrationDb,f:Fact,a:Active):boolean{
 try{
  if(!a.live()||retiredKey(db,a,f.grant.key))return false
  const r=has(db,epochTable)?db.db.prepare('SELECT * FROM '+epochTable+' WHERE message_id=?').get(f.messageId):undefined
  if(!r)return !a.strict&&!strictCaller(db,f.grant.callerFingerprint)
  return a.strict&&full(db)&&r.binding_sha256===f.bindingSHA256&&r.grant_sha256===f.grant.grantSHA256&&
   r.epoch===f.grant.epoch&&r.incarnation===a.incarnation&&r.owner_retired===0&&r.transport_retired===0&&currentTime(f.grant)
 }catch{return false}
}
function retireNativeCommonEpoch(db:OrchestrationDb,a:Active,key:OriginalKey,role:RetirementRole):boolean{
 if(!a.strict||!keyValid(key)||key.runtimeId!==a.binding.runtimeId||!['owner','transport'].includes(role))return false
 try{
  if(!has(db,epochTable)||!has(db,retirementTable)||!strictCaller(db,a.binding.callerFingerprint))return false
  const params=originalEpochKey(a.binding.callerFingerprint,key)
  const existing=()=>has(db,originalTable)?db.db.prepare('SELECT body,message_id,binding_sha256 FROM '+originalTable+' WHERE scope=? AND operation_id=?')
    .get(key.queueScope,key.operationId) as GrantRow|undefined:undefined
  const matches=(row:GrantRow)=>JSON.stringify(originalEpochKey(saved(row).grant.callerFingerprint,saved(row).grant.key))===JSON.stringify(params)
  const known=existing()
  if(known&&!matches(known))return false
  // A retirement may arrive before prepare. Bind it to the entire original key,
  // never to a mutable message ID; it must survive an aborted preparation.
  // If called reentrantly, the original transaction sees local sticky pending
  // and rolls back; the registrar must independently commit retirement before
  // saying it succeeded (false remains unknown).
  const pendingKey=JSON.stringify(params)
  if(!a.pending.has(pendingKey)&&a.pending.size>=MAX_PENDING_RETIREMENTS){
   // An unconfirmed retirement cannot be evicted to make room. Stop the
   // entire original enrollment irreversibly; independent one-way durable
   // retirement remains available even if this key cannot be retained in RAM.
   a.stopAdmission()
  }else a.pending.add(pendingKey)
  if(db.db.isTransaction||!full(db))return false
  const committed=runLifecycleWriteTransaction(db.db,'native_terminal_mail_common_retire',()=>{
   const row=existing()
   if(row&&!matches(row))return false
   if(row){
    const f=saved(row)
    if(f.grant.key.runtimeId!==key.runtimeId||f.grant.callerFingerprint!==a.binding.callerFingerprint)return false
    const matching=db.db.prepare('SELECT * FROM '+epochTable+' WHERE message_id=?').get(f.messageId)
    if(!matching||matching.binding_sha256!==f.bindingSHA256||matching.grant_sha256!==f.grant.grantSHA256||matching.epoch!==f.grant.epoch)return false
    const column=role==='owner'?'owner_retired':'transport_retired'
    if(Number(db.db.prepare('UPDATE '+epochTable+' SET '+column+'=1 WHERE message_id=? AND binding_sha256=? AND grant_sha256=? AND epoch=?')
      .run(f.messageId,f.bindingSHA256,f.grant.grantSHA256,f.grant.epoch).changes)!==1)return deny()
   }
   if(!db.db.prepare('SELECT 1 FROM '+retirementTable+' WHERE '+epochWhere+' AND role=?').get(...params,role)){
    if(Number(db.db.prepare('SELECT COUNT(*) AS n FROM '+retirementTable).get()?.n)>=131072)return deny()
    db.db.prepare('INSERT INTO '+retirementTable+' VALUES(?,?,?,?,?,?,?)').run(...params,role)
   }
   return true
  })
  // A committed key retirement is now authoritative and immutable, so the
  // local pending witness is no longer needed. False/throw preserves it.
  if(committed)a.pending.delete(pendingKey)
  return committed
 }catch{return false}
}
export function installNativeTerminalMailHost(db:OrchestrationDb,binding:Binding):NativeTerminalMailHost|null {
 if(!db.db.prepare('PRAGMA database_list').all().some(row=>row.name==='main'&&typeof row.file==='string'&&row.file.length>0)||
  !['wal','delete','persist','truncate'].includes(String(db.db.prepare('PRAGMA journal_mode').get()?.journal_mode)))return null;
 if(sources.has(db)||!hex(binding.callerFingerprint)||!id(binding.runtimeId)||typeof binding.source.current!=='function'||typeof binding.source.currentCaller!=='function')return null;
 const current=binding.source.current,caller=binding.source.currentCaller;let retired=false;
 const strict=binding.commonEpochRequired===true,incarnation=randomUUID(),pending=new Set<string>();
 // In strict mode all receiver mailbox write transactions use FULL on this
 // one actual SQLite connection, including outer take/ack transactions.
 // No system setting or other process is changed.
 const seen=new Map<string,string>(),revoked=new Set<string>();
 const check=()=>{if(retired)return false;try{if((binding.source.current!==current||binding.source.currentCaller!==caller)||binding.current()!==true||(binding.source.current!==current||binding.source.currentCaller!==caller)){retired=true;return false}return true}catch{retired=true;return false}};
 if(!check()||sources.has(db))return null;
 // A strict caller is dedicated to the independently authenticated original
 // mail route. Persist that mode before admitting any send; a missing original
 // cannot fall through generic mail after restart or legacy re-enrollment.
 try{
  if(!strict&&strictCaller(db,binding.callerFingerprint))return null;
  // The ordinary local transport fingerprint is shared by normal product
  // mutations; cannot make it a dedicated strict role or disable unrelated
  // mail. Both role authority and the exact per-wire caller must be independent.
  if(strict&&db.db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?')
    .get('local_authenticated_transport')?.caller_fingerprint===binding.callerFingerprint)return null;
  if(strict){
   if(db.db.isTransaction)return null;db.db.exec('PRAGMA synchronous=FULL');if(!full(db))return null
   runLifecycleWriteTransaction(db.db,'native_terminal_mail_strict_enroll',()=>{
   db.db.exec(epochSchema)
   if(!strictCaller(db,binding.callerFingerprint)){
    if(Number(db.db.prepare('SELECT COUNT(*) AS n FROM '+strictCallerTable).get()?.n)>=65536)throw Error('strict caller limit')
    db.db.prepare('INSERT INTO '+strictCallerTable+' VALUES(?)').run(binding.callerFingerprint)
   }
   })
  }
 }catch{return null}
 const active:Active={binding,strict,incarnation,pending,stopAdmission:()=>{retired=true},live:()=>!retired&&sources.get(db)===active,checked(key){if(!check()||!keyValid(key)||key.runtimeId!==binding.runtimeId)return null;
  const fixed=Object.freeze({...key}),identity=JSON.stringify(keyFields.map(k=>fixed[k as keyof OriginalKey]));
  if(revoked.has(identity))return null;
  const refuse=()=>{if(seen.has(identity))revoked.add(identity);return null};
  try{
   const supplied=current.call(binding.source,fixed);
   if(!check()||!supplied||!grantValid(supplied)||!currentTime(supplied))return refuse();
   const g=JSON.parse(JSON.stringify(supplied)) as NativeTerminalMailGrant;
   const digest=stable(g);
   if(!grantValid(g)||JSON.stringify(keyFields.map(k=>g.key[k as keyof OriginalKey]))!==identity||
      g.callerFingerprint!==binding.callerFingerprint||!check()||!currentTime(g)||
      (seen.has(identity)&&seen.get(identity)!==digest))return refuse();
   if(!seen.has(identity)&&seen.size>=65536)return null;
   seen.set(identity,digest);
   return g
  }catch{return refuse()}},attests(m,method,hash,p){
   try{
    if(!check()||!hex(m.callerFingerprint)||!id(m.requestId)||!hex(hash))return false;
    const actual=caller.call(binding.source,Object.freeze({...m}),method,hash);
    return check()&&!!actual&&record(actual,terminalFields)&&terminalValid(actual)&&
      terminalFields.every(k=>actual[k as keyof TerminalPin]===p[k as keyof TerminalPin])&&terminalMatches(binding,p)&&check()
   }catch{return false}
  },close(){
  retired=true;if(sources.get(db)===active)sources.delete(db)
  // On graceful close retire all epochs of this exact enrollment. An abrupt
  // exit cannot revive them: the next host has a new original incarnation.
  try{if(strict&&!db.db.isTransaction&&full(db)&&has(db,epochTable))
   runLifecycleWriteTransaction(db.db,'native_terminal_mail_common_close',()=>{
    db.db.prepare('UPDATE '+epochTable+' SET owner_retired=1 WHERE incarnation=?').run(incarnation)
   })
  }catch{/* persistent retirement unconfirmed; this enrollment is already irrevocably closed */}
 }};
 sources.set(db,active);
 const prepare=(key:OriginalKey,common:boolean):boolean=>{try{
   if(common!==strict||!keyValid(key)||strict&&retiredKey(db,active,key))return false;
   if(db.db.isTransaction)return false;
   const g=active.checked(key);if(!g||!terminalMatches(binding,g.sender)||!targetMatches(db,binding,g))return false;
   return runLifecycleWriteTransaction(db.db,'native_terminal_mail_prepare',()=>{
    db.db.exec(schema);
    if(strict){if(!full(db)||retiredKey(db,active,key))return false;db.db.exec(epochSchema)}
    // Permanent original tombstone established before any ordinary send.
    if((db.db.prepare('SELECT COUNT(*) AS n FROM '+originalTable).get()?.n as number)>=65536)return false;
    if(db.getMutationReceipt(g.callerFingerprint,g.nativeRequestId))return false;
    const same=active.checked(key);if(!same||stable(same)!==stable(g)||!terminalMatches(binding,g.sender)||!targetMatches(db,binding,g)||!currentTime(g))return false;
    const messageId='msg_'+randomUUID().replace(/-/g,'');
    db.db.prepare('INSERT INTO '+originalTable+' VALUES(?,?,?,?,?,?,?,?,?)').run(g.callerFingerprint,g.nativeRequestId,g.key.queueScope,g.key.operationId,g.key.dispatchKey,g.key.requestSHA256,JSON.stringify(g),sha(stable(g)),messageId);
    if(strict)db.db.prepare('INSERT INTO '+epochTable+' VALUES(?,?,?,?,?,0,0)').run(messageId,sha(stable(g)),g.grantSHA256,g.epoch,incarnation);
    const after=active.checked(key);
    if(!after||stable(after)!==stable(g)||!currentTime(g)||
      !commonCurrent(db,{grant:g,messageId,bindingSHA256:sha(stable(g))},active))return deny();
    return true
   })
  }catch{return false}}
 return Object.freeze({
  prepare:key=>prepare(key,false),
  prepareCommonEpoch:key=>prepare(key,true),
  retireCommonEpoch:(key,role)=>retireNativeCommonEpoch(db,active,key,role),
  observe(key){if(db.db.isTransaction)return {state:'unknown'};let transaction:ReturnType<typeof beginLifecycleWriteTransaction>|undefined;try{
   transaction=beginLifecycleWriteTransaction(db.db,'native_terminal_mail_observe','read')
   const g=active.checked(key);if(!g)return {state:'unknown'};
   const row=lookup(db,{callerFingerprint:g.callerFingerprint,requestId:g.nativeRequestId});
   if(!row)return {state:'unknown'};
   const f=saved(row);if(stable(f.grant)!==stable(g)||!commonCurrent(db,f,active))return {state:'unknown'};
   const a=has(db,acceptedTable)?db.db.prepare('SELECT * FROM '+acceptedTable+' WHERE message_id=?').get(f.messageId):undefined;
   const t=has(db,takeTable)?db.db.prepare('SELECT * FROM '+takeTable+' WHERE message_id=?').get(f.messageId):undefined;
   const k=has(db,ackTable)?db.db.prepare('SELECT * FROM '+ackTable+' WHERE message_id=?').get(f.messageId):undefined;
   const after=active.checked(key);
   return after&&stable(after)===stable(g)&&currentTime(g)&&commonCurrent(db,f,active)?{state:'unknown',native:'local-terminal-mail-diagnostic',messageId:f.messageId,
    accepted:!!a,taken:!!t,explicitAck:!!k&&!!t&&!!a}: {state:'unknown'}
  }catch{return {state:'unknown'}}finally{if(transaction)rollbackLifecycleWriteTransaction(db.db,transaction)}},close:()=>active.close()})
}
function matchesCurrent(db:OrchestrationDb,f:Fact):Active|null{
 const active=sources.get(db);if(!active||!commonCurrent(db,f,active))return null;
 const current=active.checked(f.grant.key);
 if(!current||stable(current)!==stable(f.grant)||!currentTime(f.grant)||!targetMatches(db,active.binding,f.grant))return null
 const after=active.checked(f.grant.key);
 return after&&stable(after)===stable(f.grant)&&targetDatabaseMatches(db,active.binding,f.grant)&&currentTime(f.grant)&&commonCurrent(db,f,active)?active:null
}
export function isNativeOriginalMailRequest(db:OrchestrationDb,mutation:NativeMailMutation|undefined):boolean{
 return !!mutation&&(!!lookup(db,mutation)||strictCaller(db,mutation.callerFingerprint))
}
/** Guard before the generic executor can join, replay, or begin a native effect.
 * The ordinary local fingerprint is not proof that a terminal owns the wire. */
export function requireNativeOriginalMailAdmission(db:OrchestrationDb,mutation:NativeMailMutation,method:string,payloadHash:string):void{
 const row=lookup(db,mutation);if(!row){if(method==='orchestration.send'&&strictCaller(db,mutation.callerFingerprint))return deny();return}
 const f=saved(row),g=f.grant,active=matchesCurrent(db,f);
 if(method!=='orchestration.send'||payloadHash!==g.nativePayloadHash||
  db.getMutationReceipt(mutation.callerFingerprint,mutation.requestId)||
  !active||!active.attests(mutation,'orchestration.send',payloadHash,g.sender)||!matchesCurrent(db,f)||!currentTime(g))return deny();
}
export function isNativeOriginalMailReceiverRequest(db:OrchestrationDb,m:NativeMailMutation):boolean{
 return has(db,takeTable)&&[takeTable,ackTable].some(t=>!!db.db.prepare('SELECT 1 FROM '+t+' WHERE receiver_caller=? AND receiver_request_id=? LIMIT 1').get(m.callerFingerprint,m.requestId))
}
/** A live protected mailbox cannot use the shared local transport fingerprint to
 * join a consuming check. The independently enrolled source must attest this
 * invocation's current authenticated channel (not merely recognize its ID/hash). */
export function requireNativeOriginalCheckAdmission(db:OrchestrationDb,m:NativeMailMutation,method:string,hash:string,params:unknown):void{
 if(isNativeOriginalMailReceiverRequest(db,m))return deny();
 if(method!=='orchestration.check'||!has(db,originalTable)||!params||typeof params!=='object')return;
 const terminal=(params as {terminal?:unknown}).terminal;
 if(typeof terminal!=='string')return;
 const rows=db.db.prepare('SELECT o.body,o.message_id,o.binding_sha256 FROM '+originalTable+' o JOIN '+acceptedTable+' a ON a.message_id=o.message_id LEFT JOIN '+ackTable+' k ON k.message_id=o.message_id WHERE k.message_id IS NULL AND json_extract(o.body,\'$.target.handle\')=? LIMIT 65536').all(terminal) as GrantRow[];
 for(const row of rows){
   const f=saved(row),g=f.grant,t=g.target,d=db.getDispatchContextById(t.dispatchId);
   if(!d||d.status!=='dispatched'||d.assignee_handle!==terminal||d.consumer_generation!==t.consumerGeneration)continue;
   const active=matchesCurrent(db,f);
   if(!active||m.callerFingerprint!==g.receiverFingerprint||!active.attests(m,'orchestration.check',hash,t)||!matchesCurrent(db,f)||!currentTime(g))return deny();
 }
}
export function isNativeOriginalMailMessage(db:OrchestrationDb,messageId:string):boolean{return !!originalByMessage(db,messageId)}
/** Existing non-consuming, unqualified inspection must not expose original wire content. */
/** Fixed SQL fragment for actual settled mailbox paging; never move an original to a successor. */
export function nativeOriginalMailExclusionSql(db:OrchestrationDb):string{
 return has(db,originalTable)?' AND id NOT IN (SELECT message_id FROM '+originalTable+')':''
}
export function withoutNativeOriginalMail(db:OrchestrationDb,rows:MessageRow[]):MessageRow[]{
 return has(db,originalTable)?rows.filter(row=>!originalByMessage(db,row.id)):rows
}
/** Before the actual consumption commit, every protected original must belong to
 * the precise independently authenticated current terminal. Legacy plain rows are unchanged. */
/** No independently authenticated common lease exists for two originals.
 * Preserve ordinary ordering and capacity; the second original and everything
 * after it stay unread for a separately authorized later check. */
export function singleNativeOriginalMailPrefix(db:OrchestrationDb,ids:string[]):string[]{
 if(!has(db,originalTable))return ids;
 let found=false;
 for(let index=0;index<ids.length;index++){
  if(!originalByMessage(db,ids[index]!))continue;
  if(found)return ids.slice(0,index);
  found=true
 }
 return ids
}
export function requireSingleNativeOriginalMailBatch(db:OrchestrationDb,delivery:DeliveryRow):void{
 const ids=JSON.parse(delivery.message_ids) as string[];
 if(singleNativeOriginalMailPrefix(db,ids).length!==ids.length)return deny()
}
function protectedDeliveryFacts(db:OrchestrationDb,delivery:DeliveryRow):Fact[]{
 if(!has(db,originalTable))return [];
 requireSingleNativeOriginalMailBatch(db,delivery);
 return (JSON.parse(delivery.message_ids) as string[]).flatMap(id=>{
  const row=originalByMessage(db,id);return row?[saved(row)]:[]
 })
}
function snapshotWitness(readWitness:(()=>NativeTerminalMailAckWitness|undefined)|undefined):NativeTerminalMailAckWitness{
 try{
  const w=readWitness?.();if(!w)return deny();
  return Object.freeze({...w,mutation:Object.freeze({...w.mutation})})
 }catch{return deny()}
}
function equalWitness(a:NativeTerminalMailAckWitness,b:NativeTerminalMailAckWitness):boolean{
 return a.mutation.callerFingerprint===b.mutation.callerFingerprint&&a.mutation.requestId===b.mutation.requestId&&
  a.runId===b.runId&&a.dispatchId===b.dispatchId&&a.generation===b.generation&&a.handle===b.handle&&
  a.paneKey===b.paneKey&&a.processIncarnation===b.processIncarnation&&a.sessionId===b.sessionId
}
function authorizedDeliveryFact(db:OrchestrationDb,f:Fact,delivery:DeliveryRow,taker:MailTaker,
 w:NativeTerminalMailAckWitness,allowCompleted:boolean){
 const g=f.grant,t=g.target,active=matchesCurrent(db,f);
 if(!active||taker.kind!=='terminal'||taker.handle!==t.handle||w.handle!==t.handle||w.sessionId!==null||
  w.paneKey!==t.paneKey||w.processIncarnation!==t.processIncarnation||w.mutation.callerFingerprint!==g.receiverFingerprint||
  w.runId!==t.runId||w.dispatchId!==t.dispatchId||w.generation!==t.consumerGeneration||
  delivery.run_id!==t.runId||delivery.mailbox_handle!=='dispatch:'+t.dispatchId||delivery.consumer_generation!==t.consumerGeneration)return deny();
 const receipt=db.getMutationReceipt(w.mutation.callerFingerprint,w.mutation.requestId);
 if(!receipt||receipt.method!=='orchestration.check'||!(receipt.state==='pending'||allowCompleted&&receipt.state==='completed')||
  !hex(receipt.payload_hash)||!active.attests(w.mutation,'orchestration.check',receipt.payload_hash,t)||matchesCurrent(db,f)!==active||!currentTime(g)||
 !sameMutationReceipt(receipt,db.getMutationReceipt(w.mutation.callerFingerprint,w.mutation.requestId)))return deny();
 return {active,receipt}
}
export function requireNativeOriginalDeliveryScope(db:OrchestrationDb,delivery:DeliveryRow,
 taker:MailTaker,readWitness:(()=>NativeTerminalMailAckWitness|undefined)|undefined):NativeTerminalMailAckWitness|undefined{
 const facts=protectedDeliveryFacts(db,delivery);if(!facts.length)return undefined;
 if(!db.db.isTransaction)return deny();
 const w=snapshotWitness(readWitness);
 for(const f of facts)authorizedDeliveryFact(db,f,delivery,taker,w,false);
 return w
}
const messageHash=(msg:MessageRow)=>sha(JSON.stringify([msg.id,msg.from_handle,msg.to_handle,msg.run_id,msg.subject,msg.body,msg.type,msg.priority,msg.payload??null,msg.sender_pane_key??null]))
/** Actual native send call site supplies its exact resolved sender and target,
 * and inserts the preallocated message with its real native mutation receipt.
 * Ordinary requests are untouched; registered originals never fall through. */
export function commitNativeOriginalMail<T>(db:OrchestrationDb,shape:SendShape,insert:(messageId?:string)=>T):T{
 const r=shape.mutation&&lookup(db,shape.mutation);
 if(!r){if(shape.mutation&&strictCaller(db,shape.mutation.callerFingerprint))return deny();return insert()}
 const f=saved(r),g=f.grant;
 return runLifecycleWriteTransaction(db.db,'native_terminal_mail_commit',()=>{
  const active=matchesCurrent(db,f);
  if(!active||!shape.mutation||shape.from!==g.sender.handle||shape.senderSessionId!==g.sender.sessionId||
   shape.senderPaneKey!==g.sender.paneKey||shape.to!=='dispatch:'+g.target.dispatchId||shape.runId!==g.target.runId||
   shape.kind!==g.kind||shape.priority!==g.priority||sha(shape.body)!==g.bodySHA256||sha(shape.subject)!==g.subjectSHA256||
   sha(shape.payload??'')!==g.payloadSHA256||shape.interrupt||shape.hasThread||shape.hasSessionRequest||
   !terminalMatches(active.binding,g.sender)||!currentTime(g))return deny();
  if(db.db.prepare('SELECT 1 FROM '+acceptedTable+' WHERE message_id=?').get(f.messageId)||db.getMessageById(f.messageId))return deny();
  const pending=db.getMutationReceipt(g.callerFingerprint,g.nativeRequestId);
  if(!pending||pending.method!=='orchestration.send'||pending.payload_hash!==g.nativePayloadHash||pending.state!=='pending'||!active.attests(shape.mutation,'orchestration.send',pending.payload_hash,g.sender))return deny();
  if(matchesCurrent(db,f)!==active||!active.attests(shape.mutation,'orchestration.send',pending.payload_hash,g.sender)||
    matchesCurrent(db,f)!==active||!currentTime(g)||
    !sameMutationReceipt(pending,db.getMutationReceipt(g.callerFingerprint,g.nativeRequestId))||
    !targetDatabaseMatches(db,active.binding,g))return deny();
  const result=insert(f.messageId);
  const msg=db.getMessageById(f.messageId),receipt=db.getMutationReceipt(g.callerFingerprint,g.nativeRequestId);
  if(!msg||msg.from_handle!==g.sender.handle||msg.to_handle!=='dispatch:'+g.target.dispatchId||msg.run_id!==g.target.runId||
   msg.sender_pane_key!==g.sender.paneKey||msg.type!==g.kind||msg.priority!==g.priority||
   sha(msg.body)!==g.bodySHA256||sha(msg.subject)!==g.subjectSHA256||sha(msg.payload??'')!==g.payloadSHA256||!receipt||receipt.state!=='completed'||
   receipt.method!=='orchestration.send'||receipt.payload_hash!==g.nativePayloadHash||typeof receipt.receipt!=='string')return deny();
  db.db.prepare('INSERT INTO '+acceptedTable+' VALUES(?,?,?)').run(f.messageId,messageHash(msg),sha(receipt.receipt));
  if(matchesCurrent(db,f)!==active||!active.attests(shape.mutation,'orchestration.send',pending.payload_hash,g.sender)||
    !terminalMatches(active.binding,g.sender)||matchesCurrent(db,f)!==active||!currentTime(g))return deny();
  // No host callbacks after these reads: protect actual mutation and message bytes
  // against a stale or changed observation during the final attestation.
  const finalMessage=db.getMessageById(f.messageId),finalReceipt=db.getMutationReceipt(g.callerFingerprint,g.nativeRequestId);
  const finalAccepted=db.db.prepare('SELECT * FROM '+acceptedTable+' WHERE message_id=?').get(f.messageId);
  if(!finalMessage||finalMessage.read!==0||messageHash(finalMessage)!==messageHash(msg)||
    !sameMutationReceipt(receipt,finalReceipt)||!finalAccepted||finalAccepted.message_sha256!==messageHash(finalMessage)||
    typeof finalReceipt?.receipt!=='string'||finalAccepted.native_receipt_sha256!==sha(finalReceipt.receipt)||
    !targetDatabaseMatches(db,active.binding,g)||!currentTime(g)||!commonCurrent(db,f,active))return deny();
  return result
 })
}
/** Capture facts only inside the existing real native terminal check take/ack
 * transaction. Read flags and structured-mail offer state never qualify. */
function finalizeProtectedDelivery(db:OrchestrationDb,delivery:DeliveryRow,taker:MailTaker,
 readWitness:(()=>NativeTerminalMailAckWitness|undefined)|undefined,kind:'take'|'ack',
 original:NativeTerminalMailAckWitness|undefined,verifyOnly:boolean):void{
 const facts=protectedDeliveryFacts(db,delivery);if(!facts.length)return;
 if(!db.db.isTransaction||delivery.status!=='acknowledged')return deny();
 const raw=db.getDeliveryRaw(delivery.id);
 if(!raw||raw.status!==delivery.status||raw.message_ids!==delivery.message_ids||
   raw.run_id!==delivery.run_id||raw.mailbox_handle!==delivery.mailbox_handle||
   raw.consumer_generation!==delivery.consumer_generation)return deny();
 const w=snapshotWitness(readWitness);
 if((!verifyOnly&&!original)||(original&&!equalWitness(w,original)))return deny();
 for(const f of facts){
  const g=f.grant,{active,receipt}=authorizedDeliveryFact(db,f,delivery,taker,w,verifyOnly);
  const accepted=db.db.prepare('SELECT * FROM '+acceptedTable+' WHERE message_id=?').get(f.messageId);
  const msg=db.getMessageById(f.messageId);
  if(!accepted||!msg||msg.read!==1||accepted.message_sha256!==messageHash(msg))return deny();
  const table=kind==='take'?takeTable:ackTable;
  if(kind==='ack'){
   const prior=db.db.prepare('SELECT * FROM '+takeTable+' WHERE message_id=?').get(f.messageId);
   if(!prior||prior.delivery_id!==delivery.id||prior.consumer_generation!==delivery.consumer_generation||
    prior.receiver_caller!==g.receiverFingerprint||prior.receiver_request_id===w.mutation.requestId)return deny();
  }
  const stored=db.db.prepare('SELECT * FROM '+table+' WHERE message_id=?').get(f.messageId);
  if(verifyOnly){
   if(!stored||stored.delivery_id!==delivery.id||stored.consumer_generation!==delivery.consumer_generation||
    stored.receiver_caller!==w.mutation.callerFingerprint||stored.receiver_request_id!==w.mutation.requestId||
    stored.receiver_payload_sha256!==receipt.payload_hash)return deny();
  }else{
   if(stored||!matchesCurrent(db,f)||!currentTime(g))return deny();
   db.db.prepare('INSERT INTO '+table+' VALUES(?,?,?,?,?,?)').run(f.messageId,delivery.id,delivery.consumer_generation,
    w.mutation.callerFingerprint,w.mutation.requestId,receipt.payload_hash);
  }
  if(matchesCurrent(db,f)!==active||!active.attests(w.mutation,'orchestration.check',receipt.payload_hash,g.target)||
    matchesCurrent(db,f)!==active||!currentTime(g))return deny();
  // The final attestation is a callback, not a transaction lock or a fact.
  // Read actual rows again after all authority callbacks, without another callback.
  const latest=db.getMessageById(f.messageId),latestReceipt=db.getMutationReceipt(w.mutation.callerFingerprint,w.mutation.requestId);
  const latestAccepted=db.db.prepare('SELECT * FROM '+acceptedTable+' WHERE message_id=?').get(f.messageId);
  const latestFact=db.db.prepare('SELECT * FROM '+table+' WHERE message_id=?').get(f.messageId);
  if(!latest||latest.read!==1||messageHash(latest)!==messageHash(msg)||!latestAccepted||
    latestAccepted.message_sha256!==messageHash(latest)||latestAccepted.native_receipt_sha256!==accepted.native_receipt_sha256||
    !sameMutationReceipt(receipt,latestReceipt)||!latestFact||latestFact.delivery_id!==delivery.id||
    latestFact.consumer_generation!==delivery.consumer_generation||latestFact.receiver_caller!==w.mutation.callerFingerprint||
    latestFact.receiver_request_id!==w.mutation.requestId||latestFact.receiver_payload_sha256!==receipt.payload_hash||
    !targetDatabaseMatches(db,active.binding,g)||!currentTime(g)||!commonCurrent(db,f,active))return deny();
 }
 const final=db.getDeliveryRaw(delivery.id);
 if(!final||final.status!==delivery.status||final.message_ids!==delivery.message_ids||final.run_id!==delivery.run_id||
    final.mailbox_handle!==delivery.mailbox_handle||final.consumer_generation!==delivery.consumer_generation||
    facts.some(f=>{const active=sources.get(db);return !active||!currentTime(f.grant)||!commonCurrent(db,f,active)}))return deny();
}
/** No protected delivery may commit read/ack without its exact native fact. */
export function captureNativeTerminalMailDelivery(db:OrchestrationDb,delivery:DeliveryRow,taker:MailTaker,
 readWitness:(()=>NativeTerminalMailAckWitness|undefined)|undefined,kind:'take'|'ack',original:NativeTerminalMailAckWitness|undefined):void{
 finalizeProtectedDelivery(db,delivery,taker,readWitness,kind,original,false)
}
/** Recheck after the surrounding real response/receipt callback, before COMMIT. */
export function verifyNativeOriginalDeliveryCommit(db:OrchestrationDb,delivery:DeliveryRow,taker:MailTaker,
 readWitness:(()=>NativeTerminalMailAckWitness|undefined)|undefined,kind:'take'|'ack',original?:NativeTerminalMailAckWitness):void{
 finalizeProtectedDelivery(db,delivery,taker,readWitness,kind,original,true)
}
