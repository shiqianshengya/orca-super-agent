import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { types } from 'node:util'
import { canonicalHash, exact, isHash, validBinding, type Binding } from '../scope.mjs'
import { originalEpoch, CommonEpochReader, type CommonEpoch } from '../common-epoch.mjs'
import { LocalMailbox } from '../local-mailbox.mjs'
import ports, { type Intent } from '../ports.cjs'
import type { Packet } from '../delivery.mjs'

// Original-private-pipe/1 is a transport continuity proof ONLY. The ephemeral
// key is delivered on the already owned original pipe, NOT a role credential.
// Neither this module nor a wire request can enroll an owner, grant or epoch.
const protocol='orca-live-owned-pipe/1',maxBytes=32_768,maxFrame=45_000
const hash=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const hex32=()=>randomBytes(32).toString('hex')
function syncTrue(value:unknown):boolean{if(types.isPromise(value)){void value.catch(()=>{});return false}return value===true}
function originalDeadline(expiresAt:number):()=>boolean{const mono=performance.now(),wall=Date.now();const end=mono+Math.max(0,expiresAt-wall);return ()=>{const now=Date.now();return Number.isSafeInteger(wall)&&wall>=0&&Number.isSafeInteger(now)&&now>=0&&Number.isSafeInteger(expiresAt)&&expiresAt>wall&&now<expiresAt&&performance.now()<end}}
const mac=(key:Buffer,parts:readonly string[])=>createHmac('sha256',key).update(parts.join('|'),'ascii').digest('hex')
const sameMac=(a:unknown,b:string)=>hash(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))
const uint=(v:unknown):v is string=>typeof v==='string'&&/^[1-9]\d{0,9}$/.test(v)&&Number(v)<=0xffffffff
function decode(v:string):Buffer|null {
  if(!v||v.length>Math.ceil(maxBytes/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(v))return null
  const b=Buffer.from(v,'base64')
  return b.length<=maxBytes&&b.toString('base64')===v?b:null
}
type Receiver=(body:Uint8Array)=>Uint8Array|null
export type IndependentOriginalPipeAuthority=Readonly<{
  scope:string;epochSHA256:string;current:()=>boolean;receive:Receiver;onRetired?:()=>void
}>
export type OriginalPipeChild=Readonly<{close():void;ready():boolean}>
/** Trusted embedding passes independent preexisting scope/epoch/receiver.
 * A caller possessing the ephemeral key cannot change scope, renew an
 * authority or install a receive handler. No socket, environment or CLI path.
 * The receiver must independently authorize the exact operation at its own
 * durable commit; the session only conveys authenticated frame bytes. */
const takenInputs=new WeakSet<Readable>(),takenOutputs=new WeakSet<Writable>()
export function bindOriginalOwnedPipe(input:Readable,output:Writable,authority:IndependentOriginalPipeAuthority):OriginalPipeChild|null{
  const scope=authority.scope,epoch=authority.epochSHA256,current=authority.current,receive=authority.receive,onRetired=authority.onRetired
  if(!hash(scope)||!hash(epoch)||typeof current!=='function'||typeof receive!=='function'||types.isAsyncFunction(current)||types.isAsyncFunction(receive)||
    takenInputs.has(input)||takenOutputs.has(output)||input.destroyed||output.destroyed)return null
  takenInputs.add(input);takenOutputs.add(output)
  let dead=false,observing=false,phase:'hello'|'ack'|'ready'='hello',busy=false,writing=false,sequence=0,buffer=Buffer.alloc(0),key:Buffer|undefined
  let parentNonce='',childNonce='',origin='',pid='',session=''
  const deadline=performance.now()+5000
  let timer:ReturnType<typeof setTimeout>|undefined
  const same=()=>authority.scope===scope&&authority.epochSHA256===epoch&&authority.current===current&&authority.receive===receive&&authority.onRetired===onRetired
  const live=()=>{
    if(observing){close();return false}
    if(dead||input.destroyed||input.readableEnded||output.destroyed||output.writableEnded||!same())return false
    observing=true
    try{return syncTrue(current())&&!dead&&same()&&!input.destroyed&&!input.readableEnded&&!output.destroyed&&!output.writableEnded}
    catch{return false}finally{observing=false}
  }
  const close=()=>{
    if(dead)return;dead=true;buffer=Buffer.alloc(0);key?.fill(0);key=undefined
    if(timer)clearTimeout(timer)
    input.off('data',data);input.off('end',close);input.off('close',close);input.off('error',close)
    output.off('finish',close);output.off('close',close);output.off('error',close)
    // The embedding owns the actual streams and their child lifetime. We
    // retire only our session, stop reads, never restart or write a second reply.
    input.pause();try{onRetired?.()}catch{}
  }
  if(!live()){close();return null}
  const transcript=(role:string)=>[protocol,role,scope,epoch,origin,pid,parentNonce,childNonce]
  function send(parts:readonly string[]){
    if(writing||!live()){close();return false}
    const line=parts.join('|')+'\n'
    if(line.length>maxFrame){close();return false}
    writing=true
    try{
      // One attempted write. Backpressure, callback failure or expiry are
      // unknown; consume before writing, no retry. The receiver receipt is
      // already committed by its own independent transactional API.
      const ok=output.write(line,'ascii',error=>{writing=false;if(error||!live())close()})
      if(!ok||!live()){close();return false}
      return true
    }catch{close();return false}
  }
  function frame(line:string){
    if(busy||writing||!live()||((phase!=='ready')&&performance.now()>=deadline)){close();return}
    busy=true
    try{
      const a=line.split('|')
      if(a[0]!==protocol){close();return}
      if(phase==='hello'){
        if(a.length!==8||a[1]!=='hello'||a[2]!==scope||a[3]!==epoch||!hash(a[4])||
            !uint(a[5])||Number(a[5])!==process.pid||!hash(a[6])||!hash(a[7])){close();return}
        origin=a[4];pid=a[5];parentNonce=a[6];key=Buffer.from(a[7],'hex');childNonce=hex32()
        phase='ack';send([protocol,'challenge',childNonce,mac(key,transcript('child-challenge'))]);return
      }
      if(phase==='ack'){
        if(!key||a.length!==3||a[1]!=='ack'||!sameMac(a[2],mac(key,transcript('parent-ack')))){close();return}
        session=mac(key,transcript('session'));phase='ready'
        if(timer)clearTimeout(timer)
        send([protocol,'ready',mac(key,transcript('child-ready'))]);return
      }
      if(!key||a.length!==5||a[1]!=='req'||!uint(a[2])||Number(a[2])!==sequence+1||typeof a[3]!=='string'||
          !sameMac(a[4],mac(key,[protocol,session,'req',a[2],a[3]]))){close();return}
      const body=decode(a[3]);if(!body||!live()){close();return}
      sequence++ // one frame, never replayed even after an unknown result
      const result=receive(body);if(types.isPromise(result)){void result.catch(()=>{});close();return}
      if(!live()||!(result instanceof Uint8Array)||result.byteLength===0||result.byteLength>maxBytes){close();return}
      const encoded=Buffer.from(result).toString('base64')
      send([protocol,'res',String(sequence),encoded,mac(key,[protocol,session,'res',String(sequence),encoded])])
    }catch{close()}
    finally{busy=false}
  }
  function data(chunk:unknown){
    if(dead||!Buffer.isBuffer(chunk)){close();return}
    // Lock-step one frame. Do not process concatenated frames or unbounded text.
    if(chunk.length+buffer.length>maxFrame){close();return}
    if(chunk.some(x=>x!==10&&(x<32||x>126))){close();return}
    buffer=Buffer.concat([buffer,chunk]);const newline=buffer.indexOf(10)
    if(newline<0)return
    if(newline!==buffer.length-1){close();return}
    const line=buffer.subarray(0,newline).toString('ascii');buffer=Buffer.alloc(0);frame(line)
  }
  input.on('data',data);input.once('end',close);input.once('close',close);input.once('error',close)
  output.once('finish',close);output.once('close',close);output.once('error',close)
  timer=setTimeout(close,5000);timer.unref()
  return Object.freeze({close,ready:()=>phase==='ready'&&!writing&&live()})
}
export type ExistingMailboxEnrollment=Readonly<{
  path:string;binding:Binding;epoch:CommonEpoch
  /** Actual independent owner/transport registration AND per-intent authorization.
   * Must not derive these callbacks from the challenge or request contents. */
  current:()=>boolean
  // Synchronous original request validation only, no dispatcher or DB reentry.
  // Revocation must independently retire the SAME protected epoch before publication.
  authorize:(op:'capability'|'mutate'|'status',intent:Intent,packet:Packet)=>boolean
}>
/** Existing local cooperating receiver only. This adapter doesn't claim any
 * signed native terminal receipt and owns no parallel inbox/operation ledger.
 * Reuse the existing common-epoch and actual LocalMailbox SQLite transaction.
 * No registration authority is admitted over the private wire. */
export function bindExistingLocalMailboxPipe(input:Readable,output:Writable,source:ExistingMailboxEnrollment):OriginalPipeChild|null{
  if(!validBinding(source.binding)||typeof source.current!=='function'||typeof source.authorize!=='function'||types.isAsyncFunction(source.current)||types.isAsyncFunction(source.authorize))return null
  const binding=Object.freeze({...source.binding}),epoch=originalEpoch(source.epoch,binding),scope=canonicalHash(binding)
  const within=originalDeadline(epoch.expiresAt);const path=source.path,ownerCurrent=source.current,authorize=source.authorize,bindingRef=source.binding,epochRef=source.epoch
  let dead=false,checking=false,reader:CommonEpochReader|undefined,mail:LocalMailbox|undefined,transport:OriginalPipeChild|null=null
  let original:Readonly<{op:'capability'|'mutate'|'status';intent:Intent;packet:Packet}>|null=null
  const same=()=>source.path===path&&source.binding===bindingRef&&canonicalHash(bindingRef)===scope&&source.epoch===epochRef&&canonicalHash(epochRef)===canonicalHash(epoch)&&source.current===ownerCurrent&&source.authorize===authorize
  const current=()=>{
    if(dead||checking){dead=true;return false}
    checking=true
    const request=original
    try{
      if(within()&&same()&&syncTrue(ownerCurrent())&&!dead&&same()&&original===request&&
        (!request||syncTrue(authorize(request.op,request.intent,request.packet)))&&!dead&&original===request&&same()&&reader?.current()&&within())return true
    }catch{}finally{checking=false}
    dead=true;return false
  }
  const close=()=>{dead=true;transport?.close();const held=mail;mail=undefined;held?.close();const r=reader;reader=undefined;r?.close()}
  try{
    reader=new CommonEpochReader({path,epoch},binding)
    if(!current()){close();return null}
    mail=new LocalMailbox(path,binding,current,epoch)
    const authority=Object.freeze({scope,epochSHA256:canonicalHash(epoch),current,onRetired:close,receive:(data:Uint8Array)=>{
      if(!current()||!mail)return null
      try{
        // Bound by outer frame; exact request shape/canonical parser, no extra
        // grant fields, side effects or source callbacks supplied by wire.
        const text=new TextDecoder('utf-8',{fatal:true}).decode(data),wire:unknown=JSON.parse(text)
        if(!exact(wire,['op','intent','packet'])||!['capability','mutate','status'].includes(String(wire.op)))return null
        const op=wire.op as 'capability'|'mutate'|'status',intent=wire.intent as Intent,packet=wire.packet as Packet
        if(!ports.validIntent(intent)||!exact(packet,['kind','body'])||packet.kind!=='message.send')return null
        deepFreeze(wire)
        if(original)return null
        original=Object.freeze({op,intent,packet})
        try{
          if(!current())return null
          // LocalMailbox.matches calls this SAME bound current() before and
          // inside the actual existing receiving transaction. The final
          // common epoch SQL check remains decisive at commit. Independent
          // approval changes must still retire that epoch before publication.
          const saved=mail.receiveOnce(op,intent,packet)
          if(!current())return null // original commit may exist; never fabricate nonexecution
          return Buffer.from(JSON.stringify(saved.value),'utf8')
        }finally{original=null}
      }catch{return null}
    }})
    transport=bindOriginalOwnedPipe(input,output,authority)
    if(!transport){close();return null}
    // Physical stream loss retires session; already committed original remains.
    input.once('end',close);input.once('close',close);input.once('error',close)
    output.once('finish',close);output.once('close',close);output.once('error',close)
    return Object.freeze({close,ready:()=>!!transport?.ready()&&current()})
  }catch{close();return null}
}
function deepFreeze(v:unknown):void{
  if(v&&typeof v==='object'&&!Object.isFrozen(v)){for(const value of Object.values(v))deepFreeze(value);Object.freeze(v)}
}
export type OriginalNativeMailKey=Readonly<{runtimeId:string;queueScope:string;operationId:string;dispatchKey:string;requestSHA256:string}>
const nativeKeyFields=['runtimeId','queueScope','operationId','dispatchKey','requestSHA256'] as const
const keyValid=(v:unknown):v is OriginalNativeMailKey=>exact(v,nativeKeyFields)&&nativeKeyFields.slice(0,4).every(k=>typeof v[k]==='string'&&(v[k] as string).length>0&&(v[k] as string).length<=256&&!/[\x00-\x1f\x7f]/.test(v[k] as string))&&isHash(v.requestSHA256)
export type ExistingNativeObservationEnrollment=Readonly<{
  key:OriginalNativeMailKey;epochSHA256:string;expiresAt:number;current:()=>boolean
  // The REAL NativeOwnerMainIngress callback from the independently registered
  // owner-main runtime. This adapter never installs it or grants a new mail role.
  ingress:Readonly<{observeTerminalMailOriginal(key:OriginalNativeMailKey):unknown}>
}>
/** Authenticated diagnostic only. The original native ingress itself revalidates
 * its separate actual grants/common epoch and SQLite history. It cannot be called
 * for a new original key, write, prepare, take, acknowledge or effect via wire. */
export function bindExistingNativeMailObservationPipe(input:Readable,output:Writable,source:ExistingNativeObservationEnrollment):OriginalPipeChild|null{
  if(!keyValid(source.key)||!hash(source.epochSHA256)||typeof source.current!=='function'||typeof source.ingress?.observeTerminalMailOriginal!=='function'||types.isAsyncFunction(source.current)||types.isAsyncFunction(source.ingress.observeTerminalMailOriginal))return null
  const sourceKey=source.key,key=Object.freeze({...sourceKey}),scope=canonicalHash(key),epoch=source.epochSHA256,callback=source.current,ingress=source.ingress,observe=ingress.observeTerminalMailOriginal
  const expiresAt=source.expiresAt,within=originalDeadline(expiresAt);let retired=false
  const same=()=>source.expiresAt===expiresAt&&source.key===sourceKey&&canonicalHash(sourceKey)===scope&&source.epochSHA256===epoch&&source.current===callback&&source.ingress===ingress&&ingress.observeTerminalMailOriginal===observe
  const current=()=>{if(retired)return false;try{if(within()&&same()&&syncTrue(callback())&&same()&&within())return true}catch{}retired=true;return false}
  if(!current())return null
  return bindOriginalOwnedPipe(input,output,Object.freeze({scope,epochSHA256:epoch,current,onRetired:()=>{retired=true},receive:(body:Uint8Array)=>{
    if(!current())return null
    try{
      const request:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body))
      if(!exact(request,['op','key'])||request.op!=='observeTerminalMailOriginal'||!keyValid(request.key)||canonicalHash(request.key)!==scope)return null
      const result=observe.call(ingress,key);if(types.isPromise(result)){void result.catch(()=>{});return null}
      if(!current())return null
      // Native facts never imply V2 success. Preserve the exact diagnostic and
      // unknown-only fallback, never recast accepted/taken/ack as proof.
      if(exact(result,['state'])&&result.state==='unknown')return Buffer.from('{"state":"unknown"}')
      if(!exact(result,['state','native','messageId','accepted','taken','explicitAck'])||result.state!=='unknown'||result.native!=='local-terminal-mail-diagnostic'||
          typeof result.messageId!=='string'||result.messageId.length<1||result.messageId.length>256||
          typeof result.accepted!=='boolean'||typeof result.taken!=='boolean'||typeof result.explicitAck!=='boolean')return null
      return Buffer.from(JSON.stringify(result),'utf8')
    }catch{return null}
  }}))
}
