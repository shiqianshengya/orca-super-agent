import assert from 'node:assert/strict'
import {test} from 'node:test'
import {existsSync,mkdtempSync,rmSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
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

async function strictOwner(db,g,mode='dedicated',onCurrent=()=>{}){
 const {installNativeOwnerMain}=await import('../../../src/main/runtime/rpc/super-agent-native-owner-main-composition.ts')
 const {NATIVE_RUN_GRANT_PROTOCOL}=await import('../../../src/main/runtime/orchestration/db/runs/super-agent-native-run-grant-writer.ts')
 const {RuntimeMessageWaiters}=await import('../../../src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
 // Test-only ephemeral signer exactly like the prior owner-main isolated
 // fixture. Never installed into an account, product manifest or real trust.
 const keys=generateKeyPairSync('ed25519'),der=keys.publicKey.export({format:'der',type:'spki'}),now=Date.now()
 const ownerCaller=hash('test-only distinct owner-main identity')
 const signer={protocol:NATIVE_RUN_GRANT_PROTOCOL,runtimeId,callerFingerprint:ownerCaller,signerPin:createHash('sha256').update(der).digest('hex'),signerEpoch:1,publicKeyDer:der,notBefore:now-1000,notAfter:now+120000}
 const waiters=new RuntimeMessageWaiters(),pins=h=>h===sender.handle?{...sender,runtimeId}:h===recipient.handle?{...recipient,runtimeId}:null
 let ingress
 const owner=installNativeOwnerMain({runtimeId,isCurrent:()=>true,currentDb:()=>db,readPinnedTerminalIdentity:pins,captureMessageWaiterCancellation:waiters.captureCancellation.bind(waiters)},
  {callerFingerprint:ownerCaller,authority:{isHostCurrent:(r,c)=>r===runtimeId&&c===ownerCaller,currentSigner:()=>signer,isRegistrationCurrent:()=>false,isGrantCurrent:()=>false},
   readSource:{current:()=>null},mailCommonEpoch:true,mailCommonEpochCaller:mode==='shared-owner'?ownerCaller:caller,
   mailSource:{current:k=>{onCurrent(ingress);return JSON.stringify(k)===JSON.stringify(g.key)?g:null},
     currentCaller:(mutation,method)=>method==='orchestration.send'&&mutation.callerFingerprint===caller?sender:
       method==='orchestration.check'&&mutation.callerFingerprint===receiver?recipient:null},
   attach:i=>{ingress=i;return()=>{}}})
 if(mode==='shared-owner'){assert.equal(owner,null);assert.equal(ingress,undefined);return null}
 assert.ok(owner);assert.ok(ingress)
 return {ingress,close:owner}
}
const countEpoch=(db,name)=>Number(db.db.prepare('SELECT COUNT(*) n FROM '+name).get().n)
const preserved=(db,name)=>countEpoch(db,'native_terminal_mail_'+name)
if(process.argv[2]==='native-common-epoch-crash-child'){
 const db=new OrchestrationDb(process.argv[3]),g=JSON.parse(process.argv[4]),f=await strictOwner(db,g)
 assert.equal(f.ingress.prepareTerminalMailCommonEpochOriginal(g.key),true)
 db.beginMutationReceipt(m(g))
 const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
 assert.ok(msg.id);assert.equal(preserved(db,'acceptances'),1)
 console.log('actual native receiver commit before intentional original process exit74; transport response absent')
 // Intentionally no close or ack. The original process really exits.
 process.exit(74)
}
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
test('real strict owner-main epoch prepare/send/take/ack: caller cannot downgrade or delete, original result remains diagnostic unknown',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-')),path=join(dir,'native.sqlite')
 let db=new OrchestrationDb(path),f
 try{
  const g=setup(db);assert.equal(await strictOwner(db,g,'shared-owner'),null)
  const ordinaryCaller=hash('ordinary local caller fixture')
  db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',ordinaryCaller)
  f=await strictOwner(db,g);const i=f.ingress
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  assert.doesNotThrow(()=>requireNativeOriginalMailAdmission(db,{callerFingerprint:ordinaryCaller,requestId:'ordinary'},'orchestration.send',g.nativePayloadHash))
  assert.throws(()=>requireNativeOriginalMailAdmission(db,shape(g).mutation,'orchestration.send',g.nativePayloadHash),/authority unavailable/)
  let called=false
  assert.throws(()=>commitNativeOriginalMail(db,shape(g),()=>{called=true}),/authority unavailable/)
  assert.equal(called,false)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),true)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  assert.equal(db.db.prepare('PRAGMA synchronous').get().synchronous,2)
  assert.equal(i.retireTerminalMailCommonEpochOriginal({...g.key,dispatchKey:'wrong'},'owner'),false)
  requireNativeOriginalMailAdmission(db,shape(g).mutation,'orchestration.send',g.nativePayloadHash)
  db.beginMutationReceipt(m(g))
  const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
  db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
  const taken=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')})
  assert.equal(taken.messages[0].id,msg.id)
  db.beginMutationReceipt(m(g,'ack','orchestration.check',receiver))
  db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:taken.delivery.id,nativeMailWitness:witness(g,'ack')})
  assert.deepEqual([preserved(db,'acceptances'),preserved(db,'takes'),preserved(db,'acks')],[1,1,1])
  assert.equal(i.observeTerminalMailOriginal(g.key).explicitAck,true)
  assert.equal(i.observeTerminalMailOriginal(g.key).state,'unknown')
  assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'transport'),true)
  assert.deepEqual(i.observeTerminalMailOriginal(g.key),{state:'unknown'})
  assert.throws(()=>db.db.exec('UPDATE native_terminal_mail_common_epochs SET transport_retired=0'),/immutable/)
  assert.throws(()=>db.db.exec('DELETE FROM native_terminal_mail_common_epochs'),/retained/)
  assert.throws(()=>db.db.exec('DELETE FROM native_terminal_mail_strict_callers'),/retained/)
  assert.throws(()=>requireNativeOriginalMailAdmission(db,{callerFingerprint:caller,requestId:'new'},'orchestration.send',g.nativePayloadHash),/authority unavailable/)
  f.close();f=undefined;db.close();db=new OrchestrationDb(path)
  assert.equal(bind(db,g).host,null,'strict caller cannot use old compatibility registration')
  f=await strictOwner(db,g)
  assert.equal(f.ingress.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.deepEqual(f.ingress.observeTerminalMailOriginal(g.key),{state:'unknown'})
  assert.throws(()=>commitNativeOriginalMail(db,shape(g),insert(db,g)),/authority unavailable/)
  assert.deepEqual([preserved(db,'acceptances'),preserved(db,'takes'),preserved(db,'acks')],[1,1,1])
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
for(const stage of ['send','take','ack'])for(const role of ['owner','transport'])test('actual native strict shared epoch reentrant '+role+' retirement rolls back '+stage+' (retirement retry only)',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-rollback-')),db=new OrchestrationDb(join(dir,'native.sqlite'))
 let f
 try{
  const g=setup(db);assert.equal(await strictOwner(db,g,'shared-owner'),null)
  const ordinaryCaller=hash('ordinary local caller fixture')
  db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',ordinaryCaller)
  f=await strictOwner(db,g);const i=f.ingress
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),true)
  db.beginMutationReceipt(m(g))
  let attempts=0
  const retire=()=>{attempts++;assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,role),false,'cannot commit retirement inside effect')}
  if(stage==='send'){
   assert.throws(()=>commitNativeOriginalMail(db,shape(g),id=>{const r=insert(db,g)(id);retire();return r}),/authority unavailable/)
   assert.equal(preserved(db,'acceptances'),0)
   assert.equal(countEpoch(db,'messages'),0)
  }else{
   const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
   db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
   if(stage==='take'){
    assert.throws(()=>db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take'),recordTaken:()=>retire()}),/authority unavailable/)
    assert.equal(db.getMessageById(msg.id).read,0);assert.equal(preserved(db,'takes'),0)
   }else{
    const taken=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')})
    db.beginMutationReceipt(m(g,'ack','orchestration.check',receiver))
    let calls=0
    const read=()=>{if(++calls===2)retire();return witness(g,'ack')()}
    assert.throws(()=>db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:taken.delivery.id,nativeMailWitness:read}),/authority unavailable/)
    assert.equal(preserved(db,'takes'),1);assert.equal(preserved(db,'acks'),0)
   }
  }
  assert.equal(attempts,1)
  assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,role),true)
  assert.equal(db.db.prepare('SELECT '+(role==='owner'?'owner_retired':'transport_retired')+' AS v FROM native_terminal_mail_common_epochs').get().v,1)
  assert.deepEqual(i.observeTerminalMailOriginal(g.key),{state:'unknown'})
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
test('real independent receiver process exit74 after native mail commit: original durable record survives, new enrollment cannot replay or downgrade',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-crash-')),path=join(dir,'native.sqlite')
 let db=new OrchestrationDb(path),f
 try{
  const g=setup(db);db.close()
  const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),'native-common-epoch-crash-child',path,JSON.stringify(g)],{windowsHide:true,encoding:'utf8',timeout:15000})
  assert.equal(child.status,74,child.stderr)
  assert.match(child.stdout,/actual native receiver commit/)
  console.log(child.stdout.trim())
  db=new OrchestrationDb(path)
  assert.equal(preserved(db,'acceptances'),1)
  assert.equal(countEpoch(db,'messages'),1)
  assert.equal(db.db.prepare('SELECT owner_retired FROM native_terminal_mail_common_epochs').get().owner_retired,0,'abrupt original exit')
  assert.equal(bind(db,g).host,null)
  f=await strictOwner(db,g)
  assert.equal(f.ingress.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.deepEqual(f.ingress.observeTerminalMailOriginal(g.key),{state:'unknown'})
  assert.throws(()=>commitNativeOriginalMail(db,shape(g),insert(db,g)),/authority unavailable/)
  assert.equal(preserved(db,'acceptances'),1)
  assert.equal(countEpoch(db,'messages'),1)
 }finally{f?.close();try{db.close()}catch{};for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})

test('native strict dedicated role cannot use the ordinary shared local mutation fingerprint',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-shared-')),db=new OrchestrationDb(join(dir,'native.sqlite'))
 let f
 try{
  const g=setup(db)
  db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)').run('local_authenticated_transport',caller)
  f=await strictOwner(db,g)
  assert.equal(f.ingress.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.equal(!!db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_terminal_mail_strict_callers'").get(),false)
  assert.doesNotThrow(()=>requireNativeOriginalMailAdmission(db,shape(g).mutation,'orchestration.send',g.nativePayloadHash))
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})

for(const phase of ['before-prepare','inside-prepare'])test('native common original retirement survives '+phase+' without a committed message ID',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-prepared-')),db=new OrchestrationDb(join(dir,'native.sqlite'))
 let f,pending=false
 try{
  const g=setup(db)
  f=await strictOwner(db,g,'dedicated',ingress=>{
   if(phase==='inside-prepare'&&!pending&&db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_terminal_mail_originals'").get()&&preserved(db,'originals')===1){
    pending=true;assert.equal(ingress.retireTerminalMailCommonEpochOriginal(g.key,'owner'),false)
   }
  })
  const i=f.ingress
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  if(phase==='before-prepare')assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'owner'),true)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
  if(phase==='inside-prepare'){
   assert.equal(pending,true);assert.equal(db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_terminal_mail_originals'").get()?preserved(db,'originals'):0,0,'original insertion and first-create DDL rolled back')
   assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'owner'),true)
  }
  assert.equal(preserved(db,'common_retirements'),1)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.throws(()=>commitNativeOriginalMail(db,shape(g),insert(db,g)),/authority unavailable/)
  assert.deepEqual(i.observeTerminalMailOriginal(g.key),{state:'unknown'})
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})

const pendingBound=1024
const otherKey=(g,index)=>({...g.key,operationId:'capacity-op-'+index,dispatchKey:'capacity-key-'+index,requestSHA256:hash('capacity-'+index)})
test('unconfirmed pre-retirement capacity closes original native admission at a finite bound',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-bound-')),db=new OrchestrationDb(join(dir,'native.sqlite'))
 let f
 try{
  const g=setup(db);f=await strictOwner(db,g);const i=f.ingress
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  db.db.exec('BEGIN IMMEDIATE')
  try{
   for(let n=0;n<=pendingBound;n++)assert.equal(i.retireTerminalMailCommonEpochOriginal(otherKey(g,n),'owner'),false)
  }finally{db.db.exec('ROLLBACK')}
  assert.equal(preserved(db,'common_retirements'),0,'no pending retirement transaction was falsely committed')
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false,'overflow must stop entire original authority, not forget denied key')
  assert.equal(i.retireTerminalMailCommonEpochOriginal(otherKey(g,0),'owner'),true,'safe retirement can still be committed after stopping admission')
  assert.equal(preserved(db,'common_retirements'),1)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false,'retirement cannot revive stopped authority')
  console.log('actual SQLite transaction lock: 1025 distinct unknown retirements, durable rows before retry=0, original admission stopped')
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
for(const mode of ['duplicate-pending','durably-committed'])test('native pending bound counts only distinct unconfirmed originals, '+mode,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-release-')),db=new OrchestrationDb(join(dir,'native.sqlite'))
 let f
 try{
  const g=setup(db);f=await strictOwner(db,g);const i=f.ingress
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  if(mode==='duplicate-pending'){
   db.db.exec('BEGIN IMMEDIATE')
   try{for(let n=0;n<=pendingBound;n++)assert.equal(i.retireTerminalMailCommonEpochOriginal(otherKey(g,0),'owner'),false)}
   finally{db.db.exec('ROLLBACK')}
   assert.equal(i.retireTerminalMailCommonEpochOriginal(otherKey(g,0),'owner'),true)
   assert.equal(preserved(db,'common_retirements'),1)
  }else{
   for(let n=0;n<=pendingBound;n++)assert.equal(i.retireTerminalMailCommonEpochOriginal(otherKey(g,n),'transport'),true)
   assert.equal(preserved(db,'common_retirements'),pendingBound+1)
  }
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),true,'no false overflow from durable or duplicate retirements')
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
test('native FULL loss and independent SQLite writer lock retain exact denied original until durable retirement',async()=>{
 const {DatabaseSync}=await import('node:sqlite')
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-busy-')),path=join(dir,'native.sqlite'),db=new OrchestrationDb(path)
 let f,other
 try{
  const g=setup(db);f=await strictOwner(db,g);const i=f.ingress
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  db.db.exec('PRAGMA synchronous=NORMAL')
  assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'owner'),false)
  db.db.exec('PRAGMA synchronous=FULL;PRAGMA busy_timeout=25')
  other=new DatabaseSync(path);other.exec('BEGIN IMMEDIATE')
  try{
   assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'transport'),false)
  }finally{other.exec('ROLLBACK');other.close();other=undefined}
  assert.equal(preserved(db,'common_retirements'),0)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'transport'),true)
  assert.equal(preserved(db,'common_retirements'),1)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
 }finally{other?.close();f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
test('native real durable retirement table capacity refuses unknown additions but exact existing retirement remains idempotent',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orca-native-common-capacity-')),db=new OrchestrationDb(join(dir,'native.sqlite'))
 let f
 try{
  const g=setup(db);f=await strictOwner(db,g);const i=f.ingress
  assert.equal(i.prepareTerminalMailOriginal(g.key),false)
  // Bulk-fill only this disposable test table to exercise the actual SQL
  // capacity check, not an alternate cap, mock DB or generated permission.
  const cap=131072
  db.db.exec("BEGIN IMMEDIATE")
  try{
   db.db.prepare("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<?) INSERT INTO native_terminal_mail_common_retirements SELECT ?,?,?, 'fill-operation-'||n,'fill-key-'||n,?,'owner' FROM seq").run(cap,caller,runtimeId,g.key.queueScope,hash('synthetic capacity rows only'))
   db.db.exec("COMMIT")
  }catch(e){db.db.exec("ROLLBACK");throw e}
  assert.equal(preserved(db,'common_retirements'),cap)
  assert.equal(i.retireTerminalMailCommonEpochOriginal(g.key,'transport'),false)
  assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),false)
  assert.equal(i.retireTerminalMailCommonEpochOriginal({...g.key,operationId:'fill-operation-1',dispatchKey:'fill-key-1',requestSHA256:hash('synthetic capacity rows only')},'owner'),true)
  assert.equal(preserved(db,'common_retirements'),cap)
 }finally{f?.close();db.close();for(const name of ['native.sqlite','native.sqlite-wal','native.sqlite-shm'])if(existsSync(join(dir,name)))rmSync(join(dir,name));rmdirSync(dir)}
})
