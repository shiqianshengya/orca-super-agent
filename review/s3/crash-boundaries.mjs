// Real process loss inside SQLite (normal JS exceptions/ROLLBACK do not satisfy this gate).
import assert from 'node:assert/strict';import {spawnSync,execFileSync} from 'node:child_process';import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,existsSync} from 'node:fs';import {join,resolve,sep} from 'node:path';import {pathToFileURL,fileURLToPath} from 'node:url';
const root=resolve(import.meta.dirname,'../..'),working=join(root,'work')+sep,[mode,dir,core,which]=process.argv.slice(2);
if(mode){
 assert(resolve(dir).startsWith(working)&&resolve(core).startsWith(working));const {Controller,Store}=await import(pathToFileURL(join(core,'controller.mjs')));
 const store=new Store(dir);const query=sql=>store.db.prepare(sql).all(),snap=()=>({task:query('SELECT id,data FROM tasks'),audit:query('SELECT * FROM dispatch_audit'),events:query('SELECT kind,payload FROM events ORDER BY seq'),grant:query('SELECT * FROM controller_grant'),owner:query('SELECT * FROM controller'),ticket:query('SELECT * FROM watchdog_ticket')});
 if(mode==='observe'){console.log(JSON.stringify(snap()));store.close();process.exit(0)}
 const auth=which.startsWith('grant');const task=store.create('Update one synthetic file');const config={dataDir:dir,projectPath:dir,repoId:'fixture',maxParallel:1,maxAttempts:4,staleMs:60000,workers:[{id:'writer',agent:'fixture',family:'local',roles:['any']}]};
 const ctrl=new Controller(config,store,{async launch(){writeFileSync(join(dir,'unexpected-send'),'1');throw Error('unexpected transport')}});
 if(auth){store.statement('INSERT OR REPLACE INTO watchdog_owner VALUES(1,?,?,?)').run('s',process.ppid,new Date().toISOString());store.statement('INSERT OR REPLACE INTO watchdog_ticket VALUES(1,?,?,?,?)').run('s',process.ppid,process.pid,'n')}
 else ctrl.start();
 const exec=store.db.exec.bind(store.db);store.db.exec=function(stmt){
  const target=which.endsWith('savepoint')?stmt==='RELEASE mutation':stmt==='COMMIT';
  if(target){const s=snap(),match=auth?s.grant.length===1&&s.ticket.length===0:s.audit.length===1&&JSON.parse(s.task[0].data).state==='launching';
   if(match){
    if(which.endsWith('post'))exec(stmt);
    writeFileSync(join(dir,'barrier.json'),JSON.stringify({stmt,which,visibleOnOriginalConnection:s}),{flush:true});
    process.exit(83); // deliberately NO finally, store.close(), rollback or transport.
   }
  }
  return exec(stmt);
 };
 if(auth)ctrl.start('n');else await ctrl.tick();
 throw Error('Did not reach COMMIT barrier '+which);
}
const ev=mkdtempSync(join(root,'work','borders-'+process.versions.node+'-')),tmp=join(ev,'tmp');mkdirSync(tmp);const env={...process.env,TEMP:tmp,TMP:tmp,HOME:tmp,USERPROFILE:tmp,APPDATA:tmp,LOCALAPPDATA:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_TERMINAL_PROMPT:'0',NPM_CONFIG_OFFLINE:'true'};for(const k in env)if(/TOKEN|_API_|PASSWORD|SECRET|^GH_|^ORCA_|^DSH_|^CODEX_|PROXY/i.test(k))delete env[k];
const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();const rows=[];console.log('Evidence',ev);
for(const sha of new Set(['008fe3c','aa14fafe','HEAD'].map(s=>git('rev-parse',s)))){
 const archive=join(ev,sha+'.tar'),src=join(ev,sha);mkdirSync(src);git('archive','-o',archive,sha,'outputs/orca-super-agent','distribution/configure-continuity.mjs');execFileSync('tar.exe',['-xf',archive,'-C',src],{env});
 for(const which of ['dispatch-savepoint','dispatch-pre','dispatch-post','grant-pre','grant-post']){
  const dir=join(ev,sha.slice(0,8)+'-'+which);mkdirSync(dir);
  const call=mode=>spawnSync(process.execPath,['--no-warnings',fileURLToPath(import.meta.url),mode,dir,join(src,'outputs/orca-super-agent'),which],{env,cwd:root,encoding:'utf8',timeout:15000});
  const actor=call('write');writeFileSync(join(dir,'actor.log'),actor.stdout+actor.stderr);assert.equal(actor.status,83,actor.stderr);
  const barrier=JSON.parse(readFileSync(join(dir,'barrier.json'),'utf8'));
  const observer=call('observe');writeFileSync(join(dir,'observer.json'),observer.stdout);assert.equal(observer.status,0,observer.stderr);const s=JSON.parse(observer.stdout);
  const kept=which.endsWith('post'),auth=which.startsWith('grant');
  if(auth){assert.equal(s.grant.length,Number(kept));assert.equal(s.owner.length,Number(kept));assert.equal(s.ticket.length,Number(!kept));if(kept)assert.equal(s.grant[0].controller,s.owner[0].owner)}
  else {assert.equal(s.audit.length,Number(kept));assert.equal(s.events.filter(e=>e.kind==='decision').length,Number(kept));assert.equal(JSON.parse(s.task[0].data).state,kept?'launching':'routing');assert.ok(barrier.visibleOnOriginalConnection.events.some(e=>e.kind==='decision'))}
  assert.ok(!existsSync(join(dir,'unexpected-send')));rows.push({sha,node:process.version,which,actorExit:actor.status,observerExit:observer.status,transport:0});console.log('OK',sha.slice(0,8),which);
 }
}
writeFileSync(join(ev,'results.json'),JSON.stringify(rows,null,2));
