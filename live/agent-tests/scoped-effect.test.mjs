import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setup,submit,grant,drain } from './environment.mjs'
import { LocalMailbox } from '../work/agent/local-mailbox.mjs'

test('scoped stop after actual isolated mailbox commit holds locks; late ACK and resume use original status only',async t=>{
  let mailbox,release,committed
  const commit=new Promise(resolve=>{committed=resolve})
  const held=new Promise(resolve=>{release=resolve})
  const calls=[]
  const directory={original:(binding,packet)=>({
    principal:{receiverId:binding.receiverId,runtimeId:binding.runtimeId,queueScope:binding.queueScope},
    capability:async i=>{calls.push('capability');return mailbox.receive('capability',i,packet)},
    mutate:async i=>{
      calls.push('mutate')
      const result=mailbox.receive('mutate',i,packet)
      committed()
      await held
      return result
    },
    status:async i=>{calls.push('status');return mailbox.receive('status',i,packet)}
  })}
  const {root,agent,g,bind,owner,advance}=setup(t,{receivers:directory})
  mailbox=new LocalMailbox(join(root,'isolated-original-inbox.sqlite'),g.binding,()=>owner.current(g.binding)!==null)
  t.after(()=>{release();mailbox.close()})
  const worker=bind('worker'),user=bind('user')
  const foreign=agent.register(owner.add(grant(root,'B')).binding,'user')
  agent.submit(worker,submit('original'))
  for(let i=0;i<5&&!agent.db.get('original').result;i++)await agent.step()
  assert.ok(agent.db.get('original').result,'research did not reach outbound checkpoint')
  const processing=agent.step()
  const timeout=new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('mail commit timeout')),6000);timer.unref()})
  await Promise.race([commit,timeout])
  const reader=new DatabaseSync(join(root,'isolated-original-inbox.sqlite'),{readOnly:true})
  t.after(()=>reader.close())
  const receiptCount=()=>reader.prepare('SELECT count(*) n FROM inbox WHERE operation=?').get('original').n
  assert.equal(receiptCount(),1)
  assert.equal(agent.db.get('original').effect,'message.send')
  assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?','original').length>0)
  agent.submit(foreign,submit('foreign'))
  agent.controlScope('stop',user)
  await processing
  assert.equal(agent.db.get('original').state,'checking')
  assert.equal(agent.db.get('original').cancelled,1)
  assert.equal(agent.db.get('original').effect,'message.send')
  assert.equal(agent.db.get('foreign').state,'queued')
  assert.ok(agent.db.all('SELECT * FROM locks WHERE job=?','original').length>0)
  assert.deepEqual(calls,['capability','mutate'])
  release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(agent.db.get('original').state,'checking')
  assert.equal(receiptCount(),1)
  advance(2000)
  agent.controlScope('resume',user)
  await drain(agent,2)
  assert.equal(agent.db.get('original').state,'cancelled')
  assert.equal(agent.db.get('original').effect,'')
  assert.equal(agent.db.all('SELECT * FROM locks WHERE job=?','original').length,0)
  assert.deepEqual(calls,['capability','mutate','status'])
  assert.equal(receiptCount(),1)
})
