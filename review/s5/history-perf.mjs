// Benchmark only. Same file identity and snapshots are shared by two read-only
// child variants. RSS is process lifetime peak (KiB), not just JS heap.
import fs from'node:fs';import path from'node:path';import assert from'node:assert/strict';import {createHash}from'node:crypto';import {fixture}from'./history-memory-fixture.mjs';import {Store}from'../../outputs/orca-super-agent/controller.mjs';import{canonicalHash}from'../../outputs/orca-super-agent/contract-v2.mjs';
const [mode,dir,closed,pins]=process.argv.slice(2);assert(['seed','measure'].includes(mode));const out=path.join(dir,'fixture.json'),h=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
if(mode==='seed'){const f=fixture(path.join(dir,'queue'),Number(closed),Number(pins));fs.writeFileSync(out,JSON.stringify({...f,inputSHA256:h(path.join(f.config.dataDir,'tasks.sqlite'))},null,2)+'\n',{flag:'wx'});console.log(f.counts);}
else{const f=JSON.parse(fs.readFileSync(out));const input=path.join(f.config.dataDir,'tasks.sqlite');assert.equal(h(input),f.inputSHA256);let expectedDigest='',samples=[];for(let x=0;x<8;x++){
 global.gc?.();const pre=process.memoryUsage();const t=performance.now(),rows=Store.readPendingEffects(f.config),ms=performance.now()-t,post=process.memoryUsage(),digest=canonicalHash(rows);
 assert.equal(rows.length,f.pending.length);if(!expectedDigest)expectedDigest=digest;assert.equal(digest,expectedDigest);samples.push({ms,pre,post,peakRSSKiB:process.resourceUsage().maxRSS,count:rows.length});
}
assert.equal(h(input),f.inputSHA256);const sorted=samples.slice(1).map(x=>x.ms).sort((a,b)=>a-b),q=p=>sorted[Math.ceil(sorted.length*p)-1];
console.log(JSON.stringify({node:process.version,sqlite:process.versions.sqlite,inputSHA256:f.inputSHA256,outputSHA256:expectedDigest,counts:f.counts,warmup:samples[0],samples,p50:q(.5),p95:q(.95),peakRSSKiB:process.resourceUsage().maxRSS}));}
