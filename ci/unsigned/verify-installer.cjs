'use strict';
// Compare the NSIS-embedded application archive (not the sibling folder alone) to the complete fresh unpacked build.
// No install, execution, update, signing or publication. No baseline EXE, caches or arbitrary external artifacts.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),c=require('node:crypto'),assert=require('node:assert/strict');
const [source,work,evidence]=process.argv.slice(2).map(x=>p.resolve(x)),nat=p.join(source,'native'),dist=p.join(nat,'dist'),exeName='Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe',exe=p.join(dist,exeName),raw=fs.readFileSync(exe),hash=b=>c.createHash('sha256').update(b).digest('hex'),tar=p.join(process.env.SystemRoot,'System32/tar.exe');
assert.equal(raw.subarray(0,2).toString(),'MZ');const unsigned=cp.execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',"(Get-AuthenticodeSignature -LiteralPath '"+exe.replaceAll("'","''")+"').Status.ToString()"],{encoding:'utf8'}).trim();assert.equal(unsigned,'NotSigned');
const declared=fs.statSync(exe);assert(declared.isFile()&&declared.size>0);
const unpacked=p.join(dist,'win-unpacked'),target=p.join(work,'installer-payload');fs.mkdirSync(target);
const fmt=Buffer.from('377abcaf271c','hex');let accepted=0;
for(let at=raw.indexOf(fmt);at!==-1;at=raw.indexOf(fmt,at+1)){
 if(at+32>raw.length)continue;
 const endB=BigInt(at+32)+raw.readBigUInt64LE(at+12)+raw.readBigUInt64LE(at+20);if(endB>BigInt(raw.length)||endB<=BigInt(at+32))continue;
 const packed=p.join(work,'probe-'+at+'.7z');fs.writeFileSync(packed,raw.subarray(at,Number(endB)),{flag:'wx'});
 const l=cp.spawnSync(tar,['-tf',packed],{encoding:'utf8',windowsHide:true,maxBuffer:48<<20});if(l.status!==0)continue;
 const entries=l.stdout.split(/\r?\n/).filter(Boolean).map(x=>x.replace(/^\.\//,''));if(!entries.includes('Orca.exe')||!entries.includes('resources/app.asar')||!entries.includes('resources/OrcaLive/release.manifest'))continue;
 assert.equal(++accepted,1,'ambiguous application payload');for(const s of entries)assert(!/^([/\\]|[A-Za-z]:)/.test(s)&&!s.includes('\\')&&!s.split('/').includes('..'),'unsafe archive path');
 cp.execFileSync(tar,['-xf',packed,'-C',target],{windowsHide:true,stdio:'inherit'});
}
assert.equal(accepted,1,'required unique installer app archive');
const tree=(root)=>{const out={};function walk(path){for(const d of fs.readdirSync(path,{withFileTypes:true})){const a=p.join(path,d.name);assert(!d.isSymbolicLink());if(d.isDirectory()){walk(a);continue;}assert(d.isFile());const rel=p.relative(root,a).split(p.sep).join('/');out[rel]=hash(fs.readFileSync(a));}}walk(root);return out;};
const left=tree(unpacked),right=tree(target);assert.deepEqual(right,left,'installer and unpacked file inventory/hash mismatch');
assert(!Object.keys(right).some(n=>/(?:^|\/)(?:test-deny-selection|test-exit-after-ack|test-guard-lifetime)\.mjs$/.test(n)));
const {verify}=require(p.join(nat,'config/orcalive-stage.cjs'));const staged=verify(p.join(nat,'out/OrcaLive'));assert.equal(verify(p.join(target,'resources/OrcaLive')),staged);require(p.join(nat,'config/scripts/orcad-distribution/template/verify-packaged-orcad-template.cjs')).verifyPackagedOrcadTemplate(p.join(target,'resources'));require(p.join(nat,'src/shared/orchestration/product-super-agent-core-integrity.cjs')).verifyProductSuperAgentCoreAfterPack(p.join(target,'resources'));
const asar=require(require.resolve('@electron/asar',{paths:[nat]})),managed=JSON.parse(asar.extractFile(p.join(target,'resources/app.asar'),'package.json').toString('utf8'));assert.equal(managed.version,'1.4.291-superagent.20261230','embedded patched preview version');assert.equal(managed.productName,'Orca Super-Agent Preview');assert.equal(managed.homepage,'https://github.com/shiqianshengya/orca-super-agent');assert(!asar.listPackage(p.join(target,'resources/app.asar')).some(n=>/(?:^|[\\/])(?:test-deny-selection|test-exit-after-ack|test-guard-lifetime)\.mjs$/.test(n)));
fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(p.join(evidence,'payload-sha256.json'),JSON.stringify(right,null,2)+'\n');
const report={workflowCommit:process.env.GITHUB_SHA,source:cp.execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),runURL:process.env.GITHUB_SERVER_URL+'/'+process.env.GITHUB_REPOSITORY+'/actions/runs/'+process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT,artifact:exeName,bytes:raw.length,sha256:hash(raw),authenticode:unsigned,embeddedVersion:managed.version,releaseTag:'v1.4.291-superagent.20261230.2',embeddedProductName:managed.productName,fileCount:Object.keys(right).length,liveManifestDigest:staged,scope:'comparison VS17.14.46 unsigned package bytes only; NOT reference 17.14.47 or feature/install/signature/speed/release acceptance'};
fs.writeFileSync(p.join(evidence,'unsigned-installer.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
