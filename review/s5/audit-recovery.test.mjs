import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs';
import {operate,pendingOperations} from '../../outputs/orca-super-agent/operation-journal.mjs';
import {canonicalHash,CONTRACT} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {Peer,sample,policy} from './peer.mjs';
import {rig} from './native-peer.mjs';
const temp=t=>{const dir=mkdtempSync(join(tmpdir(),'s5-check-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:4}));return dir;};
for(const kind of ['envelope','bound-result','wrong-request','wrong-intent','old-revision','unbound-result']){
  test('V2 restart after applied ACK and missing history / '+kind, async t=>{
    const dir=temp(t),peer=new Peer(dir),store=new Store(dir);
    const i=sample({},'model.route'),rules=policy(),read=peer.status.bind(peer);
    let resumed;try{
      peer.status=async()=>null;assert.equal((await operate(store,i,peer,rules)).state,'unknown');store.close();
      resumed=new Store(dir);
      peer.status=async request=>{const res=await read(request),proof={...res.proof};
        if(kind.endsWith('result')){
          const result={refusal:'请停止本次操作。'};if(kind==='bound-result')proof.resultSHA256=canonicalHash(result);
          return {proof,result};
        }
        proof.error={kind:'content_filter',message:'请停止本次操作。'};
        if(kind==='wrong-request')proof.requestId='not-this-request';
        if(kind==='wrong-intent')proof.intent=sample({dispatchKey:'other'},'model.route');
        if(kind==='old-revision')proof.revision=0;
        return {...res,proof};
      };
      const outcome=await operate(resumed,i,peer,rules,true);
      const expected=['envelope','bound-result'].includes(kind);
      if(expected){assert.deepEqual(outcome,{state:'refused',reason:'请停止本次操作。'});assert.equal(pendingOperations(resumed)[0].state,'refused');}
      else assert.notEqual(outcome.state,'refused');
      resumed.close();resumed=new Store(dir);peer.status=read;
      const after=await operate(resumed,i,peer,rules,true);
      if(expected)assert.deepEqual(after,{state:'refused',reason:'请停止本次操作。'});
      else assert(['applied','conflict'].includes(after.state));
      assert.equal(peer.count(),1);assert.equal(peer.calls().length,1);
    }finally{try{store.close()}catch{}resumed?.close();peer.close();}
  });
}
for(const advertised of ['legacy',CONTRACT])test('Strict worker service never calls a self-declared adapter / '+advertised,async t=>{
  const f=rig(t,{started:false,supervised:false}),calls=[];
  const fake={contract:advertised,...Object.fromEntries(['launch','recover','inspect','stop','ensureCoordinator'].map(k=>[k,async()=>{calls.push(k);return null}]))};
  const c=new Controller(f.config,f.store,fake,{requireVerifiedEffects:true});
  c.start();try{
    await c.tick({waitForDispatch:true});const task=f.store.get(f.task.id);
    assert.deepEqual(calls,[]);assert.equal(task.state,'needs_input');assert.equal(task.attempt,0);
    assert.equal(f.store.history(task.id,100,'worker_receiver_read_only').length,1);
    assert.equal(f.store.history(task.id,100,'budget_reserved').length,0);
  }finally{c.close()}
});
test('Strict worker service accepts the original host-injected conditional native receiver',async t=>{
  const f=rig(t,{started:false}),c=new Controller(f.config,f.store,null,{requireVerifiedEffects:true,nativeReceiver:f.peer});
  c.start();try{await c.tick({waitForDispatch:true});assert.equal(f.store.get(f.task.id).state,'running');
    assert.equal(f.peer.actions.filter(x=>x.kind==='worker.start').length,1);
    assert.equal(f.store.get(f.task.id).run.contract,CONTRACT);
  }finally{c.close()}
});
for(const phase of ['not-started','in-flight','already-started'])test('Strict takeover preserves unproven detached helper without control / '+phase,async t=>{
  const f=rig(t,{started:false,supervised:false});const seen=[],fake={contract:CONTRACT};
  for(const k of ['recover','inspect','stop','launch','ensureCoordinator'])fake[k]=async()=>{seen.push(k);return null;};
  const prior=new Controller(f.config,f.store,null);prior.start();
  f.prepare();const original=phase==='not-started'?null:{kind:'direct-peer',dispatchId:'original',sessionId:'original',version:1,attempt:1,helperPhase:phase};
  f.store.change(f.task.id,r=>Object.assign(r,{state:original?'cancel_pending':'launching',launchUncertain:!original,run:original}));
  const disk=join(f.dir,'synthetic-helper-checkpoint.json');const bytes=JSON.stringify({phase,dispatchKey:'local-dispatch',writes:phase==='already-started'?1:0});
  writeFileSync(disk,bytes);prior.close();
  const c=new Controller(f.config,f.store,fake,{requireVerifiedEffects:true});c.start();
  try{
    const task=f.store.get(f.task.id);
    if(task.run)await c.observe(task);else await c.recover(task);
    await c.tick({waitForDispatch:true});
    assert.deepEqual(seen,[]);assert.equal(f.peer.count(),0);assert.equal(f.peer.calls().length,0);
    assert.equal(readFileSync(disk,'utf8'),bytes);assert.deepEqual(f.store.get(f.task.id).run,original);
  }finally{c.close()}
});
for(const mode of ['peer','codex'])test('Actual serve --once leaves unverified worker and run directory untouched / '+mode,t=>{
  const dir=temp(t),dataDir=join(dir,'state'),cfg=join(dir,'project.json'),invalid=join(dir,'not-installed.exe');
  writeFileSync(cfg,JSON.stringify({mode,projectPath:dir,dataDir,peerPath:invalid,codexPath:invalid,workers:[{id:'w',agent:'codex',model:'fixture',roles:['any']}]}));
  const entry=new URL('../../outputs/orca-super-agent/agent.mjs',import.meta.url),argv=p=>[...p,'--config',cfg,'--json'];
  const invoke=p=>{const r=spawnSync(process.execPath,['--no-warnings',fileURLToPath(entry),...argv(p)],{encoding:'utf8',cwd:dir,windowsHide:true,timeout:30000});
    assert.ifError(r.error); assert.equal(r.status,0,r.stderr); return r.stdout;};
  invoke(['new','Synthetic task to check worker dispatch']);invoke(['serve','--once']);const status=JSON.parse(invoke(['status','A-001']));
  const db=new Store(dataDir);try{
    assert.equal(db.get('A-001').state,'needs_input');assert.equal(db.get('A-001').attempt,0);
    assert.equal(db.history('A-001',100,'worker_receiver_read_only').length,1);assert(!existsSync(join(dataDir,'runs')));assert(status);
  }finally{db.close()}
});
