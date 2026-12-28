// Seed only immutable lockfile blobs into the isolated offline npm cache.
// No npm config, account, production directory or cache index is an input.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,dirname,resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../../..');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
assert.equal(git('remote'),'');assert.equal(git('branch','--show-current'),'audit/s5-contract');
const check=(file,dir=false)=>{
  assert.equal(realpathSync(file),resolve(file));
  assert(dir?lstatSync(file).isDirectory():lstatSync(file).isFile());
};
const digest=(file,alg='sha256')=>createHash(alg).update(readFileSync(file)).digest('hex');
const work=join(root,'work'),source=resolve(process.argv[2]??'');
assert.equal(source,resolve(root,'../orca-ts-audit-1227-s4-compat/work/npm-offline'));
check(work,true);check(source,true);
const ev=mkdtempSync(join(work,'s5-cache-')),records=[],locks={};
console.log('EVIDENCE',ev);
for(const project of ['review','mobile']){
  const file=join(root,project,'package-lock.json');
  locks[project]=digest(file);
  for(const [name,item] of Object.entries(JSON.parse(readFileSync(file)).packages)){
    if(!name)continue;
    assert(/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(name)&&!name.includes('..'));
    if(item.optional&&item.os&&!item.os.includes(process.platform)){
      records.push({project,name,skippedOS:item.os});continue;
    }
    assert(/^sha512-[\w+/]+=*$/.test(item.integrity));
    const key=Buffer.from(item.integrity.slice(7),'base64').toString('hex');
    assert.equal(key.length,128);
    const blob=join('_cacache','content-v2','sha512',key.slice(0,2),key.slice(2,4),key.slice(4));
    const input=join(source,blob),target=join(work,'npm-offline',blob);
    check(input);assert.equal(digest(input,'sha512'),key);
    mkdirSync(dirname(target),{recursive:true});check(dirname(target),true);
    if(!existsSync(target))copyFileSync(input,target,constants.COPYFILE_EXCL);
    check(target);assert.equal(digest(target,'sha512'),key);
    records.push({project,name,version:item.version,sha512:key,path:relative(work,target)});
  }
}
const media=[];
for(const {file,sha256} of Object.values(JSON.parse(readFileSync(join(root,'distribution/packages.json'))))){
  assert(/^[a-zA-Z0-9][\w.-]+\.(msi|exe)$/.test(file));
  const path=join(work,'offline-vendor',file);check(path);
  assert.equal(digest(path),sha256.toLowerCase());media.push({file,sha256,size:lstatSync(path).size});
}
const result={sha:git('rev-parse','HEAD'),node:process.version,records,locks,media};
writeFileSync(join(ev,'inputs.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log('PASS',records.length,'lock entries',media.length,'pinned media');
