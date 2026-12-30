import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { agentModelCatalogStore, type AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createAgentModelCatalogFilePersistence } from '../../../native-chat/agent-model-catalog/agent-model-catalog-persistence'
import { attachAgentModelCatalogPersistenceOnce } from './structured-agent-model-catalog-wiring'
import { ensureStructuredAgentSessionHost, stopStructuredAgentSessionRuntime } from '../installation/structured-agent-session-runtime'

const fingerprint='a'.repeat(64)
function record(store:AgentModelCatalogStore,id:string){
  store.observeInputs(fingerprint,'fixture-inputs')
  store.recordSuccess(fingerprint,'codex',{origin:'probe',complete:true,models:[{id,label:id,isDefault:true,efforts:[]}]},'discovery')
}
const fixture=async (use:(a:string,b:string)=>Promise<void>)=>{
  const root=mkdtempSync(join(tmpdir(),'orca-catalog-profile-'))
  const a=join(root,'profile-A'),b=join(root,'profile-B');mkdirSync(a);mkdirSync(b)
  let failed=false
  try{await use(a,b)}catch(error){failed=true;throw error}finally{
    const errors: unknown[]=[]
    try { await stopStructuredAgentSessionRuntime() } catch(error) { errors.push(error) }
    const resolved=realpathSync(root)
    if(dirname(resolved).toLowerCase()!==realpathSync(tmpdir()).toLowerCase()||!basename(resolved).startsWith('orca-catalog-profile-'))throw Error('unexpected fixture path')
    try { rmSync(resolved,{recursive:true,force:true,maxRetries:3}) } catch(error) { errors.push(error) }
    // Preserve the exact original assertion failure and any separate cleanup failure. A passing
    // assertion can never conceal a failed cleanup or a failed runtime retirement.
    if(errors.length){
      if(!failed)throw new AggregateError(errors,'actual catalogue fixture retirement failed')
      console.warn('additional fixture retirement failure:',errors.map(error=>error instanceof Error?error.message:String(error)).join('; '))
    }
  }
}

it('actual runtime retirement releases the original catalogue owner and prevents another profile borrowing its live rows',async()=>fixture(async(a,b)=>{
  await attachAgentModelCatalogPersistenceOnce(a)
  const original=agentModelCatalogStore
  record(original,'private-A');await original.flushPersistence()
  expect(original.get(fingerprint)?.models[0].id).toBe('private-A')
  let foreignFactoryCalls=0
  await expect(ensureStructuredAgentSessionHost(()=>{foreignFactoryCalls++;throw Error('unrelated factory ran')},{profileDirectory:b})).rejects.toThrow('another profile')
  expect(foreignFactoryCalls).toBe(0)
  const switched=await attachAgentModelCatalogPersistenceOnce(b).then(()=>true,()=>false)
  // Do the actual runtime stop even if the original implementation allowed the invalid attachment.
  await stopStructuredAgentSessionRuntime()
  const retiredObject=agentModelCatalogStore!==original
  await attachAgentModelCatalogPersistenceOnce(b)
  const leaked=agentModelCatalogStore.get(fingerprint)?.models.some(row=>row.id==='private-A')??false
  expect({switched,retiredObject,leaked}).toEqual({switched:false,retiredObject:true,leaked:false})
  record(agentModelCatalogStore,'private-B');await agentModelCatalogStore.flushPersistence()
  await stopStructuredAgentSessionRuntime()
  const first=createAgentModelCatalogFilePersistence(a),second=createAgentModelCatalogFilePersistence(b)
  try{
    expect((await first.load())[0].models[0].id).toBe('private-A')
    expect((await second.load())[0].models[0].id).toBe('private-B')
  }finally{await first.close();await second.close()}
}))
it('a failed actual runtime close retains the exact original profile and pending rows until the same SQLite owner is safely retired',async()=>fixture(async(a,b)=>{
  await Promise.all([attachAgentModelCatalogPersistenceOnce(a),attachAgentModelCatalogPersistenceOnce(a)])
  const original=agentModelCatalogStore
  record(original,'before-lock');await original.flushPersistence()
  const blocker=new Database(join(a,'agent-model-catalog.db'))
  let locked=false
  try{
    blocker.exec('BEGIN IMMEDIATE');locked=true
    record(original,'original-pending')
    const first=stopStructuredAgentSessionRuntime()
    expect(stopStructuredAgentSessionRuntime()).toBe(first)
    await expect(first).rejects.toThrow('original save remains pending')
    expect(agentModelCatalogStore).toBe(original)
    await expect(attachAgentModelCatalogPersistenceOnce(b)).rejects.toThrow('retirement is pending')
    await expect(attachAgentModelCatalogPersistenceOnce(a)).rejects.toThrow('retirement is pending')
    blocker.exec('ROLLBACK');locked=false
  }finally{if(locked)blocker.exec('ROLLBACK');blocker.close()}
  await stopStructuredAgentSessionRuntime()
  expect(agentModelCatalogStore).not.toBe(original)
  await attachAgentModelCatalogPersistenceOnce(a)
  expect(agentModelCatalogStore.get(fingerprint)?.models[0].id).toBe('original-pending')
  await stopStructuredAgentSessionRuntime()
  await attachAgentModelCatalogPersistenceOnce(b)
  expect(agentModelCatalogStore.get(fingerprint)).toBeNull()
  await stopStructuredAgentSessionRuntime()
}))