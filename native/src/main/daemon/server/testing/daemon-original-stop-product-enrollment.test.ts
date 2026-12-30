import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DaemonClient } from '../../transport/client/daemon-client'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { startDaemon } from '../daemon-main'
import { EFFECT_READ, EFFECT_SEND } from '../daemon-original-stop-effect-contract'
import { bindProductOriginalStopEnrollment, type ProductOriginalStopConnection, type ProductOriginalStopEnrollment } from '../daemon-original-stop-product-enrollment'
import { Socket } from 'node:net'
import { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import { TerminalHost } from '../../terminal-host/terminal-host'

it('observed retired product records cannot revive or transfer to another socket pair',()=>{
  const ownerDb=new OrchestrationDb(':memory:'),db=ownerDb.db
  const spawnSubprocess=vi.fn(():never=>{throw Error('No subprocess is allowed')})
  const host=new TerminalHost({spawnSubprocess})
  const control=new Socket(),stream=new Socket(),otherControl=new Socket(),otherStream=new Socket()
  const clientId=randomUUID(),ledgerId=randomUUID(),daemonGeneration=randomUUID(),peerFingerprint='a'.repeat(64)
  const sourcePin={db,ledgerId,daemonGeneration,peerFingerprint}
  let resolveCurrent=true,recordCurrent=true
  const createRecord=():ProductOriginalStopConnection=>({
    peer:{clientId,connectionGeneration:1,launchNonce:randomUUID()},
    binding:{...sourcePin,role:'daemon',currentSigners:()=>null,currentWire:()=>null,currentAnchor:()=>null},
    reservation:{...sourcePin,authority:{currentSigner:()=>null,currentGrantWire:()=>null,currentMainFenceAnchor:()=>null}},
    reservationEpoch:1,
    native:{providerId:'b'.repeat(64),isCurrent:()=>true,currentNativeEnrollment:()=>null,currentNativeGrant:()=>null},
    current:()=>recordCurrent
  })
  try{
    for(const kind of ['missing-source','not-current','other-socket']){
      const record=createRecord()
      const registry=bindProductOriginalStopEnrollment(host,{resolve:()=>resolveCurrent?record:null})!
      resolveCurrent=true;recordCurrent=true
      const original=registry.resolve(control,stream,clientId)
      expect(original).not.toBeNull()
      expect(registry.resolve(control,stream,clientId)).toBe(original)
      if(kind==='missing-source'){
        resolveCurrent=false
        expect(registry.resolve(control,stream,clientId)).toBeNull()
        resolveCurrent=true
      } else if(kind==='not-current'){
        recordCurrent=false
        expect(original?.current()).toBe(false)
        recordCurrent=true
      } else {
        expect(registry.resolve(otherControl,otherStream,clientId)).toBeNull()
      }
      expect(registry.resolve(control,stream,clientId)===null,kind).toBe(true)
      expect(original?.current(),kind).toBe(false)
      expect(registry.resolve(otherControl,otherStream,clientId)===null,kind).toBe(true)
    }
    // The same outer objects must not mask a replacement of an independently
    // authorized nested effect/reservation source, even if its return value
    // happens to be identical for this fixture.
    for(const kind of ['effect-method','reservation-authority','reservation-method']){
      const base=createRecord()
      const binding={...base.binding}
      const reservation={...base.reservation,authority:{...base.reservation.authority}}
      const record={...base,binding,reservation}
      const registry=bindProductOriginalStopEnrollment(host,{resolve:()=>record})!
      const original=registry.resolve(control,stream,clientId)
      expect(original).not.toBeNull()
      const oldWire=binding.currentWire,oldAuthority=reservation.authority,oldSigner=reservation.authority.currentSigner
      if(kind==='effect-method')binding.currentWire=()=>null
      else if(kind==='reservation-authority')reservation.authority={...oldAuthority}
      else reservation.authority.currentSigner=()=>null
      expect(original?.current(),kind).toBe(false)
      binding.currentWire=oldWire;reservation.authority=oldAuthority;reservation.authority.currentSigner=oldSigner
      expect(registry.resolve(control,stream,clientId)===null,kind).toBe(true)
    }
    // New independently resolved record on a new pair can be composed by the
    // SAME registry, but the actual signed route has no grant and the Rust
    // port cannot be reached. Old pair is never revived.
    const old=createRecord(),fresh=createRecord()
    let oldAvailable=true
    const registry=bindProductOriginalStopEnrollment(host,{resolve:socket=>socket===control?(oldAvailable?old:null):fresh})!
    expect(registry.resolve(control,stream,clientId)).not.toBeNull()
    oldAvailable=false
    expect(registry.resolve(control,stream,clientId)===null).toBe(true)
    oldAvailable=true
    expect(registry.resolve(control,stream,clientId)===null).toBe(true)
    expect(registry.resolve(otherControl,otherStream,clientId)).not.toBeNull()
    expect(spawnSubprocess).not.toHaveBeenCalled()
  }finally{control.destroy();stream.destroy();otherControl.destroy();otherStream.destroy();ownerDb.close()}
})

it('actual daemon startup passes an explicit product registry to its own authenticated pair, not arbitrary wire authority', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'orca-product-enrollment-'))
  const socketPath=getDaemonSocketPath(dir),tokenPath=join(dir,'test.token'),launchNonce=randomUUID()
  // An independently authorized registry is still missing: this test resolver
  // can observe its actual isolated pair but cannot approve one or issue effects.
  const resolve=vi.fn<ProductOriginalStopEnrollment['resolve']>(()=>null)
  const spawnSubprocess=vi.fn(():never=>{throw Error('No subprocess is allowed')})
  const daemon=await startDaemon({socketPath,tokenPath,launchNonce,spawnSubprocess,
    hostTerminalLedgerDir:join(dir,'terminals'),originalStopProductEnrollment:{resolve}})
  const client=new DaemonClient({socketPath,tokenPath})
  try{
    await client.ensureConnected()
    expect(client.isConnected()).toBe(true)
    expect(client.getDaemonIdentity()?.launchNonce).toBe(launchNonce)
    expect(resolve).not.toHaveBeenCalled()
    const payload={clientId:client.clientId,launchNonce,operationId:'not-enrolled',sessionId:'no-session'}
    const unknown={state:'unknown',physicalOutcome:'unknown'}
    expect(await client.request(EFFECT_SEND,payload)).toStrictEqual(unknown)
    expect(resolve).toHaveBeenCalledTimes(1)
    const [control,stream,clientId]=resolve.mock.calls[0]
    expect(control).not.toBe(stream)
    expect(clientId).toBe(client.clientId)
    expect(await client.request(EFFECT_READ,payload)).toStrictEqual(unknown)
    expect(resolve).toHaveBeenCalledTimes(2)
    expect(resolve.mock.calls[1][0]).toBe(control)
    expect(resolve.mock.calls[1][1]).toBe(stream)
    expect(spawnSubprocess).not.toHaveBeenCalled()
  }finally{
    client.disconnect()
    try {await daemon.shutdown()}finally{rmSync(dir,{recursive:true,force:true})}
  }
})
