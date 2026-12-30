import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import * as mod from 'node:module'
import {canonicalHash} from '../work/agent/scope.mjs'
import {bindExistingNativeMailObservationPipe} from '../work/agent/transport/original-owned-pipe.mjs'
// REVIEW ONLY: existing actual native f638 helper bodies and test-only signer.
// Real OrchestrationDb, installNativeOwnerMain and native original reads; no
// installed product, external registrar, production identity or mail effect.
const [mode,root,variant,nativeRoot]=process.argv.slice(2)
assert.ok(nativeRoot)
mod.registerHooks?.({resolve(s,c,n){if(s.startsWith('.')&&c.parentURL)for(const ext of ['.ts','/index.ts']){const u=new URL(s+ext,c.parentURL);if(existsSync(u))return n(u.href,c)}return n(s,c)}})
const nativeImport=p=>import(pathToFileURL(join(nativeRoot,p)).href)
const {OrchestrationDb}=await nativeImport('src/main/runtime/orchestration/db/orchestration-db.ts')
const {installNativeTerminalMailHost,commitNativeOriginalMail,requireNativeOriginalMailAdmission,requireNativeOriginalCheckAdmission,isNativeOriginalMailReceiverRequest,withoutNativeOriginalMail}=await nativeImport('src/main/runtime/orchestration/db/messages/native-terminal-mail-original.ts')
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
 const {installNativeOwnerMain}=await nativeImport('src/main/runtime/rpc/super-agent-native-owner-main-composition.ts')
 const {NATIVE_RUN_GRANT_PROTOCOL}=await nativeImport('src/main/runtime/orchestration/db/runs/super-agent-native-run-grant-writer.ts')
 const {RuntimeMessageWaiters}=await nativeImport('src/main/runtime/orchestration/mailbox/runtime-message-waiters.ts')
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

const path=join(root,'native.sqlite'),fixture=join(root,'fixture.json')
const counts=db=>['acceptances','takes','acks'].map(t=>Number(db.db.prepare('SELECT COUNT(*) n FROM native_terminal_mail_'+t).get().n))
function materializeOriginal(db,g,i){
 assert.equal(i.prepareTerminalMailCommonEpochOriginal(g.key),true)
 requireNativeOriginalMailAdmission(db,shape(g).mutation,'orchestration.send',g.nativePayloadHash)
 db.beginMutationReceipt(m(g));const msg=commitNativeOriginalMail(db,shape(g),insert(db,g))
 db.beginMutationReceipt(m(g,'take','orchestration.check',receiver))
 const taken=db.takeMailboxDelivery({...mailbox(g),nativeMailWitness:witness(g,'take')})
 assert.equal(taken.messages[0].id,msg.id)
 db.beginMutationReceipt(m(g,'ack','orchestration.check',receiver))
 db.acknowledgeMailboxDelivery({...mailbox(g),deliveryId:taken.delivery.id,nativeMailWitness:witness(g,'ack')})
 assert.deepEqual(counts(db),[1,1,1]);assert.equal(i.observeTerminalMailOriginal(g.key).explicitAck,true);assert.equal(i.observeTerminalMailOriginal(g.key).state,'unknown')
 writeFileSync(join(root,'actual-native-facts.json'),JSON.stringify({messageId:msg.id,directObservation:i.observeTerminalMailOriginal(g.key)}),{flag:'wx'})
}
if(mode==='setup'){
 mkdirSync(root)
 const db=new OrchestrationDb(path),g=setup(db)
 // Independent review setup only fixes the expected original key/target. No
 // owner is registered/retired here. The first real owned child opens its
 // existing native ingress, performs the actual original fixture transaction
 // and keeps that SAME independently registered owner live for observation.
 const scope=canonicalHash(g.key),epochSHA256=canonicalHash([g.key,g.grantSHA256,g.epoch,g.expiresAt,g.callerFingerprint,g.receiverFingerprint])
 writeFileSync(fixture,JSON.stringify({reviewOnly:true,g,scope,epochSHA256}),{flag:'wx'})
 writeFileSync(join(root,'observe.json'),JSON.stringify({op:'observeTerminalMailOriginal',key:g.key}),{flag:'wx'})
 writeFileSync(join(root,'foreign.json'),JSON.stringify({op:'observeTerminalMailOriginal',key:{...g.key,operationId:'different-original'}}),{flag:'wx'})
 db.close();console.log('independently fixed actual native key without owner enrollment')
}else{
 const f0=JSON.parse(readFileSync(fixture,'utf8'));assert.equal(f0.reviewOnly,true);const g=f0.g,db=new OrchestrationDb(path)
 if(mode==='inspect'){
  console.log(JSON.stringify({counts:counts(db),epoch:db.db.prepare('SELECT owner_retired,transport_retired FROM native_terminal_mail_common_epochs').get()}));db.close()
 }else{
  const f=await strictOwner(db,g)
  if(mode==='retire'){assert.equal(f.ingress.retireTerminalMailCommonEpochOriginal(g.key,variant),true);console.log('native retired '+variant);f.close();db.close()}
  else if(mode==='child'){
   if(variant==='initial')materializeOriginal(db,g,f.ingress)
   const live=bindExistingNativeMailObservationPipe(process.stdin,process.stdout,Object.freeze({key:g.key,epochSHA256:f0.epochSHA256,expiresAt:g.expiresAt,current:()=>g.expiresAt>Date.now(),ingress:f.ingress}))
   assert.ok(live)
   process.stdin.once('end',()=>{live.close();f.close();db.close();process.exit(0)})
  }else throw Error('fixture mode')
 }
}
