// Authenticated peer is an application dependency, never a JSON field from a
// CLI, provider, model prompt or task. There is no default external V2 peer.
import {CONTRACT,ENVELOPE,bytesHash,canonical,canonicalHash,identifier,intent,isHash,quotaEvidence,
  rejection,stopped,validIntent,type Intent,type Principal,type OperationKind,type Decision,type Route} from './contract-v2.mjs';
import {authorized,versionedFailure} from './execution-fence.mjs';
import {operate,originalOperation,matchingOperation,operationRecord,provenOperation,type Journal,type Receiver,type Reply} from './operation-journal.mjs';
import {digest,vetoesReplay,cancellationKey} from './policy-decisions.mjs';
import {receiverIdentityAgrees} from './control-flow.mjs';
import {isAbsolute,normalize,resolve} from 'node:path';
type Wire=Record<string,unknown>;
type Verified=Extract<Decision,{state:'applied'}>;
type DB=Journal & {queueIdentity():string;controller():{owner:string}|undefined};
export interface Peer {
  readonly principal:Principal;
  readonly registeredKinds?:readonly OperationKind[];
  read(query:unknown):Promise<unknown>;
  capability(i:Intent):Promise<unknown>;
  mutate(i:Intent,retryId:string|undefined,packet:Packet):Promise<Reply<unknown>|null>;
  status(i:Intent):Promise<Reply<unknown>|null>;
}
export interface Gateway{readonly peer:Peer;readonly pin:Principal}
export function gateway(peer:Peer|undefined):Gateway|undefined{
  if(!peer)return;
  return Object.freeze({peer,pin:Object.freeze({receiverId:peer.principal.receiverId,
    queueScope:peer.principal.queueScope,runtimeId:peer.principal.runtimeId})});
}
interface Packet {argv:string[];content:Uint8Array;target:unknown}
export function channel(peer:Peer,argv:string[],content:Uint8Array,target:unknown):Receiver<unknown>{
  const original=canonical(target),args=[...argv],bytes=Uint8Array.from(content);
  return {
    get principal(){return peer.principal},
    capability:i=>peer.capability(i),
    status:i=>peer.status(i),
    mutate:(i,key)=>{
      if(i.contentSHA256!==bytesHash(bytes)||i.argumentsSHA256!==digest(args)||i.targetSHA256!==canonicalHash(target)||
        original!==canonical(target))return versionedFailure('changed-packet');
      return peer.mutate(i,key,{argv:[...args],content:Uint8Array.from(bytes),target:JSON.parse(original)});
    }
  };
}
function exact(value:unknown,keys:string[]):value is Wire{
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype&&
    Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}
export async function readPeer(peer:Peer,query:unknown,expected:Principal=peer.principal){
  const pin={receiverId:expected.receiverId,queueScope:expected.queueScope,runtimeId:expected.runtimeId};
  if(!Object.values(pin).every(identifier)||canonical(peer.principal)!==canonical(pin))return versionedFailure('foreign-read');
  const request=canonical(query),wire:unknown=JSON.parse(canonical(await peer.read(JSON.parse(request))));
  if(!exact(wire,['protocol','principal','querySHA256','resultSHA256','revision','result'])||
    wire.protocol!==ENVELOPE||canonical(peer.principal)!==canonical(pin)||canonical(wire.principal)!==canonical(pin)||
    wire.querySHA256!==bytesHash(request)||wire.resultSHA256!==canonicalHash(wire.result)||
    typeof wire.revision!=='number'||!Number.isSafeInteger(wire.revision)||wire.revision<1)
    return versionedFailure('unverified-read');
  return {result:wire.result as Wire,revision:wire.revision,runtimeId:pin.runtimeId};
}
export interface Task {id:string;runVersion:number;version:number;attempt:number;launchToken:string;workerId:string;worktreeId?:string}
export interface NativeRun extends Wire {
  kind:'supervised'|'chat'|'terminal';taskId:string;version:number;attempt:number;workerId:string;launchToken:string;
  runtimeId:string;sessionId:string;dispatchId:string;handle:string;worktreeId:string;worktreePath:string;
  orcaRunId:string;operationId:string;provider:string;model:string;modelVersion:string;endpointSHA256:string;turnId:string;
}
type Bound=NativeRun & {contract:typeof CONTRACT;receiverIntent:Intent;receiverProof:Verified};
const fields=['kind','taskId','version','attempt','workerId','launchToken','runtimeId','sessionId','dispatchId','handle','worktreeId',
  'worktreePath','orcaRunId','operationId','provider','model','modelVersion','endpointSHA256','turnId'];
export function validateNativeRun(task:Task,kind:OperationKind,runtimeId:string,target:Wire,result:unknown,proof:Verified):result is NativeRun{
  if(!exact(result,fields)||result.taskId!==task.id||result.version!==task.runVersion||result.attempt!==task.attempt||
     result.launchToken!==task.launchToken||result.workerId!==task.workerId||result.runtimeId!==runtimeId||
     result.operationId!==proof.requestId||result.provider!==target.provider||result.model!==target.model||
     result.modelVersion!==target.modelVersion||!isHash(result.endpointSHA256)||result.endpointSHA256!==target.endpointSHA256||
     ![result.turnId,result.sessionId,result.handle,result.dispatchId,result.orcaRunId,result.workerId,result.provider,result.model,result.modelVersion].every(identifier))return false;
  if(kind==='worker.start'?(result.kind!=='supervised'||!target.runId||result.orcaRunId!==target.runId):
    kind!=='agent.launch'||!['chat','terminal'].includes(String(result.kind)))return false;
  const norm=(p:string)=>process.platform==='win32'?normalize(resolve(p)).toLowerCase():normalize(resolve(p));
  const worktree=typeof result.worktreeId==='string'?result.worktreeId:undefined;
  const suffix=worktree?.slice(worktree.indexOf('::')+2);
  const requested=task.worktreeId?.replace(/^id:/,'');
  const expected=typeof target.worktreeId==='string'?target.worktreeId.replace(/^id:/,''):null;
  return !!worktree&&typeof target.repoId==='string'&&target.repoId.startsWith('id:')&&
    worktree.startsWith(target.repoId.slice(3)+'::')&&!!suffix&&isAbsolute(suffix)&&
    typeof result.worktreePath==='string'&&isAbsolute(result.worktreePath)&&norm(suffix)===norm(result.worktreePath)&&
    (!requested||worktree===requested)&&(!expected||worktree===expected);
}
export function runTarget(task:Task,worker:Wire,repoId:string,runId?:string,coordinator?:string):Wire{
  return {repoId,worktreeId:task.worktreeId??null,runId:runId??null,coordinator:coordinator??null,
    workerId:task.workerId,provider:worker.family??(worker.agent==='antigravity'?'gemini':worker.agent),model:worker.model??null,
    modelVersion:worker.modelVersion??null,endpointSHA256:worker.endpointSHA256??null};
}
export function usableTarget(target:Wire){
  return [target.workerId,target.provider,target.model,target.modelVersion].every(identifier)&&isHash(target.endpointSHA256);
}
export async function recoverRun(db:DB,owner:string,task:Task,peer:Peer,i:Intent,target:Wire){
  if(!validIntent(i)||i.queueScope!==db.queueIdentity()||canonicalHash(target)!==i.targetSHA256)return null;
  const observed=await operate(db,i,channel(peer,[],new Uint8Array(),target),{current:()=>false,
    observer:()=>authorized(db,owner)&&db.queueIdentity()===i.queueScope,
    validate:(r,d)=>validateNativeRun(task,i.kind,i.runtimeId,target,r,d)},true);
  if(observed.state!=='applied')return null;
  return {...(observed.result as NativeRun),contract:CONTRACT,receiverIntent:i,receiverProof:observed.proof};
}

function runParts(value:Bound){
  const {contract,receiverIntent,receiverProof,quotaStop,quotaOutcomeUnknown,...raw}=value;
  if(contract!==CONTRACT||!validIntent(receiverIntent)||!exact(raw,fields)||
    receiverIntent.taskId!==value.taskId||receiverIntent.runVersion!==value.version||receiverIntent.attempt!==value.attempt||
    receiverIntent.launchToken!==value.launchToken||receiverIntent.runtimeId!==value.runtimeId||receiverProof.state!=='applied'||
    receiverProof.requestId!==value.operationId||receiverProof.resultSHA256!==canonicalHash(raw))return versionedFailure('unbound-run');
  return {raw,i:receiverIntent,d:receiverProof};
}
export function boundRun<T>(db:Journal&{queueIdentity():string},run:T):run is T&Bound{
  try{
    const {raw,i,d}=runParts(run as Bound);
    return db.queueIdentity()===i.queueScope&&matchingOperation(db,i,raw,d);
  }catch{return false}
}
function workerBinding(run:Bound){
  return {runtimeId:run.runtimeId,runId:run.orcaRunId,dispatchId:run.dispatchId,workerId:run.workerId,sessionId:run.sessionId};
}
const unconfirmed={state:'unknown',detail:'原派工回执或终止证明待核对，禁止新的外部写入。'};
const observations=new WeakMap<object,{runSHA256:string;resultSHA256:string}>();
// Cancellation may close an explicitly stopped original worker even if its model
// result will forever veto replay. This private witness never promotes the work
// outcome or grants a send; the owner must revalidate its journal at settlement.
const vetoedStopClosure=new WeakSet<object>();
export const isObservation=(run:unknown,value:unknown)=>{
  try{const seen=(value as object|null|undefined)&&observations.get(value as object);return !!seen&&seen.runSHA256===canonicalHash(run)&&seen.resultSHA256===canonicalHash(value)}catch{return false}
};
function remember(run:Bound,observation:Wire){observations.set(observation,{runSHA256:canonicalHash(run),resultSHA256:canonicalHash(observation)});return observation}
export async function inspectRun(peer:Peer,run:Bound,stopRequestId?:string,end?:{result:Wire;revision:number}){
  const {i,d}=runParts(run);
  const target=workerBinding(run);
  const q={type:'worker-observation',...target,dispatchKey:i.dispatchKey,requestSHA256:i.requestSHA256,
    receiptId:d.receiptId,taskId:run.taskId,version:run.version,attempt:run.attempt,stopRequestId:stopRequestId??null};
  const {result:r,revision}=await readPeer(peer,q,i);
  if(revision<d.revision||!exact(r,['identity','state','provider','termination','report','usage','effectBoundary'])||
    canonical(r.identity)!==canonical(q))return unconfirmed;
  const route:Route={provider:run.provider,model:run.model,modelVersion:run.modelVersion,endpointSHA256:run.endpointSHA256,
    operationId:i.operationId,turnId:run.turnId,sessionId:run.sessionId,runtimeId:i.runtimeId,queueScope:i.queueScope};
  const quota=quotaEvidence(route,r.provider);
  // A contradictory provider signal is unsafe to use, but must not be
  // presented or settled as the known refusal of this original model turn.
  const refusal=quota.state==='refused'?quota.detail:undefined;
  const ambiguousRefusal=!refusal&&(!!rejection(r.provider)||vetoesReplay(r.provider));
  const base={...target,taskId:run.taskId,version:run.version,attempt:run.attempt,workerId:run.workerId,receiverRevision:revision};
  const complete=r.state==='stopped'&&stopped({...target,stopRequestId:stopRequestId??i.dispatchKey},r.termination)&&
    (!stopRequestId||!!end&&revision>=end.revision&&canonical(end.result)===canonical(r.termination));
  const veto=quota.state==='refused';
  const report=r.report as Wire|null;
  const validReport=report===null||typeof report==='object'&&!Array.isArray(report)&&report.taskId===run.taskId&&
    report.version===run.version&&report.attempt===run.attempt&&
    // Transport authentication binds the entire observation; an explicit
    // contradictory report identity cannot become evidence in that session.
    receiverIdentityAgrees(run,report)&&
    (['dispatchId','workerId','runtimeId','handle','launchToken','turnId','operationId'] as const)
      .every(key=>!Object.hasOwn(report,key)||report[key]===run[key])&&
    (['dispatchKey','requestSHA256','queueScope','receiverId'] as const)
      .every(key=>!Object.hasOwn(report,key)||report[key]===i[key])&&
    (!Object.hasOwn(report,'receiptId')||report.receiptId===d.receiptId);
  const observedAt=Date.now();
  const validQuota=quota.state==='confirmed'&&((r.provider as Wire).at as number)<=observedAt&&
    quota.retryAt>observedAt&&quota.retryAt<=8640000000000000&&!veto&&validReport&&report===null&&r.effectBoundary==='no-work'&&r.usage===quota.usage;
  const decision=veto?{providerRejected:true,quotaReplayVeto:true,quota:false,detail:refusal??'接收端明确拒绝。'}:
    ambiguousRefusal?{quotaReplayVeto:true,quota:false}:
    validQuota?{quota:true,retryAt:quota.retryAt,providerRequestId:quota.requestId,usage:quota.usage,
      providerEvidence:{...route,providerRequestId:quota.requestId,receiverReportedUsage:quota.usage,
        retryAt:quota.retryAt,evidenceSHA256:canonicalHash(r.provider)}}:{};
  // A verified current provider refusal cannot be turned into a successful
  // dispatch by a later same-turn report or even a full process end proof.
  // Keep the matching report available for original read-only evidence.
  const persisted=run.quotaStop??run.quotaOutcomeUnknown;
  const previousVeto=!!persisted&&typeof persisted==='object'&&(persisted as Wire).replayVeto===true;
  if(veto||previousVeto){
    const observation=remember(run,{...base,...unconfirmed,...(veto&&decision),
      quotaReplayVeto:true,quota:false,...(validReport&&report&&{report}),
      ...(run.quotaStop?{quotaStopEvidenceUnconfirmed:true}:{quotaOutcomeUnconfirmed:true})});
    if(stopRequestId&&end&&complete&&validReport&&(veto||r.provider===null))vetoedStopClosure.add(observation);
    return observation;
  }
  if(!complete){
    if(!stopRequestId&&r.state==='running'&&validQuota)return remember(run,{...base,...decision,state:'running',quotaStop:true});
    if(r.state==='running'&&!stopRequestId&&!veto&&report===null&&r.provider===null)return remember(run,{...base,state:'running'});
    return remember(run,{...base,...unconfirmed,...decision,...(validReport&&report&&{report}),
      ...(run.quotaStop?{quotaStopEvidenceUnconfirmed:true}:{quotaOutcomeUnconfirmed:veto||!!r.provider})});
  }
  if(!validReport||!veto&&(
    r.provider!==null&&quota.state!=='confirmed'||quota.state==='confirmed'&&report===null&&!validQuota||
    report!==null&&report.quota===true&&!validQuota))
    return remember(run,{...base,...unconfirmed,quotaReplayVeto:true,
      ...(run.quotaStop?{quotaStopEvidenceUnconfirmed:true}:{quotaOutcomeUnconfirmed:true})});
  return remember(run,{...base,...decision,state:'exited',cancelProof:'process_stopped',stopped:true,
    ...(validQuota&&{quotaStopped:true,quotaProof:'process_stopped'}),
    ...(report&&{report})});
}


type Change='terminal.create'|'run.bind'|'run.create'|'worker.stop'|'terminal.close'|'message.send'|'preview.open'|'preview.close'|'model.route'|'repository.create';
interface ChangeContext {
 db:DB;owner:string|null;peer:Peer;pin:Principal;kind:Change;key:string;target:Wire;resource:unknown;
 argv:string[];content:Uint8Array;subject?:Pick<Intent,'taskId'|'runVersion'|'attempt'|'launchToken'>;
 budgetSHA256?:string;
 eligible():boolean;
 admit?():void;
 beforeRetry?():Promise<boolean>;
 validate(result:Wire,proof:Verified):boolean;
}
export function authority(db:DB,owner:string|null):boolean {
  return owner===null?!db.controller()?.owner:authorized(db,owner);
}
export async function conditional(c:ChangeContext){
  const {db,owner,peer,kind,key,target,resource,argv,content,subject}=c;
  const pin={receiverId:c.pin.receiverId,queueScope:c.pin.queueScope,runtimeId:c.pin.runtimeId};
  if(canonical(peer.principal)!==canonical(pin)||db.queueIdentity()!==pin.queueScope)return versionedFailure('foreign-mutation');
  const grantSHA256=canonicalHash([owner,db.queueIdentity()]);
  const args=[...argv],data=Uint8Array.from(content);
  const i=intent(pin,{...subject??{taskId:'coordinator',runVersion:1,attempt:1,launchToken:key},
    operationId:key,dispatchKey:key,grantSHA256,budgetSHA256:c.budgetSHA256??canonicalHash(null)},kind,target,resource,
    {argumentsSHA256:digest(args),contentSHA256:bytesHash(data),contextSHA256:canonicalHash([kind,key,target,resource])});
  const observer=()=>authority(db,owner)&&db.queueIdentity()===i.queueScope;
  const current=()=>observer()&&c.eligible()&&canonicalHash(target)===i.targetSHA256&&canonicalHash(resource)===i.resourceSHA256;
  const r=await operate(db,i,channel(peer,args,data,target),{observer,current,
    ...(c.admit?{onAdmission:(_:Intent,retry:string|undefined)=>{if(retry===undefined)c.admit!()}}:{}),
    ...(c.beforeRetry?{allowRetry:true,beforeRetry:c.beforeRetry}:{}),
    validate:c.validate as (value:unknown,proof:Verified)=>boolean});
  if(r.state!=='applied')return versionedFailure(r.reason,r.state);
  return r.result as Wire;
}
export async function statusOnly(db:DB,owner:string|null,peer:Peer,kind:Change,key:string,validate:(r:Wire,d:Verified)=>boolean){
  const i=originalOperation(db,kind,key);
  if(!i||db.queueIdentity()!==i.queueScope||!authority(db,owner))return null;
  const r=await operate(db,i,channel(peer,[],new Uint8Array(),null),{current:()=>false,
    observer:()=>authority(db,owner)&&db.queueIdentity()===i.queueScope,validate:validate as (value:unknown,proof:Verified)=>boolean},true);
  return r.state==='applied'?r.result as Wire:null;
}
export interface StopFence {
  db:DB;owner:string;eligible():boolean;admit?():void;
}
function stopPacket(run:Bound,key:string,quota:unknown) {
  const b={...workerBinding(run),stopRequestId:key},i=run.receiverIntent;
  const target={...b,receiptId:run.receiverProof.receiptId,dispatchKey:i.dispatchKey,requestSHA256:i.requestSHA256,
    quotaEvidence:quota??null};
  const kind=run.kind==='terminal'?'terminal.close' as const:'worker.stop' as const;
  const argv=kind==='worker.stop'?['orchestration','worker-stop','--dispatch',b.dispatchId]:['terminal','close','--terminal',run.handle];
  return {kind,target,argv,b,resource:['stop',i.dispatchKey]};
}
function matchesStop(run:Bound,key:string,op:Intent){
  const {kind,target,argv,resource}=stopPacket(run,key,(run.quotaStop as Wire|undefined)?.providerEvidence);
  const i=run.receiverIntent;
  return op.kind===kind&&op.dispatchKey===key&&op.operationId===key&&op.queueScope===i.queueScope&&
    op.receiverId===i.receiverId&&op.runtimeId===i.runtimeId&&op.taskId===i.taskId&&op.runVersion===i.runVersion&&
    op.attempt===i.attempt&&op.launchToken===i.launchToken&&op.argumentsSHA256===digest(argv)&&
    op.contentSHA256===bytesHash('')&&op.targetSHA256===canonicalHash(target)&&op.resourceSHA256===canonicalHash(resource)&&
    op.contextSHA256===canonicalHash([kind,key,target,resource])&&op.budgetSHA256===canonicalHash(null);
}
// Recheck the committed request in the parent at IPC handoff. A delayed frame
// has no authority after replacement, a veto or a settled/retired dispatch.
export function currentStop(db:Journal&{queueIdentity():string},task:Wire,i:Intent){
  const run=task.run;
  if(!boundRun(db,run)||!matchesStop(run,i.operationId,i)||task.id!==i.taskId||task.runVersion!==i.runVersion||
    task.attempt!==i.attempt||task.launchToken!==i.launchToken||task.workerId!==run.workerId)return false;
  const quota=run.quotaStop as Wire|undefined;
  if(quota)return task.state==='running'&&quota.requestId===i.operationId&&!quota.replayVeto&&Number(quota.retryAt)>Date.now();
  const stop=task.stopRequest as Wire|undefined;
  return task.state==='cancel_pending'&&task.stopAttempted===true&&stop?.phase==='admitted'&&!stop.frozen&&
    stop.protocol==='dispatch-v2'&&stop.requestId===i.operationId&&task.cancelTarget===cancellationKey(task)&&stop.targetKey===task.cancelTarget;
}
export async function stopBound(fence:StopFence,peer:Peer,run:Bound,key:string,expectedQuota?:unknown){
  const {db,owner}=fence;
  if(!identifier(key)||!boundRun(db,run)||!authority(db,owner))return versionedFailure('stop-grant');
  const i=run.receiverIntent,{kind,target,argv,b,resource}=stopPacket(run,key,expectedQuota);
  const preflight=async()=>{
    if(!boundRun(db,run)||!authority(db,owner)||!fence.eligible())return false;
    const before=await inspectRun(peer,run);
    return isObservation(run,before)&&before.state==='running'&&fence.eligible()&&
      (expectedQuota===undefined||('providerEvidence' in before&&before.quotaStop===true&&canonical(before.providerEvidence)===canonical(expectedQuota)));
  };
  if(!await preflight())return versionedFailure('stop-preflight');
  return conditional({db,owner,peer,pin:i,kind,key,target,resource,argv,content:new Uint8Array(),
    subject:{taskId:i.taskId,runVersion:i.runVersion,attempt:i.attempt,launchToken:i.launchToken},
    ...(fence.admit?{admit:fence.admit,beforeRetry:preflight}:{}),
    eligible:()=>fence.eligible()&&boundRun(db,run)&&
      (expectedQuota===undefined||Number((expectedQuota as Wire).retryAt)>Date.now()),
    validate:r=>stopped(b,r)});
}

type ReadOrigin={db:DB;owner:string;peer:Peer;key:string|undefined;op:Intent|null;end:Wire|null};
const origins=new WeakMap<object,ReadOrigin>();
export function currentObservation(db:DB,owner:string|undefined,run:unknown,value:unknown,key?:string){
  const source=origins.get(value as object);
  if(!source||source.db!==db||source.owner!==owner||source.key!==key||
     !boundRun(db,run)||!isObservation(run,value)||!authority(db,owner))return false;
  const i=run.receiverIntent;
  if(canonical(source.peer.principal)!==canonical({receiverId:i.receiverId,runtimeId:i.runtimeId,queueScope:i.queueScope}))return false;
  if(key===undefined)return true;
  const {op,end}=source;
  return !!op&&!!end&&matchesStop(run,key,op)&&provenOperation(db,op,end)&&
    Number((value as Wire).receiverRevision)>=Number(operationRecord(db,op).revision);
}

export function confirmedVetoedStop(db:DB,owner:string|undefined,run:unknown,value:object,key:string){
  return identifier(key)&&vetoedStopClosure.has(value)&&currentObservation(db,owner,run,value,key);
}
export async function observeBound(db:DB,owner:string,peer:Peer,run:Bound,key?:string){
  const current=()=>authority(db,owner)&&boundRun(db,run);
  if(!current())return unconfirmed;
  let end:Wire|null=null,op:Intent|null=null;
  if(key!==undefined){
    if(!identifier(key))return unconfirmed;
    const kind=run.kind==='terminal'?'terminal.close':'worker.stop';
    op=originalOperation(db,kind,key);
    if(op&&matchesStop(run,key,op)){
      end=await statusOnly(db,owner,peer,kind,key,r=>stopped({...workerBinding(run),stopRequestId:key},r));
    }
    if(!current())return unconfirmed;
  }
  const revision=op&&end?operationRecord(db,op).revision:undefined;
  const result=await inspectRun(peer,run,key,end&&revision?{result:end,revision}:undefined);
  if(!current())return unconfirmed;
  if(isObservation(run,result)){
    origins.set(result,{db,owner,peer,key,op,end});
    if(result.state==='exited'&&!currentObservation(db,owner,run,result,key))return unconfirmed;
  }
  if(key&&!end&&isObservation(run,result)){
    const {runtimeId,runId,dispatchId,workerId,sessionId,taskId,version,attempt,receiverRevision,report,
      quotaReplayVeto,providerRejected,detail}=result as Wire;
    return remember(run,{runtimeId,runId,dispatchId,workerId,sessionId,taskId,version,attempt,receiverRevision,
      ...unconfirmed,quotaStopEvidenceUnconfirmed:true,
      ...(report?{report}:{}),...(quotaReplayVeto===true&&{quotaReplayVeto:true,quota:false}),
      ...(providerRejected===true&&{providerRejected:true,detail})});
  }
  return result;
}
