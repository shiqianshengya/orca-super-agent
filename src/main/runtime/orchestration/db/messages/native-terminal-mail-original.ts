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
 current():boolean;readPinnedTerminalIdentity(handle:string):PinnedTerminalIdentity|null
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
type Active={binding:Binding;checked(key:OriginalKey):NativeTerminalMailGrant|null;attests(m:NativeMailMutation,method:'orchestration.send'|'orchestration.check',hash:string,p:TerminalPin):boolean;close():void}
const sources=new WeakMap<OrchestrationDb,Active>()
export type NativeTerminalMailHost=Readonly<{prepare(key:OriginalKey):boolean;observe(key:OriginalKey):unknown;close():void}>
export function installNativeTerminalMailHost(db:OrchestrationDb,binding:Binding):NativeTerminalMailHost|null {
 if(!db.db.prepare('PRAGMA database_list').all().some(row=>row.name==='main'&&typeof row.file==='string'&&row.file.length>0)||
  !['wal','delete','persist','truncate'].includes(String(db.db.prepare('PRAGMA journal_mode').get()?.journal_mode)))return null;
 if(sources.has(db)||!hex(binding.callerFingerprint)||!id(binding.runtimeId)||typeof binding.source.current!=='function'||typeof binding.source.currentCaller!=='function')return null;
 const current=binding.source.current,caller=binding.source.currentCaller;let retired=false;
 const seen=new Map<string,string>(),revoked=new Set<string>();
 const check=()=>{if(retired)return false;try{if((binding.source.current!==current||binding.source.currentCaller!==caller)||binding.current()!==true||(binding.source.current!==current||binding.source.currentCaller!==caller)){retired=true;return false}return true}catch{retired=true;return false}};
 if(!check())return null;
 const active:Active={binding,checked(key){if(!check()||!keyValid(key)||key.runtimeId!==binding.runtimeId)return null;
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
  },close(){retired=true;if(sources.get(db)===active)sources.delete(db)}};
 sources.set(db,active);
 return Object.freeze({
  prepare(key){try{
   if(db.db.isTransaction)return false;
   const g=active.checked(key);if(!g||!terminalMatches(binding,g.sender)||!targetMatches(db,binding,g))return false;
   return runLifecycleWriteTransaction(db.db,'native_terminal_mail_prepare',()=>{
    db.db.exec(schema);
    // Permanent original tombstone established before any ordinary send.
    if((db.db.prepare('SELECT COUNT(*) AS n FROM '+originalTable).get()?.n as number)>=65536)return false;
    if(db.getMutationReceipt(g.callerFingerprint,g.nativeRequestId))return false;
    const same=active.checked(key);if(!same||stable(same)!==stable(g)||!terminalMatches(binding,g.sender)||!targetMatches(db,binding,g)||!currentTime(g))return false;
    const messageId='msg_'+randomUUID().replace(/-/g,'');
    db.db.prepare('INSERT INTO '+originalTable+' VALUES(?,?,?,?,?,?,?,?,?)').run(g.callerFingerprint,g.nativeRequestId,g.key.queueScope,g.key.operationId,g.key.dispatchKey,g.key.requestSHA256,JSON.stringify(g),sha(stable(g)),messageId);
    const after=active.checked(key);if(!after||stable(after)!==stable(g)||!currentTime(g))return deny();
    return true
   })
  }catch{return false}},
  observe(key){if(db.db.isTransaction)return {state:'unknown'};let transaction:ReturnType<typeof beginLifecycleWriteTransaction>|undefined;try{
   transaction=beginLifecycleWriteTransaction(db.db,'native_terminal_mail_observe','read')
   const g=active.checked(key);if(!g)return {state:'unknown'};
   const row=lookup(db,{callerFingerprint:g.callerFingerprint,requestId:g.nativeRequestId});
   if(!row)return {state:'unknown'};
   const f=saved(row);if(stable(f.grant)!==stable(g))return {state:'unknown'};
   const a=has(db,acceptedTable)?db.db.prepare('SELECT * FROM '+acceptedTable+' WHERE message_id=?').get(f.messageId):undefined;
   const t=has(db,takeTable)?db.db.prepare('SELECT * FROM '+takeTable+' WHERE message_id=?').get(f.messageId):undefined;
   const k=has(db,ackTable)?db.db.prepare('SELECT * FROM '+ackTable+' WHERE message_id=?').get(f.messageId):undefined;
   const after=active.checked(key);
   return after&&stable(after)===stable(g)&&currentTime(g)?{state:'unknown',native:'local-terminal-mail-diagnostic',messageId:f.messageId,
    accepted:!!a,taken:!!t,explicitAck:!!k&&!!t&&!!a}: {state:'unknown'}
  }catch{return {state:'unknown'}}finally{if(transaction)rollbackLifecycleWriteTransaction(db.db,transaction)}},close:()=>active.close()})
}
function matchesCurrent(db:OrchestrationDb,f:Fact):Active|null{
 const active=sources.get(db);if(!active)return null;
 const current=active.checked(f.grant.key);
 if(!current||stable(current)!==stable(f.grant)||!currentTime(f.grant)||!targetMatches(db,active.binding,f.grant))return null
 const after=active.checked(f.grant.key);
 return after&&stable(after)===stable(f.grant)&&targetDatabaseMatches(db,active.binding,f.grant)&&currentTime(f.grant)?active:null
}
export function isNativeOriginalMailRequest(db:OrchestrationDb,mutation:NativeMailMutation|undefined):boolean{
 return !!mutation&&!!lookup(db,mutation)
}
/** Guard before the generic executor can join, replay, or begin a native effect.
 * The ordinary local fingerprint is not proof that a terminal owns the wire. */
export function requireNativeOriginalMailAdmission(db:OrchestrationDb,mutation:NativeMailMutation,method:string,payloadHash:string):void{
 const row=lookup(db,mutation);if(!row)return;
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
 if(!r)return insert();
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
    !targetDatabaseMatches(db,active.binding,g)||!currentTime(g))return deny();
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
    !targetDatabaseMatches(db,active.binding,g)||!currentTime(g))return deny();
 }
 const final=db.getDeliveryRaw(delivery.id);
 if(!final||final.status!==delivery.status||final.message_ids!==delivery.message_ids||final.run_id!==delivery.run_id||
    final.mailbox_handle!==delivery.mailbox_handle||final.consumer_generation!==delivery.consumer_generation||
    facts.some(f=>!currentTime(f.grant)))return deny();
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
