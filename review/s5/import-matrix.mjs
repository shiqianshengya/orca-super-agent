// Extract only the approved mapping and the hashes of the immutable S4 controls.
// This is a one-time import. The candidate, including all future runs, is self-contained.
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'../..'),[plan,base]=process.argv.slice(2).map(p=>realpathSync(p));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const old='96f0669b58d5be8edef5c151525f4bb1f884235d';
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
assert.equal(git('rev-parse','HEAD'),old);
assert.equal(git('remote'),'');
assert.equal(git('branch','--show-current'),'audit/s5-contract');
const ledger=JSON.parse(readFileSync(join(plan,'PLAN-LEDGER.json')));
assert.equal(ledger.candidate,old);
for(const row of ledger.files)assert.equal(hash(join(plan,row.name)),row.sha256);
const refs=JSON.parse(readFileSync(join(plan,'EVIDENCE-REFERENCES.json')));
assert.equal(refs.candidate,old);
const checked=id=>{
  const row=ledger.referenceChecks.find(r=>r.id===id),file=resolve(plan,row.path);
  assert.equal(file,join(base,row.path.split('/').slice(2).join('/')));
  assert.equal(hash(file),row.sha256);
  return file;
};
const index=JSON.parse(readFileSync(checked('E01')));
assert.equal(hash(checked('E01')),'ba5e1478d8a279a0b5ddcfc3ff569facb8b143ed8a6c1a57cff3da229aa46323');
assert.equal(index.sourceSHA,old);
assert.equal(Object.keys(index.manifest).length,625);
for(const [path,sha] of Object.entries(index.manifest)){
  assert(/^(work|review)\//.test(path)&&!path.includes('..')&&!/\.(?:db|sqlite\w*|pem|key)$/i.test(path));
  assert.equal(hash(join(base,path)),sha);
}
const controls=JSON.parse(readFileSync(checked('E03'))).rows.map(({name,candidate})=>({name,blob:candidate}));
assert.equal(controls.length,62);
const immutable=Object.fromEntries(git('ls-tree','-r',old).split(/\r?\n/).map(l=>l.split('\t')).filter(([,p])=>
  /(?:\.test\.(?:mjs|ts)|^review\/(?:s[234]\/|verify\.cjs)|^mobile\/test\/)/.test(p)).map(([r,p])=>[p,r.split(' ').at(-1)]));
for(const {name,blob} of controls)assert.equal(git('rev-parse',old+':'+name),immutable[name]=blob);
const names=ver=>readFileSync(checked('E09-'+ver),'utf8').split(/\r?\n/).filter(l=>/^# Subtest: /.test(l)).map(l=>l.slice(11));
const titles=names(22);
assert.equal(titles.length,344);
assert.equal(new Set(titles).size,344);
assert.deepEqual([...titles].sort(),names(26).sort());
const replacements=['C03','C05','C08','C09','C10','C11','C12','C13','C14','C15','C16'];
const contracts=refs.failures.map(f=>{
 const {classification:id,test,location,n22,n26,oldBehaviorOrMissing,v2Requirement}=f;
 assert(titles.includes(test));
 return {id,test,location,interface:f.interface,n22,n26,oldBehaviorOrMissing,v2Requirement,
   v2OriginalAssertion:!replacements.includes(id),fixture:location.split(':')[0],
   history:refs.historicalRed.filter(h=>h.classification===id).map(({before,fix,pattern,candidate22,candidate26})=>
     ({before,fix,pattern,hash22:candidate22.hash,hash26:candidate26.hash})),
   evidence:'Per-SHA result.json (title + ID + hashes). L3 unavailable. No production claims.'};
});
assert.equal(contracts.length,59);
assert.equal(contracts.flatMap(c=>c.history).length,16);
const matrix={contract:'orca.contract/v2',decision:'OpenSky B 2026-12-28 07:03 UTC+08. Only C01-C16. Local acceptance only.',
  base:old,reference:refs.reference,priorIndex:ledger.originalEvidenceIndexSHA256,plan:ledger.files,
  originalTaps:ledger.referenceChecks.filter(r=>/^E09-/.test(r.id)),controls,immutable,titles,contracts,
  late:refs.late,release:'NO-GO',external:'UNVERIFIED',source:'Run at an immutable candidate SHA, recorded by every runner.'};
writeFileSync(join(import.meta.dirname,'contract-matrix.json'),JSON.stringify(matrix,null,2)+'\n',{flag:'wx'});
console.log('controls',controls.length,'immutable',Object.keys(immutable).length,'titles',titles.length,'classified',contracts.length);
