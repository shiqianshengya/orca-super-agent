import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { readFileSync,writeFileSync,appendFileSync } from 'node:fs'
import { Owner,LiveAgent,dbPath,canonicalHash,canonical,grant,submit,evidenceRoot } from './environment.mjs'
import { ScopedDesktop } from '../work/agent/windows.mjs'
const [mode,root]=process.argv.slice(2)
assert.ok(['admit','recover'].includes(mode)&&root.startsWith(evidenceRoot+'\\')&&!root.includes('..'))
const original='window-process-original'
const grantPath=join(root,'grant.json'),inbox=join(root,'toy-window-inbox.sqlite'),events=join(root,'calls.ndjson')
function emit(op){appendFileSync(events,JSON.stringify({op,pid:process.pid})+'\n')}
let g
if(mode==='admit'){
  g=grant(root);g.actions.push('window');g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
    executableSHA256:canonicalHash('toy exe'),windowClass:'ToyWindow',desktop:'ToyDesk',expires:g.expires,
    controls:[{index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',action:'click',
      expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
  writeFileSync(grantPath,JSON.stringify(g))
}else g=JSON.parse(readFileSync(grantPath,'utf8'))
const owner=new Owner();owner.add(g);const agent=new LiveAgent(dbPath(root),owner,{auto:false});const user=agent.register(g.binding,'user')
const receiver=new DatabaseSync(inbox)
receiver.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS effects(operation TEXT PRIMARY KEY,request TEXT NOT NULL,proof TEXT NOT NULL) STRICT')
const host={
  registered:()=>true,
  inspect:async q=>{emit('inspect');return {target:q.target,control:{index:q.control.index,automationId:q.control.automationId,runtimeId:q.control.runtimeId},foreground:q.target.hwnd,enabled:true,password:false,visible:true,focused:true,escaped:false,controlType:'Button'}},
  execute:async q=>{
    emit('execute');assert.equal(mode,'admit')
    const proof={operationId:q.operationId,scope:q.scope,fingerprint:q.fingerprint,receiptId:'toy-independent-receipt',revision:1,
      outcome:'applied',path:'accessibility',observedSHA256:q.control.expectedSHA256,target:q.target,effects:1}
    receiver.exec('BEGIN IMMEDIATE');receiver.prepare('INSERT INTO effects VALUES(?,?,?)').run(q.operationId,canonical(q),canonical(proof));receiver.exec('COMMIT')
    return null // Local synthetic receiver committed its record; the sender never receives its ACK.
  },
  status:async q=>{
    emit('status');const saved=receiver.prepare('SELECT * FROM effects WHERE operation=?').get(q.operationId)
    assert.equal(saved.request,canonical(q));return JSON.parse(saved.proof)
  }
}
const port=new ScopedDesktop(host),db=agent.db
if(mode==='admit'){
  agent.submit(user,submit(original,'click approved toy',{kind:'window',target:'toy-click'}))
  db.transaction(()=>{
    assert.ok(db.acquire(original,[{key:'desktop-input',mode:'write'},{key:'window/1234',mode:'write'},{key:'control/1234/toy-click',mode:'write'}]))
    db.run("UPDATE jobs SET state='running' WHERE id=?",original)
  })
  assert.equal(await port.perform(db,db.get(original),user,new AbortController().signal,false),null)
  const stored=db.one('SELECT * FROM window_operations WHERE job=?',original)
  assert.equal(stored.receipt_id,null);assert.equal(db.get(original).effect,'control')
  assert.equal(receiver.prepare('SELECT count(*) n FROM effects').get().n,1)
  console.log(JSON.stringify({mode,pid:process.pid,fingerprint:stored.fingerprint,effect:db.get(original).effect}))
  process.exit(74)
}else{
  try{
    const row=db.get(original);assert.equal(row.state,'checking');assert.equal(row.effect,'control')
    assert.ok(db.all('SELECT * FROM locks WHERE job=?',original).length===3)
    const result=await port.perform(db,row,user,new AbortController().signal,true)
    assert.equal(result.receiptId,'toy-independent-receipt')
    assert.equal(db.one('SELECT receipt_id FROM window_operations WHERE job=?',original).receipt_id,result.receiptId)
    assert.equal(receiver.prepare('SELECT count(*) n FROM effects').get().n,1)
    console.log(JSON.stringify({mode,pid:process.pid,fingerprint:result.fingerprint,receiptId:result.receiptId}))
  }finally{receiver.close();await agent.close()}
}
