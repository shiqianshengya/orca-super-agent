import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs'
import {issueForLaunch,authorized} from '../../outputs/orca-super-agent/execution-fence.mjs'

function setup(t,executor={}){
  const dir=mkdtempSync(join(tmpdir(),'grant-'))
  const db=new Store(dir),peer=new Store(dir)
  peer.db.exec('pragma busy_timeout=0')
  const c=new Controller({},db,executor)
  c.start()
  const {id}=db.create('fixture')
  const snapshot=db.change(id,{state:'launching',launchToken:'token',attempt:1,runVersion:1,workerId:'one'})
  t.after(()=>{c.close();db.close();peer.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})})
  return {id,db,peer,c,snapshot}
}

test('exhaustive 128 combinations of grant/launch identity changes, no stale admission',t=>{
  const {id,db,peer,c,snapshot}=setup(t)
  const grant=c.owner
  const admit=issueForLaunch(db,grant,snapshot)
  const issued=[]
  for(let bits=0;bits<128;bits++){
    if(bits===64){c.close();c.start();assert.notEqual(c.owner,grant);assert(!authorized(db,grant))}
    db.change(id,{state:bits&1?'cancel_pending':'launching',run:bits&2?{sessionId:'used'}:null,
      version:bits&4?2:1,runVersion:bits&8?2:1,attempt:bits&16?2:1,launchToken:bits&32?'changed':'token'})
    const send=()=>admit(()=>{assert.throws(()=>peer.release(grant),/locked/);issued.push(bits)})
    if(bits)assert.throws(send,/已失效/)
    else send()
  }
  assert.deepEqual(issued,[0])
})

test('writer lock ends before the async receipt, delayed response is not proof of current authority',async t=>{
  const {snapshot,c,peer,db}=setup(t)
  const done=Promise.withResolvers()
  const admit=issueForLaunch(db,c.owner,snapshot)
  const answer=admit(()=>done.promise)
  peer.release(c.owner)
  peer.acquire('new')
  done.resolve('already sent')
  assert.equal(await answer,'already sent')
  assert.throws(()=>admit(()=>assert.fail('blind second issue')),/已失效/)
  assert.throws(()=>db.heartbeat(c.owner),/失去/)
  assert.equal(db.get(snapshot.id).state,'attention')
})

for(const phase of ['inspection','stop','receipt'])test('cancel transfer during '+phase+' pins original operation',async t=>{
  const gate=Promise.withResolvers(),resume=Promise.withResolvers()
  const writes=[]
  const wait=async point=>{if(phase===point){gate.resolve();await resume.promise}}
  const {db,id,c,peer}=setup(t,{
    async inspect(){await wait('inspection');return {state:'running'}},
    async stop(run,{issue}){await wait('stop');issue(()=>writes.push(run.dispatchId));await wait('receipt');return {confirmed:true}}
  })
  db.change(id,{state:'running',run:{kind:'supervised',dispatchId:'same',sessionId:'pinned'}})
  db.cancel(id)
  const observed=c.observe(db.get(id))
  await gate.promise
  peer.release(c.owner)
  peer.acquire('new')
  resume.resolve()
  await observed
  assert.deepEqual(writes,phase==='receipt'?['same']:[])
  assert.equal(peer.get(id).state,'cancel_pending')
  assert.equal(peer.history(id,20,'stop_confirmed').length,0)
})

test('recovery started by the old owner cannot attach after hand-off',async t=>{
  const answer=Promise.withResolvers()
  const {db,id,c,peer}=setup(t,{recover(){return answer.promise}})
  db.change(id,{state:'attention',launchUncertain:true})
  const pending=c.recover(db.get(id))
  peer.release(c.owner)
  peer.acquire('next')
  answer.resolve({taskId:id,attempt:1,version:1,dispatchId:'receipt',launchToken:'token',workerId:'one'})
  await pending
  assert.equal(peer.get(id).state,'attention')
  assert.equal(peer.history(id,10,'launch_recovered').length,0)
})
