import {expect,it,vi} from 'vitest'
import {createHash} from 'node:crypto'
import {canonicalRunV2 as canon} from '../../runtime/orchestration/db/runs/super-agent-native-run-create'
import {createRegisteredRustOriginalStopProvider} from './registered-rust-original-stop-provider'
import type {VerifiedEffect} from '../server/daemon-original-stop-effect-contract'
import type {TerminalHost} from './terminal-host'
const sha=(x:unknown)=>createHash('sha256').update(canon(x)).digest('hex')
const identity={ptyId:29,rootPid:42,rootCreationTimeTicks:'134430000000000000'}
const h='a'.repeat(64),f='b'.repeat(64),r='c'.repeat(64)
const target={nativeId:'stopf_original',fencePinSHA256:f,mainFenceSHA256:f,helpersSHA256:h,runId:'run-original',
 taskId:'task-original',dispatchId:'dispatch-original',worktreeId:'tree-original',terminalHandle:'terminal-original',
 sessionId:'session-original',incarnationId:'inc-original'}
const intent={receiverId:'receiver-original',queueScope:'queue-original',runtimeId:'runtime-original',dispatchKey:'dispatch-key',
 operationId:'original-operation',requestSHA256:r}
const v={i:intent,t:target,sha:h,receiverLedgerId:'receiver-ledger',senderLedgerId:'sender-ledger',
 providerId:f,daemonGeneration:'daemon-generation',peerFingerprint:h} as unknown as VerifiedEffect
const pin={hostId:'approved-native-host',hostGeneration:'approved-native-generation',ledgerId:'native-ledger',signerPin:h,signerEpoch:5}
const nativeTarget={
 daemonEntrySha256:sha({domain:'orca.daemon-original-stop-effect-claim/v1',
 principal:[intent.receiverId,intent.queueScope,intent.runtimeId],dispatchKey:intent.dispatchKey,operationId:intent.operationId,
 nativeId:target.nativeId,grantSHA256:h,targetSHA256:sha(target),role:'daemon',requestSHA256:r}),
 daemonPeerFingerprint:h,dispatchKey:intent.dispatchKey,grantSha256:h,mainFenceSha256:f,nativeId:target.nativeId,
 operationId:intent.operationId,pin:{daemonGeneration:v.daemonGeneration,daemonSessionId:target.sessionId,
 hostGeneration:pin.hostGeneration,hostId:pin.hostId,processIncarnation:target.sessionId+':'+target.incarnationId,
 ptyId:identity.ptyId,rootCreationTimeTicks:identity.rootCreationTimeTicks,rootPid:identity.rootPid,runtimeId:intent.runtimeId},
 providerId:f,queueScope:intent.queueScope,receiverId:intent.receiverId,receiverLedgerId:v.receiverLedgerId,
 requestSha256:r,senderLedgerId:v.senderLedgerId,targetSha256:sha(target)
}
function fixture(){
 const issue=vi.fn(async()=>({state:'unknown' as const,physicalOutcome:'unknown' as const}))
 const host={resolveOwnedRustOriginalStop:()=>({port:{issue},identity,stable:()=>true})} as unknown as TerminalHost
 const now=Date.now()
 const payload={epoch:pin.signerEpoch,issuedAtMs:now-1000,expiresAtMs:now+1000,ledgerId:pin.ledgerId,
 originalSendSha256:null,scope:'one-owned-windows-job-no-helpers/v1',signerPin:pin.signerPin,target:structuredClone(nativeTarget)}
 const auth=()=>({grant:{signedHex:Buffer.from(canon(payload)).toString('hex'),signatureHex:'01'.repeat(64)},
  target:identity,requestSHA256:r,current:()=>true})
 const reg={providerId:f,isCurrent:()=>true,currentNativeEnrollment:()=>pin,currentNativeGrant:auth}
 return {provider:createRegisteredRustOriginalStopProvider(host,reg)!,issue,payload,reg}
}
it('an independent authority callback retiring the original during the last native check cannot reach the actual port',async()=>{
 for(const stage of ['native-enrollment','grant-current'] as const){
  const z=fixture()
  let allowed=true,checks=0
  if(stage==='native-enrollment'){
   z.reg.currentNativeEnrollment=()=>{
    if(++checks===2)allowed=false
    return pin
   }
  }else{
   const grant=z.reg.currentNativeGrant()
   z.reg.currentNativeGrant=()=>({...grant,current:()=>{allowed=false;return true}})
  }
  await z.provider.issueOriginal(v,()=>allowed)
  expect(z.issue,stage).not.toHaveBeenCalled()
 }
})
it('binds the Rust signed original to every outer original target field, not merely request hash and root pid',async()=>{
 const z=fixture();await z.provider.issueOriginal(v,()=>true);expect(z.issue).toHaveBeenCalledTimes(1)
 z.issue.mockClear()
 const wrongPorts=['daemonEntrySha256','nativeId','operationId','dispatchKey','grantSha256','mainFenceSha256','providerId','queueScope',
  'receiverId','receiverLedgerId','senderLedgerId','targetSha256','daemonPeerFingerprint'] as const
 for(const key of wrongPorts){
  const old=z.payload.target[key];z.payload.target[key]='substitution';await z.provider.issueOriginal(v,()=>true)
  expect(z.issue, key).not.toHaveBeenCalled();z.payload.target[key]=old
 }
 for(const key of ['daemonGeneration','daemonSessionId','runtimeId','processIncarnation','hostId','hostGeneration'] as const){
  const old=z.payload.target.pin[key];z.payload.target.pin[key]='substitution';await z.provider.issueOriginal(v,()=>true)
  expect(z.issue,key).not.toHaveBeenCalled();z.payload.target.pin[key]=old
 }
 z.payload.ledgerId='wrong-native-ledger';await z.provider.issueOriginal(v,()=>true);expect(z.issue).not.toHaveBeenCalled()
})
