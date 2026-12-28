// Bounded, offline historical attribution. A nonzero exit is NOT a causal red unless
// the selected assertion ran and the same fixture passes in all three other lanes.
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,existsSync} from 'node:fs';
import {spawnSync,execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../..'), work=join(root,'work');
const evidence=mkdtempSync(join(work,'gaps-'+process.versions.node+'-'));
const tmp=join(evidence,'tmp');mkdirSync(tmp);
const env={...process.env,TEMP:tmp,TMP:tmp,HOME:tmp,USERPROFILE:tmp,APPDATA:tmp,LOCALAPPDATA:tmp,GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',ORCA_BACKGROUND_LAUNCH:'1',NPM_CONFIG_OFFLINE:'true',CI:'true'};
for(const k of Object.keys(env))if(/TOKEN|_API_|PASSWORD|SECRET|^GH_|^ORCA_(?!BACKGROUND)|^DSH_|^CODEX_|PROXY/i.test(k))delete env[k];
const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8',maxBuffer:16e6}).trimEnd();
const sha=git('rev-parse','HEAD'), core='outputs/orca-super-agent';
console.log('Evidence',evidence, 'candidate',sha);
const probes=[
 ['0630495','delivery','P7 confirmed cumulative regressions'],
 ['2d84b43','delivery','P4 independent review drives', 'P4 same family'],
 ['353604f','delivery','P3 all eligible models cooling','P3 only one environment probe'],
 ['684c41d','delivery','P2 technical answers'],
 ['481fa55','delivery','P1 delegation cannot cross', 'P1 existing policy is preserved'],
 ['cc94d58','delivery','P5 project preferences'],
 ['d664289','group-progress','legacy plans expand once'],
 ['de88a45','group-progress','group progress stays consistent'],
 ['929b95c','pilot','an old client sees'],
 ['55caf98','pilot','root budget is atomic','paid router is optional'],
 ['093fa3a','pilot','dispatch intent is durable'],
 ['fe5296e','pilot','24 independent goals','automatic planning applies'],
 ['7cbec4b','dsh-continuity','an intervening human instruction'],
 ['9a23cab','dsh-continuity','an explicit pool failure'],
 ['52375bf','acceptance','ambiguous legacy quota never repeats'],
 ['5fb313e','patrol','read-only patrol exposes'],
 ['dbf0a51','dsh-continuity','only a verified historical error'],
 ['edfaaf0','dsh-continuity','inbox projection preserves current refusals','a refusal, stale receipt'],
 ['51fb359','collaboration','a Worker waits for its new dependency'],
 ['487c910','handoff','handoff reuses versioned evidence'],
 ['9671c8a','nodes','two independent node processes'],
 ['4870f96','site-observations','verify identity, signed contents','disconnect, stale observations'],

];
const sha256=x=>createHash('sha256').update(x).digest('hex');
const dirs=new Map();
function extract(id){
 if(dirs.has(id))return dirs.get(id);
 const dir=join(evidence,'source-'+id.slice(0,12));mkdirSync(dir);
 const files=git('ls-tree','-r','--name-only',id,'--',core,'distribution').split('\n').filter(f=>f.startsWith(core+'/')&&/\.(?:mjs|json)$/.test(f)||f==='distribution/configure-continuity.mjs');
 assert(files.length);const archive=join(dir,'source.tar');
 git('archive','-o',archive,id,'--',...files);execFileSync('tar.exe',['-xf',archive,'-C',dir],{env});
 dirs.set(id,dir);return dir;
}
const matrix=JSON.parse(readFileSync(join(root,'review/s2/evidence/index.json'),'utf8'));
const gaps=matrix.commits.filter(c=>!c.matches.length);assert.equal(gaps.length,42);
const records=[];
for(const [id,suite,...cases] of probes){
 const fix=git('rev-parse',id), parent=git('rev-parse',fix+'^'), baseline=git('rev-parse','008fe3c');
 assert(gaps.some(g=>g.hash===fix));
 const filename=core+'/'+suite+'.test.mjs';const source=execFileSync('git',['show',fix+':'+filename],{cwd:root,env});
 const row={fix,parent,filename,testSHA256:sha256(source),cases,lanes:{}};
 for(const [lane,rev] of Object.entries({parent,fix,baseline,candidate:sha})){
  const dir=extract(rev),file=join(dir,core,'s3-'+id+'-'+suite+'.test.mjs');writeFileSync(file,source);
  const args=['--no-warnings','--test','--test-reporter=tap','--test-name-pattern=^(?:'+cases.join('|')+')',file];
  const res=spawnSync(process.execPath,args,{cwd:dir,env,encoding:'utf8',timeout:90000,maxBuffer:8e6});
  const log=String(res.stdout||'')+String(res.stderr||'');
  writeFileSync(join(evidence,id+'-'+lane+'.tap'),log);
  const sections=log.split(/(?=^# Subtest: )/m);
  const outcomes=cases.map(p=>{
   const section=sections.find(s=>s.startsWith('# Subtest: '+p));
   if(!section)return 'not-run';
   if(/^ok \d+ -/m.test(section)&&!/# SKIP\b/.test(section))return 'pass';
   if(/^not ok \d+ -/m.test(section)&&/code: 'ERR_ASSERTION'/.test(section))return 'assertion';
   return 'other-failure';
  });
  row.lanes[lane]={rev,exit:res.status,error:res.error?.message??null,outcomes};
 }
 records.push(row);console.log(id,JSON.stringify(Object.fromEntries(Object.entries(row.lanes).map(([k,v])=>[k,v.outcomes]))));
 writeFileSync(join(evidence,'raw.json'),JSON.stringify({node:process.version,sha,records},null,2));
}
const rows=gaps.map(g=>{
 const id=g.hash.slice(0,7),probe=records.find(r=>r.fix===g.hash);
 const paths=git('diff-tree','--root','--no-commit-id','--name-only','-r',id).split('\n');
 const code=paths.filter(p=>/\.(?:mjs|cjs|js|mts|ts|tsx|ps1|cmd|cs)$/.test(p)&&!p.includes('.test.')&&!p.includes('/test/'));
 const red=probe?.cases.filter((_,i)=>probe.lanes.parent.outcomes[i]==='assertion'&&['fix','baseline','candidate'].every(l=>probe.lanes[l].exit===0&&!probe.lanes[l].error&&probe.lanes[l].outcomes[i]==='pass'))??[];
 const other=probe?.cases.filter((_,i)=>['fix','baseline','candidate'].some(l=>probe.lanes[l].exit!==0||probe.lanes[l].error||probe.lanes[l].outcomes[i]!=='pass'))??[];
 return {id,title:g.title,changedFiles:paths,runtimeOrToolPaths:code,red,other,status:!code.length?'no-runtime-change':!probe?'not-exercised':red.length?'verified-behavior-delta':'no-attributable-red'};
});
writeFileSync(join(evidence,'matrix.json'),JSON.stringify({node:process.version,sha,rows},null,2));
console.log('SUMMARY',JSON.stringify({sha,rows:rows.length,probes:probes.length,reds:rows.flatMap(x=>x.red).length,rowsWithReds:rows.filter(x=>x.red.length).length,unverifiedOrFailed:rows.flatMap(x=>x.other).length}));
