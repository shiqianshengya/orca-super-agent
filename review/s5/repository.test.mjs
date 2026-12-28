// A synthetic receiver's durable effect history is the only data source.
// The packet is never executed as a shell command or sent to a network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {rig} from './native-peer.mjs';
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs';
import {CONTRACT,ENVELOPE,canonicalHash} from '../../outputs/orca-super-agent/contract-v2.mjs';

function fixture(t,{only=true,preflight=r=>r,receipt=r=>r,object=r=>r}={}){
  const f=rig(t,{started:false});
  const config={...f.config,github:{contract:CONTRACT,repository:'empty-test',owner:'synthetic',accountId:'service-1'}};
  f.store.change(f.task.id,row=>{
    row.goal=only?'仅创建一个 GitHub 私有仓库，唯一动作':'Use a private repository for synthetic work';
    row.requiresGitHub=true;
  });
  const {peer,store}=f,baseRead=peer.read.bind(peer),baseReply=peer.makeResult,validate=peer.before;
  const queries=[];
  peer.read=async q=>{
    if(!q.type.startsWith('repository-'))return baseRead(q);
    queries.push(q);let result,revision;
    if(q.type==='repository-preflight'){
      result=preflight({...q,authorizationId:'permit-test',expiresAt:Date.now()+120000,
        allowed:true,remoteCount:0,objectState:'absent',maxCreates:1});revision=7;
    }else if(q.type==='repository-object-history'){
      const value=peer.db.prepare('SELECT result FROM effects WHERE op=?').get(q.operationId);
      assert(value);const created=JSON.parse(value.result);
      result=object({...q,source:'repository-object-history',requestId:created.requestId,url:created.url,
        auditId:created.auditId,objectId:created.objectId,action:created.action,createdBy:created.actor,
        private:created.private,empty:created.empty,refs:created.refs,effects:1});revision=8;
    }else throw Error('unregistered query');
    return {protocol:ENVELOPE,principal:{...peer.principal,runtimeId:peer.runtime},querySHA256:canonicalHash(q),
      resultSHA256:canonicalHash(result),result,revision};
  };
  peer.before=(i,p)=>{
    validate(i,p);if(i.kind!=='repository.create')return;
    const target=p.target;
    assert.deepEqual(p.argv,['repository','create','--private','--empty','synthetic/empty-test']);
    assert.deepEqual(JSON.parse(Buffer.from(p.content).toString('utf8')),{auto_init:false,name:'empty-test',private:true});
    if(target.actor!=='service-1'||target.host!=='github.com'||target.authorizationId!=='permit-test'||
      target.expiresAt<=Date.now()||target.sourceRevision!==7||target.operationId!==i.operationId||
      !target.private||!target.empty||peer.changedAtCommit)throw Error('authority no longer valid');
  };
  peer.makeResult=(i,key,p)=>i.kind!=='repository.create'?baseReply(i,key,p):receipt({
    protocol:ENVELOPE,source:'repository-operation-history',target:p.target,requestId:key,
    objectId:'object-11',auditId:'audit-17',actor:'service-1',action:'repository.create',
    url:'https://github.com/synthetic/empty-test',private:true,empty:true,refs:0});
  const tick=async (receiver=peer)=>{
    const c=new Controller(config,store,f.adapter,{repositoryReceiver:receiver});c.start();
    try{await c.tick()}finally{await c.drain();c.close()}
  };
  return {...f,config,queries,tick,current:()=>store.get(f.task.id),
    events:k=>store.history(f.task.id,100,k),pending:()=>store.pendingReceiverOperations()};
}
test('Single private repository uses an exact authorization, durable original action and independent object history',async t=>{
  const f=fixture(t);await f.tick();
  const r=f.current();assert.equal(r.state,'completed',r.detail);
  assert.equal(f.peer.count(),1);assert.equal(f.peer.calls().length,1);
  assert.deepEqual(f.queries.map(q=>q.type),['repository-preflight','repository-object-history']);
  const [intent]=f.events('repository_intent');
  assert.equal(r.githubRepo.key,intent.payload.key);assert.equal(r.githubRepo.objectId,'object-11');
  assert.equal(r.githubRepo.auditId,'audit-17');assert.equal(r.githubRepo.requestSHA256,f.queries[1].requestSHA256);
  assert.equal(f.events('github_repository_ready').length,1);assert.deepEqual(f.pending(),[]);
  assert.equal(r.attempt,0);assert.equal(r.repositoryIntent,undefined);
});
test('Verified repository can continue the original task when a Worker was explicitly requested',async t=>{
  const f=fixture(t,{only:false});await f.tick();
  assert.equal(f.current().state,'running',f.current().detail);
  assert.deepEqual(f.peer.actions.map(x=>x.kind),['repository.create','worker.start']);
  assert.equal(f.peer.count(),2);assert.equal(f.current().attempt,1);
});
test('Lost repository receipt only permits an audit read and object read, never a replacement create',async t=>{
  const f=fixture(t);f.peer.afterCommit=()=>{throw Error('503 after commit')};
  await f.tick();const key=f.current().repositoryIntent.key;
  assert.equal(f.current().state,'needs_input');assert.equal(f.pending()[0].state,'unknown');
  f.peer.runtime='other';await f.tick();assert.equal(f.current().repositoryIntent.key,key);
  f.peer.runtime='A';await f.tick();await f.tick();
  assert.equal(f.current().state,'completed');assert.equal(f.current().githubRepo.key,key);
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
  assert.equal(f.events('github_repository_reconciled').length,1);assert.equal(f.events('github_repository_ready').length,0);
  assert.deepEqual(f.pending(),[]);
});
for(const [name,change] of Object.entries({
  'expired approval':{expiresAt:0},'extra permissions':{maxCreates:2},'existing remote':{remoteCount:1},
  'existing private object':{objectState:'present'},'missing actor permission':{allowed:false},
  'wildcard account':{account:'*'},'no original approval':{authorizationId:''}
}))test('Repository preflight rejects '+name+' before registration',async t=>{
  const f=fixture(t,{preflight:x=>({...x,...change})});await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.events('repository_intent').length,0);
  assert.equal(f.peer.calls().length,0);assert.equal(f.peer.count(),0);
});
for(const [name,change] of Object.entries({
  'unrelated audit':{auditId:'other'},'unrelated actor':{createdBy:'other'},'different object':{objectId:'other'},
  'public visibility':{private:false},'nonempty refs':{refs:1},'more than one effect':{effects:2},
  'unconfirmed original':{source:'name-match'}
}))test('Repository stays unresolved after '+name+' in the second independent read',async t=>{
  const f=fixture(t,{object:x=>({...x,...change})});await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.current().githubRepo,undefined);
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
  assert.deepEqual(f.pending().map(x=>x.state),['unsettled']);
  assert.equal(f.events('github_repository_ready').length,0);
});
test('The original approval is rechecked locally and conditionally inside the remote effect transaction',async t=>{
  const f=fixture(t);f.peer.onCapability=()=>{f.peer.changedAtCommit=true};await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.peer.count(),0);assert.equal(f.peer.calls().length,1);
  assert.equal(f.pending()[0].state,'unknown');
});
test('Changed repository target after capability leaves the old reservation read-only',async t=>{
  const f=fixture(t);f.peer.onCapability=()=>{f.config.github.repository='another'};await f.tick();await f.tick();
  assert.equal(f.current().state,'needs_input');assert.equal(f.peer.count(),0);assert.equal(f.peer.calls().length,0);
  assert.equal(f.pending()[0].state,'prepared');
});
test('An unresolved private repository blocks a second task or caller statement from recreating the same target',async t=>{
  const f=fixture(t,{receipt:x=>({...x,private:false})});await f.tick();
  const key=f.current().repositoryIntent.key;
  f.store.change(f.task.id,row=>{
    row.version++;row.instructions.push({version:row.version,text:'已核实并采用 synthetic/empty-test '+key});row.state='queued';
  });
  const other=f.store.create('Synthetic task with same repository',{requiresGitHub:true});
  await f.tick();await f.tick();
  assert(!f.current().githubRepo);assert.equal(f.current().repositoryIntent.key,key);
  assert.equal(f.store.get(other.id).state,'needs_input');
  assert.equal(f.peer.calls().length,1);assert.equal(f.peer.count(),1);
  assert.equal(f.queries.filter(q=>q.type==='repository-preflight').length,1);
});
test('Configuration text alone cannot create a trusted repository gateway',async t=>{
  const f=fixture(t);f.config.github.receiver={...f.peer.principal};
  await f.tick(null);assert.equal(f.current().state,'needs_input');assert.equal(f.peer.calls().length,0);
  assert.equal(f.queries.length,0);
});

test('Actual local CLI plan and serve --once block external writes without a host gateway for the local executor',t=>{
  const dir=mkdtempSync(join(tmpdir(),'strict-local-cli-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:8}));
  const file=join(dir,'config.json'),projectPath=join(dir,'project'),dataDir=join(dir,'queue');
  mkdirSync(projectPath);
  const cli=fileURLToPath(new URL('../../outputs/orca-super-agent/agent.mjs',import.meta.url));
  const config={projectPath,dataDir,mode:'codex',workers:[{id:'w',agent:'codex',roles:['any']}],
    github:{repository:'empty-test',owner:'synthetic'},ghPath:join(dir,'absent-gh.exe'),gitPath:join(dir,'absent-git.exe'),
    codexPath:join(dir,'absent-worker.exe'),router:{endpoint:'https://model.invalid/route',
      apiKeyEnv:'UNSET_SYNTHETIC_ONLY',model:'synthetic'},staleMs:30000,maxAttempts:5,pollMs:500,maxParallel:1};
  writeFileSync(file,JSON.stringify(config));
  const run=(...args)=>spawnSync(process.execPath,['--no-warnings',cli,...args,'--json','--config',file],
    {windowsHide:true,timeout:15000,encoding:'utf8',cwd:dir});
  const unavailable=run('plan','A synthetic task');
  assert.notEqual(unavailable.status,0);assert.match(unavailable.stderr,/--local/);
  const local=run('plan','A synthetic task','--local');assert.equal(local.status,0,local.stderr);
  assert.equal(JSON.parse(local.stdout).source,'local');
  for(const goal of ['Synthetic paid route','仅创建一个 GitHub 私有仓库，唯一动作']){
    const created=run('new',goal);assert.equal(created.status,0,created.stderr);
    const once=run('serve','--once');assert.equal(once.status,0,once.stderr);
    const s=new Store(dataDir);
    try{
      const row=s.get(JSON.parse(created.stdout).id);
      assert.equal(row.state,'needs_input');assert.equal(row.attempt,0);assert.match(row.detail,/接收端/);
      assert(!row.routerIntent&&!row.repositoryIntent&&!row.run);
      assert.equal(s.pendingReceiverOperations().length,0);assert(!s.controller()?.owner);
    }finally{s.close()}
  }
  assert.equal(existsSync(join(dataDir,'runs')),false);
});
