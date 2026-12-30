import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'

const model = (id: string) => ({ id, label:id, isDefault:true, efforts:[{value:'high',label:'High'}] })
const fingerprint = 'a'.repeat(64)
const fixture = async (run: (dir:string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(),'orca-catalog-close-'))
  try { await run(dir) }
  finally {
    const resolved = realpathSync(dir)
    if (dirname(resolved) !== realpathSync(tmpdir()) || !basename(resolved).startsWith('orca-catalog-close-')) throw Error('unexpected fixture directory')
    rmSync(resolved,{recursive:true,force:true})
  }
}

it('real multiple catalogue owners flush, close once, reject new work and reopen the last durable original rows', async () => fixture(async dir => {
  const first = createAgentModelCatalogFilePersistence(dir)
  const second = createAgentModelCatalogFilePersistence(dir)
  const store = new AgentModelCatalogStore()
  try {
    await store.attachPersistence(first)
    store.observeInputs(fingerprint,'same-input')
    store.recordSuccess(fingerprint,'codex',{origin:'probe',complete:true,models:[model('original')]},'discovery')
    await store.flushPersistence()
    expect((await second.load())[0].models[0].id).toBe('original')
    const firstClose = first.close()
    expect(first.close()).toBe(firstClose)
    await firstClose
    await first.close()
    await expect(first.load()).rejects.toThrow('closed')
    expect(()=>first.save(()=>[])).toThrow('closed')
    await expect(first.flush()).rejects.toThrow('closed')
    expect((await second.load())[0].models[0].id).toBe('original')
    await second.close()
    const reopened = createAgentModelCatalogFilePersistence(dir)
    try { expect((await reopened.load())[0].models[0].id).toBe('original') }
    finally { await reopened.close() }
  } finally { await first.close(); await second.close() }
}))

it('a real independent SQLite write lock keeps the original save pending; close rejects, then exact retry durably flushes', async () => fixture(async dir => {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  const store = new AgentModelCatalogStore()
  let lock: Database.Database | undefined
  try {
    await store.attachPersistence(persistence)
    store.observeInputs(fingerprint,'same-input')
    store.recordSuccess(fingerprint,'codex',{origin:'probe',complete:true,models:[model('before')]},'discovery')
    await store.flushPersistence()
    lock = new Database(join(dir,'agent-model-catalog.db'))
    lock.exec('BEGIN IMMEDIATE')
    store.recordSuccess(fingerprint,'codex',{origin:'probe',complete:true,models:[model('after')]},'discovery')
    const attempt = persistence.close()
    expect(persistence.close()).toBe(attempt)
    await expect(attempt).rejects.toThrow('original save remains pending')
    expect(()=>persistence.save(()=>[])).toThrow('closed')
    await expect(persistence.load()).rejects.toThrow('closed')
    lock.exec('ROLLBACK'); lock.close(); lock=undefined
    await persistence.close()
    await persistence.close()
    const reopened = createAgentModelCatalogFilePersistence(dir)
    try { expect((await reopened.load())[0].models[0].id).toBe('after') }
    finally { await reopened.close() }
  } finally {
    if (lock) { try { lock.exec('ROLLBACK') } finally { lock.close() } }
    await persistence.close()
  }
}))