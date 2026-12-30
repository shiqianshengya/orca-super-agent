import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyEvolutionUpgradePlan,upgradePublisherBytes,upgradeReviewerBytes} from './evolution-upgrade.mjs';
import {evaluateActionPolicy} from './action-policy.mjs';
const H=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'orca-upgrade-plan-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
 const root=join(dir,'candidate');mkdirSync(join(root,'evidence'),{recursive:true});
 const files={'app.js':'export const version=2;\n','evidence/tests.json':'{"local":"fixture-test-receipt"}','evidence/review.json':'{"local":"fixture-review-receipt"}'};
 for(const [p,v] of Object.entries(files))writeFileSync(join(root,p),v);
 const publisher=generateKeyPairSync('ed25519'),reviewer=generateKeyPairSync('ed25519');
 const pin=k=>({publicKey:k.publicKey.export({type:'spki',format:'pem'}).toString(),fingerprint:H(k.publicKey.export({type:'spki',format:'der'}))});
 const trust={enabled:true,currentVersion:'1.0.0',currentCommit:'a'.repeat(40),publisher:pin(publisher),reviewer:pin(reviewer)};
 const policy={version:'p1',mode:'enforce',rules:{deploy:'manual',network_publish:'manual'}};
 const now=Date.now(),manifest={protocol:'orca-evolution-upgrade/1',repository:'shiqianshengya/orca-super-agent',platform:'win32-x64',fromVersion:'1.0.0',toVersion:'1.0.1',baseCommit:trust.currentCommit,candidateCommit:'b'.repeat(40),candidateTree:'c'.repeat(40),issuedAt:now-1000,expiresAt:now+60000,policyFingerprint:evaluateActionPolicy(policy,{type:'deploy'}).policyFingerprint,testsHash:H(files['evidence/tests.json']),independentReviewHash:H(files['evidence/review.json']),files:Object.entries(files).map(([path,bytes])=>({path,bytes:Buffer.byteLength(bytes),sha256:H(bytes)}))};
 const path=join(dir,'verified-envelope.json');
 const envelope=(m=manifest)=>{const publisherSignature=sign(null,upgradePublisherBytes(m),publisher.privateKey).toString('base64');const reviewerSignature=sign(null,upgradeReviewerBytes(m,publisherSignature),reviewer.privateKey).toString('base64');return{manifest:m,publisherSignature,reviewerSignature}};
 const save=m=>writeFileSync(path,JSON.stringify(m));
 const run=(tr=trust,p=policy,when=now)=>verifyEvolutionUpgradePlan(tr,p,root,path,when);
 return{dir,root,path,trust,policy,now,manifest,envelope,save,run};
}
test('actual offline dual Ed25519 signatures plus complete bounded local artifact manifest only yields non-installing plan',t=>{
 const f=fixture(t);f.save(f.envelope());const r=f.run();
 assert.equal(r.state,'verified-manifest-plan-only',r.reason);assert.equal(r.canInstall,false);assert.equal(r.canPublish,false);assert.equal(r.authenticode,'not-verified');
 assert.equal(r.files,3);assert.equal(f.run({...f.trust,enabled:false}).state,'disabled');
 assert.equal(verifyEvolutionUpgradePlan(undefined,f.policy,f.root,f.path,f.now).state,'disabled');
 assert.equal(f.run({...f.trust,reviewer:f.trust.publisher}).state,'blocked');
 assert.equal(f.run(f.trust,{...f.policy,rules:{deploy:'deny',network_publish:'manual'}}).state,'blocked');
 assert.equal(f.run(f.trust,{...f.policy,mode:'shadow',rules:{deploy:'deny',network_publish:'manual'}}).state,'blocked');
 assert.equal(f.run(f.trust,undefined,f.manifest.expiresAt).state,'blocked');
 const config=join(f.dir,'config.json');writeFileSync(config,JSON.stringify({mode:'peer',projectPath:f.dir,peerPath:'unreachable-fixture-peer',dataDir:'must-not-create-state',actionPolicy:f.policy,evolution:{enabled:true,upgrade:f.trust}}));
 const cli=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('agent.mjs',import.meta.url)),'evolution','verify-upgrade',f.root,f.path,'--config',config,'--json'],{encoding:'utf8',cwd:f.dir,windowsHide:true}));
 assert.equal(cli.state,'verified-manifest-plan-only');assert.equal(cli.canInstall,false);assert.equal(existsSync(join(f.dir,'must-not-create-state')),false);
});
test('signed manifest finite negative domain cannot approve a wrong base, unsafe path, stale or incomplete/forged evidence',t=>{
 const f=fixture(t),m=f.manifest;
 const wrong=[
  {...m,repository:'stablyai/orca'}, {...m,platform:'darwin-x64'}, {...m,fromVersion:'0.9.0'},
  {...m,toVersion:'1.0.0'}, {...m,baseCommit:'d'.repeat(40)}, {...m,candidateCommit:m.baseCommit},
  {...m,issuedAt:f.now+1}, {...m,expiresAt:f.now}, {...m,policyFingerprint:'f'.repeat(64)},
  {...m,files:[m.files[0]]}, {...m,files:[...m.files,{...m.files[0],path:'../escape'}]},
  {...m,files:[...m.files,{...m.files[0],path:'APP.JS'}]}, {...m,files:[...m.files,{...m.files[0],path:'NUL.txt'}]},
  {...m,files:[...m.files,{...m.files[0],path:'huge.bin',bytes:17*1024*1024}]}
 ];
 for(const x of wrong){f.save(f.envelope(x));const r=f.run();assert.equal(r.state,'blocked');assert.equal(r.canInstall,false)}
 const valid=f.envelope();const bad={...valid,publisherSignature:'A'.repeat(86)+'=='};f.save(bad);assert.equal(f.run().state,'blocked');
 f.save({...valid,reviewerSignature:valid.publisherSignature});assert.equal(f.run().state,'blocked');
 f.save(valid);writeFileSync(join(f.root,'app.js'),'tampered');assert.equal(f.run().state,'blocked');
 writeFileSync(join(f.root,'app.js'),'export const version=2;\n');writeFileSync(join(f.root,'extra.txt'),'unknown');assert.equal(f.run().state,'blocked');
});
