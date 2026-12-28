// Authoritative V2 wire values. No runtime, identity, grant or capability is
// inferred from a version number, an error code or a local correlation id.
import {createHash} from 'node:crypto';
import {providerRefusalText} from './control-flow.mjs';

export const CONTRACT='orca.contract/v2' as const;
export const ENVELOPE='receiver-envelope/v2' as const;
export const APPROVAL='approval-card/v2' as const;
export const NODE_LEASE='node-lease/v2' as const;
export const MOBILE_QUEUE='mobile-queue/v2' as const;
export const kinds=['agent.launch','worker.start','worker.stop','terminal.close','terminal.create',
  'run.create','run.bind','message.send','preview.open','preview.close','model.route','repository.create'] as const;
export type OperationKind=typeof kinds[number];
type Dict=Record<string,unknown>;
export type Principal=Readonly<{receiverId:string;queueScope:string;runtimeId:string}>;
export type Subject=Readonly<{taskId:string;runVersion:number;attempt:number;launchToken:string;
  operationId:string;dispatchKey:string;grantSHA256:string;budgetSHA256:string}>;
export type Fingerprint=Readonly<{argumentsSHA256:string;contentSHA256:string;contextSHA256:string}>;
export type Intent=Principal & Subject & Fingerprint & Readonly<{protocol:typeof ENVELOPE;kind:OperationKind;
  targetSHA256:string;resourceSHA256:string;requestSHA256:string}>;
export type Decision=
  |{state:'unknown';reason:string}
  |{state:'refused';detail:string}
  |{state:'not-started';requestId:string;revision:number}
  |{state:'applied';requestId:string;revision:number;receiptId:string;resultSHA256:string};
export type Admission=
  |{state:'read-only';reason:string}
  |{state:'authorized';runtimeId:string;receiverId:string;queueScope:string;kind:OperationKind;targetSHA256:string};

export const isHash=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const identifier=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(value);
const pos=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
function record(value:unknown):value is Dict {
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
}
function exact(value:unknown,keys:readonly string[]):value is Dict {
  return record(value)&&Reflect.ownKeys(value).length===keys.length&&keys.every(k=>{
    const d=Object.getOwnPropertyDescriptor(value,k);
    return d?.enumerable&&'value' in d;
  });
}
// Accept the JSON subset with unambiguous byte encoding only. Reject sparse
// lists, implicit omission, symbols and accessors instead of hashing a projection.
export function canonical(value:unknown):string {
  let budget=8192;
  function visit(v:unknown,depth:number):string{
    if(depth>32||--budget<0)throw Error('Envelope exceeds shape limit');
    if(v===null||typeof v==='boolean'||typeof v==='string')return JSON.stringify(v);
    if(typeof v==='number'&&Number.isSafeInteger(v)&&!Object.is(v,-0))return String(v);
    if(Array.isArray(v)&&Object.getPrototypeOf(v)===Array.prototype&&v.length<=budget&&Reflect.ownKeys(v).length===v.length+1){
      const entries=[];
      for(let i=0;i<v.length;i++){
        const d=Object.getOwnPropertyDescriptor(v,String(i));
        if(!d?.enumerable||!('value' in d))throw Error('Invalid list');
        entries.push(visit(d.value,depth+1));
      }
      return '['+entries.join(',')+']';
    }
    if(record(v)){
      const keys=Object.keys(v).sort();
      if(exact(v,keys))return '{'+keys.map(k=>JSON.stringify(k)+':'+visit(v[k],depth+1)).join(',')+'}';
    }
    throw Error('Noncanonical envelope');
  }
  return visit(value,0);
}
export const bytesHash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
export const canonicalHash=(value:unknown)=>bytesHash(canonical(value));
const pins=['receiverId','queueScope','runtimeId'] as const;
const hexFields=['targetSHA256','resourceSHA256','grantSHA256','budgetSHA256','argumentsSHA256','contentSHA256','contextSHA256'] as const;
const keys=[...pins,...hexFields,'protocol','kind','taskId','runVersion','attempt','launchToken','operationId','dispatchKey','requestSHA256'];
export function validIntent(x:unknown):x is Intent {
  if(!exact(x,keys)||x.protocol!==ENVELOPE||!kinds.some(k=>k===x.kind)||
    !pins.every(k=>identifier(x[k]))||!hexFields.every(k=>isHash(x[k]))||
    ![x.taskId,x.operationId,x.dispatchKey,x.launchToken].every(identifier)||!pos(x.attempt)||!pos(x.runVersion))return false;
  const {requestSHA256,...body}=x;
  return requestSHA256===canonicalHash(body);
}
export function intent(principal:Principal,subject:Subject,kind:OperationKind,target:unknown,resource:unknown,input:Fingerprint):Intent{
  const body={protocol:ENVELOPE,...principal,...subject,kind,...input,targetSHA256:canonicalHash(target),resourceSHA256:canonicalHash(resource)} as const;
  const result={...body,requestSHA256:canonicalHash(body)};
  if(!validIntent(result))throw Error('原执行身份或摘要不完整。');
  return Object.freeze(result);
}
export function capability(expected:Intent,wire:unknown):Admission {
  const closed:Admission={state:'read-only',reason:'缺少受信的同代接收端条件写入和原操作查询能力。'};
  if(!validIntent(expected)||!exact(wire,['protocol',...pins,'kind','targetSHA256','conditional','durableKey','operationStatus'])||
      wire.protocol!==CONTRACT||!pins.every(k=>wire[k]===expected[k])||wire.kind!==expected.kind||
      wire.targetSHA256!==expected.targetSHA256||wire.conditional!==true||wire.durableKey!==true||wire.operationStatus!==true)return closed;
  return {state:'authorized',receiverId:expected.receiverId,queueScope:expected.queueScope,
    runtimeId:expected.runtimeId,kind:expected.kind,targetSHA256:expected.targetSHA256};
}

const vetoCode=/^(?:blocked|refus(?:al|ed)|safety|prohibited[_ -]?content|content[_ -]?(?:filter(?:ed)?|policy|safety)|safety[_ -]?(?:refusal|policy|blocked)|policy[_ -]?(?:violation|blocked)|no[_ -]?replay)$/i;
const hidden='提供方或接收端拒绝继续，保留原操作待核对。';
// An explicit veto wins over a sibling quota or retry field. Never turn a
// free-form model reply into an authorization or a typed quota result.
export function rejection(value:unknown,secret?:string):string|undefined{
  let budget=512;
  const seen=new Set<unknown>();
  function scan(v:unknown,depth:number):string|undefined{
    if(--budget<0||depth>12)return hidden;
    if(v==null||typeof v!=='object')return;
    if(seen.has(v))return hidden;
    seen.add(v);
    if(Array.isArray(v)){
      for(const item of v){const found=scan(item,depth+1);if(found)return found}
    }else if(record(v)){
      for(const [k,x]of Object.entries(v)){
        const key=k.replaceAll('_','').toLowerCase();
        const typed=['kind','code','type','finishreason','reason','status','blockreason'].includes(key)&&typeof x==='string'&&vetoCode.test(x);
        const refused=['refusal','blocked','noreplay','replaydenied','replayveto'].includes(key)&&x!=null&&x!==false&&x!=='';
        if(typed||refused||key==='retrysafe'&&x===false){
          const text=typeof v.refusal==='string'?v.refusal:typeof v.message==='string'?v.message:typeof v.detail==='string'?v.detail:typed&&typeof v.text==='string'?v.text:null;
          return providerRefusalText(text,true,secret)??hidden;
        }
        if((key==='message'||key==='detail'||key==='reason'||key==='instructions')&&typeof x==='string'){
          const match=providerRefusalText(x,false,secret);if(match)return match;
        }
      }
      for(const x of Object.values(v)){const found=scan(x,depth+1);if(found)return found}
    }else return hidden;
    seen.delete(v);
    return;
  }
  return scan(value,0);
}
const unknown=(reason:string):Decision=>({state:'unknown',reason});
export function classify(expected:Intent,wire:unknown,requestId?:string,minimumRevision=1):Decision{
  try{
    if(!validIntent(expected)||!record(wire))return unknown('missing-receipt');
    canonical(wire);
    if(!validIntent(wire.intent)||canonical(wire.intent)!==canonical(expected))return unknown('identity');
    if(!identifier(wire.requestId)||[expected.operationId,expected.dispatchKey,expected.launchToken].includes(wire.requestId)||
       (requestId!==undefined&&wire.requestId!==requestId)||!pos(wire.revision))
      return unknown('request-or-revision');
    if(!pos(minimumRevision)||wire.revision<minimumRevision)return unknown('stale-revision');
    const refusal=rejection(wire);
    if(refusal)return {state:'refused',detail:refusal};
    const base=['intent','state','requestId','revision'];
    if(wire.state==='not-started'&&exact(wire,[...base,'retrySafe','executionStarted','objectExists','effects'])&&
       wire.retrySafe===true&&wire.executionStarted===false&&wire.objectExists===false&&wire.effects===0)
      return {state:'not-started',requestId:wire.requestId,revision:wire.revision};
    if(wire.state==='applied'&&exact(wire,[...base,'receiptId','resultSHA256','effects'])&&wire.effects===1&&
       identifier(wire.receiptId)&&![wire.requestId,expected.operationId,expected.dispatchKey,expected.launchToken].includes(wire.receiptId)&&isHash(wire.resultSHA256))
      return {state:'applied',requestId:wire.requestId,receiptId:wire.receiptId,revision:wire.revision,resultSHA256:wire.resultSHA256};
    return unknown('incomplete-or-conflicting');
  }catch{return unknown('malformed')}
}
export function matchingReadback(expected:Intent,ack:unknown,history:unknown,result:unknown):Decision{
  const a=classify(expected,ack);
  if(a.state==='refused')return a;
  if(a.state==='unknown')return a;
  const b=classify(expected,history,a.requestId,a.revision);
  if(b.state==='refused')return b;
  if(a.state!=='applied'||b.state!=='applied'||a.requestId!==b.requestId||a.receiptId!==b.receiptId||
    b.revision<a.revision||a.resultSHA256!==b.resultSHA256)return unknown('unconfirmed-original-history');
  try {if(canonicalHash(result)===b.resultSHA256)return b}catch{/* malformed result */}
  return unknown('result-content');
}

export interface Binding {
  runtimeId:string;runId:string;dispatchId:string;workerId:string;sessionId:string;stopRequestId:string;
}
export function stopped(original:Binding,value:unknown):boolean{
  const fields=['runtimeId','runId','dispatchId','workerId','sessionId','stopRequestId'] as const;
  if(!exact(value,[...fields,'stage','lastError','helpers','helpersComplete'])||
     !fields.every(k=>identifier(original[k])&&value[k]===original[k])||
     value.stage!=='process_stopped'||value.lastError!==null||value.helpersComplete!==true||!Array.isArray(value.helpers))return false;
  const ids=new Set<string>();
  for(const h of value.helpers){
    if(!exact(h,['id','outcome','lastError'])||!identifier(h.id)||ids.has(h.id)||h.lastError!==null||
       typeof h.outcome!=='string'||!['stopped','exited','already_stopped','not_started'].includes(h.outcome))return false;
    ids.add(h.id);
  }
  return true;
}
export interface Route {
  provider:string;model:string;modelVersion:string;endpointSHA256:string;operationId:string;
  turnId:string;sessionId:string;runtimeId:string;queueScope:string;
}
export type QuotaEvidence=
 |{state:'unknown'}
 |{state:'refused';detail:string}
 |{state:'confirmed';provider:string;requestId:string;retryAt:number;usage:number};
export function quotaEvidence(route:Route,wire:unknown,secret?:string):QuotaEvidence{
  const fields=['provider','model','modelVersion','endpointSHA256','operationId','turnId','sessionId','runtimeId','queueScope'] as const;
  if(!record(wire)||!fields.every(k=>wire[k]===route[k]&&(k==='endpointSHA256'?isHash(route[k]):identifier(route[k]))))return {state:'unknown'};
  const detail=rejection(wire,secret);
  if(detail)return {state:'refused',detail};
  if(!exact(wire,[...fields,'protocol','providerRequestId','usage','resetAt','at','kind','source','turnClosed'])||
    wire.protocol!==ENVELOPE||wire.kind!=='quota'||wire.source!=='provider-operation-history'||wire.turnClosed!==true||
    !identifier(wire.providerRequestId)||[route.operationId,route.turnId,route.sessionId].includes(wire.providerRequestId)||!pos(wire.at)||!pos(wire.resetAt)||wire.resetAt<=wire.at||
    typeof wire.usage!=='number'||!Number.isSafeInteger(wire.usage)||wire.usage<0)return {state:'unknown'};
  return {state:'confirmed',provider:route.provider,requestId:wire.providerRequestId,retryAt:wire.resetAt,usage:wire.usage};
}

type AuthorityStatus='valid'|'expired'|'revoked'|'unconfirmed';
type ExecutionStatus='notAdmitted'|'unknown'|'observed'|'verifiedClosed';
export interface CardStatus {authorityStatus:AuthorityStatus;executionStatus:ExecutionStatus;canApprove:boolean;canExecute:boolean;reason:string}
export function cardStatus(input:{scoped:boolean;scopeMatches:boolean;expired:boolean;revoked:boolean;
  ledger:'unverified'|'prepared'|'admitted'|'observed'|'closed';status:string}):CardStatus{
  const authorityStatus:AuthorityStatus=!input.scoped||input.ledger==='unverified'?'unconfirmed':
    input.revoked?'revoked':input.expired||!input.scopeMatches?'expired':'valid';
  const executionStatus:ExecutionStatus=input.ledger==='prepared'?'notAdmitted':
    input.ledger==='closed'?'verifiedClosed':input.ledger==='observed'?'observed':'unknown';
  const enabled=authorityStatus==='valid'&&executionStatus==='notAdmitted';
  const reason=authorityStatus==='unconfirmed'?'原授权或步骤账无法核实，禁止执行，请只读核对。':
    executionStatus==='unknown'?'执行结果待核对，禁止再次执行。':
    executionStatus==='observed'?'已观察到原目标，不能据此认定执行来源。':
    executionStatus==='verifiedClosed'?'原操作已闭合。':
    authorityStatus==='expired'?'审批已过期或策略、目标已变，禁止执行。':
    authorityStatus==='revoked'?'原授权已撤销或任务已暂停，禁止执行。':'';
  return {authorityStatus,executionStatus,canApprove:enabled&&input.status==='pending',
    canExecute:enabled&&input.status==='approved',reason};
}
