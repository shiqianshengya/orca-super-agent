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
