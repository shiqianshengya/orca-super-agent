import assert from 'node:assert/strict'
import {test} from 'node:test'
import {registerHooks} from 'node:module'
import {existsSync,readFileSync} from 'node:fs'
registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')&&context.parentURL){
  for(const suffix of ['.ts','/index.ts']){const url=new URL(specifier+suffix,context.parentURL);if(existsSync(url))return next(url.href,context)}
 }
 return next(specifier,context)
}})
const {TerminalIdentitySource}=await import('../../../src/main/runtime/terminal/identity/terminal-identity-source.ts')
const {readPinnedTerminalIdentityFromExistingGraph:observe}=await import('../../../src/main/runtime/terminal/identity/super-agent-pinned-terminal-identity.ts')
const {bindingOf}=await import('../../../src/main/runtime/terminal/surface/pane-live-facts.ts')
const {NativeGraphIdentityFence}=await import('../../../src/main/runtime/session-graph/super-agent-graph-identity-fence.ts')
const {startSurfaceWatchers}=await import('../../../src/main/runtime/terminal/surface/terminal-surface-routing.ts')
const runtimeId='runtime_fixture',handle='term_existing',tabId='tab_fixture',leafId='12345678-1234-4123-8123-123456789abc',paneKey=`${tabId}:${leafId}`,leafKey=`${tabId}::${leafId}`
const worktreeId='repo::workspace',localPtyId=`${worktreeId}@@native-pty`,incarnationId='native-incarnation',generation=9
function setup({ptyId=localPtyId,workspace=worktreeId,ptyOverrides={},recordOverrides={},leafOverrides={},factsOverrides={},start=false}={}){
 let changes=0,starts=0
 const identity=new TerminalIdentitySource(()=>changes++)
 const pty=identity.createPty({ptyId,incarnationId,worktreeId:workspace,connected:true,connectionId:null,isWsl:false,runtimeSessionOwned:true,disconnectedAt:null,lastExitCode:null,lastExitCause:null,...ptyOverrides})
 const leaf={tabId,leafId,worktreeId:workspace,ptyId,paneRuntimeId:1,ptyGeneration:generation,connected:true,writable:true,...leafOverrides}
 identity.replaceLeaves(new Map([[leafKey,leaf]]))
 identity.setHandle(handle,{handle,runtimeId,rendererGraphEpoch:identity.rendererGraphEpoch,worktreeId:workspace,tabId,leafId,ptyId,ptyGeneration:generation,...recordOverrides})
 identity.bindPty(ptyId,handle)
 identity.bindLeaf(leafKey,handle)
 identity.setIncarnation(ptyId,{handle,incarnationId,leafKey})
 const surfaces={tabs:[],leaves:[{...leaf,paneRuntimeId:-1}],worktreeIds:new Set([workspace]),paneFacts:new Map([[leafKey,{binding:bindingOf({ptyId,ptyGeneration:generation}),sleeping:false,incarnationId,...factsOverrides}]])}
 const input={runtimeId,identity,surfaces,hasStartFact(pane){starts++;assert.equal(pane,paneKey);return start}}
 return {input,identity,pty,leaf,surfaces,observe:(override={})=>observe({...input,...override},handle),changes:()=>changes,starts:()=>starts}
}
function unchanged(a,fn){const before={revision:a.identity.revision,changes:a.changes(),handles:a.identity.handles.size,reverse:a.identity.reverse.size,incarnations:a.identity.incarnations.size,leaves:a.identity.leaves.size};const result=fn();assert.deepEqual({revision:a.identity.revision,changes:a.changes(),handles:a.identity.handles.size,reverse:a.identity.reverse.size,incarnations:a.identity.incarnations.size,leaves:a.identity.leaves.size},before,'actual native identity records remain unchanged');return result}
test('exact observed owner-local issued identity from real TerminalIdentitySource returns immutable tuple without changes',()=>{
 const a=setup();assert.deepEqual(unchanged(a,()=>a.observe()),{runtimeId,handle,paneKey,processIncarnation:`${localPtyId}:${incarnationId}`,workspaceId:worktreeId});assert.equal(Object.isFrozen(a.observe()),true);assert.equal(a.starts(),2)
})
test('missing watched main graph / unknown handle never reads start status, never mints',()=>{
 const a=setup();assert.equal(unchanged(a,()=>a.observe({surfaces:null})),null);assert.equal(unchanged(a,()=>observe(a.input,'unknown_handle')),null);assert.equal(a.starts(),0)
})
test('different runtime, stale renderer graph epoch, stale generation or wrong issued pane deny exact identity',()=>{
 const a=setup();assert.equal(unchanged(a,()=>a.observe({runtimeId:'other_runtime'})),null)
 for(const recordOverrides of [{rendererGraphEpoch:99},{ptyGeneration:generation+1},{issuedForPaneKey:'wrong:pane'},{tabId:'pty:synthetic'}]){const b=setup({recordOverrides});assert.equal(unchanged(b,()=>b.observe()),null)}
})
test('retained-only, reverse-only, missing handle, reminted incarnation, and mismatched retained leaf are denied',()=>{
 for(const change of [a=>a.identity.removePty(localPtyId),a=>a.identity.unbindPty(localPtyId),a=>a.identity.unbindLeaf(leafKey),a=>a.identity.removeHandle(handle),a=>a.identity.setIncarnation(localPtyId,{handle,incarnationId:'other_incarnation',leafKey}),a=>a.identity.setIncarnation(localPtyId,{handle:'other_handle',incarnationId,leafKey}),a=>a.identity.setIncarnation(localPtyId,{handle,incarnationId,leafKey:'other_leaf'})]){const a=setup();change(a);assert.equal(unchanged(a,()=>a.observe()),null)}
})
test('remote, SSH (including malformed), unminted, serve, non-local process/workspace evidence are denied',()=>{
 for(const ptyId of [`remote:fixture`, `ssh:fixture@@${localPtyId}`, `${worktreeId}@@`, `${worktreeId}@@  `,'ssh:malformed','bare-counter','42',`${worktreeId}@@serve-123`]){const a=setup({ptyId});assert.equal(unchanged(a,()=>a.observe()),null)}
 for(const ptyOverrides of [{connectionId:'ssh-connection'},{isWsl:true},{isWsl:null},{runtimeSessionOwned:false},{worktreeInferredFromCwd:true},{worktreeId:'other::workspace'}]){const a=setup({ptyOverrides});assert.equal(unchanged(a,()=>a.observe()),null)}
})
test('disconnect, exit, missing process incarnation, parked or sleeping or start status never yields binding',()=>{
 for(const ptyOverrides of [{connected:false},{disconnectedAt:1},{lastExitCode:0},{lastExitCause:'unknown'},{incarnationId:null}]){const a=setup({ptyOverrides});assert.equal(unchanged(a,()=>a.observe()),null)}
 for(const a of [setup({leafOverrides:{parked:true}}),setup({leafOverrides:{connected:false}}),setup({factsOverrides:{sleeping:true}}),setup({start:true})])assert.equal(unchanged(a,()=>a.observe()),null)
})
test('unstamped/mismatched main binding or duplicate graph pane cannot masquerade as original identity',()=>{
 for(const factsOverrides of [{incarnationId:undefined},{incarnationId:'stale'},{binding:`${localPtyId}#${generation+1}`}]){const a=setup({factsOverrides});assert.equal(unchanged(a,()=>a.observe()),null)}
 const a=setup();a.surfaces.leaves.push({...a.leaf});assert.equal(unchanged(a,()=>a.observe()),null)
 const b=setup();b.identity.replaceLeaves(new Map([[leafKey,b.leaf],['duplicate',{...b.leaf,leafId:'23456789-1234-4123-8123-123456789abc'}]]));assert.equal(unchanged(b,()=>b.observe()),null)
})
test('production internal adapter uses existing graph peek and pure start peek, not lazy runtime or handle mint APIs',()=>{
 const read=path=>readFileSync(new URL(path,import.meta.url),'utf8')
 const runtime=read('../../../src/main/runtime/terminal/query/pty-terminal-summary.ts');const start=runtime.indexOf('protected readPinnedTerminalIdentity('),end=runtime.indexOf('createTerminalIdentityRawInputs',start);const body=runtime.slice(start,end)
 assert.match(body,/startedMainTerminalSurfaces\(this\)\?\.peekPinnedIdentitySurfaces\(fence\.windowId, fence\.rendererGraphEpoch\)/);assert.match(body,/paneStartStatuses\?\.peek\(paneKey\)/);assert.match(body,/capturePinnedIdentityGraphFence\(\) === fence/);assert.doesNotMatch(body,/getLivePtyForHandle|issuePtyHandle|setPtyHandle|mainSurfaces\(|getOrchestrationDb/)
 const pub=read('../../../src/main/runtime/terminal/surface/main-terminal-surface-publisher.ts');const p=pub.slice(pub.indexOf('peekPinnedIdentitySurfaces('),pub.indexOf('/** Current projected surfaces object'));assert.match(p,/lastWindowGraph\?\.windowId === windowId && this\.installedIdentityEpoch === rendererGraphEpoch/);assert.match(p,/identityProjectionDepth === 0/);assert.match(p,/!this\.scheduled/);assert.match(p,/peekWatchedSurfaces\(\) === this\.installed/);assert.doesNotMatch(p,/index\.surfaces\(\)|this\.host\./)
 const idx=read('../../../src/main/runtime/terminal/surface/terminal-surface-index.ts');const i=idx.slice(idx.indexOf('peekWatchedSurfaces()'),idx.indexOf("/** Main's surfaces now"));assert.match(i,/hasStateWatcher && this\.hasLayoutWatcher && !this\.routesStale/);assert.doesNotMatch(i,/readPartition|computeSurfaces/)
})

test('main projection may have no mounted id, but actual runtime leaf must be mounted and writable',()=>{
 const a=setup();assert.equal(a.surfaces.leaves[0].paneRuntimeId,-1);assert.ok(unchanged(a,()=>a.observe()))
 for(const leafOverrides of [{paneRuntimeId:-1},{paneRuntimeId:NaN},{paneRuntimeId:1.5},{writable:false},{writable:undefined}]){const b=setup({leafOverrides});assert.equal(unchanged(b,()=>b.observe()),null)}
})
const ready={graphStatus:'ready',authoritativeWindowId:12,rendererGraphEpoch:4,graphSequence:15,rendererGeneration:'renderer_fixture'}
test('actual graph fence rejects pre-install, in-install, unavailable, reloading, wrong window/epoch/sequence/generation, and headless',()=>{
 const fence=new NativeGraphIdentityFence();assert.equal(fence.current(ready),null)
 fence.duringInstall(12,()=>{assert.equal(fence.current(ready),null)},()=>ready)
 assert.deepEqual(fence.current(ready),{windowId:12,rendererGraphEpoch:4,graphSequence:15,rendererGeneration:'renderer_fixture'})
 for(const changed of [{graphStatus:'unavailable'},{graphStatus:'reloading'},{authoritativeWindowId:null},{authoritativeWindowId:13},{authoritativeWindowId:0},{rendererGraphEpoch:5},{graphSequence:16},{rendererGeneration:'next'}]) assert.equal(fence.current({...ready,...changed}),null)
})
test('failed or nested graph install never leaves prior/partial stamp; a fresh exact completed install is required',()=>{
 const fence=new NativeGraphIdentityFence();fence.duringInstall(12,()=>{},()=>ready);assert.ok(fence.current(ready))
 assert.throws(()=>fence.duringInstall(12,()=>{assert.equal(fence.current(ready),null);throw Error('install failed')},()=>ready));assert.equal(fence.current(ready),null)
 fence.duringInstall(12,()=>{fence.duringInstall(12,()=>{},()=>ready);assert.equal(fence.current(ready),null)},()=>ready);assert.equal(fence.current(ready),null)
 fence.duringInstall(13,()=>{},()=>ready);assert.equal(fence.current(ready),null)
 fence.duringInstall(0,()=>{},()=>({...ready,authoritativeWindowId:0}));assert.equal(fence.current({...ready,authoritativeWindowId:0}),null)
 const next={...ready,rendererGraphEpoch:5,graphSequence:16,rendererGeneration:'next'};fence.duringInstall(12,()=>{},()=>next);assert.ok(fence.current(next));assert.equal(fence.current(ready),null)
})
test('both actual surface watcher subscriptions are required and stop callback releases both',()=>{
 let layoutCallback, catalogCallback,layoutChanges=0,catalogChanges=0,stopped=0
 const deps={reads:()=>({onLayoutOperationCommitted(fn){layoutCallback=fn;return ()=>stopped++}}),onStateWritten(fn){catalogCallback=fn;return ()=>stopped++},onChanged(){layoutChanges++}}
 const watched=startSurfaceWatchers(deps,()=>catalogChanges++);assert.equal(watched.hasLayoutWatcher,true);assert.equal(watched.hasStateWatcher,true);layoutCallback();assert.equal(layoutChanges,1);assert.equal(typeof catalogCallback,'function');catalogCallback(undefined);assert.equal(catalogChanges,1);watched.stop();assert.equal(stopped,2)
 const missingLayout=startSurfaceWatchers({...deps,reads:()=>null},()=>{});assert.equal(missingLayout.hasLayoutWatcher,false);assert.equal(missingLayout.hasStateWatcher,true);missingLayout.stop()
 const missingState=startSurfaceWatchers({...deps,onStateWritten:undefined},()=>{});assert.equal(missingState.hasLayoutWatcher,true);assert.equal(missingState.hasStateWatcher,false);missingState.stop()
})
test('actual renderer and main re-publication both invoke completed-install fence before native observation',()=>{
 const read=path=>readFileSync(new URL(path,import.meta.url),'utf8')
 const graph=read('../../../src/main/runtime/session-graph/session-window-graph.ts');assert.match(graph,/return this\.installWindowGraphWithIdentityFence\(windowId, graph, options\)\(\)/);assert.match(graph,/nativeGraphIdentityFence\.duringInstall\(args\[0\], \(\) => this\.installWindowGraph\(\.\.\.args\)/);assert.match(graph,/authoritativeWindowId: this\.authoritativeWindowId/)
 const main=read('../../../src/main/runtime/terminal/surface/main-surfaces-runtime.ts');assert.match(main,/installWindowGraphWithIdentityFence\(publisher, next, MAIN_REPUBLISH\)/);assert.match(main,/withMainSurfaces\(windowId, graph, this\.rendererGraphEpoch\)/)
})
