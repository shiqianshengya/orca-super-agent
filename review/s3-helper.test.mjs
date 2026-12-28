// Bounded detached helper receiver tests. Only a synthetic local node script writes a counter.
import assert from 'node:assert/strict';import test from 'node:test';import {spawn,spawnSync} from 'node:child_process';import {once} from 'node:events';import {mkdtempSync,mkdirSync,writeFileSync,existsSync,readFileSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';import {Codex} from '../outputs/orca-super-agent/codex.mjs';
const helper=fileURLToPath(new URL('../outputs/orca-super-agent/codex.mjs',import.meta.url));
for(const variant of ['race','request-only','started-unknown','cancel-before'])test('S3 detached helper '+variant,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'s3-helper-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
 const id='A-001',version=1,attempt=1,key=createHash('sha256').update(JSON.stringify([id,version,attempt])).digest('hex').slice(0,24);
 const runDir=join(dir,'runs',key);mkdirSync(runDir,{recursive:true});const receipt={kind:'direct-peer',taskId:id,version,attempt,workerId:'w',runDir};
 const path=join(runDir,'receiver.log');const request={receipt,binary:process.execPath,args:['-e',"require('fs').appendFileSync(process.argv[1],'one\\n')",path],directory:runDir,prompt:'fixture',time:Date.now(),timeout:5000};
 writeFileSync(join(runDir,'request.json'),JSON.stringify(request));const adapter=new Codex({dataDir:dir,projectPath:dir});
 if(variant==='request-only'){assert.equal(await adapter.recover({id,runVersion:version,attempt}),null);return}
 if(variant==='started-unknown')writeFileSync(join(runDir,'started.json'),JSON.stringify({receiptHash:'x'}));
 if(variant==='cancel-before')writeFileSync(join(runDir,'cancel'),'');
 const proc=()=>{const p=spawn(process.execPath,[helper,'--run',runDir],{stdio:'ignore',windowsHide:true});return once(p,'exit')};const exits=await Promise.all([proc(),proc()]);assert.ok(exits.every(([code])=>code===0));
 assert.equal(existsSync(path)?readFileSync(path,'utf8').trim().split('\n').length:0,variant==='race'?1:0);
 if(variant==='started-unknown'){assert.equal(await adapter.recover({id,runVersion:version,attempt}),null);assert.equal(existsSync(join(runDir,'result.json')),false)}
 if(variant==='cancel-before')assert.equal(JSON.parse(readFileSync(join(runDir,'result.json'))).status,'cancelled-before-start');
});
