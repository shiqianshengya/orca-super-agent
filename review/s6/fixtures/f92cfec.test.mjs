import test from'node:test';import assert from'node:assert/strict';import{mkdtempSync,mkdirSync,rmSync,writeFileSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';import{createHash}from'node:crypto';import{fileURLToPath}from'node:url';import{spawnSync}from'node:child_process';
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'manifest-history-'));t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:10}));const hash=b=>createHash('sha256').update(b).digest('hex'),runtime='orca-super-agent/fixture.mjs';mkdirSync(join(dir,'orca-super-agent'));const bytes=Buffer.from('// Synthetic release comparison\n'),file=join(dir,runtime);writeFileSync(file,bytes);const manifest={version:'synthetic',schemaVersion:2,runtimeFiles:[runtime],files:[{path:runtime,sha256:hash(bytes)}]},payload=JSON.stringify(manifest),mp=join(dir,'bundle-manifest.json');writeFileSync(mp,payload);
 const ps=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),verifier=fileURLToPath(new URL('../../distribution/Verify-Release.ps1',import.meta.url)),q=v=>"'"+v.replaceAll("'","''")+"'";
 const run=preload=>spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;$PSModuleAutoloadingPreference='None';try { Import-Module \"$PSHOME\\Modules\\Microsoft.PowerShell.Management\\Microsoft.PowerShell.Management.psd1\";"+(preload?' Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1";':'')+" $result=& "+q(verifier)+" -Root "+q(dir)+" -ManifestPath "+q(mp)+" -TrustedManifestSHA256 "+q(hash(payload))+"; [Console]::WriteLine($result.ReleaseSHA256);exit 0 } catch { [Console]::Error.WriteLine($_.Exception.Message);exit 1 }"],{encoding:'utf8',windowsHide:true,timeout:25000});
 return {run,file,fp:hash(payload)};
}
test('Standalone verifier succeeds on a pinned synthetic manifest with PowerShell Utility unloaded',t=>{
 const f=fixture(t),run=f.run(false);assert.equal(run.status,0,run.stderr);
 assert.ifError(run.error);assert.equal(run.signal,null);assert(run.stdout.includes(f.fp));
});
test('Explicit Utility control validates pinned bytes and rejects altered runtime',t=>{
 const f=fixture(t),good=f.run(true);assert.equal(good.status,0,good.stderr);assert(good.stdout.includes(f.fp));writeFileSync(f.file,'// altered synthetic byte\n');const bad=f.run(true);assert.equal(bad.status,1);assert.match(bad.stderr,/fixture\.mjs/);
});
