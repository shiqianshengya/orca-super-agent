import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync,mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Approvals } from '../outputs/orca-super-agent/approvals.mjs';
import { Store, Controller } from '../outputs/orca-super-agent/controller.mjs';
import { taskCommand } from '../outputs/orca-super-agent/task-commands.mjs';

function fixture(t, diverged = false, conflict = false) {
  const folder = mkdtempSync(join(tmpdir(), 'super-agent-merge-'));
  const project = join(folder, 'project');
  const workspace = join(folder, 'workspace');
  const data = join(folder, 'state');
  mkdirSync(project);
  const git = (path, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
    { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (path, file, value) => {
    writeFileSync(join(path, file), value + '\n');
    git(path, 'add', '--', file);
    git(path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', value);
    return git(path, 'rev-parse', 'HEAD');
  };
  git(project, 'init', '-b', 'main');
  const base = commit(project, 'base.txt', 'base');
  git(project, 'branch', 'release');
  git(project, 'worktree', 'add', '-b', 'feature', workspace);
  const source = commit(workspace, conflict ? 'base.txt' : 'feature.txt', 'feature');
  const advance = (file = 'target.txt', value = 'target') => {
    const path = join(folder, 'release-temp');
    git(project, 'worktree', 'add', path, 'release');
    const head = commit(path, file, value);
    git(project, 'worktree', 'remove', path);
    return head;
  };
  const target = diverged ? advance(conflict ? 'base.txt' : 'target.txt') : base;
  const config = { projectPath: project, dataDir: data };
  let store = new Store(data);
  const task = store.create('实现并交付');
  store.change(task.id, (row) => {
    row.state = 'completed';
    row.worktreePath = workspace;
    row.result = { version: 1, summary: 'verified', verifiedCommit: source };
  });
  t.after(() => {
    store.close();
    rmSync(folder, { recursive: true, force: true, maxRetries:5 });
  });
  return {
    folder, project, workspace, data, base, source, target, task, advance, commit, git,
    get approvals() { return new Approvals(store, config); },
    get store() { return store; },
    restart() { store.close(); store = new Store(data); },
  };
}

test('S3 approval preview does not place objects in real isolated repository',async t=>{
 const f=fixture(t,true);const count=()=>f.git(f.project,'count-objects','-v');const before=count();const card=await f.approvals.prepareMerge(f.task.id,1,'release');assert.equal(card.method,'merge-commit');assert.equal(count(),before);
});
for(const phase of ['legacy-applying','lost-claim','revoked'])test('S3 applying card '+phase+' cannot emit new Git mutation',async t=>{
 const f=fixture(t,true);const a=f.approvals,card=await a.prepareMerge(f.task.id,1,'release');a.decide(card.id,'approve');
 if(phase!=='revoked')a.put({...a.get(card.id),status:'applying',...(phase==='lost-claim'&&{gitClaim:{id:'lost',owner:null,steps:{'commit-tree':'admitted'}}})});
 const trace=join(f.folder,'trace.jsonl');writeFileSync(trace,'');const old=process.env.GIT_TRACE2_EVENT;process.env.GIT_TRACE2_EVENT=trace;
 try {await a.execute(phase==='revoked'?'stale-grant':undefined);await a.execute(phase==='revoked'?'stale-grant':undefined)}finally{if(old==null)delete process.env.GIT_TRACE2_EVENT;else process.env.GIT_TRACE2_EVENT=old}
 const calls=readFileSync(trace,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse).filter(r=>r.event==='start').map(r=>r.argv.join(' '));
 assert.deepEqual(calls.filter(c=>/\b(commit-tree|update-ref|worktree (add|remove)|merge-tree --write-tree)\b/.test(c)),[]);
 assert.equal(f.git(f.project,'rev-parse','release'),f.target);
});
test('S3 concurrently approved Git card produces one commit-tree and exactly one ref update',async t=>{
 const f=fixture(t,true),a=f.approvals,b=f.approvals;const card=await a.prepareMerge(f.task.id,1,'release');a.decide(card.id,'approve');const trace=join(f.folder,'git-writes.jsonl');writeFileSync(trace,'');const old=process.env.GIT_TRACE2_EVENT;process.env.GIT_TRACE2_EVENT=trace;
 try{await Promise.all([a.execute(),b.execute()])}finally{if(old==null)delete process.env.GIT_TRACE2_EVENT;else process.env.GIT_TRACE2_EVENT=old}
 const starts=readFileSync(trace,'utf8').trim().split(/\r?\n/).map(JSON.parse).filter(r=>r.event==='start').map(r=>r.argv);
 assert.equal(starts.filter(argv=>argv.includes('commit-tree')).length,1);assert.equal(starts.filter(argv=>argv.includes('update-ref')).length,1);
 assert.equal(f.approvals.get(card.id).status,'applied');assert.equal(f.git(f.project,'rev-parse','release'),f.approvals.get(card.id).resultHead);
});

test('S3 configured merge driver is rejected before preview writes new repository objects',async t=>{const f=fixture(t,true);const before=f.git(f.project,'count-objects','-v');f.git(f.project,'config','merge.untrusted.driver','false');await assert.rejects(f.approvals.prepareMerge(f.task.id,1,'release'),/外部处理器/);assert.equal(f.git(f.project,'count-objects','-v'),before)});
test('S3 ordinary inactive global LFS/textconv config is isolated but active attributes stop before approval',async t=>{
 const f=fixture(t,true),file=join(f.folder,'synthetic-global.gitconfig');
 writeFileSync(file,'[filter "lfs"]\n  clean = false\n  smudge = false\n  process = false\n[diff "astextplain"]\n  textconv = false\n');
 const previous=process.env.GIT_CONFIG_GLOBAL;process.env.GIT_CONFIG_GLOBAL=file;
 try{
  const accepted=await f.approvals.prepareMerge(f.task.id,1,'release');assert.equal(accepted.status,'pending');
  const x=fixture(t,true);writeFileSync(join(x.project,'.git','info','attributes'),'*.txt filter=lfs\n');
  await assert.rejects(x.approvals.prepareMerge(x.task.id,1,'release'),/属性|处理器/);
  assert.ok(readFileSync(file,'utf8').includes('[filter "lfs"]'));
 }finally{if(previous==null)delete process.env.GIT_CONFIG_GLOBAL;else process.env.GIT_CONFIG_GLOBAL=previous}
});
test('S3 system-only LFS and textconv configuration is ignored without changing it',async t=>{
 const f=fixture(t,true),file=join(f.folder,'synthetic-system.gitconfig'),body='[filter "lfs"]\n clean = false\n smudge = false\n process = false\n[diff "astextplain"]\n textconv = false\n';writeFileSync(file,body);
 const old={GIT_CONFIG_SYSTEM:process.env.GIT_CONFIG_SYSTEM,GIT_CONFIG_NOSYSTEM:process.env.GIT_CONFIG_NOSYSTEM};
 process.env.GIT_CONFIG_SYSTEM=file;process.env.GIT_CONFIG_NOSYSTEM='0';
 try{const card=await f.approvals.prepareMerge(f.task.id,1,'release');assert.equal(card.status,'pending');assert.equal(readFileSync(file,'utf8'),body)}
 finally{for(const [key,val] of Object.entries(old)){if(val==null)delete process.env[key];else process.env[key]=val}}
});

for(const [label,attrs] of [['target-tree','target.txt filter=s3unverified'],['merge-result','feature.txt filter=s3unverified']])test('S3 unexamined tree attributes veto approval: '+label,async t=>{
 const f=fixture(t,true);const target=f.advance('.gitattributes',attrs);
 assert.equal(f.git(f.project,'branch','--show-current'),'main');
 assert.equal(f.git(f.workspace,'rev-parse','HEAD'),f.source);
 const before=f.git(f.project,'count-objects','-v');
 await assert.rejects(f.approvals.prepareMerge(f.task.id,1,'release'),/属性/);
 assert.equal(f.git(f.project,'rev-parse','release'),target);
 assert.equal(f.git(f.project,'count-objects','-v'),before);
});

test('S3 multiple merge bases cannot proceed with a single examined base',async t=>{
 const f=fixture(t,true),tree=f.git(f.workspace,'rev-parse','HEAD^{tree}'),make=(tag,parents)=>f.git(f.project,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit-tree',tree,...parents.flatMap(parent=>['-p',parent]),'-m',tag);
 const a=make('base-a',[f.base]),b=make('base-b',[f.base]),s=make('source-merge',[a,b]),r=make('target-merge',[b,a]);
 f.git(f.project,'update-ref','refs/heads/feature',s,f.source);f.git(f.project,'update-ref','refs/heads/release',r,f.target);
 f.store.change(f.task.id,row=>{row.result.verifiedCommit=s});
 assert.deepEqual(new Set(f.git(f.project,'merge-base','--all',s,r).split(/\r?\n/)),new Set([a,b]));
 const before=f.git(f.project,'count-objects','-v');
 await assert.rejects(f.approvals.prepareMerge(f.task.id,1,'release'),/多个共同祖先/);
 assert.equal(f.git(f.project,'rev-parse','release'),r);assert.equal(f.git(f.project,'count-objects','-v'),before);
});

test('S3 one original quota-stop report stays one event after locally derived verifiedCommit',async t=>{
 const f=fixture(t,true);let strong=false;const id=f.task.id;
 const run={kind:'supervised',taskId:id,version:1,attempt:1,workerId:'w',dispatchId:'disp',quotaStop:{at:1}};
 f.store.change(id,s=>Object.assign(s,{state:'running',phase:'verify',runVersion:1,attempt:1,workerId:'w',launchToken:'t',run,result:null}));
 const task=f.store.get(id),checks=task.acceptance?.length?task.acceptance.map(x=>({criterionId:x.id,name:'verified',details:'fixture evidence',status:'passed'})):[{name:'verified',details:'fixture evidence',status:'passed'}];
 const report={taskId:id,version:1,attempt:1,outcome:'success',summary:'same original report',checks};
 const c=new Controller({approvals:true,projectPath:f.project},f.store,{stopReceiptProtocol:()=> 'dispatch-v1',async inspect(){return strong?{state:'exited',dispatchId:'disp',cancelProof:'process_stopped',report}:{state:'unknown',dispatchId:'disp',quotaStopEvidenceUnconfirmed:true,report}}});
 c.start();try{
 await c.observe(task);assert.equal(f.store.history(id,20,'worker_report').length,1);assert.ok(!f.store.get(id).evidence?.verifiedCommit);
 strong=true;const pinned=f.store.get(id);await Promise.all([c.observe(pinned),c.observe(pinned)]);
 assert.equal(f.store.get(id).evidence?.verifiedCommit,f.source);
 assert.equal(f.store.history(id,20,'worker_report').length,1);
 }finally{c.close()}
});
