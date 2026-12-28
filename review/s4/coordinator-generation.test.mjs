import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';

const reply=(done,result,runtimeId='A')=>done(null,JSON.stringify({ok:true,result,_meta:{runtimeId}}));
for(const observation of ['foreign-empty','stale-unpinned','empty-same'])test('S4 coordinator negative binding observation must match the original generation '+observation,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-coordinator-runtime-')),db=new Store(dir),projectPath=dir,writes=[];
 const a=new Orca({repoId:'fixture',projectPath,orcaRunId:'run_known',orcaCoordinatorHandle:'term_old'},{execute(_bin,args,_opts,done){
   if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:projectPath}});
   if(args[1]==='run-show')return reply(done,{run:{id:'run_known',coordinator_handle:'term_old'}});
   if(args[1]==='run-current'&&args.includes('term_old')){
      if(observation==='stale-unpinned')return done(null,JSON.stringify({ok:false,error:{code:'terminal_handle_stale',message:'old term'}}));
      return reply(done,{},observation==='foreign-empty'?'B':'A');
   }
   if(args[1]==='run-current')return reply(done,{runId:'run_known'});
   if(args[0]==='worktree')return reply(done,{worktree:{id:'fixture::'+projectPath}});
   if(args[0]==='terminal'&&args[1]==='create'){writes.push('terminal-create');return reply(done,{terminal:{handle:'term_new'}})}
   if(args[1]==='run-use'){writes.push('run-use');return reply(done,{})}
   throw Error('unexpected '+args.join(' '));
 }});
 try{
   if(observation==='empty-same'){await a.ensureCoordinator(db);assert.equal(a.coordinatorHandle,'term_new');assert.deepEqual(writes,['terminal-create','run-use']);}
   else{await assert.rejects(()=>a.ensureCoordinator(db),/冻结|代际|运行时/);assert.deepEqual(writes,[]);assert.equal(db.coordinatorRecovery('run_known'),null)}
 }finally{db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
for(const worktreeRuntime of ['B','A'])test('S4 coordinator setup repo and worktree must share one generation '+worktreeRuntime,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'s4-setup-runtime-')),db=new Store(dir),projectPath=dir,writes=[];let objective;
 const a=new Orca({repoId:'fixture',projectPath},{execute(_bin,args,_opts,done){
   if(args[0]==='repo')return reply(done,{repo:{id:'fixture',path:projectPath}},'A');
   if(args[0]==='worktree')return reply(done,{worktree:{id:'fixture::'+projectPath}},worktreeRuntime);
   if(args[0]==='terminal'&&args[1]==='create'){writes.push('terminal-create');return reply(done,{terminal:{handle:'term_new'}},worktreeRuntime)}
   if(args[1]==='run-create'){writes.push('run-create');objective=args[args.indexOf('--objective')+1];return reply(done,{runId:'run_new'},worktreeRuntime)}
   if(args[1]==='run-current')return reply(done,{runId:'run_new'},worktreeRuntime);
   if(args[1]==='run-show')return reply(done,{run:{id:'run_new',coordinator_handle:'term_new',objective}},worktreeRuntime);
   throw Error('unexpected '+args.join(' '));
 }});
 try{
   if(worktreeRuntime==='A'){assert.deepEqual(await a.setupCoordinator(projectPath,db),{orcaCoordinatorHandle:'term_new',orcaRunId:'run_new'});assert.deepEqual(writes,['terminal-create','run-create'])}
   else{await assert.rejects(()=>a.setupCoordinator(projectPath,db),/冻结|代际|运行时/);assert.deepEqual(writes,[]);assert.equal(db.coordinatorRecovery('initial-supervision'),null)}
 }finally{db.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
});
