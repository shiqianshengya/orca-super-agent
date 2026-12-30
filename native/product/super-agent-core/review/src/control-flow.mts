// Generated as control-flow.mjs. The transport is injected: this module never launches a process.
import {randomUUID} from 'node:crypto';
import {canReplayLaunch,cancellationConflicts,sessionAddress,digest} from './policy-decisions.mjs';
import type {LaunchAdmission,LaunchEnvelopeProof} from './execution-fence.mjs';
type Wire=Record<string,unknown>;
type ErrorWire=Error & Wire;
type Send=<T>(issue:()=>T)=>T;
type FlowError=(code:string,message:string,flags?:{uncertain:boolean})=>Error;
interface Binding {orcaCoordinatorHandle:string;orcaRunId:string}
interface RecordRow {op?:string;phase?:string;runtimeId?:string;handle?:string;requestId?:string;binding?:Binding;blocked?:string;runStarted?:boolean;expectedRunId?:string}
interface RecoveryDB {coordinatorCheckpoint?(key:string):{seq:number;handle:string;runtimeId:string}|null;transaction?<T>(fn:()=>T):T;coordinatorRecovery(key:string):RecordRow|null|undefined;setCoordinatorRecovery(key:string,value:RecordRow|null):void;event?(task:null,event:string,value:unknown):void}
export interface CoordinatorOps {
 db:RecoveryDB; fault:FlowError; admission?:Send|undefined;
 lookup:()=>Promise<{runId?:string|undefined,bound?:string|undefined,runtimeId?:string|undefined}>;
 current:(handle:string)=>Promise<{runId?:string|undefined,runtimeId?:string|undefined}>;
 prepare:()=>Promise<{workspace:string,runtimeId?:string|undefined}>;
 verifyBinding?:(key:string,op:string,runId:string,handle:string)=>Promise<boolean>;
 terminal:(workspace:string,op:string)=>Promise<{handle?:string|undefined,runtimeId?:string|undefined}>;
 bind:(runId:string,handle:string,op:string)=>Promise<unknown>;
 bindingFor:(runId:string)=>Promise<{id?:string|undefined;handle?:string|undefined;objective?:string|undefined;runtimeId?:string|undefined}>;
 createRun:(handle:string,op:string)=>Promise<{runId?:string|undefined,runtimeId?:string|undefined}>;
 stale:(error:unknown)=>boolean;
}
function gate(o:CoordinatorOps):Send {
 if(o.admission)return o.admission;
 // Only test/legacy in-memory stores lack a transaction. The native Store always supplies one.
 return (work)=>o.db.transaction?o.db.transaction(()=>({value:work()})).value:work();
}
function freeze(o:CoordinatorOps,code='orca_coordinator_unconfirmed'):never{
 throw o.fault(code,'原协调者操作未核实，已冻结写入；请只读核对原运行、终端和回执。',{uncertain:true});
}
function guard(o:CoordinatorOps,key:string,row:RecordRow){
 const now=o.db.coordinatorRecovery(key);
 if(!row.op||!now||now.op!==row.op||now.phase!==row.phase||now.runtimeId!==row.runtimeId||now.handle!==row.handle)freeze(o);
}
function knownRuntime(actual:string|undefined,expected:string|undefined){return Boolean(expected&&actual===expected)}
function sameRecord(a:RecordRow|null|undefined,b:RecordRow|null|undefined){return JSON.stringify(a??null)===JSON.stringify(b??null)}
async function newTerminal(o:CoordinatorOps,key:string,runtime:string,workspace:string,admit:Send,revision?:number){
 const row:RecordRow={op:randomUUID(),phase:'terminal-pending',runtimeId:runtime};
 admit(()=>{if(o.db.coordinatorRecovery(key)||(revision!==undefined&&(o.db.coordinatorCheckpoint?.(key)?.seq??0)!==revision))freeze(o,'orca_terminal_unconfirmed');o.db.setCoordinatorRecovery(key,row)});
 // The durable mark commits before IPC. Recheck authority and the exact claim at synchronous send.
 const result=await admit(()=>{guard(o,key,row);return o.terminal(workspace,row.op!)});
 if(!knownRuntime(result.runtimeId,runtime)||!result.handle||!/^term_[a-z\d-]+$/i.test(result.handle))freeze(o,'orca_terminal_unconfirmed');
 const handle=result.handle;const next={...row,handle,phase:'bind-pending'};
 admit(()=>{guard(o,key,row);o.db.setCoordinatorRecovery(key,next)});
 return {handle,next};
}
export async function ensureBound(o:CoordinatorOps,runId:string):Promise<string>{
 const admit=gate(o),last=o.db.coordinatorCheckpoint?.(runId),revision=last?.seq??0,shown=await o.lookup(),runtime=shown.runtimeId;
 if(shown.runId!==runId)freeze(o,'orca_run_unconfirmed');
 if(last&&!knownRuntime(runtime,last.runtimeId))freeze(o,'orca_runtime_unconfirmed');
 const proven=async(row:RecordRow,handle:string)=>{
  if(o.verifyBinding&&(!row.op||!await o.verifyBinding(runId,row.op,runId,handle)))freeze(o,'orca_run_unconfirmed');
 };
 const pending=o.db.coordinatorRecovery(runId);
 if(pending&&(!knownRuntime(runtime,pending.runtimeId)||!pending.handle))freeze(o,'orca_terminal_unconfirmed');
 const read=async(handle:string)=>{
  try{
   const found=await o.current(handle);
   if(!knownRuntime(found.runtimeId,runtime))freeze(o,'orca_runtime_unconfirmed');
   return found;
  }catch(e:unknown){
   if(!o.stale(e))throw e;
   if(!knownRuntime((e as ErrorWire)?.receiverRuntimeId as string|undefined,runtime))freeze(o,'orca_runtime_unconfirmed');
   return undefined;
  }
 };
 if(shown.bound){
  const active=await read(shown.bound);
  if(active?.runId===runId){
   if(!knownRuntime(active.runtimeId,runtime))freeze(o);
   if(pending&&pending.handle!==shown.bound)freeze(o);
   if(pending)await proven(pending,shown.bound);
   if(last&&!pending&&last.handle!==shown.bound)freeze(o,'orca_run_unconfirmed');
   admit(()=>{if(!sameRecord(o.db.coordinatorRecovery(runId),pending))freeze(o);if(pending){o.db.setCoordinatorRecovery(runId,null);o.db.event?.(null,'coordinator_rebound',{runId,runtimeId:runtime,handle:shown.bound})}});
   return shown.bound;
  }
  if(active?.runId)throw o.fault('orca_coordinator_conflict','原终端已绑定另一 Run。');
 }
 const finish=(handle:string,expected:RecordRow)=>{
  admit(()=>{if(!sameRecord(o.db.coordinatorRecovery(runId),expected))freeze(o);o.db.setCoordinatorRecovery(runId,null);o.db.event?.(null,'coordinator_rebound',{runId,runtimeId:runtime,handle})});
  return handle;
 };
 if(pending){
  if(!pending.handle)freeze(o);
  const found=await read(pending.handle);
  if(found?.runId===runId&&knownRuntime(found.runtimeId,runtime)){
    await proven(pending,pending.handle);return finish(pending.handle,pending);
  }
  freeze(o);
 }
 // An owner can finish and clear its pending row while an earlier read is in flight.
 // The durable completion sequence fences that ABA; an absent binding does not erase
 // the previous receiver identity, including after a runtime restart.
 if(last&&!shown.bound){
  if(!knownRuntime(last.runtimeId,runtime))freeze(o);
  const found=await read(last.handle);
  if(found?.runId===runId&&knownRuntime(found.runtimeId,runtime))return last.handle;
  freeze(o);
 }
 if(!runtime)freeze(o,'orca_runtime_unconfirmed');
 const prepared=await o.prepare();
 if(!knownRuntime(prepared.runtimeId,runtime))freeze(o,'orca_runtime_unconfirmed');
 const {handle,next}=await newTerminal(o,runId,runtime,prepared.workspace,admit,revision);
 try{await admit(()=>{guard(o,runId,next);return o.bind(runId,handle,next.op!)})}
 catch(e){if(!(e as ErrorWire)?.uncertain)throw e} // lost ACK: read once, never transmit again.
 const verified=await read(handle);
 if(verified?.runId!==runId||!knownRuntime(verified.runtimeId,runtime))freeze(o);
 await proven(next,handle);
 return finish(handle,next);
}
export async function setupBound(o:CoordinatorOps):Promise<Binding>{
 const key='initial-supervision',admit=gate(o),pending=o.db.coordinatorRecovery(key);
 const verify=async(id:string,handle:string,expected:RecordRow)=>{
  if(!expected.op||!expected.runtimeId||(expected.expectedRunId&&id!==expected.expectedRunId))freeze(o,'orca_run_unconfirmed');
  if(o.verifyBinding&&!await o.verifyBinding(key,expected.op,id,handle))freeze(o,'orca_run_unconfirmed');
  const current=await o.current(handle).catch(()=>undefined);
  if(current?.runId!==id||!knownRuntime(current.runtimeId,expected.runtimeId))freeze(o,'orca_run_unconfirmed');
  const shown=await o.bindingFor(id).catch(()=>undefined);
  if(!shown||shown.id!==id||shown.handle!==handle||shown.objective!=='Local Super-agent durable worker management [orca-supervision:'+expected.op+']'||!knownRuntime(shown.runtimeId,expected.runtimeId))freeze(o,'orca_run_unconfirmed');
 };
 if(pending?.binding){
  if(pending.phase!=='bound')freeze(o,'orca_run_unconfirmed');
  const b=pending.binding;await verify(b.orcaRunId,b.orcaCoordinatorHandle,pending);
  if(!sameRecord(o.db.coordinatorRecovery(key),pending))freeze(o,'orca_run_unconfirmed');
  return b;
 }
 const save=(handle:string,id:string,expected:RecordRow)=>{
  const binding={orcaCoordinatorHandle:handle,orcaRunId:id};
  admit(()=>{if(!sameRecord(o.db.coordinatorRecovery(key),expected))freeze(o);o.db.setCoordinatorRecovery(key,{...expected,phase:'bound',binding})});
  return binding;
 };
 if(pending){
  if(!pending.handle||!pending.runtimeId)freeze(o,pending.handle?'orca_run_unconfirmed':'orca_terminal_unconfirmed');
  const found=await o.current(pending.handle).catch(()=>undefined);
  if(!found?.runId||!knownRuntime(found.runtimeId,pending.runtimeId))freeze(o,'orca_run_unconfirmed');
  if(!pending.op||pending.phase!=='bind-pending')freeze(o,'orca_run_unconfirmed');
  await verify(found.runId,pending.handle,pending);
  return save(pending.handle,found.runId,pending);
 }
 const p=await o.prepare();
 if(!p.runtimeId)freeze(o,'orca_runtime_unconfirmed');
 const {handle,next}=await newTerminal(o,key,p.runtimeId,p.workspace,admit);
 const found=await admit(()=>{guard(o,key,next);return o.createRun(handle,next.op!)});
 if(!found.runId||!knownRuntime(found.runtimeId,p.runtimeId))freeze(o,'orca_run_unconfirmed');
 const expected={...next,expectedRunId:found.runId};admit(()=>{guard(o,key,next);o.db.setCoordinatorRecovery(key,expected)});
 await verify(found.runId,handle,expected);return save(handle,found.runId,expected);
}
export function providerRefusalText(value:unknown,structured=false,secret?:string):string|undefined{
 if(typeof value!=='string'||!value||value.length>16384)return;
 const isRefusal=(s:string)=>/user sensitive words detected:|请求触发内容安全策略|安全策略.{0,12}(?:拒绝|拦截)|\b(?:content[_ -]?(?:policy|safety|filter)|safety[_ -]?policy|blocked by safety|safety refusal)\b/i.test(s);
 const msg=structured?value:value.split(/\r?\n/).find(isRefusal);
 if(!msg)return;
 const safe=(secret?msg.split(secret).join('[redacted]'):msg).replace(/\bBearer\s+[^\s"',;]+/gi,'Bearer [redacted]').replace(/\bsk-[A-Za-z0-9_-]{8,}/g,'[redacted]').replace(/((?:api[_ -]?key|access[_ -]?token|authorization|password|secret)\s*[:=]\s*)[^\s,;]+/gi,'$1[redacted]');
 return safe;
}

// A receiver retry key alone is not proof of non-execution. Require native
// explicit not-started proof AND a single durable admission of the original request.
export async function requestLaunch<T>(args: string[], retryFlag: string, field: string, condition: string,
  admission: LaunchAdmission | undefined, request: (argv: string[]) => Promise<T>,
  fingerprint:()=>LaunchEnvelopeProof,verifyReceiver:(runtimeId:string)=>Promise<boolean>): Promise<{response:T;replayId?:string}> {
  const issue=admission??(f=>f()),original=fingerprint();
  const verify=()=>{
    const now=fingerprint();
    if(now.requestSHA256!==original.requestSHA256||now.contentSHA256!==original.contentSHA256||
      now.contextSHA256!==original.contextSHA256||now.argumentsSHA256!==original.argumentsSHA256)
      throw Object.assign(new Error('原派工请求内容或上下文已变化。'),{uncertain:true,replayDenied:true});
  };
  try {
    const send=()=>{verify();return request(args)};
    const response=admission?.initial?await admission.initial(original,send):await issue(send);
    if(original.runtimeId&&(response as {_meta?:Wire}|null)?._meta?.runtimeId!==original.runtimeId)throw Object.assign(new Error('Orca 返回的运行时代际与原派工不一致。'),{uncertain:true,replayDenied:true});
    return {response};
  } catch (cause) {
    const error = cause as ErrorWire;
    const id = error?.[field];
    if(error?.nativeNonexecution===true&&(!original.runtimeId||error.receiverRuntimeId!==original.runtimeId)){
      Object.assign(error,{uncertain:true,bindingRejected:false,nativeNonexecution:false,replayDenied:true});
    }
    if (typeof id !== 'string' || !id || id.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(id) ||
        (field!=='operationId'&&field!=='requestId')||!original.runtimeId||error.receiverRuntimeId!==original.runtimeId||error.executionStarted!==false||
        error.retrySafe !== true || !canReplayLaunch(error, id, condition, admission)||!admission?.replay) throw cause;
    try {
      verify();
      if(!await verifyReceiver(original.runtimeId))throw Object.assign(new Error('原派工运行时代际不再匹配，禁止重放。'),{uncertain:true,replayDenied:true});
      verify();
      const argv=[...args,retryFlag,id];
      const response = await admission.replay({...original,field,receiverId:id,retryArgumentsSHA256:digest(argv),retrySafe:true,executionStarted:false},()=>{
        verify();return request(argv);
      });
      if((response as {_meta?:Wire}|null)?._meta?.runtimeId!==original.runtimeId)throw Object.assign(new Error('重放回执运行时代际不匹配。'),{uncertain:true,replayDenied:true});
      const result = (response as { result?: Wire } | null)?.result;
      const echoed = field === 'operationId'
        ? [result?.operationId, (result?.launch as Wire | undefined)?.operationId]
        : [result?.orchestrationRequestId, result?.requestId];
      if (!echoed.some(value=>value===id)||echoed.some(value => value !== undefined && value !== id)) {
        throw Object.assign(new Error('重放回执与原操作键不一致，保留原请求待核对。'), {
          code: 'orca_replay_mismatch', replayDenied: true,
        });
      }
      return {response,replayId:id};
    } catch (again) {
      const replay = again instanceof Error ? again : new Error('原请求的重放结果未确认。');
      throw Object.assign(replay, { uncertain: true, [field]: id });
    }
  }
}

// Read-only observations require receiver evidence distinct from process liveness.
export function confirmedCancellationObservation(protocol:unknown,target:Wire,observed:Wire,reportValid:boolean,legacyFinished:boolean):boolean {
  if(protocol==null)return legacyFinished; // Preserve the legacy adapter's weaker compatibility contract.
  if((protocol!=='dispatch-v1'&&protocol!=='dispatch-v2')||typeof target.dispatchId!=='string'||!target.dispatchId||
     observed.dispatchId!==target.dispatchId||cancellationConflicts(target,observed)||
     (observed.state !== 'idle' && observed.state !== 'exited'))return false;
  if(observed.cancelProof==='process_stopped')return true;
  if(observed.cancelProof==='ended_report')return reportValid;
  const mail=observed.completion as Wire|undefined;
  return observed.cancelProof==='worker_done'&&mail?.dispatchId===target.dispatchId&&
    typeof mail.messageId==='string'&&mail.messageId.length>0&&typeof mail.outcome==='string'&&
    ['succeeded','completed','success'].includes(mail.outcome);
}
// Native receipts may omit optional identifiers. An explicit conflicting value is a veto.
export function receiverIdentityAgrees(run: Wire, row: Wire | null | undefined): boolean {
  if (!row) return true;
  for (const runId of [row.runId, row.orcaRunId]) {
    if (run.orcaRunId && runId !== undefined && runId !== run.orcaRunId) return false;
  }
  for (const session of [row.sessionId, row.orcaSessionId]) {
    if (run.sessionId && session !== undefined &&
        (!sessionAddress(session) || sessionAddress(session) !== sessionAddress(run.sessionId))) return false;
  }
  return true;
}

export function receiverHelpersStopped(worker: Wire | undefined): boolean {
  if (!worker || worker.helperStopError || !Array.isArray(worker.helpers)) return false;
  return worker.helpers.every((helper: unknown) => {
    if (!helper || typeof helper !== 'object' || Array.isArray(helper)) return false;
    const { outcome, error, lastError } = helper as Wire;
    return !error && !lastError && typeof outcome === 'string' &&
      ['stopped', 'already_stopped', 'exited', 'already_exited'].includes(outcome);
  });
}
export function confirmedStop(protocol:unknown,target:Wire,receipt:unknown):boolean{
 const obj=typeof receipt==='object'&&receipt!==null?receipt as Wire:undefined;
 if(protocol==='dispatch-v1')return typeof target.dispatchId==='string'&&target.dispatchId.length>0&&obj?.confirmed===true&&obj.dispatchId===target.dispatchId&&!cancellationConflicts(target,obj);
 if(protocol!=null)return false;
 // Compatibility only: the legacy adapter vouches for the outcome, not independently receiver-authenticated.
 return receipt===true||(obj?.confirmed===true&&!cancellationConflicts(target,obj));
}

interface Task {id:string;state:string;version:number;parentId?:string|null|undefined;workspaceFrom?:string|undefined;worktreeId?:string|undefined;launchUncertain?:boolean|undefined;pausedAt?:unknown;cancelRequested?:boolean|undefined;quotaRetryAt?:number|undefined;nodeLease?:{until:number}|undefined;childIds?:string[]|undefined;intensity?:string|undefined;readOnly?:boolean|undefined;dependencies?:string[]|undefined}
interface Scheduling {maxParallel:number;teamPlanning?:{enabled?:boolean|undefined;estimateMs?:Record<string,number>|undefined;overheadMs?:number|undefined}|undefined}
interface CandidateStore<T extends Task> {dispatchCandidates(states:string[]):T[];find(id:string):T|undefined;queued():Iterable<T>}
export function selectLaunches<T extends Task>(store:CandidateStore<T>,config:Scheduling,activeStates:string[],endStates:string[],teamSize:(jobs:{durationMs:number;writes:string[]}[],overhead:number)=>number):T[]{
    const current = store.dispatchCandidates(activeStates);
    const byId = new Map<string,T|undefined>(current.map((task) => [task.id, task]));
    const find = (id:string|null|undefined) => {
      if (!id) return;
      if (!byId.has(id)) byId.set(id, store.find(id));
      return byId.get(id);
    };
    const workspaceOf = (task:Task) => task.worktreeId ?? find(task.workspaceFrom)?.worktreeId;
    const occupied = new Set<string|undefined>();
    let slots = config.maxParallel;
    for (const task of current) {
      const active = activeStates.includes(task.state);
      if (active ? task.state !== 'report_pending' : task.state === 'attention' && task.launchUncertain) slots--;
      if (active || task.launchUncertain) occupied.add(workspaceOf(task));
    }
    const launches:T[] = [];
    const teams = new Map<string,number>();
    const teamLoad = new Map<string,number>();
    for (const task of current) if (task.parentId && task.state !== 'report_pending') {
      teamLoad.set(task.parentId, (teamLoad.get(task.parentId) ?? 0) + 1);
    }
    for (const task of slots > 0 ? store.queued() : []) {
      if ((task.quotaRetryAt ?? NaN) > Date.now() || (task.nodeLease?.until ?? NaN) > Date.now() || task.launchUncertain || task.childIds || task.pausedAt) continue;
      const parent = find(task.parentId);
      if (parent?.cancelRequested || parent?.pausedAt ||
          task.dependencies?.some((id) => find(id)?.state !== 'completed')) continue;
      if (parent && config.teamPlanning?.enabled) {
        if (!teams.has(parent.id)) {
          const jobs = parent.childIds!.map(id=>find(id)!).filter(job => !endStates.includes(job.state) && !job.pausedAt && !((job.quotaRetryAt ?? NaN) > Date.now()) &&
            !job.dependencies!.some(dep => find(dep)?.state !== 'completed'));
          teams.set(parent.id,teamSize(jobs.map(job => ({
            durationMs: config.teamPlanning!.estimateMs?.[job.intensity!] ?? 60000,
            writes: job.readOnly ? [] : [workspaceOf(job) || 'shared']
          })),config.teamPlanning.overheadMs ?? 10000));
        }
        if ((teamLoad.get(parent.id) ?? 0) >= teams.get(parent.id)!) continue;
      }
      const workspace = workspaceOf(task);
      if (workspace && occupied.has(workspace)) continue;
      if (workspace) occupied.add(workspace);
      if (parent) teamLoad.set(parent.id,(teamLoad.get(parent.id) ?? 0)+1);
      launches.push(task);
      if (launches.length >= slots) break;
    }
    return launches;
}
