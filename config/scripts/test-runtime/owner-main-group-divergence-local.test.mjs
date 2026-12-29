import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..')
const require=createRequire(import.meta.url)
const esbuild=require(process.env.ORCA_TEST_ESBUILD_MODULE ?? 'esbuild')
// Actual source bundle with only the heavyweight runtime superclass and owner-presence
// lookup substituted. All translation, layout commands, projection and selection below
// run the project's real code. Fixture lifecycle is not a genuine GUI/host acceptance.
const imports=[
 ['OrcaRuntimeWithMainLayoutTabMoves','src/main/runtime/session-tabs/layout/main-layout-session-tab-move.ts'],
 ['buildHeadlessMobileSessionTabGroups','src/main/runtime/terminal/surface/mobile-session-layout-projection.ts'],
 ['getHeadlessMobileSessionGroupId','src/main/runtime/terminal/surface/mobile-session-layout-projection.ts'],
 ['resolveGroupOrder','src/shared/workspace-layout/persistence/workspace-layout-load-order.ts'],
 ['nameBasedUuid','src/shared/workspace-layout/persistence/workspace-layout-minted-ids.ts'],
 ['workspaceRootGroupId','src/shared/workspace-layout/persistence/workspace-layout-minted-ids.ts'],
 ['build','src/shared/workspace-layout/commands/workspace-layout-command.test-fixture.ts'],
 ['testContext','src/shared/workspace-layout/commands/workspace-layout-command.test-fixture.ts'],
 ['WS','src/shared/workspace-layout/commands/workspace-layout-command.test-fixture.ts'],
 ['projectSessionTabs','src/shared/workspace-layout/old-client/old-client-session-tabs-projection.ts'],
 ['applyLayoutCommand','src/shared/workspace-layout/workspace-layout-commands.ts']
]
const fixtureDeps={
 name:'fixture-only-owner-runtime-dependencies',
 setup(b){
  b.onResolve({filter:/^\.\/main-layout-renames$/},()=>({path:'base',namespace:'fixture'}))
  b.onResolve({filter:/^\.\.\/\.\.\/terminal\/surface\/main-terminal-surfaces$/},()=>({path:'owner',namespace:'fixture'}))
  b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='base'?'export class OrcaRuntimeWithMainLayoutRenames {}':'export const startedMainTerminalSurfaces = runtime => runtime.fixtureSurfaces',loader:'js'}))
 }
}
async function source(mode){
 const dir=mkdtempSync(path.join(tmpdir(),'orca-owner-group-src-'))
 const output=path.join(dir,'bundle.cjs')
 await esbuild.build({stdin:{contents:imports.map(([name,file])=>'export { '+name+' } from "./'+file+'"').join('\n'),resolveDir:root,sourcefile:'probe.ts'},
  bundle:true,platform:'node',format:'cjs',packages:'external',define:{ORCA_LAYOUT_OWNER:JSON.stringify(mode)},plugins:[fixtureDeps],outfile:output,logLevel:'silent'})
 const previous=globalThis.__orcaLayoutOwner
 globalThis.__orcaLayoutOwner=mode
 try{return require(output)}finally{if(previous===undefined)delete globalThis.__orcaLayoutOwner;else globalThis.__orcaLayoutOwner=previous}
}
const main=await source('main'), stock=await source('window')
const paneId=(n)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
function headlessRows(){
 return [{type:'terminal',id:'one::'+paneId(1),parentTabId:'one',leafId:paneId(1),isActive:true},
         {type:'terminal',id:'two::'+paneId(2),parentTabId:'two',leafId:paneId(2),isActive:false}]
}
test('main headless no saved group uses same root ID as actual loader; stock keeps legacy ID',()=>{
 const key='repo-1::C:/fixture'
 const rows=headlessRows()
 const canonical=main.resolveGroupOrder({storedGroups:[],candidates:[{id:'one',createdAt:1},{id:'two',createdAt:2}],workspaceKey:key,mintId:main.nameBasedUuid})
 assert.equal(canonical[0].id,main.workspaceRootGroupId(key))
 assert.equal(main.buildHeadlessMobileSessionTabGroups(key,rows,rows[0])[0].id,canonical[0].id)
 assert.equal(stock.buildHeadlessMobileSessionTabGroups(key,rows,rows[0])[0].id,'headless-terminals:'+key)
})
test('preserves explicitly saved and previously shown group IDs rather than renaming them',()=>{
 const key='repo-1::C:/fixture',rows=headlessRows()
 for(const api of [main,stock]){
  const previous=[{id:'saved-group-custom',tabOrder:['one','two'],activeTabId:'two'}]
  assert.equal(api.buildHeadlessMobileSessionTabGroups(key,rows,rows[0],previous)[0].id,'saved-group-custom')
  const groups=[{id:'g1',tabOrder:['one'],activeTabId:'one'},{id:'g2',tabOrder:['two'],activeTabId:'two'}]
  assert.deepEqual(api.buildHeadlessMobileSessionTabGroups(key,rows,rows[0],groups).map(g=>g.id),['g1','g2'])
 }
})
function moveFixture(api){
 const ctx=api.testContext(),key=api.WS
 let model=api.build(ctx,[1,2,3].map(n=>({type:'createTerminalTab',workspace:key,tabId:'tab-'+n,leafId:paneId(n)}))).model
 const from=model.workspaces[key].groups[0].id
 const split=api.applyLayoutCommand(model,{type:'splitGroup',workspace:key,tabId:'tab-3',besideGroupId:from,direction:'right'},ctx)
 assert.equal(split.ok,true)
 model=split.model
 const target=model.workspaces[key].groups.find(g=>g.id!==from).id
 const view={activeGroupIdByWorktree:{[key]:from},groups:{[key]:{[from]:{activeTabId:'tab-1',recentTabIds:['tab-1','tab-2']},[target]:{activeTabId:'tab-3',recentTabIds:['tab-3']}}},panes:{},editorDrafts:{}}
 const facts={tabLabels:{},terminalRows:{},browserTabs:{}}
 let route='local',instance='fixture-instance-a'
 const project=(shown,version)=>({...api.projectSessionTabs(key,model.workspaces[key],view,facts,false,undefined,shown),worktreeInstanceId:instance,publicationEpoch:'fixture',snapshotVersion:version})
 const runtime=new api.OrcaRuntimeWithMainLayoutTabMoves()
 runtime.fixtureSurfaces={ownsWorkspace:k=>k===key}
 runtime.tryGetWorkspaceSessionHostIdForWorktree=()=>route
 runtime.store={peekWorktreeMetaForHost:(k,h)=>k===key&&h===route?{instanceId:instance}:undefined}
 runtime.workspaceLayoutReads={readPartition:()=>({layout:model})}
 runtime.mobileSessionTabsByWorktree=new Map([[key,project(undefined,1)]])
 runtime.toMobileSessionTabsResult=shown=>shown
 runtime.storeMobileSessionSnapshot=(k,snapshot)=>{runtime.mobileSessionTabsByWorktree.set(k,snapshot);return snapshot}
 const emissions=[]
 runtime.emitMobileSessionTabsSnapshot=s=>emissions.push(s)
 runtime.applyLayoutCommand=async command=>{
  const result=api.applyLayoutCommand(model,command,ctx)
  if(result.ok){const old=runtime.mobileSessionTabsByWorktree.get(key);model=result.model;runtime.mobileSessionTabsByWorktree.set(key,project(old,old.snapshotVersion+1))}
  return result
 }
 return {runtime,key,from,target,emissions,current:()=>runtime.mobileSessionTabsByWorktree.get(key),rebind:(nextRoute,nextInstance)=>{route=nextRoute;instance=nextInstance}}
}
test('main session.tabs move-to-existing group selects moved tab (old oracle assertion), source retained',async()=>{
 const fixture=moveFixture(main)
 const {runtime,key,from,target,current,emissions}=fixture
 assert.equal(current().tabGroups.find(g=>g.id===target).activeTabId,'tab-3')
 const result=await runtime.moveTabInMainLayout(key,current(),{kind:'move-to-group',tabId:'tab-2',targetGroupId:target,index:0})
 assert.deepEqual(result,{moved:true})
 assert.deepEqual(current().tabGroups.find(g=>g.id===target).tabOrder,['tab-2','tab-3'])
 assert.equal(current().tabGroups.find(g=>g.id===from).activeTabId,'tab-1')
 assert.equal(current().tabGroups.find(g=>g.id===target).activeTabId,'tab-2')
 assert.equal(current().activeGroupId,target)
 assert.equal(emissions.length,1)
})
test('stock and absent owner return null without mutating view',async()=>{
 for(const [api,deny] of [[stock,false],[main,true]]){
  const f=moveFixture(api)
  if(deny)f.runtime.fixtureSurfaces={ownsWorkspace:()=>false}
  const before=f.current()
  assert.equal(await f.runtime.moveTabInMainLayout(f.key,before,{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0}),null)
  assert.equal(f.current(),before)
 }
})

test('main explicit legacy stored ID is retained; no implicit migration or alias',()=>{
 const key='repo-1::C:/old',rows=headlessRows(),legacy='headless-terminals:'+key
 const previous=[{id:legacy,tabOrder:['one','two'],activeTabId:'one'}]
 assert.equal(main.buildHeadlessMobileSessionTabGroups(key,rows,rows[0],previous)[0].id,legacy)
})
test('same-group move and reorder keep previous selection and do not publish a forced selection',async()=>{
 for(const move of [
  f=>({kind:'move-to-group',tabId:'tab-2',targetGroupId:f.from,index:0}),
  f=>({kind:'reorder',tabId:'tab-2',targetGroupId:f.from,tabOrder:['tab-2','tab-1']})
 ]){
  const f=moveFixture(main)
  await f.runtime.moveTabInMainLayout(f.key,f.current(),move(f))
  assert.deepEqual(f.current().tabGroups.find(g=>g.id===f.from).tabOrder,['tab-2','tab-1'])
  assert.equal(f.current().tabGroups.find(g=>g.id===f.from).activeTabId,'tab-1')
  assert.deepEqual(f.emissions,[])
 }
})
test('successful split still selects moved tab in actual generated target group',async()=>{
 const f=moveFixture(main)
 await f.runtime.moveTabInMainLayout(f.key,f.current(),{kind:'split',tabId:'tab-2',targetGroupId:f.from,splitDirection:'right'})
 const group=f.current().tabGroups.find(g=>g.id!==f.from&&g.id!==f.target)
 assert.ok(group)
 assert.deepEqual(group.tabOrder,['tab-2'])
 assert.equal(group.activeTabId,'tab-2')
 assert.equal(f.current().activeGroupId,group.id)
 assert.equal(f.emissions.length,1)
})
test('owner replacement or lost workspace during committed move does not force selection',async()=>{
 for(const change of [
  runtime=>{runtime.fixtureSurfaces={ownsWorkspace:()=>true}},
  runtime=>{runtime.fixtureSurfaces.ownsWorkspace=()=>false}
 ]){
  const f=moveFixture(main)
  const original=f.runtime.applyLayoutCommand
  f.runtime.applyLayoutCommand=async command=>{const reply=await original(command);change(f.runtime);return reply}
  await f.runtime.moveTabInMainLayout(f.key,f.current(),{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0})
  assert.equal(f.current().tabGroups.find(g=>g.id===f.target).activeTabId,'tab-3')
  assert.deepEqual(f.emissions,[])
 }
})
test('stale held projection after commit refuses selecting old group or missing row',async()=>{
 const f=moveFixture(main),before=f.current()
 const original=f.runtime.applyLayoutCommand
 f.runtime.applyLayoutCommand=async command=>{const reply=await original(command);f.runtime.mobileSessionTabsByWorktree.set(f.key,before);return reply}
 await f.runtime.moveTabInMainLayout(f.key,before,{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0})
 assert.equal(f.current(),before)
 assert.deepEqual(f.emissions,[])
})
test('refused layout command retains original view and original refusal code',async()=>{
 const f=moveFixture(main),before=f.current()
 f.runtime.applyLayoutCommand=async()=>({ok:false,code:'group_not_found'})
 await assert.rejects(f.runtime.moveTabInMainLayout(f.key,before,{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0}),/target_group_not_found/)
 assert.equal(f.current(),before)
 assert.deepEqual(f.emissions,[])
})

test('same publisher and same tab/group IDs on another host must not select the replacement workspace',async()=>{
 const f=moveFixture(main),original=f.runtime.applyLayoutCommand
 f.runtime.applyLayoutCommand=async command=>{const reply=await original(command);f.rebind('ssh:replacement','fixture-instance-a');return reply}
 await f.runtime.moveTabInMainLayout(f.key,f.current(),{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0})
 assert.equal(f.current().tabGroups.find(g=>g.id===f.target).activeTabId,'tab-3')
 assert.deepEqual(f.emissions,[])
})
test('same host/publisher but recreated instance and same IDs must not select the replacement workspace',async()=>{
 const f=moveFixture(main),original=f.runtime.applyLayoutCommand
 f.runtime.applyLayoutCommand=async command=>{const reply=await original(command);f.rebind('local','fixture-instance-b');return reply}
 await f.runtime.moveTabInMainLayout(f.key,f.current(),{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0})
 assert.equal(f.current().tabGroups.find(g=>g.id===f.target).activeTabId,'tab-3')
 assert.deepEqual(f.emissions,[])
})

test('missing host-scoped metadata, missing/stale shown instance or changed held stamp suppresses only extra selection',async()=>{
 for(const change of [
  f=>{f.runtime.store.peekWorktreeMetaForHost=()=>undefined;return f.current()},
  f=>({...f.current(),worktreeInstanceId:undefined}),
  f=>({...f.current(),worktreeInstanceId:'different-instance'}),
  f=>{
   const original=f.runtime.applyLayoutCommand
   f.runtime.applyLayoutCommand=async command=>{const reply=await original(command);const held=f.current();f.runtime.mobileSessionTabsByWorktree.set(f.key,{...held,worktreeInstanceId:'unrelated-instance'});return reply}
   return f.current()
  }
 ]){
  const f=moveFixture(main),shown=change(f)
  const reply=await f.runtime.moveTabInMainLayout(f.key,shown,{kind:'move-to-group',tabId:'tab-2',targetGroupId:f.target,index:0})
  assert.deepEqual(reply,{moved:true})
  assert.deepEqual(f.current().tabGroups.find(g=>g.id===f.target).tabOrder,['tab-2','tab-3'])
  assert.equal(f.current().tabGroups.find(g=>g.id===f.target).activeTabId,'tab-3')
  assert.deepEqual(f.emissions,[])
 }
})