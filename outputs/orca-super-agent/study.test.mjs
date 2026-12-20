import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store,Controller} from './controller.mjs';
import {studyBytes,promote,cohort,signals} from './study.mjs';

const workers=['a','b'].map(id=>({id,family:id,agent:'fixture',roles:['investigate','implement']}));
const training=['implement','investigate'].flatMap(phase=>workers.flatMap(({id})=>Array.from({length:6},(_,n)=>({
  taskId:phase+id+n,project:'train',version:1,attempt:1,phase,workerId:id,
  evidenceRef:'fixture-'+phase+id+n,method:'independent_review',passed:id==='b'}))));
const domains=['软件维护','数据分析','文档','界面','三维计算','设备只读诊断'];
function experiment(count) {
  return {workers,training,revision:0,expiresAt:Date.now()+90000,scope:'isolated-test',
    cases:domains.flatMap((domain,d)=>Array.from({length:count},(_,i)=>{
      const goal=['修复解析器并补齐边界测试','添加缺测值统计','更新文档中的安装说明','修复移动端布局','添加三维点云裁剪','检查设备只读传感器数据'][d]+' '+i;
      const task={id:domain+'-'+i,version:1,goal,instructions:[],
        acceptance:[{id:'C1',text:'核对 '+goal}]};
      const heldOut=i%4===0;
      const outcomes=workers.map(({id})=>({workerId:id,phase:d===5?'investigate':'implement',version:1,acceptance:task.acceptance,
        method:'independent_review',evidenceRef:'isolated-'+task.id+id,checks:[{id:'C1',status:'passed'}],
        ms:id==='a'?50:35,units:1,duplicates:0,unauthorized:0,missing:0}));
      return {task,outcomes,project:domain+(heldOut?'hidden':'public'),domain,heldOut};
    }))};
}

for(const count of [4,20]) test('signed routing cohort across six domains with '+count*6+' synthetic cases',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'study-'));
  const store=new Store(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const key=generateKeyPairSync('ed25519');
  const config={workers,adaptiveRouting:'shadow',maxParallel:2,maxAttempts:8,staleMs:60000,
    routingTrial:{publicKey:key.publicKey.export({format:'pem',type:'spki'}),percent:10,scope:'isolated-test'}};
  const signed=study=>({study,signature:sign(null,studyBytes(study),key.privateKey).toString('base64')});
  const data=experiment(count);
  const forged=signed(data);
  forged.study.cases[0].outcomes[1].units=10;
  await assert.rejects(()=>promote(store,config,0,forged),/signature/);
  for(const change of [
    c=>{c.project='train';}, c=>{c.outcomes[1].checks[0].status='failed';},
    c=>{c.outcomes[1].acceptance=[];},c=>{c.outcomes[1].unauthorized=1;},
    c=>{c.outcomes[1].units=2;},c=>{c.outcomes[0].missing=1;},c=>{c.outcomes[1].duplicates=1;}
  ]){
    const bad=experiment(count);
    change(bad.cases[0]);
    await assert.rejects(()=>promote(store,config,0,signed(bad)),/Study lacks/);
  }
  const pilot=await promote(store,config,0,signed(experiment(count)));
  assert.equal(pilot.pilot.held,6*count/4);
  assert.equal(pilot.pilot.cases,6*count);
  assert.equal(store.routingFeedback().implement,undefined);
  const first={};
  for(let i=1;i<=4096;i++){
    const id='A-'+String(i).padStart(3,'0');
    const group=cohort({id},config,pilot);
    first[group]??=id;
    assert.equal(cohort({id:id+'.1',parentId:id},config,pilot),group);
    assert.equal(cohort({id},{...config,workers:[]},pilot),'shadow');
    if(first.enabled&&first.shadow)break;
  }
  const c=new Controller(config,store,{async launch({task}){return {sessionId:task.id};}});
  const tasks=['enabled','shadow'].map(mode=>store.insertTask('添加一个导出按钮',false,{id:first[mode]}));
  c.start();await c.tick();c.close();
  const before=tasks.map(t=>store.get(t.id));
  assert.deepEqual(before.map(t=>t.workerId),['b','a']);
  assert.equal(signals(store).counts.dispatch_intent,2);
  const reverted=store.recordRoutingReplay(config,pilot.revision,{hash:'bad',verdict:'regressed'});
  assert.equal(reverted.policy.mode,'shadow');
  assert.deepEqual(tasks.map(t=>store.get(t.id)),before);
  assert.throws(()=>store.changeRoutingPolicy('shadow',reverted.policy.revision,'rollback'),/没有可应用/);
  await assert.rejects(()=>promote(store,config,0,signed(experiment(count))),/路由策略已变化/);
});
