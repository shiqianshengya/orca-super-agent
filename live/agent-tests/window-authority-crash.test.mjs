import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync,writeFileSync,renameSync,mkdirSync,existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { workspace,grant,Owner,LiveAgent,dbPath,canonicalHash } from './environment.mjs'
import { DatabaseSync } from 'node:sqlite'
for(const mode of ['after-denial','during-team','during-owner','during-provider'])test('abrupt process exit '+mode+' never revives old grant or releases original unknown',()=>{
  const root=workspace('window-authority-crash'),child=fileURLToPath(new URL('./window-authority-crash-child.mjs',import.meta.url))
  const run=(phase,exit)=>{
    const result=spawnSync(process.execPath,[child,phase,root],{encoding:'utf8',windowsHide:true,timeout:15000,
      env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root,ORCA_BACKGROUND_LAUNCH:'1'}})
    writeFileSync(join(root,phase+'.raw.json'),JSON.stringify({exit:result.status,signal:result.signal,stdout:result.stdout,stderr:result.stderr}))
    assert.equal(result.status,exit,result.stderr||result.error?.message)
    return JSON.parse(result.stdout.trim().split('\n').at(-1))
  }
  const before=run(mode,75),after=run('restore',0)
  assert.notEqual(before.pid,after.pid)
  assert.equal(after.phase,'retired-original-held')
  const events=readFileSync(join(root,'provider.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(events.map(e=>[e.op,e.id]),[['inspect','unknown-original'],['execute','unknown-original']])
})
function configure(g){
  g.actions.push('window');g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('test exe'),windowClass:'ToyWindow',desktop:'ToyDesk',expires:g.expires,controls:[{
      index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  return g
}
test('real independent SQLite write lock after callback entry leaves committed pending; no old authorization restoration',async()=>{
  const root=workspace('window-authority-busy'),owner=new Owner(),g=owner.add(configure(grant(root)))
  const path=dbPath(root),ledgerPath=path+'.wa'
  let agent=new LiveAgent(path,owner,{auto:false})
  let user=agent.register(g.binding,'user'),blocker,entered=0
  try{
    owner.teamAllowsComputerUse=()=>{
      entered++
      blocker=new DatabaseSync(ledgerPath)
      const pending=blocker.prepare("SELECT count(*) n FROM pending WHERE grant_id=? AND kind='team'").get(g.binding.grantSHA256)
      assert.equal(pending.n,1,'precheck must already be committed on independent connection')
      blocker.exec('BEGIN EXCLUSIVE')
      return false
    }
    assert.equal(user.team(),false)
    assert.equal(entered,1)
    blocker.exec('ROLLBACK');blocker.close();blocker=undefined
    const reader=new DatabaseSync(ledgerPath,{readOnly:true})
    try{
      assert.equal(reader.prepare('SELECT count(*) n FROM pending WHERE grant_id=?').get(g.binding.grantSHA256).n,1)
    }finally{reader.close()}
    owner.teamAllowsComputerUse=()=>true
    assert.equal(user.team(),false)
    await agent.close()
    agent=new LiveAgent(path,owner,{auto:false})
    assert.throws(()=>agent.register(g.binding,'user'),/window authorization retired or conflicting/)
    const recovered=new DatabaseSync(ledgerPath,{readOnly:true})
    try{
      assert.equal(recovered.prepare('SELECT retired FROM authority WHERE grant_id=?').get(g.binding.grantSHA256).retired,1)
      assert.equal(recovered.prepare('SELECT count(*) n FROM pending').get().n,0)
    }finally{recovered.close()}
  }finally{if(blocker){try{blocker.exec('ROLLBACK')}finally{blocker.close()}}await agent.close()}
})
test('anchored authority ledger missing is a startup denial, not a new grant database',async()=>{
  const root=workspace('window-authority-missing'),owner=new Owner(),g=owner.add(configure(grant(root)))
  const path=dbPath(root),ledgerPath=path+'.wa',backup=ledgerPath+'.test-held'
  let agent=new LiveAgent(path,owner,{auto:false})
  agent.register(g.binding,'user')
  await agent.close()
  renameSync(ledgerPath,backup)
  try{assert.throws(()=>new LiveAgent(path,owner,{auto:false}),/window authority ledger missing/)}
  finally{renameSync(backup,ledgerPath)}
  agent=new LiveAgent(path,owner,{auto:false})
  try{assert.ok(agent.register(g.binding,'user').validity())}finally{await agent.close()}
})
test('legacy authority history without independent pre-observation ledger cannot inherit old grant authorization',async()=>{
  const root=workspace('window-authority-legacy'),owner=new Owner(),g=owner.add(configure(grant(root)))
  const path=dbPath(root),legacy=new DatabaseSync(path)
  const scope=canonicalHash(g.binding)
  legacy.exec(`
    CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;
    CREATE TABLE window_authorities(
      grant_id TEXT PRIMARY KEY,scope TEXT NOT NULL UNIQUE,grant_digest TEXT NOT NULL,registered_at INTEGER NOT NULL,
      provider_seen INTEGER NOT NULL DEFAULT 0 CHECK(provider_seen IN (0,1)),retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),retired_at INTEGER,
      CHECK((retired=0 AND retired_at IS NULL) OR (retired=1 AND retired_at IS NOT NULL))
    ) STRICT;
  `)
  legacy.prepare("INSERT INTO meta VALUES('id',?)").run('old-profile')
  legacy.prepare('INSERT INTO window_authorities(grant_id,scope,grant_digest,registered_at,provider_seen) VALUES(?,?,?,?,1)')
    .run(g.binding.grantSHA256,scope,canonicalHash(g),Date.now())
  legacy.close()
  const agent=new LiveAgent(path,owner,{auto:false})
  try{
    assert.throws(()=>agent.register(g.binding,'user'),/window authorization retired or conflicting/)
    assert.deepEqual({...agent.db.one('SELECT provider_seen,retired FROM window_authorities WHERE scope=?',scope)},{provider_seen:1,retired:1})
    const fresh=owner.add(grant(root,'ordinary'))
    assert.ok(agent.register(fresh.binding,'user').validity())
    const renewed=structuredClone(g);renewed.binding.grantSHA256=canonicalHash(['legacy-renew',g.binding.grantSHA256])
    renewed.binding.goalRevision++;renewed.revision++;owner.add(renewed)
    assert.ok(agent.register(renewed.binding,'user').validity())
  }finally{await agent.close()}
})
test('ordinary long Windows profile keeps original functionality without creating window authority storage; window grant uses a short ledger path',async()=>{
  const root=workspace('window-authority-long'),owner=new Owner()
  // Match the actually failing fixed scope fixture: old main WAL length 242, old novelty journal 263.
  const dir=join(root,'s'.repeat(225-root.length-1));mkdirSync(dir)
  const path=join(dir,'agent.sqlite')
  assert.equal((path+'-wal').length,242)
  assert.equal((path+'.window-authority-journal').length,263)
  assert.equal((path+'.wa-journal').length,249)
  const ordinary=owner.add(grant(root,'ordinary')),windowed=owner.add(configure(grant(root,'windowed')))
  let agent=new LiveAgent(path,owner,{auto:false})
  try{
    assert.ok(agent.register(ordinary.binding,'user').validity())
    assert.equal(existsSync(path+'.wa'),false)
    const user=agent.register(windowed.binding,'user')
    assert.equal(user.team(),true)
    assert.equal(existsSync(path+'.wa'),true)
    owner.team=false
    assert.equal(user.team(),false)
    await agent.close()
    agent=new LiveAgent(path,owner,{auto:false})
    assert.throws(()=>agent.register(windowed.binding,'user'),/window authorization retired or conflicting/)
    assert.ok(agent.register(ordinary.binding,'user').validity())
  }finally{await agent.close()}
})
test('lost main anchor with existing sidecar cannot inherit its active old authorization',async()=>{
  const root=workspace('window-authority-anchor'),owner=new Owner(),g=owner.add(configure(grant(root)))
  const path=dbPath(root)
  let agent=new LiveAgent(path,owner,{auto:false})
  assert.equal(agent.register(g.binding,'user').team(),true)
  await agent.close()
  const old=new DatabaseSync(path)
  try{assert.equal(old.prepare("DELETE FROM meta WHERE k='window-authority-ledger'").run().changes,1)}
  finally{old.close()}
  agent=new LiveAgent(path,owner,{auto:false})
  try{
    assert.throws(()=>agent.register(g.binding,'user'),/window authorization retired or conflicting/)
    assert.equal(agent.db.one('SELECT retired FROM window_authorities WHERE grant_id=?',g.binding.grantSHA256).retired,1)
    assert.ok(agent.register(owner.add(grant(root,'ordinary')).binding,'user').validity())
  }finally{await agent.close()}
})
test('first window authorization cannot be created before a durable main anchor',async()=>{
  const root=workspace('window-authority-anchor-txn'),owner=new Owner(),g=owner.add(configure(grant(root)))
  const path=dbPath(root),agent=new LiveAgent(path,owner,{auto:false})
  try{
    assert.throws(()=>agent.db.transaction(()=>agent.register(g.binding,'user')),/window authority anchor requires independent initialization/)
    assert.equal(existsSync(path+'.wa'),false)
    assert.equal(agent.db.one("SELECT v FROM meta WHERE k='window-authority-ledger'"),undefined)
    assert.ok(agent.register(g.binding,'user').validity())
  }finally{await agent.close()}
})