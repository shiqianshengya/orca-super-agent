// Build a four-lane comparison against the exact commits in the approved matrix.
// Every invocation selects exactly one title in its own Node process, including
// the supplemental safety properties. Unknown results never earn causal credit.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {matrix,namePattern,parse,save} from './stage.mjs';
import {adapt,hash} from './fixtures.mjs';
import {expectedHistory,rebound,historicalSampleMatches} from './audit-gates.mjs';
import {pathToFileURL} from 'node:url';
const root=resolve(import.meta.dirname,'../..'),out=resolve(process.env.S5_EVIDENCE??'.','four-lane');
assert(out.startsWith(join(root,'work','s5-'))&&process.env.GIT_ALLOW_PROTOCOL==='file');
assert(process.env.NODE_OPTIONS?.includes('local-only.cjs'));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:16000000}).trim();
const candidate=process.argv[2];
assert.match(candidate,/^[a-f0-9]{40}$/);assert.equal(git('rev-parse','HEAD'),candidate);
assert.equal(git('remote'),'');assert.equal(git('branch','--show-current'),'audit/s5-contract');
const core='outputs/orca-super-agent',fixture=core+'/worker-failure.test.mjs',baseline=git('rev-parse','0630495');
assert.equal(git('rev-parse',baseline+':'+fixture),git('rev-parse',candidate+':'+fixture));
const raw=execFileSync('git',['show',baseline+':'+fixture],{cwd:root});
const adapted=adapt(fixture,raw.toString('utf8'));
const extra=readFileSync(new URL('./history-cases.mjs.txt',import.meta.url),'utf8');
const evidenceAssertion='  assert.equal(reopened.get(id).evidence.summary, report.summary);';
assert.equal(adapted.text.split(evidenceAssertion).length,2);
// This extra existence check precedes, and retains, the old assertion on
// every lane. A missing report must fail explicitly, before dereferencing it.
const presence="  assert.ok(reopened.get(id).evidence, 'missing original worker report');";
const derived=adapted.text.replace(evidenceAssertion,presence+'\n'+evidenceAssertion)+'\n'+extra;
assert.equal(derived.replace(presence+'\n',''),adapted.text+'\n'+extra);
const ids=new Map([...extra.matchAll(/^test\('((C\d{2}) historical [^']+)'/gm)].map(m=>[m[2],m[1]]));
assert.equal(ids.size,4);
const rows=matrix.contracts.filter(c=>c.history.length);
assert.equal(rows.length,16);assert.equal(rows.filter(r=>r.id.startsWith('F')).length,12);
mkdirSync(out);
const snapshots=new Map(),records=[],errors=[];
const controlled={fixture,baseline,candidate,original:hash(raw),adapted:adapted.record,extra:hash(extra),presence,
  combined:hash(derived),node:process.version,guard:hash(readFileSync(join(root,'review/s4/local-only.cjs')))};
assert.equal(controlled.combined,expectedHistory.derivedSHA256);
const controlledLines=derived.split(/\r?\n/);
save(join(out,'input.json'),controlled);
writeFileSync(join(out,'derived.mjs.txt'),derived,{flag:'wx'});
function checkout(sha){
  if(snapshots.has(sha))return snapshots.get(sha);
  const dir=join(out,sha.slice(0,12)),tar=join(dir,'source.tar');
  mkdirSync(dir);git('archive','--format=tar','-o',tar,sha,'--',core);
  execFileSync('tar.exe',['-xf',tar,'-C',dir],{windowsHide:true});
  const runner=join(dir,core,'s5-portable.test.mjs');
  writeFileSync(runner,derived,{flag:'wx'});
  assert.equal(hash(readFileSync(runner)),controlled.combined);
  const snapshot={dir,runner,archive:hash(readFileSync(tar))};
  snapshots.set(sha,snapshot);return snapshot;
}
function one(id,lane,sha,title){
  const {dir,runner,archive}=checkout(sha),prefix=id+'-'+lane;
  const args=['--no-warnings','--test','--test-timeout=60000','--test-reporter=tap',namePattern([title]),runner];
  const r=spawnSync(process.execPath,args,{cwd:dir,timeout:90000,windowsHide:true,maxBuffer:16e6});
  const evidence={};
  for(const stream of ['stdout','stderr']){
    const bytes=r[stream]??Buffer.alloc(0);writeFileSync(join(out,prefix+'.'+stream+'.raw'),bytes,{flag:'wx'});
    evidence[stream]=hash(bytes);
  }
  const tap=new TextDecoder('utf8',{fatal:true}).decode(r.stdout??Buffer.alloc(0));
  const results=parse(tap.split(/\r?\n/));
  const exact=results.length===1&&results[0].test===title&&!r.error&&!r.signal&&/^# tests 1\r?$/m.test(tap)&&
    ['cancelled','skipped','todo'].every(field=>new RegExp('^# '+field+' 0\\r?$','m').test(tap));
  const outcome=exact&&r.status===0&&results[0].ok?'pass':
    exact&&r.status===1&&!results[0].ok&&/code: 'ERR_ASSERTION'/.test(tap)?'assertion':'unverified';
  const sample={expected:tap.match(/^  expected: ([^\r\n]+)\r?$/m)?.[1]??null,actual:tap.match(/^  actual: ([^\r\n]+)\r?$/m)?.[1]??null,
    detailSHA256:hash(tap.replaceAll('\r\n','\n').match(/^  error: ([\s\S]*?)\n  code: 'ERR_ASSERTION'/m)?.[1]??'')};
  const failure=outcome==='pass'?null:{sample,operator:tap.match(/operator: '([^']+)'/)?.[1],message:tap.match(/error: ([^\r\n]+)/)?.[1],
    frame:tap.match(/^  stack: \|-\r?\n    ([^\r\n]+)/m)?.[1]?.trim()};
  return {sha,archive,expectedFrame:'TestContext.<anonymous> ('+pathToFileURL(runner).href,args:args.slice(0,-1),entry:runner.slice(out.length+1).split(sep).join('/'),title,
    exit:r.status,error:r.error?.message??null,signal:r.signal,outcome,failure,...evidence};
}
for(const row of rows){
  assert.equal(row.fixture,fixture);assert.equal(row.history.length,1);
  const {before,fix}=row.history[0];
  assert.equal(git('rev-parse',fix+'^'),before);
  const refs={before,fix,baseline,candidate};
  const adaptedOriginal={},v2={},conflict=row.id.startsWith('C');
  assert.equal(ids.has(row.id),conflict);
  for(const [lane,sha] of Object.entries(refs)){
    adaptedOriginal[lane]=one(row.id+'-original',lane,sha,row.test);
    v2[lane]=conflict?one(row.id+'-v2',lane,sha,ids.get(row.id)):adaptedOriginal[lane];
  }
  const pass=v2.candidate.outcome==='pass';
  const referencePass=['fix','baseline'].every(lane=>v2[lane].outcome==='pass');
  const oracle=expectedHistory.cases[row.id];
  const fourLane=!conflict&&oracle?.title===row.test&&oracle?.parent===before&&oracle?.fix===fix&&
    rebound(row.id,controlledLines,v2.before,v2.fix,v2.baseline,v2.candidate)&&
    historicalSampleMatches(oracle.samples[process.versions.node],v2.before.failure?.sample);
  if(conflict){
    const expected=expectedHistory.oldC[process.versions.node][row.id];
    for(const [lane,e] of Object.entries(adaptedOriginal))if(e.outcome!==expected[lane].outcome||e.exit!==expected[lane].exit)
      errors.push(row.id+' old original lane diverged: '+lane);
  }
  if(!conflict&&!fourLane)errors.push(row.id+' first causal assertion or three positive control lanes unproven');
  if(!pass)errors.push(row.id+' candidate did not pass');
  if(!conflict&&!referencePass)errors.push(row.id+' normalized reference did not pass');
  for(const [lane,event] of Object.entries(v2))if(event.outcome==='unverified')errors.push(row.id+' '+lane+' unverified');
  const legacyDisposition=conflict?{expected:expectedHistory.oldC[process.versions.node][row.id],causalCredit:false,explanation:row.id==='C15'?'Parent legacy fixture throws TypeError reading missing retryAt; not an old assertion delta.':'New contract explicitly differs; the old outcomes remain separate.'}:null;
  const record={id:row.id,legacyDisposition,oldTitle:row.test,previous:row.history[0],conflict,adaptedOriginal,v2,
    fourLane,attribution:conflict?'changed contract, no historical attribution':fourLane?'assertion delta, inspect first failing frame':'unproven'};
  records.push(record);save(join(out,row.id+'.json'),record);
  console.log('CASE',row.id,Object.values(v2).map(e=>e.outcome).join('/'),record.attribution);
}
const summary={cases:records.length,processes:records.reduce((n,r)=>n+(r.conflict?8:4),0),candidatePass:records.filter(r=>r.v2.candidate.outcome==='pass').length,
  fourLaneDeltas:records.filter(r=>r.fourLane).map(r=>r.id),errors};
assert(!existsSync(process.env.S4_BLOCK_LOG));
save(join(out,'results.json'),{...controlled,records,summary});console.log('SUMMARY',JSON.stringify(summary));
assert.deepEqual(errors,[]);
