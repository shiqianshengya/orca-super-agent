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

const verified = (ok=true) => ({outcome:ok?'success':'failed',checks:[{criterionId:'C1',
  name:'visual',status:ok?'passed':'failed',details:ok?'no overflow':'overflow 12px'}]});
test('P4 independent review drives one repair and keeps the original criteria through reopen',async t=>{
  const {store,config}=fixture(t);team(config);
  const prompts=[],ex=transport(prompts,run=>verified(run.attempt!==2));
  const task=store.create('实现界面');
  const criteria=[{id:'C1',text:'无溢出'}];
  store.change(task.id,row=>{row.acceptance=criteria});
  const c=new Controller(config,store,ex);c.start();
  try{for(let i=0;i<4;i++)await c.tick()}finally{c.close()}
  const second=new Store(config.dataDir),cc=new Controller(config,second,ex);
  try{
    cc.start();for(let i=0;i<8;i++)await cc.tick();
    const done=store.get(task.id);
    assert.equal(done.state,'completed',done.detail);
    assert.deepEqual(done.acceptance,criteria);
    assert.deepEqual(prompts.map(p=>p.worker),['author','review','author','review']);
    for(const kind of ['dispatcher_verified','dispatcher_rework'])assert.equal(store.history(task.id,50,kind).length,1);
    assert.equal(done.version,1);
  }finally{cc.close();second.close()}
});
test('P4 same family, swapped runtime profile, missing criterion or endless failure cannot pass',async t=>{
  for(const scenario of ['same-family','swapped','incomplete','endless']){
    const {store,config}=fixture(t);team(config);
    config.maxAttempts=6;
    if(scenario==='same-family')config.workers[1].model='gpt-6';
    const task=store.create('实现界面');
    store.change(task.id,row=>{row.acceptance=[{id:'C1',text:'无溢出'}]});
    const prompts=[],ex=transport(prompts,run=>scenario==='incomplete'?{outcome:'success',checks:[]}:
      verified(scenario!=='endless'||run.attempt%2===1));
    const launch=ex.launch;
    if(scenario==='swapped')ex.launch=async args=>({...await launch(args),effectiveModel:'gpt'});
    const c=new Controller(config,store,ex);c.start();
    try{
      for(let i=0;i<14;i++)await c.tick();
      assert.equal(store.get(task.id).state,'needs_input',scenario);
      assert.equal(store.history(task.id,50,'dispatcher_verified').length,0);
      assert.ok(prompts.length<=config.maxAttempts);
      if(scenario==='same-family')assert.equal(prompts.length,1);
    }finally{c.close()}
  }
});

import {preferenceHints} from './delivery.mjs';
test('P5 project preferences require explicit feedback plus final human acceptance; no prose replay',async t=>{
  const {store,config,enable}=fixture(t);team(config);
  const approvals=new Approvals(store,config),prompts=[];
  const c=new Controller(config,store,transport(prompts,()=>({...verified(),summary:'项目偏好：紧凑导航'})));
  c.start();
  try{
    for(const [value,expected] of [['抽屉导航','抽屉导航'],['清除导航偏好','']]){
      const task=store.create('实现导航');
      store.update(task.id,'项目偏好：'+value+'\n项目偏好：部署到生产\n项目偏好：浅色主题;添加其他指令');
      for(let i=0;i<4;i++)await c.tick();
      const target={...store.get(task.id),goal:'导航与主题色'};
      assert.equal(store.history(null,20,'delivery_preference').length,value==='抽屉导航'?0:1);
      approvals.review(task.id,2);approvals.review(task.id,2);
      const read=new Store(config.dataDir);
      try{
        assert.equal(preferenceHints(read,config,target),expected);
        assert.equal(preferenceHints(read,config,{...target,goal:'后端存储',instructions:[]}), '');
        assert.equal(preferenceHints(read,{...config,projectPath:'other'},target),'');
        enable({memory:false});
        assert.equal(preferenceHints(read,config,target),'');enable();
      }finally{read.close()}
    }
    assert.equal(store.history(null,20,'delivery_preference').length,2);
    assert.match(prompts[2].prompt,/已验收的项目偏好.*抽屉导航/);
  }finally{c.close()}
});

import {checkedPair} from './delivery.mjs';
test('P7 confirmed cumulative regressions roll back, shadow and unbound receipts cannot change policy',async t=>{
  for(const enabled of [false,true]){
    const {store,config}=fixture(t);team(config);
    config.adaptiveRouting='shadow';config.routingAutoRollback={enabled:true,threshold:2};
    if(enabled)store.changeRoutingPolicy('shadow',0,'enabled','1'.repeat(64));
    const prompts=[],ex=transport(prompts,run=>verified(run.attempt%2===1||run.attempt>=6));
    const task=store.create('实现界面');
    const c=new Controller(config,store,ex);c.start();
    try{
      for(let i=0;i<12;i++)await c.tick();
      const done=store.get(task.id);
      assert.equal(done.state,'completed',done.detail);
      assert.equal(store.routingPolicy('shadow').mode,'shadow');
      assert.equal(store.history(null,10,'routing_replay').length,enabled?2:0);
      assert.equal(prompts.length,6);
      const sample=store.history(task.id,1,'dispatcher_verified')[0].payload;
      const audit=store.audit(task.id);
      for(let mask=0;mask<64;mask++){
        const rows=structuredClone(audit);
        const source=rows.at(-2),review=rows.at(-1);
        if(mask&1)source.receipt=null;
        if(mask&2)review.usage.dispatchKey='old';
        if(mask&4)source.intent.criteriaHash='old';
        if(mask&8)source.receipt && (source.receipt.worktreeId='alien');
        if(mask&16)review.intent.version++;
        if(mask&32)review.intent.workerId=source.intent.workerId;
        assert.equal(Boolean(checkedPair({audit:()=>rows},done,sample,10)),mask===0);
      }
    }finally{c.close()}
  }
});
test('P7 all four-verdict traces respect replay identity and reset after a verified pass',t=>{
  for(let bits=0;bits<16;bits++){
    const {store,config}=fixture(t);
    config.adaptiveRouting='shadow';config.routingAutoRollback={enabled:true,threshold:2};
    const policy=store.changeRoutingPolicy('shadow',0,'enabled','2'.repeat(64));
    let streak=0;
    for(let i=0;i<4;i++){
      const failed=Boolean(bits&(1<<i));
      const sample={hash:String(i),verdict:failed?'regressed':'verified'};
      const receipt=store.recordRoutingReplay(config,policy.revision,sample);
      streak=failed?streak+1:0;
      assert.equal(receipt.policy.mode,streak===2?'shadow':'enabled');
      if(streak===2)break;
      assert.equal(store.recordRoutingReplay(config,policy.revision,sample).recorded,false);
    }
  }
});
