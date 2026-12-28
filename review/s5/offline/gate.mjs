// Reproducible package + synthetic rollback gate. No user install path, network,
// account or application launcher is accepted. Both powershell stages are bounded.
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,realpathSync,lstatSync,existsSync} from 'node:fs';
import {join,dirname,relative,resolve,basename,sep} from 'node:path';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'../../..'),work=join(root,'work');
const [sha,nodeArg]=process.argv.slice(2);
assert.equal(process.argv.length,4);
assert.match(sha,/^[a-f0-9]{40}$/);
assert.equal(process.platform,'win32');assert.equal(process.version,'v26.14.0');
const node22=resolve(nodeArg),node26=process.execPath;
const hash=(data,alg='sha256')=>createHash(alg).update(data).digest('hex');
function input(file,directory=false){
  assert.equal(realpathSync(file),resolve(file));
  const info=lstatSync(file);
  assert(directory?info.isDirectory():info.isFile());
  return file;
}
const digest=(file,alg)=>hash(readFileSync(input(file)),alg);
const engines={node22:digest(node22),node26:digest(node26)};
assert.equal(engines.node22,'8f6945c55a51c893691534e7163372e4cedb62c8ad80a2a975df3f14a19fba16');
assert.equal(engines.node26,'14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623');
input(root,true);input(work,true);
const win=process.env.SystemRoot;
const shell=join(win,'System32/WindowsPowerShell/v1.0/powershell.exe');
const gitExe=execFileSync(join(win,'System32/where.exe'),['git.exe'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/)[0];
const env={};
for(const k of ['SystemRoot','WINDIR','ComSpec','PATHEXT','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS',
                'ProgramFiles','ProgramFiles(x86)','ProgramW6432'])if(process.env[k])env[k]=process.env[k];
Object.assign(env,{
  Path:[dirname(node26),dirname(gitExe),join(win,'System32'),win,dirname(shell)].join(';'),
  GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_NOSYSTEM:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_ALLOW_PROTOCOL:'file',
  GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',
  NPM_CONFIG_OFFLINE:'true',NPM_CONFIG_IGNORE_SCRIPTS:'true',NPM_CONFIG_AUDIT:'false',CI:'true',
  NODE_OPTIONS:'--require="'+join(root,'review/s4/local-only.cjs').replaceAll('\\','/')+'"'
});
const git=(...args)=>execFileSync(gitExe,args,{env,cwd:root,windowsHide:true,encoding:'utf8'}).trim();
function clean(){
  assert.equal(git('branch','--show-current'),'audit/s5-contract');assert.equal(git('remote'),'');
  assert.equal(git('rev-parse','HEAD'),sha);assert.equal(git('status','--porcelain'),'');
  git('diff','--quiet','HEAD');
}
clean();
const ev=mkdtempSync(join(work,'s5-offline-gate-')),tmp=join(ev,'tmp');mkdirSync(tmp);
console.log('EVIDENCE',ev);
for(const field of ['TEMP','TMP','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','ProgramData'])env[field]=tmp;
// The Windows PowerShell analysis cache otherwise falls back to a relative
// Microsoft/ path when there is no real user profile. Keep evidence outside source.
env.PSModuleAnalysisCachePath=join(tmp,'ModuleAnalysisCache');
env.S4_BLOCK_LOG=join(ev,'network-blocks.txt');
const summary={sha,engines,jobs:[],media:[],locks:{},npm:[],release:'NO-GO',signed:false};
const save=()=>writeFileSync(join(ev,'gate.json'),JSON.stringify(summary,null,2)+'\n',{flush:true});
save();
for(const name of ['review','mobile']){
  const lock=join(root,name,'package-lock.json');summary.locks[name]=digest(lock);
  for(const [pkg,item] of Object.entries(JSON.parse(readFileSync(lock)).packages)){
    if(!pkg||item.optional&&item.os&&!item.os.includes(process.platform))continue;
    assert.match(item.integrity,/^sha512-[\w+/]+=*$/);
    const key=Buffer.from(item.integrity.slice(7),'base64').toString('hex');
    assert.equal(key.length,128);
    const blob=join(work,'npm-offline/_cacache/content-v2/sha512',key.slice(0,2),key.slice(2,4),key.slice(4));
    assert.equal(digest(blob,'sha512'),key);
    summary.npm.push({name,pkg,version:item.version,sha512:key});
  }
}
for(const {file,sha256} of Object.values(JSON.parse(readFileSync(join(root,'distribution/packages.json'))))){
  assert.match(file,/^[\w-][\w.-]+\.(msi|exe)$/);
  assert.equal(digest(join(work,'offline-vendor',file)),sha256.toLowerCase());
  summary.media.push({file,sha256});
}
assert.equal(summary.media.length,4);save();
const decode=b=>new TextDecoder('utf8',{fatal:true}).decode(b);
function stage(name,args,parent,pattern){
  clean();
  const path=input(join(import.meta.dirname,name+'.ps1'));
  const argv=['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path,...args];
  const start=new Date().toISOString();
  const r=spawnSync(shell,argv,{cwd:tmp,env,windowsHide:true,timeout:900000,maxBuffer:8e6});
  const streams={};
  for(const f of ['stdout','stderr']){
    const b=r[f]??Buffer.alloc(0);streams[f+'SHA256']=hash(b);
    writeFileSync(join(ev,name+'.'+f+'.raw'),b,{flag:'wx',flush:true});
  }
  const job={name,argv,start,end:new Date().toISOString(),exit:r.status,signal:r.signal,error:r.error?.message??null,
    driverSHA256:digest(path),...streams};
  summary.jobs.push(job);save();
  const stdout=decode(r.stdout??Buffer.alloc(0)),stderr=decode(r.stderr??Buffer.alloc(0));
  const entry=stdout.split(/\r?\n/).filter(line=>line.startsWith('EVIDENCE '));
  if(entry.length===1){
    const dir=resolve(entry[0].slice(9));assert.equal(dirname(dir),parent);assert.match(basename(dir),pattern);
    input(dir,true);job.evidence=relative(root,dir);save();
  }
  if(r.status!==0)console.error(stdout.slice(-1200),stderr.slice(-1700));
  assert.equal(r.status,0,name+' exited '+r.status);assert(!r.error&&!r.signal);
  assert(job.evidence);assert(!existsSync(env.S4_BLOCK_LOG));
  assert(!existsSync(join(root,job.evidence,'network-blocks.txt')));
  console.log(name,job.evidence,'exit',r.status);
  clean();return join(root,job.evidence);
}
const lab=stage('bundle',['-Commit',sha],work,/^offline-[a-f0-9]{8}$/);
const packages=JSON.parse(readFileSync(join(lab,'packages.json')));
assert.equal(packages.candidate,sha);assert.equal(packages.buildExit,0);
assert.equal(packages.launcher.executed,false);assert.equal(packages.signed,false);
const dir=stage('drill',['-Evidence',basename(lab),'-Node22',node22],lab,/^drill-[a-f0-9]{8}$/);
const result=JSON.parse(readFileSync(join(dir,'result.json')));
assert.equal(result.candidate,sha);assert.equal(result.release,'NO-GO');
const rows=readFileSync(join(dir,'steps.jsonl'),'utf8').trimEnd().split('\n').map(line=>JSON.parse(line));
const commands=rows.filter(r=>r.prefix);
assert.equal(commands.length,result.commands);
for(const row of commands){
  assert.match(row.prefix,/^\d+$/);assert.equal(row.signal,null);
  assert.equal(row.exit!==0,row.expectFailure);
  for(const stream of ['stdout','stderr']){
    const bytes=readFileSync(join(dir,row.prefix+'.'+stream+'.raw'));
    assert.equal(hash(bytes),row[stream+'SHA256']);decode(bytes);
  }
}
summary.result=result;summary.ok=true;save();
console.log('PASS',result.commands,'synthetic commands,',result.generated.length,'generated files,',result.final);
