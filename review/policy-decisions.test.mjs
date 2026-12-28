import test from 'node:test';
import assert from 'node:assert/strict';
import * as old from './s3/policy-reference.mjs';
import * as next from '../outputs/orca-super-agent/policy-decisions.mjs';
import * as quota from '../outputs/orca-super-agent/quota.mjs';
import { digest } from '../outputs/orca-super-agent/controller.mjs';

function result(fn, args) {
  try { return { value: fn(...args) }; }
  catch(e) { return { error: e.name, message: e.message }; }
}
function same(name, args) {
  assert.deepEqual(result(next[name], args), result(old[name], args), name + ' ' + JSON.stringify(args));
}
const task = {id:'t',version:4,runVersion:3,attempt:2,workerId:'w',launchToken:'token',worktreeId:'tree',worktreePath:'C:/synthetic',state:'cancel_pending'};
const run = {kind:'supervised',taskId:'t',version:3,attempt:2,workerId:'w',launchToken:'token',worktreeId:'tree',dispatchId:'d',sessionId:'s',operationId:'o'};
const target={taskId:'t',version:3,attempt:2,workerId:'w',dispatchId:'d',sessionId:'s'};
const quotaText='RESOURCE_EXHAUSTED';
const rejection='请求触发内容安全策略（合成测试），已被拦截。';
test('public old quota names and digest retain behavior and exports', () => {
  for(const x of [undefined,null,0,{},true,'',quotaText,'insufficient_quota.', '模型额度不足。','quota exceeded',' quoted quota exceeded', 'hit your usage limit', rejection+' quota exceeded','ordinary report']) {
    for(const f of ['isProviderRejection','isStandaloneQuota','isQuotaError']){
      same(f,[x]); assert.equal(quota[f](x),next[f](x));
    }
    same('sessionAddress',[x]); same('quotaFromError',[x]); same('vetoesReplay',[x]); same('refused',[x]);
  }
  assert.equal(digest([task,run]),old.digest([task,run]));
});
test('receipt decision versus frozen S2: omissions, nulls, mismatched identities, legacy and recovery',()=>{
  const receipts=[undefined,null,{},'bad',true,{...run}, {sessionId:'t:2',workerId:'w',worktreeId:'tree'}];
  for(const key of Object.keys(run)){
    for(const v of [undefined,null,false,0,'different']){
      const copy={...run}; if(v===undefined)delete copy[key]; else copy[key]=v; receipts.push(copy);
    }
  }
  for(const s of [{...task},{...task,worktreeId:null},{...task,launchToken:null}]) for(const rec of receipts) for(const recovered of [true,false]){
    const previous=result(old.attachRun,[structuredClone(s),rec,recovered]);
    const current=result(next.assertRunReceipt,[s,rec,recovered]);
    assert.deepEqual(current,previous,JSON.stringify({s,rec,recovered}));
  }
  assert.throws(()=>next.assertRunReceipt(task,{...run,workerId:'else'},true),/回执与原任务/);
  assert.throws(()=>next.assertRunReceipt(task,{kind:'supervised',dispatchId:'d'},true),/回执与原任务/);
  assert.doesNotThrow(()=>next.assertRunReceipt(task,{sessionId:'t:2',workerId:'w',worktreeId:'tree'},true));
});
test('cancel target pins each original handle and compares conflicts without coercion',()=>{
  same('cancellationKey',[{...task,run}]);
  for(const k of Object.keys(task).concat('run')){
    const t={...task,run};t[k]='changed';
    same('cancellationKey',[t]);
    if(k!=='state') assert.notEqual(next.cancellationKey(t),next.cancellationKey({...task,run}),k);
  }
  for(const key of Object.keys(target)) for(const val of [undefined,null,false,0,'wrong',target[key]]){
    same('cancellationConflicts',[target,{[key]:val}]);
    assert.equal(next.cancellationConflicts(target,{[key]:val}),val!=null&&val!==target[key]);
  }
  same('cancellationConflicts',[target,null]);
  assert.notEqual(next.cancellationKey({...task,run:{...run,sessionId:'different'}}),next.cancellationKey({...task,run}));
});
test('provider failure requires matching original operation, explicit nonexecution, no veto',()=>{
  const ok={code:'RESOURCE_EXHAUSTED',data:{retrySafe:true,executionStarted:false,dispatchId:'d',operationId:'o',sessionId:'orca_session_id:s'}};
  assert.equal(next.retryableProviderLimit(run,ok),true);
  const failures=[null,{},ok,{...ok,message:rejection},{...ok,quota:false}];
  for(const key of Object.keys(ok.data))for(const v of [undefined,null,false,true,0,'other']) failures.push({...ok,data:{...ok.data,[key]:v}});
  for(const wire of [run,{...run,dispatchId:null},{...run,sessionId:'term_unsafe'},{...run,sessionId:''},{...run,dispatchId:'other'}])for(const failure of failures){
    same('retryableProviderLimit',[wire,failure]);same('vetoesReplay',[failure]);same('quotaFromError',[failure]);same('refused',[failure]);
  }
  assert(!next.retryableProviderLimit(run,{...ok,data:{...ok.data,executionStarted:true}}));
  assert(!next.retryableProviderLimit(run,{...ok,data:{...ok.data,retrySafe:false}}));
  assert(!next.retryableProviderLimit(run,{...ok,data:{...ok.data,dispatchId:'foreign'}}));
});
test('quoted, shortened and non-final transcript text never grants quota retry',()=>{
  for(const kind of ['status','error','message','tool',undefined])for(const role of ['system','assistant','user','tool',undefined])for(const shortened of [false,true])for(const text of [quotaText,'normal',rejection,'Codex hit its session limit.']){
    same('quotaFromTranscript',[[{kind,role,text,shortened}]]);
  }
  assert(!next.quotaFromTranscript([{kind:'message',role:'assistant',text:quotaText}]));
  assert(!next.quotaFromTranscript([{kind:'status',text:quotaText},{kind:'message',role:'assistant',text:'later'}]));
  assert(!next.quotaFromTranscript([{kind:'error',text:quotaText,shortened:true}]));
  assert(next.quotaFromTranscript([{kind:'status',text:quotaText}]));
});
test('persisted receipt veto and quota decision against original JS without truthy coercion',()=>{
  const flags=[undefined,null,false,true,0,'true'];
  const receipts=[undefined,null,{attempt:2,version:3},{attempt:2,version:3,unconfirmed:true},{attempt:2,version:3,unconfirmed:true,replayBlocked:true},{attempt:1,version:3},{attempt:2,version:4}];
  for(const r of receipts)for(const a of flags)for(const b of flags)for(const state of ['absent','simple','success','question','checks','invalid']){
    const t={...task,workerReceipt:r,run};
    const raw=state==='absent'?undefined:{quota:b, ...(state==='checks'?{checks:[{}]}:{})};
    const report=state==='absent'||state==='invalid'?null:{outcome:state==='success'?'success':'failed',summary:quotaText,question:state==='question'?'q':''};
    const observed={quota:a,report:raw,invalidReport:state==='invalid',detail:quotaText};
    same('replayBlocked',[t]); same('quotaDecision',[t,observed,report]);
  }
  const base={...task,run,workerReceipt:{attempt:2,version:3,unconfirmed:false}};
  const d=next.quotaDecision(base,{quota:true},null);
  assert.equal(d.quota,false); assert.equal(d.conflict,true);
  const conflict=next.quotaDecision({...base,workerReceipt:null},{quota:true,report:{quota:false}},{outcome:'failed',summary:quotaText});
  assert.equal(conflict.quota,false); assert.equal(conflict.conflict,true);
});
test('queue replays require the original request ID, guard and safe flag; explicit refusal vetoes',()=>{
  for(const replayDenied of [undefined,false,true])for(const retrySafe of [undefined,null,false,true])for(const requestId of [undefined,null,'','original'])for(const admission of [undefined,()=>{}])for(const retry of [false,true]){
    const e={replayDenied,retrySafe,retry};
    same('canReplayLaunch',[e,requestId,'retry',admission]);
  }
  assert(!next.canReplayLaunch({retry:true},'original','retry',()=>{}));
  assert(!next.canReplayLaunch({retry:true,retrySafe:true,replayDenied:true},'original','retry',()=>{}));
  assert(next.canReplayLaunch({retry:true,retrySafe:true},'original','retry',()=>{}));
});
