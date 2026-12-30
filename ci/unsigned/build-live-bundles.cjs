'use strict';
// Distribution layout adapter: preserve historical dual-repo provenance as reference only. Build using the actual distribution commit/source graph. Do not rewrite runtime or bypass runtime signer checks.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto'),cp=require('node:child_process');
const [root,modules,stagedLive]=process.argv.slice(2).map(x=>p.resolve(x)),live=p.join(root,'live'),nat=p.join(root,'native'),client=p.join(root,'client'),out=p.join(stagedLive,'work/agent'),ref=p.join(nat,'resources/super-agent-core/live-data/agent');
const es=require(p.join(modules,'esbuild'));assert.equal(es.version,'0.28.2');const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const records={};assert(!fs.existsSync(out),'fresh bundle directory required');fs.mkdirSync(out,{recursive:true});
function sourceBuild(manifest,cwd,opts){
  const pinned=JSON.parse(fs.readFileSync(p.join(ref,manifest))),result=es.buildSync({...opts,absWorkingDir:cwd,platform:'node',format:'cjs',target:'node22',bundle:true,metafile:true,packages:'external',write:false});
  const graph={};for(const name of Object.keys(result.metafile.inputs)){const f=p.resolve(cwd,name),k=p.relative(root,f).split(p.sep).join('/');assert(/^(live|native|client)\//.test(k));graph[k]=sha(fs.readFileSync(f));}
  assert.deepEqual(graph,pinned.inputs,'compiler dependency graph/hash drift: '+manifest);
  for(const item of result.outputFiles){const name=p.basename(item.path),digest=sha(item.contents);assert.equal(digest,sha(fs.readFileSync(p.join(ref,name))),'rebuilt bytes differ: '+name);fs.writeFileSync(p.join(out,name),item.contents,{flag:'wx'});records[name]=digest;}
  // The input manifest is source-controlled historical metadata, not a newly issued attestation; include it only after graph AND output equivalence.
  fs.copyFileSync(p.join(ref,manifest),p.join(out,manifest),fs.constants.COPYFILE_EXCL);
}
const host=p.join(nat,'src/packages/process-host/src');
sourceBuild('inputs.json',root,{entryPoints:{'native-policy':'live/agent/native-policy.entry.ts',ports:'live/agent/ports.entry.ts',handshake:'live/agent/handshake.entry.ts'},outdir:out,outExtension:{'.js':'.cjs'},sourcemap:false,alias:{'@orca/process-host/windows-system-binary':p.join(host,'windows-system-binary.ts'),'@orca/process-host':p.join(host,'run-process.ts')}});
sourceBuild('formal-inputs.json',live,{entryPoints:[p.join(live,'agent/formal-ports.entry.ts')],outfile:p.join(out,'formal-ports.cjs'),alias:{'@formal-native/mutation-receipt-store':p.join(nat,'src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-store.ts'),'@formal-client/model-v2':p.join(client,'outputs/orca-super-agent/model-v2.mjs'),'@formal-client/contract-v2':p.join(client,'outputs/orca-super-agent/contract-v2.mjs')}});
console.log(JSON.stringify({action:'regenerated 4 bundles; compiler graph and outputs matched source-pinned bytes',records}));
