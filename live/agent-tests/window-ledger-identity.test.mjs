import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync,writeFileSync,existsSync,copyFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { workspace,dbPath,Owner,LiveAgent,grant,canonicalHash } from './environment.mjs'
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
for(const shape of ['foreign-db','foreign-meta','empty-file','temporary-old-layout'])test('pre-existing '+shape+' must be denied without interpreting as a new authority or modifying it',async()=>{
  const root=workspace('ledger-identity'),path=dbPath(root)
  const file=shape==='temporary-old-layout'?path+'.window-authority':path+'.wa'
  if(shape==='empty-file')writeFileSync(file,'')
  else{
    const foreign=new DatabaseSync(file)
    try{
      foreign.exec("CREATE TABLE unrelated(v TEXT); INSERT INTO unrelated VALUES('untouched')")
      if(shape==='foreign-meta')foreign.exec("CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL); INSERT INTO meta VALUES('profile','another-profile'),('id','another-ledger')")
    }finally{foreign.close()}
  }
  const before=digest(file)
  let unexpected,denied=false,message=''
  try{unexpected=new LiveAgent(path,new Owner(),{auto:false})}
  catch(error){message=String(error);denied=/foreign|uninitialized|unreleased|identity mismatch/.test(message)}
  finally{if(unexpected)await unexpected.close()}
  const result={denied,contentUnchanged:digest(file)===before,alternativeLedgerCreated:shape==='temporary-old-layout'&&existsSync(path+'.wa')}
  assert.deepEqual(result,{denied:true,contentUnchanged:true,alternativeLedgerCreated:false},message)
})
test('an authentic local ledger of a different profile fails read-only identity check without changing its bytes',async()=>{
  const source=workspace('ledger-identity-source'),dest=workspace('ledger-identity-dest')
  const owner=new Owner(),g=grant(source)
  g.actions.push('window');g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('test exe'),windowClass:'ToyWindow',desktop:'ToyDesk',expires:g.expires,controls:[{
      index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  owner.add(g)
  const original=dbPath(source),copy=dbPath(dest)+'.wa'
  const agent=new LiveAgent(original,owner,{auto:false})
  try{assert.ok(agent.register(g.binding,'user').team())}finally{await agent.close()}
  copyFileSync(original+'.wa',copy)
  const before=digest(copy)
  let unexpected
  try{assert.throws(()=>{unexpected=new LiveAgent(dbPath(dest),new Owner(),{auto:false})},/window authority ledger identity mismatch/)}
  finally{if(unexpected)await unexpected.close()}
  assert.equal(digest(copy),before)
  const originalAgent=new LiveAgent(original,owner,{auto:false})
  try{assert.ok(originalAgent.register(g.binding,'user').validity())}
  finally{await originalAgent.close()}
})