// Real Node process boundaries and separate SQLite histories. A peer is one
// short-lived stdio process per operation. No listener, daemon or external CLI.
import {spawnSync,execFileSync} from 'node:child_process';
import {join,resolve,sep} from 'node:path';
import {readFileSync,writeFileSync,existsSync,mkdirSync,appendFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {NativePeer,worker} from './native-peer.mjs';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs';
import {CONTRACT,ENVELOPE,canonicalHash} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {pendingOperations,unresolvedEffects} from '../../outputs/orca-super-agent/operation-journal.mjs';
import {boundRun} from '../../outputs/orca-super-agent/native-v2.mjs';
const base=resolve(import.meta.dirname,'../..');
const out=resolve(process.env.S5_EVIDENCE??'.','v2-process');
assert(out.startsWith(join(base,'work','s5-'))&&process.env.GIT_ALLOW_PROTOCOL==='file');
assert(process.env.NODE_OPTIONS?.includes('local-only.cjs'));
const [revision,mode,which]=process.argv.slice(2);
assert.match(revision,/^[a-f0-9]{40}$/);
if(mode)assert.match(which,/^[a-z0-9.-]+$/);
const dir=mode?join(out,which):out;
const [kind,barrier,side]=(which??'').split('.');
const paid=kind==='paid';
const stop=kind==='cancel'||kind==='quota',direct=kind==='direct',setup=kind==='setup';
const file=name=>join(dir,name),json=(name,data)=>writeFileSync(file(name),JSON.stringify(data,null,2)+'\n',{flag:'wx',flush:true});
const load=name=>JSON.parse(readFileSync(file(name)));
const invoke=(role,scenario,input)=>spawnSync(process.execPath,['--no-warnings',import.meta.filename,revision,role,scenario],
  {cwd:base,windowsHide:true,input:input&&JSON.stringify(input),timeout:role==='peer'?10000:45000,maxBuffer:8e6});
const read=response=>new TextDecoder('utf8',{fatal:true}).decode(response);
const die=(name,detail)=>{json(name,{which,pid:process.pid,...detail});process.exit(83)};
const times={before:0,after:1};

if(mode==='peer'){
  // The receiver authenticates its own preprovisioned scope and generation.
  const p=new NativePeer(dir,load('peer-pin.json').queueScope);
  const history=p.db.prepare('SELECT body,receipt FROM history ORDER BY rowid').all();
  if(!setup&&!direct){p.bound='term_original';p.runId='run_original'}
  for(const row of history){
    const i=JSON.parse(row.body),r=JSON.parse(row.receipt);
    if(r.proof.state!=='applied')continue;
    if(['worker.start','agent.launch'].includes(i.kind)){p.launch=r.result;p.i=i}
    if(['worker.stop','terminal.close'].includes(i.kind))p.termination=r.result;
    if(i.kind==='terminal.create')p.terminal=r.result.handle;
    if(i.kind==='run.create'){p.runId=r.result.runId;p.objective=r.result.objective;p.bound=r.result.handle}
  }
  if(paid)p.makeResult=(i,key,{target,content})=>{
    assert.equal(i.kind,'model.route');
    const packet=JSON.parse(Buffer.from(content).toString('utf8'));
    assert.equal(packet.input.goal,'Synthetic local task');
    assert.equal(target.call,1);assert.equal(target.remainingMicros,20);
    return {protocol:ENVELOPE,source:'provider-operation-history',target,contentSHA256:i.contentSHA256,
      budgetSHA256:i.budgetSHA256,receiverRequestId:key,providerRequestId:'provider-model-1',
      usage:{inputTokens:8,outputTokens:4,costMicros:6},decision:{action:'needs_input',phase:'implement',
        workerId:null,reason:'Test requires a check',instructions:'Please confirm the target'}};
  };
  if(kind==='quota'&&p.launch){
    p.quota();p.provider.at=load('peer-pin.json').at;p.provider.resetAt=p.provider.at+300000;
  }
  const {action,query,retry,packet}=JSON.parse(readFileSync(0,'utf8'));
  if(action==='mutate'){
    assert(packet&&Array.isArray(packet.argv));packet.content=Buffer.from(packet.content,'base64');
    const original=p.before;
    p.before=(i,payload)=>{
      original(i,payload);
      if(i.kind==='worker.stop'){
        assert(p.launch);assert.equal(payload.target.dispatchKey,p.i.dispatchKey);
        assert.equal(payload.target.dispatchId,p.launch.dispatchId);
        assert.equal(payload.target.sessionId,p.launch.sessionId);
      }
    };
    const intended=paid?'model.route':stop?'worker.stop':setup?'run.create':direct?'agent.launch':'worker.start';
    if(query.kind===intended&&barrier==='peer'){
      const interrupted=r=>die('peer-barrier.json',{stage:side,key:query.dispatchKey,state:r.proof.state,effects:p.count()});
      if(side==='before')p.beforeCommit=interrupted;else p.afterCommit=interrupted;
    }
    if(kind==='revoked')p.revoked=true;
    if(kind==='generation')p.runtime='changed-after-lookup';
    if(kind==='retry')p.rejectFirst=true;
  }
  assert(['capability','status','mutate','read'].includes(action));
  try{
    const result=action==='mutate'?await p.mutate(query,retry,packet):await p[action](query);
    process.stdout.write(JSON.stringify({ok:true,result}));
  }catch(e){process.stdout.write(JSON.stringify({ok:false,error:e.message}))}
  p.close();process.exitCode=0;
}else if(mode){
  const db=new Store(dir),who={receiverId:'native',runtimeId:'A',queueScope:db.queueIdentity()};
  if(mode==='issue')json('peer-pin.json',{...who,at:Date.now()});
  else assert.equal(load('peer-pin.json').queueScope,who.queueScope);
  function send(action,query,retry,packet){
    const body={action,query,retry,...(packet&&{packet:{...packet,content:Buffer.from(packet.content).toString('base64')}})};
    const r=invoke('peer',which,body);
    const entry={pid:r.pid,actor:process.pid,action,key:query.dispatchKey??null,kind:query.kind??query.type,
      requestHash:query.requestSHA256??canonicalHash(query),status:r.status,signal:r.signal,error:r.error?.message??null};
    appendFileSync(file('wire.jsonl'),JSON.stringify(entry)+'\n',{flush:true});
    if(r.stderr?.length)appendFileSync(file('peer.stderr.raw'),r.stderr);
    if(r.status===83){
      assert.equal(mode,'issue');assert.equal(barrier,'peer');
      return die('controller-barrier.json',{lostReceiverCommit:load('peer-barrier.json'),entry});
    }
    assert.equal(r.status,0,read(r.stderr));
    const reply=JSON.parse(read(r.stdout));if(!reply.ok)throw Error(reply.error);
    return reply.result;
  }
  const receiver={principal:who,capability:async i=>send('capability',i),read:async q=>send('read',q),
    status:async i=>send('status',i),mutate:async(i,r,p)=>send('mutate',i,r,p)};
  const config={mode:'orca',repoId:'fixture',projectPath:dir,dataDir:dir,staleMs:60000,maxAttempts:8,maxParallel:1,
    contract:CONTRACT,workers:[{...worker},{...worker,id:'backup',agent:'other',family:'alternate',model:'other-model'}],
    ...(!direct&&!setup&&{orcaRunId:'run_original',orcaCoordinatorHandle:'term_original'})};
  if(paid)Object.assign(config,{
    modelBudget:{mode:'enforce',routerUnits:2,taskUnits:20,dailyUnits:100,defaultUnits:1},
    router:{contract:CONTRACT,provider:'synthetic',model:'router',modelVersion:'r1',endpoint:'https://model.invalid/route',
      policy:'always',retention:'none',maxCalls:1,maxCostMicros:20,
      accountId:'budget-A',authorizationId:'permit-one',authorizationExpiresAt:load('peer-pin.json').at+300000}
  });
  const adapter=new Orca(config,{receiver}),controller=new Controller(config,db,adapter,paid?{modelReceiver:receiver}:{});
  const task=mode==='issue'?db.create('Synthetic local task'):db.get('A-001');
  assert.equal(task.id,'A-001');
  const snapshot=()=>{
    const row=db.get(task.id);
    const events=db.statement('SELECT seq,kind,payload FROM events ORDER BY seq').all().map(r=>({...r,payload:JSON.parse(r.payload)}));
    return {owner:db.controller()?.owner??null,state:row.state,run:row.run??null,stop:row.stopRequest??null,
      paid:row.routerIntent??null,charges:events.filter(e=>e.kind==='router_usage_v2').map(e=>e.payload),
      intent:row.launchToken??null,attempt:row.attempt,unknown:row.launchUncertain??false,
      events:events.map(r=>r.kind),journal:events.filter(r=>r.kind==='receiver_operation_v2').map(r=>r.payload),
      pending:pendingOperations(db),visiblePending:unresolvedEffects(db,db.queueIdentity()),coordinator:db.coordinatorRecovery('initial-supervision')};
  };
  if(mode==='recover')json('durable.json',snapshot());
  if(!setup)controller.start();
  if(mode==='issue'&&stop){
    await controller.tick();assert.equal(db.get(task.id).state,'running');
    if(kind==='cancel')db.cancel(task.id);
  }
  if(mode==='issue'&&barrier!=='peer'){
    const exec=db.db.exec.bind(db.db);
    db.db.exec=sql=>{
      if(sql==='COMMIT'){
        const x=snapshot(),row=x.journal.at(-1);
        const match=barrier==='reservation'?!!x.paid:
          barrier==='settlement'?x.charges.length===1:
          barrier==='prepare-stop'?x.stop?.phase==='prepared':
          barrier==='admit-stop'?x.stop?.phase==='admitted':
          barrier==='quota-hold'?!!x.run?.quotaStop:
          barrier==='terminal'?x.state===(kind==='quota'?'queued':'cancelled'):
          barrier==='attached'?x.state==='running'&&x.run?.contract===CONTRACT:
          barrier==='frozen'?x.unknown:
          row?.step===barrier&&row.intent.kind===(paid?'model.route':stop?'worker.stop':direct?'agent.launch':'worker.start');
        if(match){
          if(side==='after')exec(sql);
          die('controller-barrier.json',{sql,visible:x});
        }
      }
      return exec(sql);
    };
  }
  if(setup){
    const result=await adapter.setupCoordinator(dir,db).catch(()=>null);
    if(mode==='recover')json('setup-readback.json',result);
  }else if(stop){
    // Cancellation can settle only on the independent read after the ACK.
    const reads=mode==='recover'?3:kind==='cancel'&&barrier==='terminal'?2:1;
    for(let n=0;n<reads;n++)await controller.observe(db.get(task.id));
  }else{
    await controller.tick();
    if(mode==='recover')await controller.tick();
  }
  if(mode==='issue')throw Error('commit barrier not reached '+which);
  json('reconciled.json',snapshot());
  if(!setup)controller.close();
  db.close();
}else{
  const git=(...args)=>execFileSync('git',args,{cwd:base,encoding:'utf8'}).trim();
  assert.equal(git('rev-parse','HEAD'),revision);assert.equal(git('remote'),'');
  mkdirSync(out);const cases=[];
  const pair=(family,...points)=>{for(const p of points)for(const side of Object.keys(times))cases.push([family,p,side].join('.'))};
  pair('worker','prepared','admitted','peer','applied','attached');
  pair('direct','peer');
  pair('retry','retry-admitted');
  pair('cancel','prepare-stop','admit-stop','admitted','peer','applied','terminal');
  pair('quota','quota-hold','peer','terminal');
  pair('setup','peer');
  pair('paid','reservation','prepared','admitted','peer','applied','settlement');
  cases.push('revoked.frozen.after','generation.frozen.after');
  const rows=[],errors=[];
  for(const scenario of cases){
    const [family,point,stage]=scenario.split('.'),post=stage==='after';
    const at=join(out,scenario);mkdirSync(at);
    const get=name=>JSON.parse(readFileSync(join(at,name)));
    const run=(role,code)=>{
      const r=invoke(role,scenario);
      for(const channel of ['stdout','stderr'])writeFileSync(join(at,role+'.'+channel+'.raw'),r[channel]??Buffer.alloc(0),{flag:'wx'});
      writeFileSync(join(at,role+'.json'),JSON.stringify({role,scenario,pid:r.pid,exit:r.status,signal:r.signal,error:r.error?.message??null}),{flag:'wx'});
      assert.equal(r.status,code,role+' failed '+read(r.stderr??Buffer.alloc(0)).slice(-500));
      assert(!r.signal&&!r.error);return r.pid;
    };
    try{
      const first=run('issue',83),second=run('recover',0);
      const marker=get('controller-barrier.json'),durable=get('durable.json'),final=get('reconciled.json');
      const wire=readFileSync(join(at,'wire.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
      assert.equal(marker.pid,first);assert.notEqual(first,second);
      assert(wire.every(w=>!w.signal&&!w.error&&w.pid!==w.actor&&
        (w.status===0||w.status===83&&point==='peer'&&w.actor===first)));
      if(point==='peer')assert.equal(wire.filter(w=>w.status===83).length,1);
      const peerDB=new DatabaseSync(join(at,'synthetic-receiver.sqlite'),{readOnly:true});
      const calls=peerDB.prepare('SELECT op,key FROM calls ORDER BY seq').all();
      const effects=peerDB.prepare('SELECT op,result FROM effects ORDER BY rowid').all();
      const remote=peerDB.prepare('SELECT op,body,receipt FROM history ORDER BY rowid').all();
      peerDB.close();
      const localEffects=wire.filter(w=>w.action==='mutate');
      assert.deepEqual(calls.map(c=>c.op),localEffects.map(w=>w.key));
      for(const effect of effects){
        const original=remote.find(r=>r.op===effect.op);
        assert(original);
        const proof=JSON.parse(original.receipt).proof,body=JSON.parse(original.body);
        assert.equal(proof.resultSHA256,canonicalHash(JSON.parse(effect.result)));
        assert.deepEqual(body,proof.intent);assert.equal(body.dispatchKey,effect.op);
        assert(final.journal.some(e=>e.intent.requestSHA256===body.requestSHA256&&e.step==='admitted'));
      }
      const sendBySuccessor=localEffects.filter(w=>w.actor===second);
      const prepared=family==='cancel'&&(point==='prepare-stop'||point==='admit-stop'&&!post);
      const unclaimedQuota=family==='quota'&&point==='quota-hold'&&!post;
      if(unclaimedQuota){
        assert(!durable.run.quotaStop);
        assert(!durable.events.includes('quota_stop_requested'));
        assert(!durable.journal.some(r=>r.intent.kind==='worker.stop'));
        assert(!localEffects.some(r=>r.actor===first&&r.kind==='worker.stop'));
      }
      const firstPaid=family==='paid'&&point==='reservation'&&!post;
      if(firstPaid){
        assert(!durable.paid);assert(!durable.events.includes('router_intent'));assert(!durable.events.includes('budget_reserved'));
        assert(!durable.journal.length);assert(!localEffects.some(r=>r.actor===first));
      }
      assert.equal(sendBySuccessor.length,Number(prepared||unclaimedQuota||firstPaid));
      if(prepared&&durable.stop)assert.equal(sendBySuccessor[0].key,durable.stop.requestId);
      if(marker.visible&&post)assert.deepEqual(durable,marker.visible);
      if(marker.visible&&!post)assert.notDeepEqual(durable,marker.visible);
      const eventCount=k=>final.events.filter(v=>v===k).length;
      if(family==='paid'){
        const sent=firstPaid||['peer','applied','settlement'].includes(point);
        const applied=sent&&(point!=='peer'||post);
        const consumed=firstPaid||point==='settlement'&&post;
        assert.equal(calls.length,Number(sent));assert.equal(effects.length,Number(applied));
        assert.equal(final.state,'needs_input');assert.equal(final.attempt,0);
        assert.equal(eventCount('budget_reserved'),1);assert.equal(eventCount('router_intent'),1);
        assert.equal(eventCount('router_receipt'),Number(consumed));
        assert.equal(eventCount('router_reconciled'),Number(applied&&!consumed));
        assert.equal(final.charges.length,Number(applied));
        assert.equal(eventCount('dispatch_intent'),0);
        if(applied){
          assert.equal(final.paid,null);assert.equal(final.charges[0].key,calls[0].op);
          assert.equal(final.charges[0].usage.costMicros,6);
          assert.equal(final.charges[0].providerRequestId,'provider-model-1');
          assert.equal(final.charges[0].receiptSHA256,JSON.parse(remote[0].receipt).proof.resultSHA256);
          assert.equal(final.pending.length,0);
        }else{
          assert(final.paid);assert.deepEqual(final.paid,durable.paid);
          assert.equal(final.paid.target.call,1);
          assert(wire.every(r=>r.actor!==second||r.action==='status'||r.action==='read'));
        }
        assert.equal(final.visiblePending.length,Number(!applied));
        if(!applied)assert.equal(final.visiblePending[0].operationId,final.paid.key);
        if(point==='reservation'&&post||point==='prepared'&&!post)assert.equal(durable.visiblePending[0].state,'reserved');
        if(point==='settlement'&&!post||point==='applied'&&post)assert.equal(durable.visiblePending[0].state,'unsettled');
        if(!firstPaid&&sent)assert.equal(calls[0].op,marker.visible?.paid?.key??durable.paid?.key??final.charges[0].key);
      }else if(family==='setup'){
        assert.equal(calls.length,2);assert.equal(effects.length,1+Number(post));
        const restored=get('setup-readback.json');
        if(post)assert.deepEqual(restored,{orcaRunId:'run_original',orcaCoordinatorHandle:'term_original'});
        else assert.equal(restored,null);
        assert.equal(final.coordinator.phase,post?'bound':'bind-pending');
      }else if(family==='cancel'||family==='quota'){
        const sent=point==='peer'||point==='applied'||point==='terminal'||prepared||unclaimedQuota;
        const effective=sent&&(point!=='peer'||post);
        assert.equal(calls.length,1+Number(sent));assert.equal(effects.length,1+Number(effective));
        if(family==='quota')assert.equal(eventCount('quota_stop_requested'),1);
        if(family==='cancel'){
          assert.equal(final.state,effective?'cancelled':'cancel_pending');
          assert.equal(eventCount('stop_confirmed'),Number(effective));
          if(!effective)assert.equal(final.stop.requestId,durable.stop.requestId);
        }else{
          assert.equal(final.state,effective?'queued':'running');
          assert.equal(eventCount('worker_reassign'),Number(effective));
          assert.equal(eventCount('provider_usage_v2'),Number(effective));
        }
        if(effective)assert.equal(final.run,null);
        else assert.equal(final.run.dispatchId,'disp-original');
        assert.equal(final.attempt,1);
      }else{
        const expected=point==='attached'||point==='applied'||point==='peer'&&post;
        const called=point==='peer'||point==='attached'||point==='applied'||point==='frozen'||point==='retry-admitted';
        assert.equal(calls.length,Number(called));assert.equal(effects.length,Number(expected));
        assert.equal(final.state,expected?'running':'attention');
        assert.equal(final.attempt,1);assert.equal(final.unknown,!expected);
        if(expected){
          const db=new Store(at);try{assert(boundRun(db,final.run))}finally{db.close()}
          assert.equal(final.run.receiverIntent.dispatchKey,calls[0].op);
          assert.equal(final.run.receiverIntent.launchToken,final.intent);
        }else assert.equal(final.run,null);
        assert.equal(eventCount('launch_replay_admitted'),Number(point==='retry-admitted'&&post));
      }
      const report={scenario,first,second,issueExit:83,recoverExit:0,wireCalls:wire.length,originalCalls:calls,
        successorSends:sendBySuccessor.length,effects:effects.map(e=>e.op),durable:durable.state,final:final.state,
        orderedEvents:final.events,steps:final.journal.map(e=>e.step),pending:final.pending};
      writeFileSync(join(at,'result.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
      rows.push(report);console.log('CASE',scenario,JSON.stringify([calls.length,sendBySuccessor.length,effects.length,final.state]));
    }catch(e){
      errors.push({scenario,error:e.message,stack:e.stack});console.log('FAIL',scenario,e.message.slice(0,220));
    }
  }
  json('results.json',{revision,node:process.version,rows,errors});
  assert(!existsSync(process.env.S4_BLOCK_LOG));console.log('SUMMARY',JSON.stringify({total:cases.length,passed:rows.length,failed:errors.length}));
  assert.equal(errors.length,0,errors[0]?.scenario);
}
