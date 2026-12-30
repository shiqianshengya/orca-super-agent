import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import { ensureStructuredAgentSessionHost, stopStructuredAgentSessionRuntime } from './structured-agent-session-runtime'

// Only the installed provider/journal objects are synthetic. The actual runtime install/reuse and
// retirement state machine runs; no provider/session is created and the fixture never contacts a service.
const fixture=vi.hoisted(()=>({host:{fixture:true},installs:0,ownerStops:0}))
vi.mock('../records/agent-session-record-store-slot',async actual=>({
  ...await actual<object>(),openAgentSessionRecordStoreOnce:async()=>({store:{},journalDatabase:{}})
}))
vi.mock('../model-catalog/structured-agent-model-catalog-wiring',()=>({
  ensureStructuredAgentModelCatalogOwner:async()=>({}),stopStructuredAgentModelCatalogOwner:async()=>{fixture.ownerStops++}
}))
vi.mock('../../../native-chat/conversation-files/native-chat-scratch-folder-migration',()=>({migrateLegacyNativeChatVisualsFolders:async()=>{}}))
vi.mock('./structured-agent-session-host-assembly',()=>({installOnJournal:async()=>{fixture.installs++;return {host:fixture.host}}}))
vi.mock('./structured-agent-session-runtime-teardown',async actual=>({...await actual<object>(),tearDownRuntime:async()=>{}}))
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: actual runtime invokes only these members before the explicitly synthetic installation.
const stub=(members:Partial<StructuredAgentSessionRuntimeDeps>)=>members as StructuredAgentSessionRuntimeDeps
const deps=(stateDirectory:string)=>stub({stateDirectory,resolveClaudeAuthPolicy:()=>({account:'system'}),resolveLaunchArgs:()=>[],logger:{warn:()=>{},error:()=>{}}})

it('actual host slot refuses a foreign direct or lazy profile without evaluating the unrelated install-time factory',async()=>{
  const a=join(tmpdir(),'orca-host-profile-fixture-a'), b=join(tmpdir(),'orca-host-profile-fixture-b')
  try{
    const first=await ensureStructuredAgentSessionHost(deps(a))
    expect(first).toBe(fixture.host)
    const same=vi.fn(()=>deps(a)),foreign=vi.fn(()=>deps(b))
    expect(await ensureStructuredAgentSessionHost(same,{profileDirectory:a})).toBe(first)
    expect(same).not.toHaveBeenCalled()
    await expect(ensureStructuredAgentSessionHost(foreign,{profileDirectory:b})).rejects.toThrow('another profile')
    expect(foreign).not.toHaveBeenCalled()
    await expect(ensureStructuredAgentSessionHost(deps(b))).rejects.toThrow('another profile')
    expect(fixture.installs).toBe(1)
    await stopStructuredAgentSessionRuntime()
    await expect(ensureStructuredAgentSessionHost(()=>deps(a),{profileDirectory:b})).rejects.toThrow('profile changed before installation')
    expect(await ensureStructuredAgentSessionHost(deps(b))).toBe(fixture.host)
    expect(fixture.installs).toBe(2)
  }finally{await stopStructuredAgentSessionRuntime()}
})