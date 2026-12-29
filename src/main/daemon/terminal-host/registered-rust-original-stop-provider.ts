import {createHash} from 'node:crypto'
import {canonicalRunV2 as canon} from '../../runtime/orchestration/db/runs/super-agent-native-run-create'
import type {TerminalHost} from './terminal-host'
import type {RegisteredOriginalStopProvider} from '../server/daemon-original-stop-effect-route'
import type {VerifiedEffect} from '../server/daemon-original-stop-effect-contract'
import type {RustOriginalStopIdentity,RustOriginalStopAuthorization} from '../../pty/rust-pty-host/rust-pty-handle'

type NativeEnrollmentPin=Readonly<{hostId:string;hostGeneration:string;ledgerId:string;signerPin:string;signerEpoch:number}>
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,255}$/.test(v)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const hash=(x:unknown)=>createHash('sha256').update(canon(x)).digest('hex')
const sorted=(x:unknown)=>canon(x)

/** Trusted product enrollment. A grant must already be minted by the separately approved
 * Native Rust signer/registry against this original main+daemon handoff AND exact owned Job.
 * The native host, generation, ledger and signer are independently enrolled, not echoed from wire. */
export interface RustOriginalStopRegistration {
  readonly providerId:string
  isCurrent(v:VerifiedEffect):boolean
  currentNativeEnrollment(v:VerifiedEffect,identity:RustOriginalStopIdentity):NativeEnrollmentPin|null
  currentNativeGrant(v:VerifiedEffect,identity:RustOriginalStopIdentity):RustOriginalStopAuthorization|null
}

/** Hash of the exact original daemon effect claim; the Rust registrar must additionally verify
 * that the corresponding permanent actual receiver row is committed and the approved source current. */
export function originalDaemonEffectEntrySHA256(v:VerifiedEffect):string{
  return hash({domain:'orca.daemon-original-stop-effect-claim/v1',
    principal:[v.i.receiverId,v.i.queueScope,v.i.runtimeId],dispatchKey:v.i.dispatchKey,operationId:v.i.operationId,
    nativeId:v.t.nativeId,grantSHA256:v.sha,targetSHA256:hash(v.t),role:'daemon',requestSHA256:v.i.requestSHA256})
}
function expectedTarget(v:VerifiedEffect,identity:RustOriginalStopIdentity,native:NativeEnrollmentPin){
  return {daemonEntrySha256:originalDaemonEffectEntrySHA256(v),daemonPeerFingerprint:v.peerFingerprint,
    dispatchKey:v.i.dispatchKey,grantSha256:v.sha,mainFenceSha256:v.t.mainFenceSHA256,nativeId:v.t.nativeId,
    operationId:v.i.operationId,pin:{daemonGeneration:v.daemonGeneration,daemonSessionId:v.t.sessionId,
      hostGeneration:native.hostGeneration,hostId:native.hostId,processIncarnation:v.t.sessionId+':'+v.t.incarnationId,
      ptyId:identity.ptyId,rootCreationTimeTicks:identity.rootCreationTimeTicks,rootPid:identity.rootPid,runtimeId:v.i.runtimeId},
    providerId:v.providerId,queueScope:v.i.queueScope,receiverId:v.i.receiverId,receiverLedgerId:v.receiverLedgerId,
    requestSha256:v.i.requestSHA256,senderLedgerId:v.senderLedgerId,targetSha256:hash(v.t)}
}
function nativePinValid(p:NativeEnrollmentPin|null):p is NativeEnrollmentPin{
  return !!p&&id(p.hostId)&&id(p.hostGeneration)&&id(p.ledgerId)&&hex(p.signerPin)&&positive(p.signerEpoch)
}
function matchesNativeSend(v:VerifiedEffect,identity:RustOriginalStopIdentity,native:NativeEnrollmentPin,
  signedHex:string,signatureHex:string):boolean{
  try{
    if(!/^(?:[a-f0-9]{2}){1,32768}$/.test(signedHex)||!/^[a-f0-9]{128}$/.test(signatureHex))return false
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(signedHex,'hex')),p=JSON.parse(raw),now=Date.now()
    if(!p||typeof p!=='object'||!positive(p.issuedAtMs)||!positive(p.expiresAtMs)||p.issuedAtMs>now||
      now>=p.expiresAtMs||p.expiresAtMs-p.issuedAtMs>86400000)return false
    // Same complete signed canonical payload; missing/extra/substituted fields cannot be accepted.
    const expected={epoch:native.signerEpoch,expiresAtMs:p.expiresAtMs,issuedAtMs:p.issuedAtMs,ledgerId:native.ledgerId,
      originalSendSha256:null,scope:'one-owned-windows-job-no-helpers/v1',signerPin:native.signerPin,target:expectedTarget(v,identity,native)}
    return sorted(expected)===raw
  }catch{return false}
}
/** Product source adapter: daemon's registered once-only executor -> actual Session -> real
 * RustPtyHandle callControl -> Rust owning host. Stock enrollment is absent. */
export function createRegisteredRustOriginalStopProvider(host:TerminalHost,
  enrollment:RustOriginalStopRegistration|undefined):RegisteredOriginalStopProvider|null {
  if(!enrollment||!hex(enrollment.providerId))return null
  const {providerId}=enrollment
  const isCurrent=(v:VerifiedEffect)=>enrollment.providerId===providerId&&v.providerId===providerId&&enrollment.isCurrent(v)===true
  return Object.freeze({
    providerId,isCurrent,
    async issueOriginal(v:VerifiedEffect,stillAuthorized:()=>boolean):Promise<void>{
      try{
        if(!isCurrent(v)||!stillAuthorized())return
        const binding=host.resolveOwnedRustOriginalStop(v.daemonGeneration,v.t)
        if(!binding||!binding.stable())return
        const {port,identity}=binding,approved=enrollment.currentNativeEnrollment(v,identity)
        if(!nativePinValid(approved))return
        // Snapshot independent registry values before the separate grant-minting callback.
        const native=Object.freeze({hostId:approved.hostId,hostGeneration:approved.hostGeneration,
          ledgerId:approved.ledgerId,signerPin:approved.signerPin,signerEpoch:approved.signerEpoch})
        const auth=enrollment.currentNativeGrant(v,identity)
        if(!auth||auth.requestSHA256!==v.i.requestSHA256||auth.target.ptyId!==identity.ptyId||
          auth.target.rootPid!==identity.rootPid||auth.target.rootCreationTimeTicks!==identity.rootCreationTimeTicks)return
        const signedHex=auth.grant.signedHex,signatureHex=auth.grant.signatureHex,authCurrent=auth.current
        const sameAuthorization=()=>auth.current===authCurrent&&auth.requestSHA256===v.i.requestSHA256&&
          auth.target.ptyId===identity.ptyId&&auth.target.rootPid===identity.rootPid&&
          auth.target.rootCreationTimeTicks===identity.rootCreationTimeTicks&&auth.grant.signedHex===signedHex&&
          auth.grant.signatureHex===signatureHex
        const current=()=>{
          if(!isCurrent(v)||stillAuthorized()!==true||!binding.stable()||!sameAuthorization()||
            authCurrent.call(auth)!==true)return false
          const next=enrollment.currentNativeEnrollment(v,identity)
          if(!nativePinValid(next)||sorted(next)!==sorted(native)||!sameAuthorization()||
            !matchesNativeSend(v,identity,native,signedHex,signatureHex))return false
          // Both independent callbacks above may observe retirement. Re-check
          // the real daemon/Session and original authority LAST before the
          // port's own final auth.current() physical-send guard can return true.
          return isCurrent(v)&&stillAuthorized()===true&&binding.stable()&&sameAuthorization()
        }
        if(!current())return
        await port.issue(Object.freeze({requestSHA256:v.i.requestSHA256,target:Object.freeze({...identity}),
          grant:Object.freeze({signedHex,signatureHex}),current}))
        // The independently pinned and scoped Rust host checks the Ed25519 signatures itself.
        // A mere RPC reply cannot mean applied or authorize any subsequent send.
      }catch{/* unknown retained by the originating durable admission */}
    }
  })
}
