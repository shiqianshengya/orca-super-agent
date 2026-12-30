import { types } from 'node:util'
import type { Socket } from 'node:net'
import type { TerminalHost } from '../terminal-host/terminal-host'
import {
  createRegisteredRustOriginalStopProvider,
  type RustOriginalStopRegistration
} from '../terminal-host/registered-rust-original-stop-provider'
import type {
  OriginalEffectConnection,
  OriginalStopEffectEnrollment
} from './daemon-original-stop-effect-route'

/** Both the exact authenticated daemon pair and the independent native Rust
 * registration come from the product's trusted composing process. No host is
 * selected by a caller, no test or ordinary kill adapter can be a provider. */
export type ProductOriginalStopConnection = Readonly<
  Omit<OriginalEffectConnection,'provider'> & { native:RustOriginalStopRegistration }
>
export interface ProductOriginalStopEnrollment {
  resolve(control:Socket,stream:Socket,clientId:string):ProductOriginalStopConnection|null
}
type PairRegistration=Readonly<{
  record:ProductOriginalStopConnection;control:Socket;stream:Socket;clientId:string
  connection:OriginalEffectConnection
}>

/** Bind the existing real Rust provider to the actual DaemonServer TerminalHost,
 * not an externally selectable/session-shaped substitute. All physical/read
 * authority remains in the original signed route. No stock registration. */
export function bindProductOriginalStopEnrollment(host:TerminalHost,
  source?:ProductOriginalStopEnrollment):OriginalStopEffectEnrollment|undefined {
  if (!source || typeof source.resolve!=='function' || types.isAsyncFunction(source.resolve)) return
  const resolve=source.resolve
  let sourceRetired=false
  const sourceCurrent=()=>{
    if(source.resolve!==resolve)sourceRetired=true
    return !sourceRetired
  }
  // An observed retired registration cannot be revived or transferred by an ABA
  // resolver change. The control socket keeps its first record; re-enrollment
  // requires a new independently authenticated control+stream pair and record.
  const bound=new WeakMap<ProductOriginalStopConnection,PairRegistration>()
  const controls=new WeakMap<Socket,PairRegistration>()
  const retired=new WeakSet<ProductOriginalStopConnection>()
  const retire=(registration:PairRegistration|undefined)=>{
    if(registration)retired.add(registration.record)
  }
  return Object.freeze({resolve(control:Socket,stream:Socket,clientId:string){
    const previous=controls.get(control)
    try {
      if(!sourceCurrent()){retire(previous);return null}
      const con=resolve.call(source,control,stream,clientId)
      if(!sourceCurrent()||!con){retire(previous);return null}
      const known=bound.get(con)
      if(previous&&(previous.record!==con||previous.stream!==stream||previous.clientId!==clientId)){
        retire(previous);retired.add(con);return null
      }
      if(known&&(known.control!==control||known.stream!==stream||known.clientId!==clientId)){
        retire(known);return null
      }
      if(retired.has(con))return null
      if(!con.native||typeof con.current!=='function'||types.isAsyncFunction(con.current)){
        retired.add(con);return null
      }
      if(known)return known.connection.current()===true?known.connection:null
      const {peer,binding,reservation,reservationEpoch,native}=con
      const checkRecord=con.current,providerId=native.providerId
      const isNativeCurrent=native.isCurrent,readNativeEnrollment=native.currentNativeEnrollment,
        readNativeGrant=native.currentNativeGrant
      // These are the separate authority source identities, not one mutable
      // proof/grant value. The source may advance its signed current grant,
      // but replacing its original methods or registration identity retires
      // this pair instead of silently authorizing a different source.
      const signedPeer=Object.freeze({...peer})
      const effect=Object.freeze({
        db:binding.db,role:binding.role,ledgerId:binding.ledgerId,peerFingerprint:binding.peerFingerprint,
        daemonGeneration:binding.daemonGeneration,currentSigners:binding.currentSigners,currentWire:binding.currentWire,
        currentAnchor:binding.currentAnchor,currentMainSendClaim:binding.currentMainSendClaim
      })
      const reservationAuthority=reservation.authority
      const reserved=Object.freeze({
        db:reservation.db,ledgerId:reservation.ledgerId,peerFingerprint:reservation.peerFingerprint,
        daemonGeneration:reservation.daemonGeneration,currentSigner:reservationAuthority.currentSigner,
        currentGrantWire:reservationAuthority.currentGrantWire,currentMainFenceAnchor:reservationAuthority.currentMainFenceAnchor
      })
      const sameRecord=()=>con.peer===peer&&con.binding===binding&&con.reservation===reservation&&
        con.reservationEpoch===reservationEpoch&&con.native===native&&con.current===checkRecord&&
        peer.clientId===signedPeer.clientId&&peer.connectionGeneration===signedPeer.connectionGeneration&&
        peer.launchNonce===signedPeer.launchNonce&&binding.db===effect.db&&binding.role===effect.role&&
        binding.ledgerId===effect.ledgerId&&binding.peerFingerprint===effect.peerFingerprint&&
        binding.daemonGeneration===effect.daemonGeneration&&binding.currentSigners===effect.currentSigners&&
        binding.currentWire===effect.currentWire&&binding.currentAnchor===effect.currentAnchor&&
        binding.currentMainSendClaim===effect.currentMainSendClaim&&
        reservation.db===reserved.db&&reservation.ledgerId===reserved.ledgerId&&
        reservation.peerFingerprint===reserved.peerFingerprint&&reservation.daemonGeneration===reserved.daemonGeneration&&
        reservation.authority===reservationAuthority&&reservationAuthority.currentSigner===reserved.currentSigner&&
        reservationAuthority.currentGrantWire===reserved.currentGrantWire&&reservationAuthority.currentMainFenceAnchor===reserved.currentMainFenceAnchor&&
        native.providerId===providerId&&native.isCurrent===isNativeCurrent&&
        native.currentNativeEnrollment===readNativeEnrollment&&native.currentNativeGrant===readNativeGrant
      const current=()=>{
        if(retired.has(con))return false
        try {
          const allowed=sourceCurrent()&&resolve.call(source,control,stream,clientId)===con&&sameRecord()&&
            checkRecord.call(con)===true&&sourceCurrent()&&sameRecord()
          if(!allowed)retired.add(con)
          return allowed
        }catch{retired.add(con);return false}
      }
      const provider=createRegisteredRustOriginalStopProvider(host,native)
      if(!provider||!current()){retired.add(con);return null}
      const composed=Object.freeze({peer,binding,reservation,reservationEpoch,provider,current})
      const registration=Object.freeze({record:con,control,stream,clientId,connection:composed})
      bound.set(con,registration)
      controls.set(control,registration)
      return composed
    }catch{retire(previous);return null}
  }})
}
