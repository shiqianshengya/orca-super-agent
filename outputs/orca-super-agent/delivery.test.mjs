import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {Store} from './controller.mjs';
import {Approvals} from './approvals.mjs';
import {delegated} from './delivery.mjs';

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'delivery-'));
  const config={projectPath:root,configPath:join(root,'project.json'),dataDir:join(root,'state'),
    approvals:true,approvalGuard:{enabled:true},maxAttempts:10,maxParallel:2,
    actionPolicy:{version:'v1',mode:'shadow',rules:{local_handoff:'allow'}}};
  const store=new Store(config.dataDir);
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true,maxRetries:5})});
  const enable=(extra={})=>writeFileSync(join(root,'delivery-policy.json'),JSON.stringify({
    schema:1,mode:'delivery',queue:config.dataDir,project:root,afterEvent:0,localHandoff:true,...extra}));
  enable();
  return {root,config,store,enable};
}

test('P1 delegation cannot cross a queue, cutoff, pause, lease or ambiguous receipt',t=>{
  const {store,config,enable}=fixture(t);
  const task=store.create('safe');
  for(let mask=0;mask<128;mask++){
    enable({...(mask&1?{project:'other'}:{}),...(mask&2?{queue:'other'}:{}),afterEvent:mask&4?1:0});
    const row={...task,pausedAt:mask&8,launchUncertain:mask&16,nodeLease:mask&32,lateReport:mask&64};
    assert.equal(!!delegated(store,config,row),mask===0);
  }
});

test('P1 existing policy is preserved, grant revocation before use fences the Git effect',async t=>{
  const {root,config,store,enable}=fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:'pipe'}).trim();
  git('init','-b','main');git('-c','user.email=t@localhost','-c','user.name=test','commit','--allow-empty','-m','base');
  const head=git('rev-parse','HEAD'), workspace=join(root,'wt');
  git('worktree','add','-b','test',workspace);
  const approvals=new Approvals(store,config);
  for(const [i,allowed] of [false,true,true].entries()){
    enable({localHandoff:allowed});
    const task=store.create('完成后创建本地交接分支');
    store.change(task.id,row=>Object.assign(row,{state:'completed',worktreePath:workspace,
      result:{taskId:task.id,version:1,phase:'verify',outcome:'success',verifiedCommit:head,checks:[{name:'git',status:'passed'}]}}));
    const card=await approvals.prepare(task.id,1);
    assert.equal(card.status,allowed?'approved':'pending');
    if(i===1)enable({localHandoff:false});
    await approvals.execute();await approvals.execute();
    assert.equal(git('for-each-ref','--format=%(objectname)',card.target),i===2?head:'');
    assert.equal(store.history(task.id).filter(e=>e.kind==='approval_applied').length,i===2?1:0);
  }
  assert.equal(config.actionPolicy.mode,'shadow');
});

import {Controller} from './controller.mjs';
function team(config){
  config.workers=[{id:'author',agent:'codex',model:'gpt',roles:['investigate','implement']},
    {id:'review',agent:'dsh',model:'deepseek',roles:['verify']}];
}
function transport(prompts,report){
  return {launch:async({task,worker,attempt,prompt})=>{
    prompts.push({worker:worker.id,prompt,attempt});
    return {kind:'fixture',taskId:task.id,version:task.version,attempt,dispatchId:'d'+attempt,sessionId:'s'+attempt,
      worktreeId:'isolated',worktreePath:'fixture'};
  },inspect:async run=>({state:'idle',report:{taskId:run.taskId,version:run.version,attempt:run.attempt,summary:'fixture',...report(run)}})};
}
test('P2 technical answers keep scope and one receipt through reopen, repeated or privileged questions stop',async t=>{
  const {store,config}=fixture(t);team(config);
  const prompts=[];
  const executor=transport(prompts,()=>({outcome:'blocked',question:'移动端导航应选汉堡菜单还是常驻条？'}));
  const task=store.create('实现移动端导航');
  const first=new Controller(config,store,executor);
  first.start();await first.tick();await first.tick();first.close();
  const reopened=new Store(config.dataDir);
  const next=new Controller(config,reopened,executor);
  try{
    next.start();
    for(let i=0;i<6;i++)await next.tick();
    const saved=store.get(task.id);
    assert.equal(saved.state,'needs_input');
    assert.deepEqual([saved.version,saved.attempt,saved.worktreeId],[1,2,'isolated']);
    assert.equal(saved.answers.length,1);
    assert.equal(saved.answers[0].by,'dispatcher');
    assert.match(prompts[1].prompt,/调度者技术决定/);
    assert.equal(store.history(task.id,10,'dispatcher_answered').length,1);
    for(const word of ['授权','跳过验收','删除','密钥','部署','支付','远程','上传','token','sudo']){
      const item=store.create('实现导航');
      const guard=new Controller(config,reopened,transport([],()=>({outcome:'blocked',question:'导航选什么？'+word})));
      await guard.route(item);
      await guard.observe(reopened.get(item.id));
      await guard.route(reopened.get(item.id));
      assert.equal(store.get(item.id).state,'needs_input',word);
      assert.equal(store.get(item.id).answers,undefined);
    }
  }finally{next.close();reopened.close()}
});

test('P3 all eligible models cooling before first dispatch wait through database reopen',async t=>{
  const {store,config}=fixture(t);team(config);
  const prompts=[],executor=transport(prompts,()=>({outcome:'success'}));
  const task=store.create('实现导航');
  const until=Date.now()+600000;
  store.pauseQuota('codex',until);
  const controller=new Controller(config,store,executor);
  controller.start();await controller.tick();controller.close();
  assert.equal(store.get(task.id).quotaRetryAt,until);
  const db=new Store(config.dataDir),resumed=new Controller(config,db,executor);
  try{
    resumed.start();await resumed.tick();assert.equal(prompts.length,0);
    db.db.exec('DELETE FROM quota_pauses');
    db.change(task.id,row=>{row.quotaRetryAt=1});
    await resumed.tick();assert.equal(prompts.length,1);
    assert.equal(store.get(task.id).attempt,1);
  }finally{resumed.close();db.close()}
});
test('P3 only one environment probe, never redo missing-report writes or request credentials',async t=>{
  for(const [summary,limit] of [['缺少依赖',2],['缺少依赖及登录令牌',1],['no receipt',1]]){
    const {store,config}=fixture(t);team(config);
    config.workers.push({id:'second',agent:'dsh',roles:['implement']});
    const prompts=[],ex=transport(prompts,()=>({outcome:'blocked',summary}));
    if(summary==='no receipt')ex.inspect=async()=>({state:'idle'});
    const task=store.create('实现界面');
    const c=new Controller(config,store,ex);c.start();
    try{
      for(let i=0;i<6;i++)await c.tick();
      assert.equal(prompts.length,limit,summary);
      if(limit===2)assert.match(prompts[1].prompt,/只读核对原检出/);
      assert.equal(store.get(task.id).state,'needs_input');
      assert.equal(store.audit(task.id).filter(a=>a.intent.phase==='implement').length,1);
    }finally{c.close()}
  }
});
