// Independent read-only acceptance of the immutable S3 scan; never changes or reruns it.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {discover} from './gap-tap.mjs';import {pathToFileURL} from 'node:url';
const [sha]=process.argv.slice(2),root=path.resolve(import.meta.dirname,'../..'),ev=fs.realpathSync(process.env.S5_EVIDENCE),work=fs.realpathSync(path.join(root,'work'));
assert.equal(path.dirname(ev),work);assert.match(path.basename(ev),/^s5-/);
const git=(...a)=>execFileSync('git',a,{cwd:root}),hash=b=>createHash('sha256').update(b).digest('hex');
assert.equal(git('rev-parse','HEAD').toString().trim(),sha);assert.equal(git('remote').toString().trim(),'');
const parsed=p=>JSON.parse(fs.readFileSync(p,'utf8'));const pins=parsed(new URL('./gap-oracles.json',import.meta.url));
const ref=fs.readFileSync(path.join(ev,'gaps.stdout.raw'),'utf8').split(/\r?\n/).filter(l=>l.startsWith('Evidence '));
assert.equal(ref.length,1);assert(ref[0].endsWith(' candidate '+sha));const dir=fs.realpathSync(ref[0].slice(9,-(' candidate '+sha).length));
assert.equal(path.dirname(dir),work);assert(path.basename(dir).startsWith('gaps-'+process.versions.node+'-'));
const raw=parsed(path.join(dir,'raw.json')),mat=parsed(path.join(dir,'matrix.json')),index=parsed(path.join(root,'review/s2/evidence/index.json'));
assert.equal(raw.sha,sha);assert.equal(mat.sha,sha);assert.equal(raw.node,process.version);assert.equal(mat.node,process.version);
const wanted=index.commits.filter(c=>!c.matches.length);assert.equal(wanted.length,42);assert.deepEqual(mat.rows.map(r=>r.id),wanted.map(c=>c.hash.slice(0,7)));
assert.deepEqual(raw.records.map(r=>r.fix.slice(0,7)),Object.keys(pins.groups));assert.equal(raw.records.length,22);
const runInfo=parsed(path.join(ev,"commands.json"));assert.equal(runInfo.sha,sha);assert.equal(runInfo.node,process.version);const gapJob=runInfo.jobs.filter(x=>x.label==="gaps");assert.equal(gapJob.length,1);const times=[Date.parse(gapJob[0].start),Date.parse(gapJob[0].end)];assert(times.every(Number.isFinite)&&times[1]>=times[0]);
const rows=[],unknown=[];for(const [n,row] of mat.rows.entries()){
 const full=wanted[n].hash,id=row.id,rec=raw.records.find(r=>r.fix===full);
 const changed=git('diff-tree','--root','--no-commit-id','--name-only','-r',full).toString().trim().split(/\r?\n/);
 assert.deepEqual(row.changedFiles,changed);const runtime=changed.filter(p=>/\.(?:mjs|cjs|js|mts|ts|tsx|ps1|cmd|cs)$/.test(p)&&!p.includes('.test.')&&!p.includes('/test/'));
 assert.deepEqual(runtime,row.runtimeOrToolPaths);const cases=[];
 if(rec){const pin=pins.groups[id];assert.equal(rec.filename,pin.file);assert.deepEqual(rec.cases,pin.cases);assert.equal(rec.testSHA256,pin.testSHA256);
   assert.equal(git('rev-parse',full+'^').toString().trim(),rec.parent);assert.equal(rec.testSHA256,hash(git('show',full+':'+rec.filename)));
   const records={};for(const lane of ['parent','fix','baseline','candidate']){
     const l=rec.lanes[lane];assert.equal(l.rev,{parent:rec.parent,fix:full,baseline:'008fe3cb1cd739433907f5710c0b9662d39d0c79',candidate:sha}[lane]);
     const file=path.join(dir,id+'-'+lane+'.tap'),bytes=fs.readFileSync(file),text=new TextDecoder('utf8',{fatal:true}).decode(bytes);
     const sections=text.split(/(?=^# Subtest: )/m),discovery=discover(text,pin.order);records[lane]={hash:hash(bytes),sections,discovery,exit:l.exit,error:l.error,ref:l.rev};
   }
   for(const [i,c] of rec.cases.entries()){
     const lanes={};for(const lane of ['parent','fix','baseline','candidate']){
       const x=records[lane],matching=x.sections.filter(q=>q.split(/\r?\n/,1)[0]==='# Subtest: '+pin.titles[i]);assert(matching.length<=1);
       const s=matching[0]??'',head=s.split(/\r?\n/,1)[0]?.slice(11)??'';
       const line=s.split(/\r?\n/).find(t=>/^(?:not ok|ok) \d+ - /.test(t));
       const state=!s?'not-run':line?.startsWith('ok ')&&!/ # (SKIP|TODO)/.test(line)?'pass':line?.startsWith('not ok ')&&/code: 'ERR_ASSERTION'/.test(s)?'assertion':'other-failure';
       assert.equal(state,rec.lanes[lane].outcomes[i]);
       const frame=s.match(/^  stack: \|-\r?\n    ([^\r\n]+)/m)?.[1]??null;
       const evidenceValue=k=>s.match(new RegExp('^  '+k+': ([^\\r\\n]+)\\r?$','m'))?.[1]?.trim()??null;
       lanes[lane]={state,firstFrame:frame,title:head,exit:x.exit,error:x.error,summary:x.discovery,ref:x.ref,valueLines:s.split(/\r?\n/).filter(l=>/^    [+-] /.test(l)),operator:s.match(/^  operator: '([^']+)'/m)?.[1]??null,expected:evidenceValue('expected'),actual:evidenceValue('actual'),logSHA256:x.hash};
     }
     const good=['fix','baseline','candidate'].every(k=>lanes[k].state==='pass'&&lanes[k].exit===0&&!lanes[k].error&&lanes[k].summary.exact&&lanes[k].summary.counts.fail===0);
     const p=lanes.parent,oracle=pins.causal[id]?.[c];
     const suffix=oracle?.location.match(/:(\d+):(\d+)$/),name='s3-'+id+'-'+path.basename(pin.file);
     const source=git('show',full+':'+pin.file).toString().split(/\r?\n/);
     const fullFrame=suffix?'TestContext.<anonymous> ('+pathToFileURL(path.join(dir,'source-'+p.ref.slice(0,12),path.dirname(pin.file),name)).href+suffix[0]+')':null;
     let parameter=p.expected===oracle?.expected;
     if(oracle?.expected?.binding==='until'){
       const n=Number(p.expected),at=n-oracle.expected.offsetMs;
       parameter=/^[1-9][0-9]{12}$/.test(p.expected??'')&&source.some(l=>l.trim()===oracle.expected.fixtureLine)&&
         at>=times[0]&&at<=times[1]&&p.valueLines.includes('    + undefined')&&p.valueLines.includes('    - '+n);
     }
     const causal=!!oracle&&good&&p.summary.exact&&p.exit===1&&!p.error&&p.state==='assertion'&&p.firstFrame===fullFrame&&
         source[Number(suffix[1])-1]?.trim()===oracle.assertion&&p.operator===oracle.operator&&parameter&&p.actual===oracle.actual;
     const classification=!good?'reference-or-candidate-unverified':causal?'historical-delta':p.state==='not-run'?'parent-not-run':p.state==='pass'?'parent-already-passes':'unattributed-first-assertion';
     cases.push({case:c,classification,lanes});
   }
 }
 const status=!runtime.length?'no-runtime-change':!rec?'no-exercise':cases.every(c=>c.classification==='historical-delta')?'historical-delta':cases.some(c=>c.classification==='reference-or-candidate-unverified')?'control-unverified':'historical-attribution-incomplete';
 if(runtime.length&&status!=='historical-delta')unknown.push(id);
 rows.push({id,full,title:row.title,status,cases,changedFiles:changed});
}
const report={sha,node:process.version,source:path.relative(root,dir),scope:'historical attribution, not live fixtures',rows,unverified:unknown,
 deltas:rows.flatMap(r=>r.cases.filter(c=>c.classification==='historical-delta').map(c=>[r.id,c.case])),pass:unknown.length===0};
fs.writeFileSync(path.join(ev,'gap-audit-results.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log('SUMMARY',JSON.stringify({rows:rows.length,causal:report.deltas.length,unverified:unknown,pass:report.pass}));
if(!report.pass)process.exitCode=1;
