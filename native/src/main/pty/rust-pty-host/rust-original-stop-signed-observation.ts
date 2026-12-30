import {createHash,createPublicKey,verify} from 'node:crypto'
import {canonicalRunV2 as canon} from '../../runtime/orchestration/db/runs/native-run-v2-canonical-wire'
import {exactOwnedJobObservation,isRecord,type RustOriginalStopIdentity,type originalStopWireSnapshot} from './rust-pty-wire'

export const OWNED_JOB_OBSERVATION_DOMAIN='orca.native-original-stop/owned-job-observation/v1'
type Snapshot=NonNullable<ReturnType<typeof originalStopWireSnapshot>>
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const pos=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
function canonicalWire(s:string,max:number):string{
  if(typeof s!=='string'||s.length===0||s.length>2*max||s.length%2!==0||!/^[a-f0-9]+$/.test(s))throw Error('invalid canonical hex')
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(s,'hex'))
}
function exact(data:unknown,keys:string):data is Record<string,unknown>{
  return isRecord(data)&&Object.keys(data).sort().join(',')===keys
}
export type ApprovedOwnedJobObservationSigner=Readonly<{
  pin:string;epoch:number;publicKeyDer:Uint8Array;notBeforeMs:number;notAfterMs:number
  // Independent already approved role pins, not received from the observation envelope.
  senderPin:string;observerPin:string
}>
export interface NativeOwnedJobObservationTrust {
  current():boolean
  // Independently qualified original historical receipt signer. This registration source must be
  // current for the exact original, even when the historical signing key is no longer active.
  approvedSigner(pin:string,epoch:number,observedAtMs:number,originalSendSha256:string,canonicalTarget:string):ApprovedOwnedJobObservationSigner|null
}
export type SignedOwnedJobObservation=Readonly<{
  state:'unknown';physicalOutcome:'owned-job-empty-signed-observation'
  requestSha256:string;originalSendSha256:string
  signedObservation:Readonly<{signedHex:string;signatureHex:string}>
}>
function approvedSnapshot(v:ApprovedOwnedJobObservationSigner|null,observed:number,expectedPin:string,epoch:number,observerPin:string){
  if(!v||v.pin!==expectedPin||v.epoch!==epoch||!hex(v.pin)||!hex(v.senderPin)||!hex(v.observerPin)||
     v.observerPin!==observerPin||new Set([v.pin,v.senderPin,v.observerPin]).size!==3||
     !(v.publicKeyDer instanceof Uint8Array)||!pos(v.notBeforeMs)||!pos(v.notAfterMs)||
     v.notBeforeMs>observed||observed>=v.notAfterMs)return null
  const der=Buffer.from(v.publicKeyDer)
  if(der.length!==44||sha(der)!==v.pin)return null
  return {pin:v.pin,epoch:v.epoch,publicKeyDer:der.toString('hex'),notBeforeMs:v.notBeforeMs,notAfterMs:v.notAfterMs,
    senderPin:v.senderPin,observerPin:v.observerPin}
}
function currentReadGrant(read:unknown,now:number):read is Record<string,unknown>{
  return exact(read,'epoch,expiresAtMs,issuedAtMs,ledgerId,originalSendSha256,scope,signerPin,target')&&
    read.scope==='one-owned-windows-job-no-helpers/v1'&&pos(now)&&pos(read.epoch)&&pos(read.issuedAtMs)&&pos(read.expiresAtMs)&&
    read.issuedAtMs<=now&&now<read.expiresAtMs&&read.expiresAtMs-read.issuedAtMs<=86400000
}
export function signedHistoricalReadStillCurrent(snapshot:Snapshot):boolean{
  try{
    const raw=canonicalWire(snapshot.grant.signedHex,32768),read=JSON.parse(raw)
    return canon(read)===raw&&currentReadGrant(read,Date.now())
  }catch{return false}
}
export function verifySignedOwnedJobObservation(raw:unknown,snapshot:Snapshot,identity:RustOriginalStopIdentity,
  trust:NativeOwnedJobObservationTrust):SignedOwnedJobObservation|null{
  try{
    if(!trust.current()||!snapshot.originalSendSHA256||!exact(raw,'originalSendSha256,physicalOutcome,requestSha256,signedObservation,state')||
      raw.state!=='unknown'||raw.physicalOutcome!=='owned-job-empty-signed-observation'||raw.requestSha256!==snapshot.requestSHA256||
      raw.originalSendSha256!==snapshot.originalSendSHA256||!exact(raw.signedObservation,'signatureHex,signedHex'))return null
    const {signedHex,signatureHex}=raw.signedObservation
    if(typeof signedHex!=='string'||! /^(?:[0-9a-f]{2}){1,32768}$/.test(signedHex)||
      typeof signatureHex!=='string'||!/^[0-9a-f]{128}$/.test(signatureHex))return null
    const signed=canonicalWire(signedHex,32768),p=JSON.parse(signed)
    const readBytes=canonicalWire(snapshot.grant.signedHex,32768),read=JSON.parse(readBytes),now=Date.now()
    if(canon(read)!==readBytes||!currentReadGrant(read,now)||!hex(read.signerPin)||read.originalSendSha256!==snapshot.originalSendSHA256||
      !isRecord(read.target)||read.target.requestSha256!==snapshot.requestSHA256||
      !isRecord(read.target.pin)||read.target.pin.ptyId!==identity.ptyId||read.target.pin.rootPid!==identity.rootPid||
      read.target.pin.rootCreationTimeTicks!==identity.rootCreationTimeTicks||
      !exact(p,'jobObservation,ledgerId,observedAtMs,originalSendSha256,scope,signerEpoch,signerPin,target')||
      canon(p)!==signed||p.scope!=='one-owned-windows-job-no-helpers/v1'||p.ledgerId!==read.ledgerId||
      p.originalSendSha256!==snapshot.originalSendSHA256||!isRecord(p.target)||canon(p.target)!==canon(read.target)||
      !hex(p.signerPin)||!pos(p.signerEpoch)||!pos(p.observedAtMs)||p.observedAtMs>now||
      !exactOwnedJobObservation(p.jobObservation,identity))return null
    const target=canon(read.target),receiptPin=p.signerPin,epoch=p.signerEpoch,observed=p.observedAtMs
    const original=snapshot.originalSendSHA256
    const signer=()=>approvedSnapshot(trust.approvedSigner(receiptPin,epoch,observed,original,target),observed,receiptPin,epoch,read.signerPin as string)
    const key=signer();if(!key||!trust.current())return null
    const der=Buffer.from(key.publicKeyDer,'hex'),pub=createPublicKey({key:der,format:'der',type:'spki'})
    if(pub.asymmetricKeyType!=='ed25519'||!pub.export({format:'der',type:'spki'}).equals(der)||
      !verify(null,Buffer.concat([Buffer.from(OWNED_JOB_OBSERVATION_DOMAIN+'\0'),Buffer.from(signedHex,'hex')]),pub,Buffer.from(signatureHex,'hex')))return null
    const after=signer()
    if(!after||canon(after)!==canon(key)||!trust.current()||!currentReadGrant(read,Date.now()))return null
    // A real signed fact remains merely the owned Job observation; caller must not infer the
    // Worker/Helper terminal state or retry permission from it.
    return Object.freeze({state:'unknown',physicalOutcome:'owned-job-empty-signed-observation',
      requestSha256:snapshot.requestSHA256,originalSendSha256:original,
      signedObservation:Object.freeze({signedHex,signatureHex})})
  }catch{return null}
}
