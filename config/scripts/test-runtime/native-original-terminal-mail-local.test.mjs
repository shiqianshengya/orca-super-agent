import assert from 'node:assert/strict'
import {test} from 'node:test'
import {existsSync,mkdtempSync,rmSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import * as mod from 'node:module'
mod.registerHooks?.({resolve(s,c,n){if(s.startsWith('.')&&c.parentURL)for(const ext of ['.ts','/index.ts']){const u=new URL(s+ext,c.parentURL);if(existsSync(u))return n(u.href,c)}return n(s,c)}})
const {OrchestrationDb}=await import('../../../src/main/runtime/orchestration/db/orchestration-db.ts')
const {installNativeTerminalMailHost,commitNativeOriginalMail,requireNativeOriginalMailAdmission,requireNativeOriginalCheckAdmission,isNativeOriginalMailReceiverRequest,withoutNativeOriginalMail}=await import('../../../src/main/runtime/orchestration/db/messages/native-terminal-mail-original.ts')
const hash=s=>createHash('sha256').update(s).digest('hex')
const runtimeId='local-mail-fixture-runtime',caller=hash('test-only sender'),receiver=hash('test-only receiver')
const sender={handle:'term_sender',paneKey:'pane_sender',processIncarnation:'pty1:inc1',workspaceId:'repo::fixture',sessionId:null}
const recipient={handle:'term_receiver',paneKey:'pane_receiver',processIncarnation:'pty2:inc2',workspaceId:'repo::fixture',sessionId:null}
function setup(db){
 const run=db.createRun({objective:'fixture local mailbox only',coordinatorHandle:sender.handle,coordinatorPaneKey:sender.paneKey,coordinatorOrcaSessionId:null})
 const task=db.createTask({runId:run.id,spec:'fixture'})
 const dispatch=db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:2}).dispatch.id
 db.prepareStartingWorkerAuthority({dispatchId:dispatch,handle:recipient.handle,paneKey:recipient.paneKey,processIncarnation:recipient.processIncarnation,worktreeId:recipient.workspaceId,effects:[],setupState:'ready',terminalOwnership:'external'})
 db.markWorkerDispatchReady(dispatch)
 const d=db.getDispatchContextById(dispatch)
 assert.equal(d.assignee_orca_session_id,null)
 const g={key:{runtimeId,queueScope:'fixture-scope',operationId:'fixture-original',dispatchKey:'fixture-key',requestSHA256:hash('original')},grantSHA256:hash('fixture-only-grant'),epoch:1,expiresAt:Date.now()+120000,callerFingerprint:caller,nativeRequestId:'fixture-send',nativePayloadHash:hash('send payload'),receiverFingerprint:receiver,sender,target:{...recipient,dispatchId:dispatch,runId:run.id,taskId:task.id,contractVersion:d.contract_version,consumerGeneration:d.consumer_generation},kind:'status',bodySHA256:hash('fixture nonce'),subjectSHA256:hash('fixture subject'),payloadSHA256:hash(''),priority:'normal'}
 return g
}
function bind(db,g){
 let current=true,allow=true
 const source={current:key=>JSON.stringify(key)===JSON.stringify(g.key)?g:null,currentCaller:(m,method,h)=>allow?(method==='orchestration.send'&&m.callerFingerprint===caller?sender:method==='orchestration.check'&&m.callerFingerprint===receiver?recipient:null):null}
 const host=installNativeTerminalMailHost(db,{runtimeId,callerFingerprint:caller,source,current:()=>current,readPinnedTerminalIdentity:h=>h===sender.handle?{...sender,runtimeId}:h===recipient.handle?{...recipient,runtimeId}:null})
 return {host,source,setCurrent:v=>current=v,setAllow:v=>allow=v}
}
const m=(g,id='fixture-send',method='orchestration.send',fingerprint=caller)=>({callerFingerprint:fingerprint,requestId:id,method,payloadHash:method==='orchestration.send'?g.nativePayloadHash:hash(id)})
const shape=g=>({mutation:{callerFingerprint:caller,requestId:g.nativeRequestId},from:sender.handle,senderSessionId:null,senderPaneKey:sender.paneKey,to:'dispatch:'+g.target.dispatchId,runId:g.target.runId,kind:'status',priority:'normal',body:'fixture nonce',subject:'fixture subject',payload:undefined,interrupt:false,hasThread:false,hasSessionRequest:false})
function insert(db,g){
 const s=shape(g);return id=>{
 const msg=db.insertMessage({id,from:s.from,to:s.to,runId:s.runId,type:s.kind,priority:s.priority,body:s.body,subject:s.subject,senderPaneKey:s.senderPaneKey})
 db.completeMutationReceipt({...m(g),receipt:JSON.stringify({messageId:msg.id})})
 return msg}
}
const taker={kind:'terminal',handle:recipient.handle}
const witness=(g,id)=>()=>({mutation:{callerFingerprint:receiver,requestId:id},runId:g.target.runId,dispatchId:g.target.dispatchId,generation:g.target.consumerGeneration,handle:recipient.handle,paneKey:recipient.paneKey,processIncarnation:recipient.processIncarnation,sessionId:null})
const mailbox=g=>({runId:g.target.runId,mailboxHandle:'dispatch:'+g.target.dispatchId,consumerGeneration:g.target.consumerGeneration,consumerSource:'dispatch',taker})
test('actual native SQLite original accepted, taken and separately acknowledged; no replay; history reopened',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-mail-orig-')),path=join(dir,'native.sqlite')
 let db=new OrchestrationDb(path)
 try{
 const g=setup(db),f=bind(db,g)
 assert.ok(f.host)
 assert.equal(f.host.prepare(g.key),true)
 assert.equal(f.host.prepare(g.key),false)
 assert.equal(f.host.observe(g.key).accepted,false)
 requireNativeOriginalMailAdmission(db,shape(g).mutation,'orchestration.send',g.nativePayloadHash)
 db.beginMutationReceipt(m(g))
 assert.throws(()=>requireNativeOriginalMailAdmission(db,shape(g).mutation,'orchestration.send',g.nativePayloadHash))
 f.setAllow(false);assert.throws(()=>commitNativeOriginalMail(db,shape(g),insert(db,g)))
 assert.equal(f.host.observe(g.key).accepted,false)
 f.setAllow(true)
 const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
 assert.equal(f.host.observe(g.key).accepted,true)
 assert.equal(f.host.observe(g.key).taken,false)
 assert.throws(()=>commitNativeOriginalMail(db,shape(g),insert(db,g)))
 assert.deepEqual(withoutNativeOriginalMail(db,[msg]),[])
 const ordinary=db.insertMessage({from:sender.handle,to:'dispatch:'+g.target.dispatchId,runId:g.target.runId,type:'status',subject:'ordinary'})
 assert.equal(db.routeUnreadDispatchMailboxToRunMailbox(g.target.dispatchId,g.target.runId).routedCount,1)
 assert.equal(db.getMessageById(ordinary.id).to_handle,'run:'+g.target.runId)
 assert.equal(db.getMessageById(msg.id).to_handle,'dispatch:'+g.target.dispatchId)
 assert.throws(()=>db.takeMailboxDelivery(mailbox(g)),/authority unavailable/)
 assert.equal(f.host.observe(g.key).taken,false)
 assert.throws(()=>requireNativeOriginalCheckAdmission(db,{callerFingerprint:caller,requestId:'unauth-check'},'orchestration.check',hash('unauth-check'),{terminal:recipient.handle}))
 requireNativeOriginalCheckAdmission(db,{callerFingerprint:receiver,requestId:'take'},'orchestration.check',hash('take'),{terminal:recipient.handle})
 db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
 const batch=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')})
 assert.equal(batch.messages[0].id,msg.id)
 assert.equal(f.host.observe(g.key).taken,true)
 assert.equal(isNativeOriginalMailReceiverRequest(db,{callerFingerprint:receiver,requestId:'take'}),true)
 assert.throws(()=>requireNativeOriginalCheckAdmission(db,{callerFingerprint:receiver,requestId:'take'},'orchestration.check',hash('take'),{terminal:recipient.handle}))
 assert.equal(f.host.observe(g.key).explicitAck,false)
 assert.throws(()=>db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:batch.delivery.id,nativeMailWitness:witness(g,'take')}),/authority unavailable/)
 assert.equal(f.host.observe(g.key).explicitAck,false)
 db.beginMutationReceipt(m(g,'ack','orchestration.check',receiver))
 db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:batch.delivery.id,nativeMailWitness:witness(g,'ack')})
 assert.equal(f.host.observe(g.key).explicitAck,true)
 assert.equal(f.host.observe(g.key).state,'unknown')
 f.host.close();db.close();db=new OrchestrationDb(path)
 const refreshed=bind(db,g)
 assert.equal(refreshed.host.prepare(g.key),false)
 assert.equal(refreshed.host.observe(g.key).explicitAck,true)
 refreshed.host.close()
 }finally{db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})

test('original authority retirement is sticky and old registered requests never fall back to ordinary mail',()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-mail-orig-')),path=join(dir,'native.sqlite')
 const db=new OrchestrationDb(path)
 try{
 const g=setup(db),f=bind(db,g)
 assert.equal(f.host.prepare(g.key),true)
 db.beginMutationReceipt(m(g))
 const saved=f.source.current
 f.source.current=()=>null
 assert.deepEqual(f.host.observe(g.key),{state:'unknown'})
 f.source.current=saved
 assert.deepEqual(f.host.observe(g.key),{state:'unknown'})
 assert.throws(()=>commitNativeOriginalMail(db,shape(g),()=>{throw Error('registered original must not reach effect callback')}),/authority unavailable/)
 assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_acceptances').get().n,0)
 f.host.close()
 }finally{db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
for(const mode of ['take-withdraw','take-expiry','take-witness','take-after-record','take-after-record-mask','ack-withdraw','ack-expiry','ack-witness'])test('protected native transaction rollback: '+mode,()=>{
  const dir=mkdtempSync(join(tmpdir(),'orca-mail-original-rollback-')),path=join(dir,'native.sqlite')
  const db=new OrchestrationDb(path),realNow=Date.now
  try{
   const g=setup(db),f=bind(db,g)
   assert.equal(f.host.prepare(g.key),true)
   db.beginMutationReceipt(m(g))
   const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
   db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
   let calls=0
   const isAck=mode.startsWith('ack')
   const id=isAck?'ack':'take'
   const read=witness(g,id)
   const lateWitness=()=>{
    calls++
    if(calls===2){
     if(mode.endsWith('withdraw'))f.setCurrent(false)
     if(mode.endsWith('expiry'))Date.now=()=>g.expiresAt
     if(mode.endsWith('witness'))return {...read(),paneKey:'different-pane'}
    }
    return read()
   }
   if(isAck){
    const taken=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')})
    assert.equal(f.host.observe(g.key).taken,true)
    db.beginMutationReceipt(m(g,'ack','orchestration.check',receiver))
    assert.throws(()=>db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:taken.delivery.id,nativeMailWitness:lateWitness}),/authority unavailable/,mode)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_acks').get().n,0,mode)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,1,mode)
   }else{
    assert.throws(()=>db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:lateWitness,
      recordTaken:mode.startsWith('take-after-record')?batch=>{if(mode.endsWith('mask'))batch.delivery.message_ids='[]';f.setCurrent(false)}:undefined}),/authority unavailable/,mode)
    assert.equal(db.getMessageById(msg.id).read,0,mode)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,0,mode)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM deliveries').get().n,0,mode)
   }
   Date.now=realNow
   assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_acceptances').get().n,1,mode)
   assert.throws(()=>commitNativeOriginalMail(db,shape(g),insert(db,g)),/authority unavailable/,mode)
   f.host.close()
  }finally{Date.now=realNow;db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
 })

test('actual reconciled native take rolls back after response recording withdraws authority and never shares protected result',async()=>{
 const {CheckMailReconciliation}=await import('../../../src/main/runtime/rpc/methods/orchestration/messaging/check-mail-reconciliation.ts')
 const {MessageWake}=await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
 const dir=mkdtempSync(join(tmpdir(),'orca-mail-original-reconcile-')),path=join(dir,'native.sqlite')
 const db=new OrchestrationDb(path)
 let reconciliation
 try{
  const g=setup(db),f=bind(db,g)
  assert.equal(f.host.prepare(g.key),true)
  db.beginMutationReceipt(m(g))
  const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
  db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
  reconciliation=new CheckMailReconciliation({},db,taker)
  const wake=new MessageWake()
  const options={mailbox:{...mailbox(g),nativeMailWitness:witness(g,'take')},revalidate:()=>{},respond:b=>({messages:b?.messages??[]}),wake}
  await assert.rejects(()=>reconciliation.takeRole({...options,record:()=>f.setCurrent(false)}),/authority unavailable/)
  assert.equal(db.getMessageById(msg.id).read,0)
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,0)
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status='acknowledged'").get().n,0)
  assert.equal(wake.final(mailbox(g).mailboxHandle+':'+mailbox(g).consumerGeneration),undefined)
  f.host.close()
 }finally{reconciliation?.dispose();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
test('real reconciled first response commits exact completed receiver request but same wake cannot share protected mail; ordinary share remains',async()=>{
 const {CheckMailReconciliation}=await import('../../../src/main/runtime/rpc/methods/orchestration/messaging/check-mail-reconciliation.ts')
 const {MessageWake}=await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
 const dir=mkdtempSync(join(tmpdir(),'orca-mail-original-wake-')),path=join(dir,'native.sqlite')
 const db=new OrchestrationDb(path),all=[]
 try{
  const g=setup(db),f=bind(db,g);assert.equal(f.host.prepare(g.key),true);db.beginMutationReceipt(m(g))
  const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
  const wake=new MessageWake(),key=mailbox(g).mailboxHandle+':'+mailbox(g).consumerGeneration
  const take=async(id,withWitness,currentWake)=>{
   const rec=new CheckMailReconciliation({},db,taker);all.push(rec)
   db.beginMutationReceipt(m(g,id,'orchestration.check',receiver))
   return rec.takeRole({mailbox:{...mailbox(g),nativeMailWitness:withWitness?witness(g,id):undefined},revalidate:()=>{},
    respond:b=>({messages:b?.messages??[]}),record:v=>db.completeMutationReceipt({...m(g,id,'orchestration.check',receiver),receipt:JSON.stringify(v)}),wake:currentWake})
  }
  const first=await take('take',true,wake)
  assert.equal(first.messages[0].id,msg.id)
  assert.equal(f.host.observe(g.key).taken,true)
  assert.equal(wake.final(key),undefined)
  const second=await take('second',true,wake)
  assert.equal(second,undefined)
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,1)
  const ordinary=db.insertMessage({from:sender.handle,to:'dispatch:'+g.target.dispatchId,runId:g.target.runId,subject:'unprotected ordinary'})
  const ordinaryWake=new MessageWake()
  const plain=await take('plain',false,ordinaryWake)
  assert.equal(plain.messages[0].id,ordinary.id)
  const shared=await take('shared',false,ordinaryWake)
  assert.equal(shared.messages[0].id,ordinary.id)
  assert.equal(shared.replayed,true)
  f.host.close()
 }finally{for(const rec of all)rec.dispose();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
for(const historical of [false,true])test('distinct protected originals without common lease: '+(historical?'old persisted batch refuses':'new delivery splits'),()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-mail-original-batch-')),path=join(dir,'native.sqlite')
 const db=new OrchestrationDb(path)
 try{
  const g=setup(db),other={...g,key:{...g.key,operationId:'other-original',dispatchKey:'other-key',requestSHA256:hash('other-original')},grantSHA256:hash('other-grant'),nativeRequestId:'other-send',nativePayloadHash:hash('other-send')}
  let phase=false,revoked=false,seenLater=false
  const source={current:key=>{
   if(key.operationId===other.key.operationId){if(phase){revoked=true;seenLater=true}return other}
   return key.operationId===g.key.operationId&&!revoked?g:null
  },currentCaller:(mutation,method)=>method==='orchestration.send'&&mutation.callerFingerprint===caller?sender:method==='orchestration.check'&&mutation.callerFingerprint===receiver?recipient:null}
  const host=installNativeTerminalMailHost(db,{runtimeId,callerFingerprint:caller,source,current:()=>true,readPinnedTerminalIdentity:h=>h===sender.handle?{...sender,runtimeId}:h===recipient.handle?{...recipient,runtimeId}:null})
  assert.equal(host.prepare(g.key),true);assert.equal(host.prepare(other.key),true)
  const sendOriginal=grant=>{
   const identity=m(grant,grant.nativeRequestId)
   db.beginMutationReceipt(identity)
   const q=shape(grant)
   return commitNativeOriginalMail(db,q,id=>{
    const msg=db.insertMessage({id,from:q.from,to:q.to,subject:q.subject,body:q.body,runId:q.runId,type:q.kind,priority:q.priority,senderPaneKey:q.senderPaneKey})
    db.completeMutationReceipt({...identity,receipt:JSON.stringify({messageId:msg.id})})
    return msg
   })
  }
  const first=sendOriginal(g)
  const ordinary=db.insertMessage({from:sender.handle,to:'dispatch:'+g.target.dispatchId,runId:g.target.runId,subject:'ordinary-between'})
  const second=sendOriginal(other)
  const tail=db.insertMessage({from:sender.handle,to:'dispatch:'+g.target.dispatchId,runId:g.target.runId,subject:'ordinary-tail'})
  db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
  if(historical){
   // Fixture-only recreate an outstanding row persisted under the prior multi-original implementation.
   const claim=db.getOrCreateMailboxDelivery(mailbox(g))
   const legacyIds=[first.id,ordinary.id,second.id,tail.id]
   db.db.prepare('UPDATE deliveries SET message_ids=? WHERE id=?').run(JSON.stringify(legacyIds),claim.delivery.id)
   assert.throws(()=>db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')}),/authority unavailable/)
   assert.throws(()=>db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:claim.delivery.id,nativeMailWitness:witness(g,'take')}),/authority unavailable/)
   assert.deepEqual(JSON.parse(db.getDeliveryRaw(claim.delivery.id).message_ids),legacyIds)
   assert.equal(db.getDeliveryRaw(claim.delivery.id).status,'outstanding')
   for(const id of legacyIds)assert.equal(db.getMessageById(id).read,0)
   assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,0)
   assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_acks').get().n,0)
   host.close();return
  }
  const result=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take'),recordTaken:()=>{phase=true}})
  // With no real common lease, the second grant must not be checked in this first committed batch.
  assert.equal(seenLater,false,'later protected grant can revoke already checked original')
  assert.deepEqual(result.messages.map(x=>x.id),[first.id,ordinary.id])
  assert.equal(db.getMessageById(second.id).read,0)
  assert.equal(db.getMessageById(tail.id).read,0)
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,1)
  phase=false
  db.beginMutationReceipt(m(g,'take-two','orchestration.check',receiver))
  const next=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take-two')})
  assert.deepEqual(next.messages.map(x=>x.id),[second.id,tail.id])
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,2)
  host.close()
 }finally{db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
for(const mode of ['send-pre-grant','send-pre-dispatch','send-pre-receipt','send-grant','send-dispatch','send-receipt','take-grant','take-dispatch','take-read','ack-grant','ack-dispatch','ack-receipt'])test('last native attestation callback cannot invalidate original fact: '+mode,()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-mail-original-last-attest-')),path=join(dir,'native.sqlite')
 const db=new OrchestrationDb(path)
 try{
  const g=setup(db);let active=true,stage='',calls=0,messageId=null,triggered=false
  const source={current:key=>active&&key.operationId===g.key.operationId?g:null,currentCaller:(mutation,method)=>{
   const allowed=method==='orchestration.send'&&mutation.callerFingerprint===caller?sender:method==='orchestration.check'&&mutation.callerFingerprint===receiver?recipient:null
   if(!allowed)return null
   if(stage&&++calls===(stage==='take'?5:mode.includes('-pre-')?2:3)){
    triggered=true
    if(mode.endsWith('grant'))active=false
    if(mode.endsWith('dispatch'))db.db.prepare("UPDATE dispatch_contexts SET capability_revoked_at='fixture-revoked' WHERE id=?").run(g.target.dispatchId)
    if(mode.endsWith('receipt'))db.db.prepare("UPDATE mutation_receipts SET receipt='fixture-corrupt' WHERE caller_fingerprint=? AND request_id=?").run(mutation.callerFingerprint,mutation.requestId)
    if(mode.endsWith('read'))db.db.prepare('UPDATE messages SET read=0 WHERE id=?').run(messageId)
   }
   return allowed
  }}
  const host=installNativeTerminalMailHost(db,{runtimeId,callerFingerprint:caller,source,current:()=>true,readPinnedTerminalIdentity:h=>h===sender.handle?{...sender,runtimeId}:h===recipient.handle?{...recipient,runtimeId}:null})
  assert.equal(host.prepare(g.key),true);db.beginMutationReceipt(m(g))
  if(mode.startsWith('send')){
   stage='send'
   let entered=0
   assert.throws(()=>commitNativeOriginalMail(db,shape(g),id=>{entered++;return insert(db,g)(id)}),/authority unavailable/,mode)
   if(mode.includes('-pre-'))assert.equal(entered,0,mode)
   assert.equal(triggered,true)
   assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_acceptances').get().n,0)
   assert.equal(db.getMutationReceipt(caller,g.nativeRequestId).state,'pending')
  }else{
   const msg=commitNativeOriginalMail(db,shape(g),insert(db,g));messageId=msg.id
   db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
   if(mode.startsWith('take')){
    stage='take'
    assert.throws(()=>db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')}),/authority unavailable/,mode)
    assert.equal(triggered,true)
    assert.equal(db.getMessageById(msg.id).read,0)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,0)
   }else{
    const batch=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')})
    db.beginMutationReceipt(m(g,'ack','orchestration.check',receiver))
    stage='ack'
    assert.throws(()=>db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:batch.delivery.id,nativeMailWitness:witness(g,'ack')}),/authority unavailable/,mode)
    assert.equal(triggered,true)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_acks').get().n,0)
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM native_terminal_mail_takes').get().n,1)
   }
  }
  assert.equal(db.getDispatchContextById(g.target.dispatchId).capability_revoked_at,null)
  host.close()
 }finally{db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})