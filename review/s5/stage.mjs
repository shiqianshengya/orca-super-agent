// Separate immutable controls, input-only equivalence, and explicitly changed V2 claims.
import {join,dirname,resolve} from 'node:path';
import {readFileSync,mkdirSync,writeFileSync,lstatSync,realpathSync,readdirSync,copyFileSync,constants} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {hash,adapt,fixtures} from './fixtures.mjs';
import {catalog,coverage} from './audit-gates.mjs';
export const matrix=JSON.parse(readFileSync(new URL('contract-matrix.json',import.meta.url)));
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const exclude=matrix.contracts.filter(r=>!r.v2OriginalAssertion).map(r=>r.test);
const intended=matrix.titles.filter(t=>!exclude.includes(t));
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export const namePattern=titles=>'--test-name-pattern=^(?:'+titles.map(escape).join('|')+')$';
export const save=(path,value)=>writeFileSync(path,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
export function checkControls(root,sha){
  assert.equal(matrix.base,'96f0669b58d5be8edef5c151525f4bb1f884235d');
  assert.equal(matrix.titles.length,344);
  assert.equal(matrix.controls.length,62);
  assert.equal(matrix.contracts.length,59);
  assert.equal(exclude.length,11);
  const blobs=new Map(git(root,'ls-tree','-r',sha).split(/\r?\n/).map(l=>{const [row,path]=l.split('\t');return [path,row.split(' ').at(-1)]}));
  for(const [name,blob]of Object.entries(matrix.immutable))assert.equal(blobs.get(name),blob,'Changed control '+name);
  for(const {name,blob}of matrix.controls)assert.equal(blobs.get(name),blob,name);
  const discovery=Array.from(blobs.keys()).filter(k=>/^review\/s5\/[^/]+\.test\.mjs$/.test(k)).sort();
  assert.deepEqual(discovery,Object.keys(catalog.sources).sort(),'S5 source discovery changed');
  for(const p of discovery)assert.equal(blobs.get(p),catalog.sources[p],'S5 test input changed: '+p);
  for(const [name,hash] of Object.entries(catalog.support))assert.equal(blobs.get(name),hash,'S5 support input changed: '+name);
  return {supportFiles:Object.keys(catalog.support).length,s5TestFiles:discovery.length,s5Titles:catalog.titles.length,unchanged:Object.keys(matrix.immutable).length,controls:matrix.controls.length,base:matrix.base,
    matrixSHA256:hash(readFileSync(new URL('./contract-matrix.json',import.meta.url)))};
}
export function stage(root,ev,sha){
  const cwd=join(ev,'v2'),archive=join(ev,'source.tar');
  mkdirSync(cwd);
  // Git's global autocrlf may differ between Windows clients. Record and verify
  // exact archive and checkout bytes as well as the frozen Git blob; only the
  // CRLF/LF transport convention may differ, never source content.
  git(root,'-c','core.autocrlf=false','archive','-o',archive,sha);
  execFileSync('tar.exe',['-xf',archive,'-C',cwd]);
  const report={sha,archiveSHA256:hash(readFileSync(archive)),files:[],exclude,expected:intended.length};
  for(const path of fixtures){
    const file=join(cwd,path),s=readFileSync(file,'utf8');
    const live=readFileSync(join(root,path)),blob=execFileSync('git',['show',sha+':'+path],{cwd:root,maxBuffer:32*1024*1024});
    const archived=readFileSync(file),decode=b=>new TextDecoder('utf8',{fatal:true}).decode(b),
      normalized=b=>decode(b).replaceAll('\r\n','\n');
    assert.equal(normalized(archived),normalized(blob),path+' archive content differs from Git');
    assert.equal(normalized(live),normalized(blob),path+' checkout content differs from Git');
    const {text,record}=adapt(path,s);
    writeFileSync(file,text);
    report.files.push({...record,checkoutSHA256:hash(live),frozenBlobSHA256:hash(blob),
      archiveSHA256:hash(archived),archiveIsExactBlob:archived.equals(blob),checkoutIsExactBlob:live.equals(blob),
      normalizedSHA256:hash(normalized(blob))});
  }
  const work=join(root,'work');
  const preflight=readdirSync(work).filter(p=>p.startsWith('preflight-'));
  assert.equal(preflight.length,1);
  const pin=join(work,preflight[0],'input-hashes.json');
  report.dependenciesSHA256=hash(readFileSync(pin));
  for(const {file,sha256}of JSON.parse(readFileSync(pin)).records){
    if(!/^(?:mobile|review)\/node_modules\//.test(file))continue;
    assert(!file.includes('..')&&!file.includes('\\'));
    const src=join(root,file),out=join(cwd,file);
    assert(lstatSync(src).isFile()&&realpathSync(src)===resolve(src));
    assert.equal(hash(readFileSync(src)),sha256);
    mkdirSync(dirname(out),{recursive:true});
    copyFileSync(src,out,constants.COPYFILE_EXCL);
    assert.equal(hash(readFileSync(out)),sha256);
  }
  save(join(ev,'fixture-diff.json'),report);
  // The negative lookahead also matched the enclosing file in Node's test runner.
  // Select positively and check every original title and the process exit again.
  const pattern=namePattern(intended);
  assert(pattern.length<30000);
  return {cwd,pattern};
}
export function parse(lines){
  const results=[];
  for(const line of lines){
    const m=/^(not ok|ok) (\d+) - (.*)$/.exec(line);
    if(m)results.push({ok:m[1]==='ok'&&!/ # (SKIP|TODO)/.test(line),index:+m[2],test:m[3]});
  }
  return results;
}
export function verify(label,results,ev,event){
  const errors=[],byName=new Map(results.map(v=>[v.test,v])),list=label==='original'?matrix.titles:label==='staged'?intended:null;
  if(!results.length||results.length!==byName.size)errors.push('empty or duplicate TAP result');
  if(list){
    for(const t of list)if(!byName.has(t))errors.push('missing '+t);
    for(const r of results)if(!list.includes(r.test))errors.push('extra '+r.test);
  }
  if(label==='strict'&&results.length!==138)errors.push('S4 control count');
  const relevant=matrix.contracts.map(({id,test,v2OriginalAssertion})=>({id,test,v2OriginalAssertion,actual:byName.get(test)??null}));
  const expectedRed=new Set(matrix.contracts.filter(c=>(process.versions.node.startsWith('22.')?c.n22:c.n26).ok===false).map(r=>r.test));
  for(const r of results)if(!r.ok&&(label!=='original'||!expectedRed.has(r.test)))errors.push('failure '+r.test);
  if(label!=='original'&&(event.exit!==0||event.signal||event.error))errors.push('unclean process');
  if(label==='contracts')errors.push(...coverage(results,event.summary));
  if(label==='contracts')for(const c of matrix.contracts.filter(c=>c.id.startsWith('C'))){
    if(!results.some(r=>r.ok&&r.test.startsWith(c.id+' ')))errors.push('missing V2 contract '+c.id);
  }
  save(join(ev,label+'-results.json'),{label,relevant,results,errors});
  return {expected:list?.length,read:results.length,errors};
}
