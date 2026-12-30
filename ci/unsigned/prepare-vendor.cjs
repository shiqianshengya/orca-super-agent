'use strict';
// Extract ONLY the 66 named foreign target inputs. Never execute the vendor installer or copy its common / win32-x64 files.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const [source,work,exe]=process.argv.slice(2).map(x=>p.resolve(x)),meta=JSON.parse(fs.readFileSync(p.join(source,'external.json'))),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
assert.equal(meta.releaseAsset.sha256,'sha256:4188c17dc11f6d2f85f13e9d88cc6bb99419b3c9fd9620375bc7b94de492b605');
const bytes=fs.readFileSync(exe);assert.equal(bytes.length,meta.releaseAsset.bytes);assert.equal('sha256:'+sha(bytes),meta.releaseAsset.sha256);
const a=meta.signedInstallerEmbeddedArchive,inner=bytes.subarray(a.offset,a.offset+a.bytes);assert.equal(inner.length,a.bytes);assert.equal(sha(inner),a.sha256);assert.equal(inner.subarray(0,6).toString('hex'),'377abcaf271c');
fs.mkdirSync(work,{recursive:true});const archive=p.join(work,'embedded.7z');fs.writeFileSync(archive,inner,{flag:'wx'});const extract=p.join(work,'extract');fs.mkdirSync(extract);
const files=meta.files;assert.equal(files.length,66);assert.equal(new Set(files.map(x=>x.path)).size,66);
for(const x of files)assert(/^(orcad-template\/targets\/[\w-]+\/|ripgrep\/)[\w@.\-/]+$/.test(x.sourceRel)&&!x.sourceRel.split('/').includes('..')&&x.target!=='win32-x64');
// Windows inbox tar is libarchive; call it only on the signed, hash-pinned archive. List and choose exact regular files.
const tar=process.env.SystemRoot+'\\System32\\tar.exe',ls=cp.execFileSync(tar,['-tf',archive],{encoding:'utf8',maxBuffer:32<<20}).split(/\r?\n/);
const archiveNames=files.map(x=>{const hits=ls.filter(n=>n==='resources/'+x.sourceRel||n==='./resources/'+x.sourceRel);assert.equal(hits.length,1,'missing or ambiguous '+x.sourceRel);return hits[0]});
cp.execFileSync(tar,['-xf',archive,'-C',extract,...new Set(archiveNames)],{stdio:'inherit',windowsHide:true});
for(const x of files){const f=p.join(extract,'resources',...x.sourceRel.split('/'));assert(fs.lstatSync(f).isFile());const b=fs.readFileSync(f);assert.equal(b.length,x.bytes);assert.equal(sha(b),x.sha256,x.sourceRel)}
console.log(JSON.stringify({upstreamSha256:sha(bytes),embeddedArchiveSha256:sha(inner),foreignInputs:files.length,targets:[...new Set(files.map(x=>x.target))],copiedOwnedWindowsOutputs:false}));
