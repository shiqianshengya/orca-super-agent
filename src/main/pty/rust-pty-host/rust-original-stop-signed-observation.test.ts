import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {expect,it,vi} from 'vitest'
import {canonicalRunV2 as canon} from '../../runtime/orchestration/db/runs/super-agent-native-run-create'
import {canonicalRunV2 as pureCanon} from '../../runtime/orchestration/db/runs/native-run-v2-canonical-wire'
import {RustPtyHandle} from './rust-pty-handle'
import {originalStopWireSnapshot} from './rust-pty-wire'
import {OWNED_JOB_OBSERVATION_DOMAIN,verifySignedOwnedJobObservation,type NativeOwnedJobObservationTrust} from './rust-original-stop-signed-observation'

it('uses the exact original canonical function without importing the Run DB into PTY wire code',()=>{
 expect(pureCanon).toBe(canon)
 expect(pureCanon({z:[true,null,7],a:{b:'中文',a:'x'}})).toBe('{"a":{"a":"x","b":"中文"},"z":[true,null,7]}')
 for(const bad of [-0,NaN,1.5,Array(1),Object.create(null),{get x(){return 'not data'}}]){
  expect(()=>pureCanon(bad)).toThrow('super-agent native run creation denied')
 }
})

function fixture(){
 const keys=generateKeyPairSync('ed25519'),publicKeyDer=keys.publicKey.export({type:'spki',format:'der'}),
   pin=createHash('sha256').update(publicKeyDer).digest('hex'),now=Date.now(),
   observerPin='a'.repeat(64),senderPin='b'.repeat(64),q='c'.repeat(64),original='d'.repeat(64)
 const identity={ptyId:19,rootPid:24,rootCreationTimeTicks:'134438000000000000'}
 const target={pin:{...identity,hostId:'host',hostGeneration:'original-host',daemonGeneration:'daemon',daemonSessionId:'session',
    runtimeId:'runtime',processIncarnation:'session:inc'},requestSha256:q,nativeId:'stop-original',operationId:'op-original',
    dispatchKey:'dispatch',targetSha256:q,daemonEntrySha256:q,grantSha256:q,mainFenceSha256:q,providerId:q,
    daemonPeerFingerprint:q,queueScope:'queue',receiverId:'receiver',receiverLedgerId:'receiver_ledger',senderLedgerId:'sender_ledger'}
 const read={epoch:5,expiresAtMs:now+60_000,issuedAtMs:now-1000,ledgerId:'native-ledger',originalSendSha256:original,
   scope:'one-owned-windows-job-no-helpers/v1',signerPin:observerPin,target}
 const payload={jobObservation:{identity:{rootPid:identity.rootPid,rootCreationTimeTicks:identity.rootCreationTimeTicks},
    rootExitCode:0x4f524341,before:{totalProcesses:2,activeProcesses:2,totalTerminatedProcesses:0},
    after:{totalProcesses:2,activeProcesses:0,totalTerminatedProcesses:0}},
    ledgerId:read.ledgerId,observedAtMs:now-100,originalSendSha256:original,scope:read.scope,signerEpoch:7,signerPin:pin,target}
 const raw=(x:unknown=payload,domain=OWNED_JOB_OBSERVATION_DOMAIN)=>{const b=Buffer.from(canon(x));return {
   state:'unknown',physicalOutcome:'owned-job-empty-signed-observation',requestSha256:q,originalSendSha256:original,
   signedObservation:{signedHex:b.toString('hex'),signatureHex:sign(null,Buffer.concat([Buffer.from(domain+'\0'),b]),keys.privateKey).toString('hex')}
 }}
 const auth={target:identity,requestSHA256:q,grant:{signedHex:Buffer.from(canon(read)).toString('hex'),signatureHex:'01'.repeat(64)},current:()=>true}
 const snapshot=originalStopWireSnapshot(auth,identity,'read')!
 const approved={pin,epoch:7,publicKeyDer,notBeforeMs:now-1000,notAfterMs:now+1000,senderPin,observerPin}
 const trust={current:()=>true,approvedSigner:()=>approved} satisfies NativeOwnedJobObservationTrust
 return {identity,auth,snapshot,raw,payload,trust,approved}
}
it('verifies independent old receipt signer and exact signed original physical facts without applied/retry',()=>{
 const z=fixture(),valid=z.raw(),v=verifySignedOwnedJobObservation(valid,z.snapshot,z.identity,z.trust)
 expect(v).toEqual(valid)
 const badScope=z.raw({...z.payload,scope:'all-workers'})
 const badTarget=z.raw({...z.payload,target:{...z.payload.target,operationId:'other'}})
 const badCode=z.raw({...z.payload,jobObservation:{...z.payload.jobObservation,rootExitCode:1}})
 const badProof=z.raw({...z.payload,jobObservation:{...z.payload.jobObservation,after:{totalProcesses:2,activeProcesses:1,totalTerminatedProcesses:0}}})
 const badDomain=z.raw(z.payload,'orca.native-original-stop/read/v1')
 const badTime=z.raw({...z.payload,observedAtMs:Date.now()+100000})
 const badRaw={...valid,signedObservation:{...valid.signedObservation,signatureHex:'00'.repeat(64)}}
 for(const item of [badScope,badTarget,badCode,badProof,badDomain,badTime,badRaw])expect(verifySignedOwnedJobObservation(item,z.snapshot,z.identity,z.trust)).toBeNull()
 expect(verifySignedOwnedJobObservation(valid,z.snapshot,z.identity,{...z.trust,current:()=>false})).toBeNull()
 expect(verifySignedOwnedJobObservation(valid,z.snapshot,z.identity,{...z.trust,approvedSigner:()=>null})).toBeNull()
 expect(verifySignedOwnedJobObservation(valid,z.snapshot,z.identity,{...z.trust,approvedSigner:()=>({...z.approved,senderPin:z.approved.pin})})).toBeNull()
 expect(verifySignedOwnedJobObservation(valid,z.snapshot,z.identity,{...z.trust,approvedSigner:()=>({...z.approved,epoch:8})})).toBeNull()
 let n=0
 expect(verifySignedOwnedJobObservation(valid,z.snapshot,z.identity,{...z.trust,approvedSigner:()=> (++n===1?z.approved:{...z.approved,notAfterMs:z.approved.notAfterMs+1})})).toBeNull()
})
it('an in-flight independently signed READ may expire before final physical fact verification',()=>{
 const z=fixture(),reply=z.raw(),read=JSON.parse(Buffer.from(z.auth.grant.signedHex,'hex').toString('utf8'))
 const now=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(read.expiresAtMs)
 try{
   expect(verifySignedOwnedJobObservation(reply,z.snapshot,z.identity,z.trust)).toBeNull()
   clock.mockReturnValue(now)
   let n=0
   const late={...z.trust,approvedSigner:()=>{if(++n===2)clock.mockReturnValue(read.expiresAtMs);return z.approved}}
   expect(verifySignedOwnedJobObservation(reply,z.snapshot,z.identity,late)).toBeNull()
 }finally{clock.mockRestore()}
})
it('owned handle signed observation method only reads the native lane; timeout and missing authorization never send',async()=>{
 const z=fixture(),transport={isClosed:vi.fn(()=>false),isCurrentOriginalHandle:vi.fn(()=>true),ownsHistoricalOriginalHandle:vi.fn(()=>true),
    writePty:vi.fn(),fencedWritePty:vi.fn(),sendControl:vi.fn(),unregisterHandle:vi.fn(),
    callControl:vi.fn(async (_c:Record<string,unknown>):Promise<unknown>=>z.raw())}
 const h=new RustPtyHandle({handleId:z.identity.ptyId,pid:z.identity.rootPid,cols:80,rows:25,shellPath:'fixture',
   hasJob:true,rootCreationTimeTicks:z.identity.rootCreationTimeTicks,transport})
 if(process.platform==='win32'){
  expect(await h.readSignedOriginalWorkerStop(z.auth,z.trust)).toEqual(z.raw())
  expect(transport.callControl).toHaveBeenCalledExactlyOnceWith({op:'originalWorkerStopSignedObservationReadV1',grant:z.auth.grant})
  transport.callControl.mockRejectedValueOnce(Error('lost read response'))
  expect(await h.readSignedOriginalWorkerStop(z.auth,z.trust)).toBeNull()
  expect(transport.callControl).toHaveBeenCalledTimes(2)
 }else expect(await h.readSignedOriginalWorkerStop(z.auth,z.trust)).toBeNull()
 expect(transport.sendControl).not.toHaveBeenCalled()
})
