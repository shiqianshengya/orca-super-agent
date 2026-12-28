// Fresh synthetic schema/queue/receipt differential. No external services, existing DBs, or copied DB files.
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../..'),ev=mkdtempSync(join(root,'work','queue-parity-'+process.versions.node+'-'));
const tmp=join(ev,'tmp');mkdirSync(tmp);
const env={...process.env,TEMP:tmp,TMP:tmp,HOME:tmp,USERPROFILE:tmp,APPDATA:tmp,LOCALAPPDATA:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_TERMINAL_PROMPT:'0',NPM_CONFIG_OFFLINE:'true',CI:'true'};
for(const k of Object.keys(env))if(/TOKEN|_API_|PASSWORD|SECRET|^GH_|^ORCA_|^DSH_|^CODEX_|PROXY/i.test(k))delete env[k];
const git=(...args)=>execFileSync('git',args,{env,cwd:root,encoding:'utf8',maxBuffer:16e6}).trimEnd();
const hash=s=>createHash('sha256').update(s).digest('hex');
const actor=join(import.meta.dirname,'snapshot-actor.mjs'),core='outputs/orca-super-agent';
const base=git('rev-parse','008fe3c'),first=git('rev-parse','ffeafc2'),head=git('rev-parse','HEAD');
const refs=[...new Set([base,first,head])];console.log('Evidence',ev,'candidate',head);
const exported=new Map();
function source(sha){
 if(exported.has(sha))return exported.get(sha);
 const dir=join(ev,'src-'+sha.slice(0,12));mkdirSync(dir);
 const manifest=git('ls-tree','-r','--name-only',sha,'--',core,'distribution').split('\n').filter(f=>f.startsWith(core+'/')&&/\.(?:mjs|json)$/.test(f)&&!f.endsWith('.test.mjs')||f==='distribution/configure-continuity.mjs');
 assert(manifest.length>0);const archive=join(dir,'tracked-source.tar');git('archive','-o',archive,sha,'--',...manifest);execFileSync('tar.exe',['-xf',archive,'-C',dir],{env});
 exported.set(sha,dir);return dir;
}
let n=0;
function invoke(mode,src,ddl){
 const id=String(++n).padStart(4,'0'),args=['--no-warnings',actor,mode,src,join(tmp,'queue-'+id),...(ddl?[ddl]:[])];
 const res=spawnSync(process.execPath,args,{env,cwd:root,encoding:'utf8',timeout:30000,maxBuffer:8e6});
 writeFileSync(join(ev,id+'-'+mode+'.json'),res.stdout||'');
 if(res.status!==0){writeFileSync(join(ev,id+'-error.txt'),(res.error?.message??'')+(res.stderr??''));throw Error(mode+' failed, '+id+': '+res.stderr)}
 return {file:id+'-'+mode+'.json',value:JSON.parse(res.stdout)};
}
const versions=git('rev-list','--reverse',base).split('\n');
const byController=new Map(),schemas=new Map(),coverage=[];
for(const sha of versions){
 const blob=git('rev-parse',sha+':'+core+'/controller.mjs');
 if(!byController.has(blob)){
  const result=invoke('schema',source(sha)),serialized=JSON.stringify(result.value),key=hash(serialized);byController.set(blob,key);
  if(!schemas.has(key)){const file=join(ev,'schema-'+key.slice(0,12)+'.json');writeFileSync(file,serialized);schemas.set(key,file)}
 }
 coverage.push({sha,controllerBlob:blob,schemaSHA256:byController.get(blob)});
}
writeFileSync(join(ev,'schema-coverage.json'),JSON.stringify(coverage,null,2));
const comparisons=[];
for(const [key,file] of schemas){
 for(const mode of ['empty','legacy','rich','adopt','mismatched','unknown','legacy-receipt','cancel']){
  const results=refs.map(sha=>invoke(mode,source(sha),file));
  for(const result of results.slice(1))assert.deepEqual(result.value,results[0].value,key+' '+mode);
  comparisons.push({key,mode,lanes:refs.map((sha,i)=>({sha,file:results[i].file,sha256:hash(JSON.stringify(results[i].value))}))});
 }
 console.log('OK schema',key.slice(0,12));
}
const summary={node:process.version,base,first,head,ancestryRevisions:versions.length,controllerBlobs:byController.size,schemaFamilies:schemas.size,scenarioGroups:comparisons.length,actorRuns:n,comparisons};
writeFileSync(join(ev,'result.json'),JSON.stringify(summary,null,2));console.log('PASS',JSON.stringify({...summary,comparisons:undefined}));
