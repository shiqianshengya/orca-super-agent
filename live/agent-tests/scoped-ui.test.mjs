import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync,realpathSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
const here=fileURLToPath(new URL('.',import.meta.url))
const compiled=process.env.ORCA_LIVE_SCOPE_COMPILED
assert.ok(compiled,'fixed emitted inputs required')
const root=process.env.ORCA_LIVE_SCOPE_EVIDENCE
assert.ok(root,'isolated evidence root required')
const newCase=()=>join(mkdtempSync(join(realpathSync(root),'case-')),'agent.sqlite')
async function openCase(t,db=newCase()){
  const child=fork(join(here,'scoped-ui-child.mjs'),[compiled,db],{stdio:['pipe','pipe','pipe','ipc'],windowsHide:true})
  const frames=[],waiters=new Set()
  let stderr=''
  child.stderr.on('data',v=>{stderr+=v})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    try {const frame=JSON.parse(line);frames.push(frame);for(const wake of waiters)wake()}catch{}
  })
  function frame(check){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{waiters.delete(wake);reject(new Error('frame timeout '+stderr))},5000)
      function wake(){const hit=frames.find(check);if(hit){waiters.delete(wake);clearTimeout(timer);resolve(hit)}}
      waiters.add(wake);wake()
    })
  }
  await frame(v=>v.reply==='ready')
  const reader=new DatabaseSync(db,{readOnly:true})
  let closed=false
  const close=async()=>{
    if(closed)return;closed=true
    reader.close()
    const exit=once(child,'exit')
    child.stdin.end()
    child.disconnect()
    const [code]=await exit
    assert.equal(code,0,stderr)
  }
  t.after(close)
  let serial=0
  return {
    db,close, row:id=>reader.prepare('SELECT state,paused,cancelled FROM jobs WHERE id=?').get(id),
    mode:async mode=>{const ack=once(child,'message');child.send(mode);assert.equal((await ack)[0].mode,mode)},
    action:async (action,id='',controlAction='')=>{
      id ||= 'ui-'+ ++serial
      const before=frames.at(-1)?.seq??0
      child.stdin.write(JSON.stringify({protocol:'orca-live.ui/1',action,id,text:action==='submit'?'new held job':action==='control_lookup'?controlAction:''})+'\n')
      return frame(v=>v.id===id&&v.seq>before&&v.reply!=='')
    }
  }
}
test('unsigned intake controls only unbound questions without touching any bound worker or user',async t=>{
  const c=await openCase(t)
  const r=await c.action('pause')
  assert.equal(r.reply,'controlled');assert.equal(c.row('held').paused,1)
  for(const id of ['a-user','a-worker','b-user'])assert.deepEqual({...c.row(id)},{state:'queued',paused:0,cancelled:0},id)
  await c.action('submit','held-next');assert.equal(c.row('held-next').paused,1)
  await c.action('resume');assert.equal(c.row('held-next').paused,0)
  await c.action('stop');assert.equal(c.row('held').state,'cancelled')
  assert.equal(c.row('a-worker').state,'queued')
})
test('registered user controls only its active scope, scope pause and new job persist across process restart',async t=>{
  const c=await openCase(t)
  await c.mode('a');assert.equal((await c.action('pause')).reply,'controlled')
  for(const id of ['a-user','a-worker'])assert.equal(c.row(id).state,'paused')
  assert.equal(c.row('b-user').state,'queued');assert.equal(c.row('held').paused,0)
  assert.equal((await c.action('submit','a-new')).reply,'durable');assert.equal(c.row('a-new').paused,1)
  await c.close()
  const next=await openCase(t,c.db)
  await next.mode('a')
  assert.equal(next.row('a-new').paused,1)
  assert.equal((await next.action('submit','a-restarted')).reply,'durable');assert.equal(next.row('a-restarted').paused,1)
  // A new deliberate control after restart has a distinct original identity;
  // reusing pre-restart ui-1 would now (correctly) conflict with durable pause.
  assert.equal((await next.action('resume','restart-resume-original')).reply,'controlled');assert.equal(next.row('a-new').state,'queued')
  assert.equal((await next.action('stop','restart-stop-original')).reply,'controlled');assert.equal(next.row('a-worker').state,'cancelled')
  assert.equal(next.row('b-user').state,'queued')
})
test('bound lookup rejects foreign scope and revoked or non-user channel cannot lookup, submit or control',async t=>{
  const c=await openCase(t)
  await c.mode('a')
  assert.equal((await c.action('lookup','b-user')).reply,'unknown')
  assert.equal((await c.action('lookup','a-user')).reply,'durable')
  await c.mode('worker')
  for(const [op,id] of [['lookup','a-worker'],['submit','worker-forged'],['stop','worker-stop']])
    assert.equal((await c.action(op,id)).reply,'denied')
  await c.mode('revoke-a')
  for(const [op,id] of [['lookup','a-user'],['submit','revoked-forged'],['stop','revoked-stop']])
    assert.equal((await c.action(op,id)).reply,'denied')
  assert.equal(c.row('a-worker').state,'queued');assert.equal(c.row('b-user').state,'queued')
})
test('revoked current owner does not expose held intake or acknowledge historical lookup',async t=>{
  const c=await openCase(t)
  await c.mode('revoke-a')
  const prior=await c.action('lookup','a-user')
  assert.equal(prior.reply,'denied')
  assert.equal(prior.count,0)
  assert.deepEqual(prior.queue,[])
  const control=await c.action('pause')
  assert.equal(control.reply,'denied')
  assert.equal(c.row('held').paused,0)
  assert.equal(c.row('a-worker').state,'queued')
})
test('bound UI never falls back to anonymous after current returns null; only a newly registered active lease can recover',async t=>{
  const c=await openCase(t)
  await c.mode('a')
  assert.equal((await c.action('lookup','a-user')).reply,'durable')
  await c.mode('revoke-a-null')
  const lookup=await c.action('lookup','held')
  assert.equal(lookup.reply,'denied')
  assert.equal(lookup.count,0)
  assert.deepEqual(lookup.queue,[])
  assert.equal((await c.action('submit','anonymous-after-revoke')).reply,'denied')
  assert.equal((await c.action('pause','revoked-null-pause')).reply,'denied')
  assert.equal(c.row('anonymous-after-revoke'),undefined)
  assert.equal(c.row('held').paused,0)
  await c.mode('restore-a-old')
  assert.equal((await c.action('lookup','a-user')).reply,'denied')
  assert.equal((await c.action('stop','retired-user-stop')).reply,'denied')
  assert.equal(c.row('a-worker').state,'queued')
  await c.mode('fresh-a')
  assert.equal((await c.action('lookup','a-user')).reply,'durable')
  assert.equal((await c.action('pause','fresh-user-pause')).reply,'controlled')
  assert.equal(c.row('a-worker').state,'paused')
  assert.equal(c.row('b-user').state,'queued')
})
test('UI lookup requires the exact registered lease object, not a copied credential-shaped value',async t=>{
  const c=await openCase(t)
  await c.mode('spoof-a')
  const lookup=await c.action('lookup','a-user')
  assert.equal(lookup.reply,'denied')
  assert.deepEqual(lookup.queue,[])
  assert.equal((await c.action('pause','spoof-pause')).reply,'denied')
  assert.equal(c.row('a-worker').state,'queued')
})
test('trusted active scope switches clear view selection without retiring another still-current registered lease',async t=>{
  const c=await openCase(t)
  await c.mode('a')
  assert.equal((await c.action('lookup','a-user')).reply,'durable')
  await c.mode('b')
  assert.equal((await c.action('lookup','b-user')).reply,'durable')
  assert.equal((await c.action('lookup','a-user')).reply,'unknown')
  await c.mode('a')
  assert.equal((await c.action('lookup','a-user')).reply,'durable')
  assert.equal((await c.action('lookup','b-user')).reply,'unknown')
})

test('actual UI IPC original control lookup is scoped, and replay of older pause cannot undo a later resume',async t=>{
  const c=await openCase(t)
  await c.mode('a')
  assert.equal((await c.action('pause','original-takeover')).reply,'controlled')
  assert.equal(c.row('a-worker').state,'paused')
  assert.equal((await c.action('resume','original-resume')).reply,'controlled')
  assert.equal(c.row('a-worker').state,'queued')
  assert.equal((await c.action('control_lookup','original-takeover','pause')).reply,'controlled')
  assert.equal((await c.action('control_lookup','original-takeover','stop')).reply,'denied')
  assert.equal((await c.action('pause','original-takeover')).reply,'controlled')
  assert.equal(c.row('a-worker').state,'queued')
  assert.equal((await c.action('stop','original-takeover')).reply,'denied')
  assert.equal(c.row('a-worker').state,'queued')
  await c.mode('b')
  assert.equal((await c.action('control_lookup','original-takeover','pause')).reply,'unknown')
  assert.equal((await c.action('pause','original-takeover')).reply,'denied')
  assert.equal(c.row('b-user').state,'queued')
  await c.mode('a')
  assert.equal((await c.action('control_lookup','unknown-control','pause')).reply,'unknown')
})
