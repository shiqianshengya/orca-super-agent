'use strict'
// Explicit fixed-source optional build. Do not update or copy the original Live
// bundle; never access a running user queue or credentials.
const {resolve,join,relative,sep}=require('node:path');
const {readFileSync,mkdirSync,writeFileSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const [native,client,builder]=process.argv.slice(2).map(x=>resolve(x));
if(!native||!client||!builder)throw Error('fixed sources required');
const live=resolve(__dirname,'..'),roots={native,client};
const pins={native:'f47636955e103fc7d302e212dccaa88514da9502',client:'b3e3956d06aa7340165269987328d254f15e8785'};
const git=(root,...args)=>execFileSync('git',['--no-optional-locks','-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
for(const key of Object.keys(roots)){
 const root=roots[key];if(git(root,'rev-parse','HEAD')!==pins[key]||git(root,'remote')||git(root,'diff','--name-only','HEAD'))throw Error('Source changed: '+key)
}
const out=join(live,'work','agent');
mkdirSync(out,{recursive:true});
const esbuild=require(builder);
const build=esbuild.buildSync({absWorkingDir:live,bundle:true,platform:'node',format:'cjs',target:'node22',
 entryPoints:[join(live,'agent','formal-ports.entry.ts')],outfile:join(out,'formal-ports.cjs'),metafile:true,packages:'external',write:false,
 alias:{'@formal-native/mutation-receipt-store':join(native,'src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-store.ts'),
 '@formal-client/model-v2':join(client,'outputs/orca-super-agent/model-v2.mjs'),
 '@formal-client/contract-v2':join(client,'outputs/orca-super-agent/contract-v2.mjs')}});
const manifest={};
for(const input of Object.keys(build.metafile.inputs)){
 const absolute=resolve(live,input),entry=Object.entries(roots).find(([,r])=>{const p=relative(r,absolute);return p&&!p.startsWith('..')&&!require('node:path').isAbsolute(p)});
 const bytes=readFileSync(absolute),sha=createHash('sha256').update(bytes).digest('hex');
 if(entry){const [key,root]=entry;const path=relative(root,absolute).split(sep).join('/');
 const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');if(git(root,'rev-parse','HEAD:'+path)!==blob)throw Error('Source blob drift: '+key+'/'+path);
 manifest[key+'/'+path]=sha;
 }else if(absolute===join(live,'agent','formal-ports.entry.ts'))manifest['live/agent/formal-ports.entry.ts']=sha;
 else throw Error('Unexpected input: '+input);
}
for(const [key,root] of Object.entries(roots))if(git(root,'rev-parse','HEAD')!==pins[key]||git(root,'diff','--name-only','HEAD'))throw Error('Source drift: '+key);
writeFileSync(join(out,'formal-ports.cjs'),build.outputFiles[0].contents);
writeFileSync(join(out,'formal-inputs.json'),JSON.stringify({pins,inputs:manifest,outputSHA256:createHash('sha256').update(build.outputFiles[0].contents).digest('hex')},null,2)+'\n');
console.log('Verified formal source inputs:',Object.keys(manifest).length);
