import type {DaemonClient} from '../../../../daemon/transport/client/daemon-client'
import {dispatchOriginalDaemonStop} from '../../../../daemon/transport/client/daemon-original-stop-client'
import type {EffectGrantBinding,EffectPeer} from '../../../../daemon/server/daemon-original-stop-effect-contract'
import type {NativeStopFenceHost} from './native-worker-stop-fence'
import {readMainDaemonStopAnchor} from './native-worker-stop-main-anchor'

// Dedicated product composition, NOT a CLI surface or a lease retained from an async web reply.
export interface MainOriginalStopOwner {
  readonly runtime:Parameters<typeof readMainDaemonStopAnchor>[4]
  readonly stopFence:NativeStopFenceHost
  readonly stopFenceEpoch:number
  readonly client:DaemonClient
  readonly sender:Omit<EffectGrantBinding,'currentAnchor'>
  // Validates the independently registered owner, declared caller and release identity for the
  // exact daemon client. A socket hello and matching local account are not an enrollment.
  currentPair(client:DaemonClient,peer:EffectPeer):boolean
}
export async function callOriginalWorkerStop(owner:MainOriginalStopOwner|undefined,input:unknown,epoch:number,mode:'send'|'read'){
  const unknown=Object.freeze({state:'unknown',physicalOutcome:'unknown'})
  try{
    if(!owner||owner.sender.role!=='main')return unknown
    const {runtime,stopFence,stopFenceEpoch,client,sender}=owner,db=sender.db
    const current=()=>owner.runtime===runtime&&owner.stopFence===stopFence&&owner.stopFenceEpoch===stopFenceEpoch&&owner.sender===sender&&
      owner.client===client&&sender.db===db&&runtime.getExistingOrchestrationDb()===stopFence.db&&runtime.getRuntimeId()===stopFence.runtimeId
    if(!current())return unknown
    const binding:EffectGrantBinding=Object.freeze({role:'main',db,ledgerId:sender.ledgerId,peerFingerprint:sender.peerFingerprint,
      daemonGeneration:sender.daemonGeneration,currentSigners:(peer:EffectPeer)=>current()&&owner.currentPair(client,peer)?sender.currentSigners(peer):null,
      currentWire:(i:Parameters<EffectGrantBinding['currentWire']>[0],peer:EffectPeer)=>current()&&owner.currentPair(client,peer)?sender.currentWire(i,peer):null,
      signMainSendWitness:(bytes:Uint8Array)=>current()?sender.signMainSendWitness?.(bytes)??null:null,
      currentAnchor:(i:Parameters<EffectGrantBinding['currentAnchor']>[0],t:Parameters<EffectGrantBinding['currentAnchor']>[1])=>
        readMainDaemonStopAnchor(stopFence,i,stopFenceEpoch,t,runtime,current)})
    return await dispatchOriginalDaemonStop(client,binding,input,epoch,mode,current)
  }catch{return unknown}
}
