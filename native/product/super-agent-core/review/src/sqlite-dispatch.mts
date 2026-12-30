// S3 candidate. Only the public Store methods own transaction/retry boundaries.
// Never await here; mutation registration, receipt adoption and event order are synchronous.
import { randomUUID } from 'node:crypto';
import type { StatementSync } from 'node:sqlite';
import { authorized, bindController } from './execution-fence.mjs';
import { consumeTicket } from './supervision.mjs';
import { assertRunReceipt, cancellationKey } from './policy-decisions.mjs';
type Wire = Record<string, unknown>;
export interface QueueTask extends Wire {
  id: string; detail?:string|undefined; version: number; runVersion?: number|undefined; attempt: number; state: string;
  run?: Wire | null|undefined; workerReceipt?: Wire | null|undefined; dependencies?: string[]|undefined; lateReport?: {run:Wire}|null|undefined;
  nodeLease?: {until:number;epoch?:unknown}|undefined; workspaceFrom?: string|undefined;
  stopRequest?: Wire | null|undefined; stopAttempted?:boolean|undefined; cancelTarget?:string|undefined;
  childIds?: string[]|undefined; launchUncertain?: boolean|undefined; cancelRequested?: boolean|undefined;
}
interface SQL { statement(sql:string): StatementSync }
type OwnerRow = {pid:number;owner?:string;heartbeat?:string};
interface Store<T extends QueueTask=QueueTask> extends SQL {
  transaction<T>(fn:()=>T):T;
  get(id:string):T;
  list(options:{states:string[]}):T[];
  controller():OwnerRow|undefined;
  put(task:T,kind?:string,payload?:unknown):void;
  pausedBy(task:T):unknown;
  event(id:string,kind:string,payload?:unknown,dedupe?:string):unknown;
  change(id:string,fn:(t:T)=>void|boolean,kind?:string,payload?:unknown):T|null;
  acquiredOwner?:string|undefined;
}
const stamp=()=>new Date().toISOString();

export function transaction<T>(db:{exec(sql:string):void},run:()=>T,deferred:boolean):T{
  db.exec(deferred?'BEGIN':'BEGIN IMMEDIATE');
  try{const result=run();db.exec('COMMIT');return result}
  catch(error){db.exec('ROLLBACK');throw error}
}
export function claimWatchdog(db:Store,owner:string,alive:(row:Wire|undefined)=>boolean):boolean{
  return db.transaction(()=>{
    const prior=db.statement('SELECT pid FROM watchdog_owner').get();
    if(alive(prior))return false;
    db.statement('INSERT OR REPLACE INTO watchdog_owner VALUES (1, ?, ?, ?)').run(owner,process.pid,stamp());
    return true;
  });
}
export function acquire(db:Store,owner:string,ticket:string|undefined,alive:(row:OwnerRow|undefined)=>boolean):void{
  db.transaction(()=>{
    if(ticket!==undefined)consumeTicket(db,ticket);
    const existing=db.controller();
    if(alive(existing))throw new Error('已有总控进程 PID '+existing!.pid+'，本进程只保留一个派工者。');
    db.statement('INSERT OR REPLACE INTO controller VALUES (1, ?, ?, ?)').run(owner,process.pid,stamp());
    bindController(db,owner,ticket!==undefined);
    for(const task of db.list({states:['routing','launching']})){
      if(task.state==='routing'){
        if(task.routerIntent){task.state='needs_input';task.detail='原模型路由请求结果未确认，只能核对原操作。';db.put(task,'router_unconfirmed',{key:(task.routerIntent as Wire).key})}
        else if(task.repositoryIntent){
          task.state='needs_input';task.detail='建仓结果未知，须核对原私有仓库，未确认前禁止重发。';
          db.put(task,'repository_unconfirmed',task.repositoryIntent);
        }else{task.state='queued';db.put(task)}
      }else{
        Object.assign(task,{state:'attention',launchUncertain:true,detail:'派工结果未知，需按原轮次对账，禁止直接重派。'});
        db.put(task,'launch_unconfirmed',{attempt:task.attempt});
      }
    }
  });
  db.acquiredOwner=owner;
}
export function heartbeat(db:Store,owner:string):void{
  db.transaction(()=>{
    if(!authorized(db,owner))throw new Error('总控已失去派工权。');
    db.statement('UPDATE controller SET heartbeat = ? WHERE owner = ?').run(stamp(),owner);
  });
}
export function claimQueued<T extends QueueTask>(db:Store<T>,task:T,owns:()=>boolean):T|null{
  return db.change(task.id,(current)=>{
    if(current.routerIntent&&owns()&&current.state==='queued'){current.state='needs_input';current.detail='旧模型路由未对账，拒绝新派工。';return;}
    if(!owns()||(current.nodeLease?.until as number)>Date.now()||current.state!=='queued'||current.launchUncertain||
        current.run||current.version!==task.version||db.pausedBy(current)||
        current.dependencies?.some(id=>db.get(id).state!=='completed'))return false;
    if(current.nodeLease){db.event(current.id,'node_expired',{epoch:current.nodeLease.epoch});delete current.nodeLease}
    if(current.workspaceFrom&&!current.worktreeId){
      const {worktreeId,worktreePath}=db.get(current.workspaceFrom);
      Object.assign(current,worktreeId?{worktreeId,worktreePath,state:'routing'}:{state:'needs_input',detail:'前置任务没有可复用的工作区。'});
    }else current.state='routing';
  },'routing',{version:task.version});
}
// Inside the existing decision / SAVEPOINT transaction; do not grant another launch.
export function registerIntent(db:SQL,task:QueueTask,intent:Wire):void{
  if(!db.statement('INSERT OR IGNORE INTO dispatch_audit(task_id,version,attempt,intent) VALUES (?,?,?,?)')
      .run(task.id,task.version,task.attempt,JSON.stringify(intent)).changes)
    throw new Error('派工轮次已登记，需要核查原回执。');
}
export function attachRun(task:QueueTask,run:Wire,recovered=false):void{
  assertRunReceipt(task,run,recovered);
  task.run=run;task.worktreeId=run.worktreeId??task.worktreeId;task.worktreePath=run.worktreePath??task.worktreePath;
  if(task.state==='cancel_pending')task.cancelTarget=cancellationKey(task);
  task.updatedRunAt=stamp();
}
export function linkReceipt(db:SQL,task:QueueTask,run:Wire):void{
  const {dispatchId,sessionId,worktreeId,worktreePath}=run;
  db.statement('UPDATE dispatch_audit SET receipt=? WHERE task_id=? AND version=? AND attempt=? AND receipt IS NULL')
    .run(JSON.stringify({dispatchId,sessionId,worktreeId,worktreePath}),task.id,task.runVersion!,task.attempt);
}
export function settleDispatch(db:SQL,task:QueueTask,outcome:string,usage:unknown,providerUsage:(x:unknown)=>unknown):void{
  const at=Date.now();
  db.statement("UPDATE dispatch_audit SET usage=json_object('operationId',json_extract(intent,'$.operationId'),"+
    "'dispatchKey',json_extract(intent,'$.dispatchKey'),'finishedAt',?,'outcome',?,"+
    "'elapsedMs',max(0,?-json_extract(intent,'$.startedAt')),'usage',json(?)) "+
    'WHERE task_id=? AND version=? AND attempt=? AND usage IS NULL')
    .run(at,outcome,at,JSON.stringify(providerUsage(usage)??null),task.id,task.runVersion!,task.attempt);
}
// Caller supplies the original private #children lookup and retains its transaction.
export function cancelInTransaction<T extends QueueTask>(db:Store,root:T,children:(t:T)=>T[]):T|null{
  const terminal=(s:string)=>s==='completed'||s==='cancelled';
  if(terminal(root.state)||root.state==='cancel_pending'||root.cancelRequested)return null;
  const targets=children(root);
  if(targets.some(t=>t.state==='awaiting_approval'))throw new Error('请先在验收卡拒绝待审批动作。');
  for(const task of targets){
    if(terminal(task.state)||task.state==='cancel_pending')continue;
    if(!task.run&&(task.lateReport?.run?.quotaStop||task.lateReport?.run?.quotaOutcomeUnknown)){task.run=task.lateReport.run;delete task.lateReport}
    const couldBeRunning=Boolean(task.run?.quotaStop||task.run?.quotaOutcomeUnknown)||task.state!=='report_pending'&&(task.run||task.state==='launching'||task.launchUncertain||
      (task.state==='attention'&&task.launchUncertain!==false));
    task.state=couldBeRunning?'cancel_pending':'cancelled';
    if(!couldBeRunning)task.run=null;
    else if(task.run)task.cancelTarget=cancellationKey(task);
    db.put(task,'cancel_requested');
  }
  if(root.childIds){root.cancelRequested=true;db.put(root,'cancel_requested')}
  return root;
}

// A prepared row is the only crash point at which this version can prove that
// no adapter was called. Admission commits before touching even a legacy adapter.
// Never infer non-execution from an old marker, elapsed time, or a new owner.
interface CancelStop {
  target: Wire;
  observed: Wire;
  protocol: 'dispatch-v1' | 'dispatch-v2' | 'legacy';
  owner: string;
  matches(current: QueueTask): boolean;
}

export function admitCancellation(db: Store, task: QueueTask, stop: CancelStop): string | undefined {
  const { target, observed, protocol, owner, matches } = stop;
  const key = cancellationKey(task);
  const previous = task.stopRequest;
  if (task.stopAttempted || task.run?.quotaStop || task.run?.quotaOutcomeUnknown) return;
  let requestId: string;
  if (previous != null) {
    // An adopted preparation needs a new, exact read of the original live dispatch.
    if (previous.phase !== 'prepared' || previous.targetKey !== key || previous.protocol !== protocol ||
        previous.frozen || previous.count !== 1 || task.stopAttempted !== false || task.cancelTarget !== key ||
        typeof previous.requestId !== 'string' || !previous.requestId || (protocol !== 'dispatch-v2' && task.run?.kind !== 'supervised') ||
        observed.state !== 'running' || typeof target.dispatchId !== 'string' || !target.dispatchId ||
        observed.dispatchId !== target.dispatchId || (target.sessionId && observed.sessionId !== target.sessionId)) return;
    requestId = previous.requestId;
  } else {
    requestId = randomUUID();
    const prepared = db.change(task.id, current => {
      const active = db.controller()?.owner;
      if ((active && active !== owner) || !matches(current) || current.run?.quotaStop || current.run?.quotaOutcomeUnknown ||
          current.stopRequest != null || current.stopAttempted) return false;
      current.cancelTarget = key;
      current.stopAttempted = false;
      current.stopRequest = {
        phase: 'prepared', targetKey: key, protocol, requestId, owner: active,
        count: 1, retryAt: Date.now() + 45000,
      };
    }, 'stop_requested', { ...target, requestId });
    if (!prepared) return;
  }

  // A V2 adapter still has asynchronous identity and capability checks ahead.
  // Its operation journal commits admission together with the task marker.
  if (protocol === 'dispatch-v2') return requestId;

  // Both the initial sender and any successor compete for the same transition.
  // A takeover records another claim on that request, never another operation ID.
  const claim = db.change(task.id, current => {
    const request = current.stopRequest;
    if (!matches(current) || current.cancelTarget !== key || current.run?.quotaStop || current.run?.quotaOutcomeUnknown ||
        current.stopAttempted !== false || request?.phase !== 'prepared' || request.targetKey !== key ||
        request.requestId !== requestId || request.protocol !== protocol || request.frozen || request.count !== 1) return false;
    if (previous != null) {
      if (!authorized(db, owner) || request.owner !== previous.owner) return false;
      const last = db.statement("SELECT kind,payload FROM events WHERE task_id=? AND " +
        "kind IN ('stop_requested','stop_unconfirmed','stop_confirmed') ORDER BY seq DESC LIMIT 1").get(task.id);
      if (last?.kind !== 'stop_requested' || last.payload !== JSON.stringify({ ...target, requestId })) return false;
      request.owner = owner;
    }
    request.phase = 'admitted';
    current.stopAttempted = true;
  }, previous != null ? 'stop_requested' : undefined, { ...target, requestId, resumed: true });
  return claim ? requestId : undefined;
}

export function admitPreparedStop<T extends QueueTask>(db:Store<T>,id:string,requestId:string,owner:string,key:string,target:Wire,
  matches:(current:T)=>boolean):void{
  // Caller owns the operation-journal writer transaction.
  const current=db.get(id);
  const claim=()=>{
    const r=current.stopRequest;
    if(!authorized(db,owner)||!matches(current)||current.cancelTarget!==key||current.stopAttempted!==false||
      current.run?.quotaStop||current.run?.quotaOutcomeUnknown||r?.phase!=='prepared'||r.requestId!==requestId||
      r.protocol!=='dispatch-v2'||r.targetKey!==key||r.frozen||r.count!==1)return false;
    const last=db.statement("SELECT kind,payload FROM events WHERE task_id=? AND " +
      "kind IN ('stop_requested','stop_unconfirmed','stop_confirmed') ORDER BY seq DESC LIMIT 1").get(id);
    if(last?.kind!=='stop_requested'||last.payload!==JSON.stringify({...target,requestId}))return false;
    r.owner=owner;
    r.phase='admitted';
    current.stopAttempted=true;
    db.put(current);
    return true;
  };
  if(!claim())throw Error('原停止请求或授权已改变。');
}

export function canReconcile(db:Store,grant:string|undefined,current:QueueTask,original:QueueTask):boolean{
  return authorized(db,grant)&&!current.run&&current.attempt===original.attempt&&current.launchToken===original.launchToken&&
    current.runVersion===original.runVersion&&(current.state==='attention'||current.state==='cancel_pending');
}

// Called only under the original controller's synchronous Store transaction.
// Promote later corroborated current refusal after a generic no-replay marker;
// preserve the first attributable text and the old lifecycle/dedupe sequence.
export function rememberQuotaVeto(store:Pick<Store,'event'>,current:QueueTask,observed?:Wire|null):boolean{
  const pending=current.run?.quotaStop??current.run?.quotaOutcomeUnknown;
  if(!pending)return false;
  if(typeof pending!=='object'||Array.isArray(pending))throw Error('原额度记录格式无效，停止新派工。');
  const marker=pending as Wire;
  if(!marker.replayVeto&&!observed?.quotaReplayVeto)return false;
  const prior=current.workerReceipt;
  const same=!!prior&&prior.attempt===current.attempt&&prior.version===current.runVersion;
  const originalRefusal=observed?.providerRejected===true&&typeof observed.detail==='string';
  const already=same&&prior.providerRejected===true&&typeof prior.refusal==='string';
  const newRefusal=originalRefusal&&!already;
  const changed=marker.replayVeto!==true||prior?.replayBlocked!==true||!same||newRefusal;
  marker.replayVeto=true;
  if(changed){
    const receipt:Wire={...(same&&prior?prior:{}),attempt:current.attempt,version:current.runVersion,unconfirmed:true,replayBlocked:true};
    if(newRefusal&&typeof observed?.detail==='string'){
      receipt.providerRejected=true;receipt.refusal=observed.detail.slice(0,16384);
    }
    current.workerReceipt=receipt;
    const data={version:current.runVersion,attempt:current.attempt,dispatchId:current.run?.dispatchId,
      ...(typeof receipt.refusal==='string'&&receipt.refusal?{refusal:receipt.refusal}:{})};
    const key=current.id+':'+current.runVersion+':'+current.attempt;
    // An earlier generic veto already consumed its legacy dedupe key. Retain
    // that event and append one specific current refusal rather than rewriting.
    const written=store.event(current.id,'quota_replay_veto',data,'quota-veto:'+key);
    if(newRefusal&&Number(written)!==1)
      store.event(current.id,'quota_refusal_confirmed',data,'quota-refusal:'+key);
  }
  return changed;
}
