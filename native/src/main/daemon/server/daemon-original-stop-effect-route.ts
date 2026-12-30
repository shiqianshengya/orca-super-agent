import type {Socket} from 'node:net'
import type {TerminalHost} from '../terminal-host/terminal-host'
import {currentOriginalStopReservation,type DaemonOriginalStopBinding} from '../terminal-host/daemon-original-stop-receiver'
import {type EffectGrantBinding,type EffectPeer,type VerifiedEffect,EFFECT_SEND,EFFECT_READ,
  checkEffectGrant,checkCommittedSendWitness,parseEffectRequest,sameEffect,claimEffectExecution,hasOriginalEffectClaim} from './daemon-original-stop-effect-contract'
import {encodeNdjson} from '../../../shared/json-stream/main-process-ndjson-framer'
import {NOTIFY_PREFIX} from '../protocol/daemon-rpc-contract'

export interface RegisteredOriginalStopProvider {
  // The approved product registers the digest of a driver with a durable original entrypoint,
  // physical-time grant checks and exact Session/descendant evidence. No stock driver qualifies.
  readonly providerId:string
  isCurrent(v:VerifiedEffect):boolean
  // Not legacy kill/killFenced/stopAndWait/terminateJob. No recovery or retry permission;
  // the driver must consume this original at most once and guard every actual effect.
  issueOriginal(v:VerifiedEffect,stillAuthorized:()=>boolean):Promise<void>
}
export interface OriginalEffectConnection {
  readonly peer:EffectPeer
  readonly binding:EffectGrantBinding
  readonly reservation:DaemonOriginalStopBinding
  readonly reservationEpoch:number
  readonly provider:RegisteredOriginalStopProvider
  current():boolean
}
export interface OriginalStopEffectEnrollment {
  // Independently enrolled binding for this *exact* control+stream pair. No wire keys/paths.
  resolve(control:Socket,stream:Socket,clientId:string):OriginalEffectConnection|null
}
type CurrentPair={controlSocket:Socket;streamSocket:Socket|null;authenticatedPairEstablished:boolean}
type PrivateRequest={id:string;type:string;payload?:unknown}
const unknown=Object.freeze({state:'unknown',physicalOutcome:'unknown'})
export async function routeOriginalDaemonEffect(host:Pick<TerminalHost,'receiveOriginalWorkerStop'|'matchesLiveOriginalStopTarget'>,
  enrollment:OriginalStopEffectEnrollment|undefined,nonce:string|null,clientId:string,socket:Socket,
  readPair:()=>CurrentPair|undefined,request:PrivateRequest,serverAcceptsWork:()=>boolean):Promise<void> {
  if(request.type!==EFFECT_SEND&&request.type!==EFFECT_READ)return
  // Never process detached notify commands. The fixed unknown contains no protected info.
  if(request.id.startsWith(NOTIFY_PREFIX)||request.id.length>256)return
  let sent=false
  const answer=(result:object)=>{if(!sent&&!socket.destroyed){sent=true;socket.write(encodeNdjson({id:request.id,ok:true,payload:result}))}}
  try{
    const pair=readPair(),stream=pair?.streamSocket
    if(!serverAcceptsWork()||!enrollment||!nonce||!pair?.authenticatedPairEstablished||pair.controlSocket!==socket||!stream||stream.destroyed){answer(unknown);return}
    const con=enrollment.resolve(socket,stream,clientId)
    if(!con||!con.peer||con.binding.role!=='daemon'||con.peer.clientId!==clientId||con.peer.launchNonce!==nonce||
      con.binding.db!==con.reservation.db||con.binding.peerFingerprint!==con.reservation.peerFingerprint||
      con.binding.daemonGeneration!==con.reservation.daemonGeneration||con.binding.ledgerId!==con.reservation.ledgerId){answer(unknown);return}
    const {binding,peer,provider,reservation,reservationEpoch}=con,db=binding.db
    const current=()=>{
      const now=readPair()
      return serverAcceptsWork()&&!!now?.authenticatedPairEstablished&&!socket.destroyed&&!stream.destroyed&&now.controlSocket===socket&&now.streamSocket===stream&&
        enrollment.resolve(socket,stream,clientId)===con&&con.binding===binding&&binding.db===db&&con.provider===provider&&con.peer===peer&&
        con.reservation===reservation&&reservation.db===db&&con.reservationEpoch===reservationEpoch&&con.current()
    }
    const mode=request.type===EFFECT_SEND?'send':'read',q=parseEffectRequest(request.payload,mode)
    if(!q||!current()){answer(unknown);return}
    const v=checkEffectGrant(binding,q.intent,q.epoch,peer)
    if(!v||v.wire!==q.wire||!provider||provider.providerId!==v.providerId){answer(unknown);return}
    const fresh=()=>current()&&sameEffect(v,checkEffectGrant(binding,v.i,v.epoch,peer))&&provider.providerId===v.providerId&&provider.isCurrent(v)&&current()
    if(!fresh()||(mode==='send'&&!checkCommittedSendWitness(binding,v,q.sendClaim))){answer(unknown);return}
    // Reads are observation-only. Never call a missing admission as a consequence of a read.
    if(mode==='send'&&!hasOriginalEffectClaim(db,v)){
      const authorized=()=>fresh()&&checkCommittedSendWitness(binding,v,q.sendClaim)&&current()&&host.matchesLiveOriginalStopTarget(v.daemonGeneration,v.t)
      const checkEntry=()=>authorized()&&currentOriginalStopReservation(reservation,v.i,reservationEpoch,v.t,current)&&authorized()
      if(!authorized()){answer(unknown);return}
      const entry=host.receiveOriginalWorkerStop(reservation,v.i,reservationEpoch,true,current)
      if(!('daemonEntry' in entry)||entry.daemonEntry!=='original-slot-reserved'||!checkEntry()||
        !claimEffectExecution(db,v,checkEntry)||!checkEntry()){answer(unknown);return}
      // Only a non-wire, separately qualified product executor reaches this point. Even if the
      // await loses its acknowledgement, no future send can call the executor again.
      // The approved driver must check at the instant of EACH deferred effect using this
      // same daemon owner as well as the current main/peer authorization. A replaced Session,
      // new creation or competing teardown is never the originally authorized standalone stop.
      // No provider-own teardown is exempt: until separately fenced, even that stays unknown.
      const beforePhysicalEffect=()=>hasOriginalEffectClaim(db,v)&&checkEntry()&&hasOriginalEffectClaim(db,v)&&current()
      if(!beforePhysicalEffect()){answer(unknown);return}
      await provider.issueOriginal(v,beforePhysicalEffect)
    }
    if(!fresh()||!hasOriginalEffectClaim(db,v)||!current()){answer(unknown);return}
    // A durable handoff is NOT proof that any physical effect occurred. Atomic reply to the
    // exact authorized socket in this synchronous turn; don't hand response bytes to old peers.
    answer({state:'unknown',physicalOutcome:'unknown',daemonEntry:'effect-handoff-recorded',requestSHA256:v.i.requestSHA256})
  }catch{answer(unknown)}
}
