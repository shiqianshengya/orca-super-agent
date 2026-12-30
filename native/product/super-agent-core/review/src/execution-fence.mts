// Generated runtime. Edit review/src/execution-fence.mts, then run npm --prefix review run build.
import type {StatementSync} from 'node:sqlite';
import {digest} from './policy-decisions.mjs';
import {intent as buildIntent,canonical,canonicalHash,CONTRACT,validIntent,type Decision,type Intent,type Principal} from './contract-v2.mjs';
import {hasLaunchIntent,matchingOperation,operate,originalOperation,operationRecord,type Journal,type Receiver} from './operation-journal.mjs';

interface Db {
  statement(sql:string):StatementSync;
  queueIdentity?():string;
  transaction<T>(run:()=>T):T;
}

export interface LaunchEnvelopeProof {
  field:'operationId'|'requestId';
  argumentsSHA256:string;
  contentSHA256:string;
  contextSHA256:string;
  runtimeId:string|null;
  requestSHA256:string;
}
export interface LaunchReplayProof extends LaunchEnvelopeProof {
  receiverId:string;
  retryArgumentsSHA256:string;
  retrySafe:true;
  executionStarted:false;
}

interface NativeAdmission {
  port:Receiver<unknown>;
  pin:Principal;
  kind:'worker.start'|'agent.launch';
  resource:unknown;target:unknown;
  snapshot():LaunchEnvelopeProof;
  validate(result:unknown,proof:Extract<Decision,{state:'applied'}>):boolean;
}
export function versionedFailure(reason:string,state='unknown',correlation?:{
  operationId:string;dispatchKey:string;requestId:string|undefined;bindingRejected:boolean
}):never {
  const rejected=correlation?.bindingRejected===true;
  const detail=state==='refused'?reason:rejected?'接收端确认原请求未执行，协调者未绑定到该 Run。请核对原绑定。':
    '缺少原接收端证明，已停止外部写入，仅可核对原操作。';
  throw Object.assign(Error(detail),{code:'receiver_v2_'+state,uncertain:!rejected,reason,...correlation,
    ...(rejected&&{executionStarted:false}),providerRefusal:state==='refused',replayDenied:true,nativeMutation:true,quota:false});
}
// Only repair a missing projection. The hash of the restored run must match
// the original committed result and the local dispatch must still be open.
export function recoverRuntime(db:Db&Journal,task:Launch,run:Record<string,unknown>,pin?:Principal){
  try {
    const i=run.receiverIntent;
    if(!pin||run.contract!==CONTRACT||Object.hasOwn(run,'runtimeId')||!validIntent(i)||
       pin.receiverId!==i.receiverId||pin.queueScope!==i.queueScope||pin.runtimeId!==i.runtimeId||
       task.state!=='running'||task.version!==task.runVersion||task.worktreePath!==run.worktreePath||
       !verifiedNativeReceipt(db,task,{...run,runtimeId:i.runtimeId},true))return;
    const row=db.statement('SELECT intent,receipt FROM dispatch_audit WHERE task_id=? AND version=? AND attempt=? AND usage IS NULL')
      .get(task.id,task.runVersion!,task.attempt);
    if(typeof row?.intent!=='string'||typeof row.receipt!=='string')return;
    const a=JSON.parse(row.intent),r=JSON.parse(row.receipt);
    if(a.dispatchKey===i.dispatchKey&&a.operationId===i.operationId&&a.attempt===task.attempt&&a.version===task.runVersion&&
       r.sessionId===run.sessionId&&r.dispatchId===run.dispatchId&&r.worktreeId===run.worktreeId&&r.worktreePath===run.worktreePath)
      return i.runtimeId;
  }catch{/* No inferred identity from a live response or an incomplete journal. */}
}
export function verifiedNativeReceipt(db:Db&Partial<Journal>,task:Launch,run:Record<string,unknown>,required=false):boolean {
  try{
    const key='launch-original:'+digest([task.id,task.runVersion!,task.attempt]);
    const row=db.statement('SELECT task_id,kind,payload FROM events WHERE dedupe=?').get(key);
    const event=row&&typeof row.payload==='string'?JSON.parse(row.payload):null;
    const {receiverIntent:i,receiverProof,contract,...result}=run;
    if(!required&&!event?.receiverIntent&&!event?.contract&&contract==null&&i==null)
      return !hasLaunchIntent(db as Journal,task.id,task.runVersion!,task.attempt);
    return Boolean(contract===CONTRACT&&event?.contract===CONTRACT&&row?.task_id===task.id&&row.kind==='launch_request_admitted'&&
      validIntent(i)&&canonical(event.receiverIntent)===canonical(i)&&i.queueScope===db.queueIdentity?.()&&
      i.taskId===task.id&&i.runVersion===task.runVersion&&i.attempt===task.attempt&&i.launchToken===task.launchToken&&
      i.runtimeId===run.runtimeId&&i.dispatchKey===event.dispatchKey&&i.operationId===event.operationId&&
      run.workerId===task.workerId&&(!task.worktreeId||run.worktreeId===task.worktreeId.replace(/^id:/,''))&&
      matchingOperation(db as Journal,i,result,receiverProof));
  }catch{return false}
}

export interface LaunchAdmission {
  native?(options:NativeAdmission):Promise<Record<string,unknown>>;
  <T>(send:()=>T):T;
  initial?<T>(proof:LaunchEnvelopeProof,send:()=>T):T;
  replay?<T>(proof:LaunchReplayProof,send:()=>T):T;
}
export const launchEnvelopeDigest=(field:unknown,args:unknown,content:unknown,context:unknown,runtime:unknown):string=>digest([field,args,content,context,runtime]);
function envelopeValid(proof:LaunchEnvelopeProof):boolean {
  const hex=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  return !!proof&&(proof.field==='operationId'||proof.field==='requestId')&&
    [proof.argumentsSHA256,proof.contentSHA256,proof.contextSHA256,proof.requestSHA256].every(hex)&&
    (proof.runtimeId===null||typeof proof.runtimeId==='string'&&!!proof.runtimeId.trim()&&!/[\x00-\x1f\x7f]/.test(proof.runtimeId))&&
    proof.requestSHA256===launchEnvelopeDigest(proof.field,proof.argumentsSHA256,proof.contentSHA256,proof.contextSHA256,proof.runtimeId);
}
interface Launch {
  id:string;
  state:string;
  version:number;
  runVersion?:number|undefined;
  attempt:number;
  launchToken?:string|undefined;
  run?:unknown;
  workerId?:string|undefined;worktreeId?:string|undefined;worktreePath?:string|undefined;phase?:string|null|undefined;
  goal?:string|undefined;constraints?:unknown;acceptance?:unknown;instructions?:unknown;model?:string|undefined;effort?:string|undefined;
}

export interface LaunchRecoveryPin extends LaunchEnvelopeProof {
  contract?:typeof CONTRACT;
  receiverIntent?:Intent;
  taskId:string;
  version:number;
  attempt:number;
  launchToken:string;
  operationId:string;
  dispatchKey:string;
  runtimeId:string;
}

export type LaunchRecoveryState=
  |{kind:'absent'}
  |{kind:'unverified'}
  |{kind:'pinned';pin:LaunchRecoveryPin};

// A persisted native admission is never a generic-executor fallback. Both
// direct operationId and supervised requestId envelopes pin the original
// generation; an invalid record remains unverified rather than "absent".
export function launchRecoveryState(db:Db,task:Launch & {launchUncertain?:boolean|undefined}):LaunchRecoveryState {
  const absent:LaunchRecoveryState={kind:'absent'},unverified:LaunchRecoveryState={kind:'unverified'};
  const {id,runVersion,attempt,launchToken}=task;
  if(!Number.isSafeInteger(runVersion)||!Number.isSafeInteger(attempt)||!launchToken){
    return db.statement("SELECT 1 FROM events WHERE task_id=? AND kind IN ('launch_request_admitted','receiver_operation_v2') LIMIT 1").get(id)?unverified:absent;
  }
  const key='launch-original:'+digest([id,runVersion!,attempt]);
  const events=db.statement("SELECT task_id,kind,dedupe,payload FROM events WHERE dedupe=? OR (task_id=? AND kind='launch_request_admitted' AND CASE WHEN json_valid(payload) THEN ((json_extract(payload,'$.version')=? AND json_extract(payload,'$.attempt')=?) OR json_extract(payload,'$.launchToken')=?) ELSE 1 END)")
    .all(key,id,runVersion!,attempt,launchToken);
  if(!events.length){
    try{return hasLaunchIntent(db as Journal,id,runVersion!,attempt)?unverified:absent}catch{return unverified}
  }
  const event=events[0];
  if(events.length!==1||!task.launchUncertain||event?.kind!=='launch_request_admitted'||event.task_id!==id||event.dedupe!==key||typeof event.payload!=='string')return unverified;
  const row=db.statement('SELECT intent,receipt,usage FROM dispatch_audit WHERE task_id=? AND version=? AND attempt=?').get(id,runVersion!,attempt);
  if(!row||typeof row.intent!=='string'||row.receipt!==null||row.usage!==null)return unverified;
  try{
    const intent=JSON.parse(row.intent),proof=JSON.parse(event.payload) as LaunchRecoveryPin;
    if(!envelopeValid(proof)||!proof.runtimeId||
       proof.taskId!==id||proof.version!==runVersion||proof.attempt!==attempt||proof.launchToken!==launchToken||
       intent.version!==runVersion||intent.attempt!==attempt||
       typeof intent.operationId!=='string'||!intent.operationId||typeof intent.dispatchKey!=='string'||!intent.dispatchKey||
       proof.operationId!==intent.operationId||proof.dispatchKey!==intent.dispatchKey)return unverified;
    if(proof.contract!==undefined||proof.receiverIntent!==undefined||hasLaunchIntent(db as Journal,id,runVersion!,attempt)){
      const i=proof.receiverIntent;
      if(proof.contract!==CONTRACT||!validIntent(i)||db.queueIdentity?.()!==i.queueScope||
         i.runtimeId!==proof.runtimeId||i.taskId!==id||i.runVersion!==runVersion||i.attempt!==attempt||
         i.operationId!==proof.operationId||i.dispatchKey!==proof.dispatchKey||i.launchToken!==launchToken||
         i.kind!==(proof.field==='requestId'?'worker.start':'agent.launch')||
         i.argumentsSHA256!==proof.argumentsSHA256||i.contentSHA256!==proof.contentSHA256||i.contextSHA256!==proof.contextSHA256||
         canonical(originalOperation(db as Journal,i.kind,i.dispatchKey))!==canonical(i))return unverified;
    }
    return {kind:'pinned',pin:proof};
  }catch{return unverified}
}

export function launchRecoveryPin(db:Db,task:Launch & {launchUncertain?:boolean|undefined}):LaunchRecoveryPin|null {
  const state=launchRecoveryState(db,task);
  return state.kind==='pinned'?state.pin:null;
}

export function authorized(db:Db, owner:string|undefined):boolean {
  if(!owner)return false;
  return !!db.statement(`SELECT 1 FROM controller c JOIN controller_grant g ON c.owner=g.controller
    WHERE c.owner=? AND c.pid=? AND (g.supervisor IS NULL OR EXISTS(
      SELECT 1 FROM watchdog_owner w WHERE w.owner=g.supervisor AND w.pid=g.parent))`).get(owner,process.pid);
}

// Called inside acquire's ticket consumption transaction. Manual controllers have no supervisor.
export function bindController(db:Db,owner:string,supervised:boolean):void {
  if(supervised){
    db.statement(`INSERT OR REPLACE INTO controller_grant
      SELECT 1,?,owner,pid FROM watchdog_owner WHERE pid=?`).run(owner,process.ppid);
  }else{
    db.statement('INSERT OR REPLACE INTO controller_grant VALUES(1,?,NULL,NULL)').run(owner);
  }
  if(!authorized(db,owner))throw Error('Missing controller grant');
}

// Serialize synchronous transport admission with a change of authority. NEVER await a remote
// result with the write lock held. An admitted request may still commit after hand-off.
export function issueUnderGrant<T>(db:Db,owner:string|undefined,eligible:()=>boolean,issue:()=>T):T {
  return db.transaction(()=>{
    if(!authorized(db,owner)||!eligible())throw Error('派工授权或任务轮次已失效，停止新请求，保留原现场。');
    return {pending:issue()};
  }).pending;
}

export function issueForLaunch(db:Db & {get(id:string):Launch;pausedBy?(task:Launch):unknown;event(id:string,kind:string,payload:unknown,dedupe:string):number|bigint},owner:string|undefined,task:Launch,budgeted=false):LaunchAdmission {
  const {id,runVersion,attempt,launchToken}=task;
  const journalKey=digest([id,runVersion!,attempt]);
  const critical=(r:Launch)=>digest([r.id,r.workerId,r.worktreeId,r.worktreePath,r.phase,r.model,r.effort,
    r.goal,r.constraints,r.acceptance,r.instructions]);
  const taskPin=critical(task);
  const eligible=()=>{
    const current=db.get(id);
    return current.state==='launching' && !current.run && current.attempt===attempt &&
      current.runVersion===runVersion && current.version===runVersion && current.launchToken===launchToken && !db.pausedBy?.(current);
  };
  const originalIntent=()=>{
    if(!authorized(db,owner)||!eligible())throw Error('发送授权或原派工已经失效。');
    const row=db.statement('SELECT intent,receipt,usage FROM dispatch_audit WHERE task_id=? AND version=? AND attempt=?').get(id,runVersion!,attempt);
    if(!row||typeof row.intent!=='string'||row.receipt!==null||row.usage!==null)throw Error('没有未结算的原始持久派工意图。');
    const intent=JSON.parse(row.intent);
    if(intent.version!==runVersion||intent.attempt!==attempt||
      typeof intent.operationId!=='string'||!intent.operationId||
      typeof intent.dispatchKey!=='string'||!intent.dispatchKey)throw Error('原派工意图身份不完整。');
    return {taskId:id,version:runVersion!,attempt,launchToken:launchToken!,operationId:intent.operationId,dispatchKey:intent.dispatchKey};
  };
  const gate:LaunchAdmission=<T,>(issue:()=>T):T=>issueUnderGrant(db,owner,eligible,issue);
  gate.initial=<T,>(proof:LaunchEnvelopeProof,send:()=>T):T=>{
    if(!envelopeValid(proof))throw Error('原派工请求内容证明不完整。');
    db.transaction(()=>{
      const identity=originalIntent(),payload={...identity,field:proof.field,argumentsSHA256:proof.argumentsSHA256,contentSHA256:proof.contentSHA256,contextSHA256:proof.contextSHA256,runtimeId:proof.runtimeId,requestSHA256:proof.requestSHA256};
      if(Number(db.event(id,'launch_request_admitted',payload,'launch-original:'+journalKey))!==1)
        throw Error('原派工发送已登记，禁止再次发送。');
    });
    return gate(send);
  };
  gate.replay=<T,>(proof:LaunchReplayProof,send:()=>T):T=>{
    if(!envelopeValid(proof)||!proof.runtimeId||proof.executionStarted!==false||proof.retrySafe!==true||
      typeof proof.receiverId!=='string'||!proof.receiverId||proof.receiverId.startsWith('-')||
      /[\s\x00-\x1f\x7f]/.test(proof.receiverId)||
      typeof proof.retryArgumentsSHA256!=='string'||!(/^[0-9a-f]{64}$/.test(proof.retryArgumentsSHA256)))
      throw Error('原派工未执行证明不完整。');
    // Before permitting a replay, match the exact envelope admitted *before*
    // the original request, including bytes and contextual identity. A legacy
    // operation without this journal record cannot be guessed/replayed.
    db.transaction(()=>{
      const identity=originalIntent();
      const original=db.statement('SELECT payload FROM events WHERE dedupe=? AND kind=? AND task_id=?').get('launch-original:'+journalKey,'launch_request_admitted',id);
      if(!original||typeof original.payload!=='string')throw Error('缺少原派工发送前的持久内容证明。');
      const recorded=JSON.parse(original.payload);
      for(const [k,v] of Object.entries(identity))if(recorded[k]!==v)throw Error('原持久派工身份已变化。');
      for(const k of ['field','argumentsSHA256','contentSHA256','contextSHA256','runtimeId','requestSHA256'] as const)
        if(recorded[k]!==proof[k])throw Error('原派工请求内容或上下文已变化。');
      const event={...identity,field:proof.field,argumentsSHA256:proof.argumentsSHA256,contentSHA256:proof.contentSHA256,contextSHA256:proof.contextSHA256,runtimeId:proof.runtimeId,requestSHA256:proof.requestSHA256,receiverId:proof.receiverId,retryArgumentsSHA256:proof.retryArgumentsSHA256,retrySafe:true,executionStarted:false};
      if(Number(db.event(id,'launch_replay_admitted',event,'launch-replay:'+journalKey))!==1)
        throw Error('原派工重放已经登记，禁止再次发送。');
    });
    return gate(send);
  };

  gate.native=async options=>{
    const {port,snapshot,kind,resource,target,validate}=options;
    const pin={receiverId:options.pin.receiverId,queueScope:options.pin.queueScope,runtimeId:options.pin.runtimeId};
    const proof=snapshot();
    if(!envelopeValid(proof)||!proof.runtimeId||!port||proof.runtimeId!==pin.runtimeId||canonical(port.principal)!==canonical(pin)||
       db.queueIdentity?.()!==pin.queueScope)return versionedFailure('receiver-or-scope');
    const budget=()=>{
      const rows=db.statement("SELECT payload FROM events WHERE task_id=? AND kind='budget_reserved' AND json_extract(payload,'$.dispatchKey')=?")
        .all(id,identity.dispatchKey);
      if(rows.length>1||budgeted&&rows.length!==1)throw Error('模型预算与原派工不匹配。');
      return canonicalHash(rows.map(r=>r.payload));
    };
    const serializedIntent=()=>{
      const row=db.statement('SELECT intent FROM dispatch_audit WHERE task_id=? AND version=? AND attempt=?').get(id,runVersion!,attempt);
      if(typeof row?.intent!=='string')return versionedFailure('missing-dispatch');
      const saved=JSON.parse(row.intent);
      const current=db.get(id);
      if(!saved.workerId||saved.workerId!==current.workerId||saved.worktreeId!==current.worktreeId||
         (saved.worktreePath??null)!==(current.worktreePath??null)||
         (saved.phase!==undefined&&saved.phase!==current.phase)||
         (saved.criteriaHash!==undefined&&saved.criteriaHash!==digest([current.goal,current.constraints,current.acceptance,current.instructions])))
        return versionedFailure('changed-dispatch');
      return row.intent;
    };
    const identity=db.transaction(originalIntent);
    const initial=serializedIntent(),reserved=budget();
    const i=buildIntent(pin,{taskId:id,runVersion:runVersion!,attempt,launchToken:launchToken!,
      operationId:identity.operationId,dispatchKey:identity.dispatchKey,grantSHA256:canonicalHash(owner),budgetSHA256:reserved},
      kind,target,resource,{argumentsSHA256:proof.argumentsSHA256,contentSHA256:proof.contentSHA256,contextSHA256:proof.contextSHA256});
    const observer=()=>authorized(db,owner)&&db.queueIdentity?.()===i.queueScope;
    const current=()=>observer()&&eligible()&&canonical(originalIntent())===canonical(identity)&&
      critical(db.get(id))===taskPin&&serializedIntent()===initial&&
      budget()===reserved&&canonical(snapshot())===canonical(proof);
    const binding=target as {runId?:unknown;coordinator?:unknown};
    const result=await operate(db,i,port,{current,observer,validate,allowRetry:true,
      ...(kind==='worker.start'&&typeof binding.runId==='string'&&typeof binding.coordinator==='string'&&
        {coordinator:{runId:binding.runId,handle:binding.coordinator}}),
      onAdmission:(_,retry)=>{
        const payload={...identity,...proof,contract:CONTRACT,receiverIntent:i};
        const claim=retry===undefined
          ?db.event(id,'launch_request_admitted',payload,'launch-original:'+journalKey)
          :db.event(id,'launch_replay_admitted',{...payload,receiverId:retry,executionStarted:false,retrySafe:true},
             'launch-replay:'+journalKey);
        if(Number(claim)!==1)throw Error('原外部派工已有发送登记。');
      }});
    if(result.state!=='applied'){
      const record=observer()&&originalOperation(db,i.kind,i.dispatchKey)?operationRecord(db,i):undefined;
      return versionedFailure(result.reason,result.state,{operationId:i.operationId,dispatchKey:i.dispatchKey,
        requestId:record?.requestId,bindingRejected:result.state==='not-started'&&record?.step==='not-started'&&
          record.reason==='coordinator-binding-rejected'&&kind==='worker.start'});
    }
    return {...(result.result as Record<string,unknown>),contract:CONTRACT,receiverIntent:i,receiverProof:result.proof};
  };
  return gate;
}
