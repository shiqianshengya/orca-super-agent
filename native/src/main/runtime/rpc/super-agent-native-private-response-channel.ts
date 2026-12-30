import { createHash } from 'node:crypto'
import { types } from 'node:util'
import { isSuperAgentHostOnlyMethod } from './super-agent-host-only-methods'
import type { AuthenticatedNativeResponseSink, NativeResponseBinding, NativeResponseEnqueueBinding } from './super-agent-native-response-enqueue'

/**
 * Capability of one independently authenticated, already enrolled transport.
 * The holder must prove the original process/connection and current signed
 * request, and own a synchronous one-shot enqueue on THAT connection.
 * This interface neither authenticates the process nor enrolls a role.
 * No stock, renderer, CLI, env, config or public RPC source creates it.
 */
export interface NativeOwnerMainPrivateTransport {
  readonly callerFingerprint: string
  readonly connectionIdentity: string
  /** Synchronous trusted observations, no grant DB access or dispatcher re-entry. */
  isConnectionCurrent(): boolean
  isRequestCurrent(binding: NativeResponseBinding): boolean
  /** True = local transport enqueue only, not delivery or receiver effect.
   * Must be synchronous and revalidate original identity/request at actual
   * handoff, including the original UTC notAfter AND the supplementary
   * same-process monotonicNotAfterNanos at that actual enqueue edge. The
   * monotonic value only tightens expiry and must never be sent as wire
   * authorization. No callback into the dispatcher, no retransmission.
   * False/throw means unknown. */
  enqueueOriginalOnce(binding: NativeResponseBinding & {readonly responseSHA256:string;readonly notAfter:number;readonly monotonicNotAfterNanos:bigint},
    bytes: Uint8Array): boolean
}

type Extended = Readonly<NativeResponseBinding & {responseSHA256:string;notAfter:number}>
type Dispatch = (wire:string,binding:NativeResponseBinding,sink:AuthenticatedNativeResponseSink)=>boolean
type Pending = {binding:Extended;bytes:Buffer;monotonicNotAfterNanos:bigint}
const MAX_WIRE_BYTES = 1024*1024
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
function ownRecord(value:unknown,keys:readonly string[]):Record<string,unknown>|null {
  if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype||
    Reflect.ownKeys(value).length!==keys.length)return null
  const out:Record<string,unknown>={}
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(value,key)
    if(!descriptor?.enumerable||!('value'in descriptor))return null
    out[key]=descriptor.value
  }
  return out
}
const BINDING_FIELDS=['callerFingerprint','grantEpoch','requestSHA256','method'] as const
const EXTENDED_FIELDS=[...BINDING_FIELDS,'responseSHA256','notAfter','monotonicNotAfterNanos'] as const
const SOURCE_FIELDS=['callerFingerprint','connectionIdentity','isConnectionCurrent','isRequestCurrent','enqueueOriginalOnce'] as const
function bindingOf(value:unknown):NativeResponseBinding|null{
  const b=ownRecord(value,BINDING_FIELDS)
  if(!b||!hex(b.callerFingerprint)||!hex(b.requestSHA256)||typeof b.grantEpoch!=='number'||
    !Number.isSafeInteger(b.grantEpoch)||b.grantEpoch<=0||
    typeof b.method!=='string'||!isSuperAgentHostOnlyMethod(b.method))return null
  return Object.freeze({callerFingerprint:b.callerFingerprint,grantEpoch:b.grantEpoch,
    requestSHA256:b.requestSHA256,method:b.method})
}
function same(a:NativeResponseBinding,b:NativeResponseBinding):boolean{
  return a.callerFingerprint===b.callerFingerprint&&a.grantEpoch===b.grantEpoch&&
    a.requestSHA256===b.requestSHA256&&a.method===b.method
}
// UTC notAfter is unchanged. Once its exact remaining time is observed,
// the local monotonic clock may only make the deadline earlier. A later
// wall-clock rollback cannot extend this already observed allowance.
function localDeadline(notAfter:number):bigint|null{
  const monotonic=process.hrtime.bigint(),wall=Date.now()
  if(!Number.isSafeInteger(wall)||wall<0||!Number.isSafeInteger(notAfter)||notAfter<=wall)return null
  return monotonic+BigInt(notAfter-wall)*1000000n
}
function beforeOriginalDeadline(notAfter:number,monotonicNotAfterNanos:bigint):boolean{
  const wall=Date.now()
  return Number.isSafeInteger(wall)&&wall>=0&&wall<notAfter&&process.hrtime.bigint()<monotonicNotAfterNanos
}
function booleanSync(value:unknown):boolean{
  if(types.isPromise(value)){void value.catch(()=>{});return false}
  return value===true
}
/**
 * Actual connection-owned local response slot. Existing receiver serializes
 * admission/response enqueue in its real DB. Stage bytes there, publish only
 * after that exact dispatch returns success; a failed/unknown COMMIT must
 * never hand out bytes. No second DB and no transport-derived grant.
 * Keep a single bounded pending response, do a single synchronous handoff
 * to the original independently authenticated transport, and retire on any
 * observed loss or unknown handoff. Original durable wire claims in the
 * native owner remain the replay fence across process restarts.
 */
export function createNativeOwnerMainPrivateResponseChannel(
  expectedCaller:string,source:NativeOwnerMainPrivateTransport,ownerCurrent:()=>boolean
):Readonly<{isConnectionCurrent():boolean;receive(wire:string,binding:NativeResponseBinding,dispatch:Dispatch):boolean;close():void}>|null{
  let original:Record<string,unknown>|null
  try{original=ownRecord(source,SOURCE_FIELDS)}catch{return null}
  if(typeof ownerCurrent!=="function"||types.isAsyncFunction(ownerCurrent)||!original||!hex(expectedCaller)||original.callerFingerprint!==expectedCaller||
    !hex(original.connectionIdentity)||typeof original.isConnectionCurrent!=='function'||
    typeof original.isRequestCurrent!=='function'||typeof original.enqueueOriginalOnce!=='function'||
    types.isAsyncFunction(original.isConnectionCurrent)||types.isAsyncFunction(original.isRequestCurrent)||
    types.isAsyncFunction(original.enqueueOriginalOnce))return null
  const pinned=original
  const connected=original.isConnectionCurrent as NativeOwnerMainPrivateTransport["isConnectionCurrent"],requestCurrent=original.isRequestCurrent as NativeOwnerMainPrivateTransport["isRequestCurrent"],writeOnce=original.enqueueOriginalOnce as NativeOwnerMainPrivateTransport["enqueueOriginalOnce"]
  let closed=false,busy=false,observing=false
  let active:NativeResponseBinding|null=null,pending:Pending|null=null
  function close():void{closed=true;pending=null;active=null}
  function consumePending():Pending|null{const queued=pending;pending=null;return queued}
  function unchanged():boolean{
    try{
      const now=ownRecord(source,SOURCE_FIELDS)
      return !closed&&!!now&&SOURCE_FIELDS.every(key=>now[key]===pinned[key])
    }catch{return false}
  }
  // No external callback is invoked under a re-entrant observation. The
  // original transport must itself fence its actual enqueue; these are not
  // replacement authorization callbacks and never consult caller-supplied wire fields.
  function current(binding:NativeResponseBinding):boolean{
    if(observing||!unchanged()||active!==binding){close();return false}
    observing=true
    try{
      if(!booleanSync(ownerCurrent())||!unchanged()||active!==binding||
         !booleanSync(connected.call(source))||!unchanged()||active!==binding||
         !booleanSync(requestCurrent.call(source,binding))||!unchanged()||active!==binding||
         !booleanSync(connected.call(source))||!unchanged()||active!==binding||
         !booleanSync(ownerCurrent())||!unchanged()||active!==binding){close();return false}
      return true
    }catch{close();return false}
    finally{observing=false}
  }
  function isConnectionCurrent():boolean{
    if(observing||!unchanged()){close();return false}
    observing=true
    try{
      if(!booleanSync(connected.call(source))||!unchanged()){close();return false}
      return true
    }catch{close();return false}
    finally{observing=false}
  }
  return Object.freeze({close,isConnectionCurrent,
    receive(wire:string,supplied:NativeResponseBinding,dispatch:Dispatch):boolean{
      if(closed||busy||typeof wire!=='string'||Buffer.byteLength(wire)>MAX_WIRE_BYTES||
        typeof dispatch!=='function'||types.isAsyncFunction(dispatch))return false
      let originalBinding:NativeResponseBinding|null
      try{originalBinding=bindingOf(supplied)}catch{return false}
      if(!originalBinding||originalBinding.callerFingerprint!==expectedCaller||
        originalBinding.requestSHA256!==sha(wire))return false
      const binding=originalBinding
      busy=true;active=binding
      try{
        if(!current(binding))return false
        let attempted=false
        const sink:AuthenticatedNativeResponseSink=Object.freeze({
          isChannelCurrent(candidate:NativeResponseBinding){
            let next:NativeResponseBinding|null
            try{next=bindingOf(candidate)}catch{return false}
            return !!next&&same(next,binding)&&current(binding)
          },
          enqueueIfChannelCurrent(candidate:NativeResponseEnqueueBinding,bytes:Uint8Array){
            if(attempted)return false
            attempted=true
            const next=ownRecord(candidate,EXTENDED_FIELDS)
            if(!next||!hex(next.responseSHA256)||typeof next.notAfter!=='number'||
              !Number.isSafeInteger(next.notAfter)||typeof next.monotonicNotAfterNanos!=='bigint'||
              !same(binding,{callerFingerprint:next.callerFingerprint as string,grantEpoch:next.grantEpoch as number,
                requestSHA256:next.requestSHA256 as string,method:next.method as NativeResponseBinding['method']})||
              !(bytes instanceof Uint8Array)||bytes.byteLength>MAX_WIRE_BYTES||bytes.byteLength===0)return false
            // The actual receiver already pinned the original lease before its
            // first source callback. This private local slot may only tighten
            // that deadline at staging, never derive a later allowance.
            const stageBound=localDeadline(next.notAfter)
            if(stageBound===null)return false
            const monotonicNotAfterNanos=next.monotonicNotAfterNanos<stageBound?next.monotonicNotAfterNanos:stageBound
            const copy=Buffer.from(bytes)
            if(sha(copy)!==next.responseSHA256||!current(binding)||!beforeOriginalDeadline(next.notAfter,monotonicNotAfterNanos))return false
            // Queue insertion is synchronous and private. No external transport
            // writer, await or native DB callback until receiver commit returns.
            pending={binding:Object.freeze({...binding,responseSHA256:next.responseSHA256,notAfter:next.notAfter}),bytes:copy,monotonicNotAfterNanos}
            return true
          }
        })
        const dispatched:unknown=dispatch(wire,binding,sink)
        if(!booleanSync(dispatched)) {
          // It may have claimed/admitted a real effect before an unknown
          // response. Never expose staged bytes or retry this request.
          if(pending)close()
          return false
        }
        const queued=consumePending() // Consume exactly once before any callback/write.
        if(!queued||!current(binding)||!beforeOriginalDeadline(queued.binding.notAfter,queued.monotonicNotAfterNanos)||sha(queued.bytes)!==queued.binding.responseSHA256){
          close();return false
        }
        const handoff=Object.freeze({...queued.binding,monotonicNotAfterNanos:queued.monotonicNotAfterNanos}),bytes=Buffer.from(queued.bytes)
        if(!beforeOriginalDeadline(handoff.notAfter,handoff.monotonicNotAfterNanos)){close();return false}
        const outcome:unknown=writeOnce.call(source,handoff,bytes)
        // The actual trusted transport has its own same-process final fence.
        // A delayed callback or observed expiry afterwards is still unknown;
        // never convert an attempted handoff into a replay.
        if(!booleanSync(outcome)||!current(binding)||!beforeOriginalDeadline(handoff.notAfter,handoff.monotonicNotAfterNanos)){close();return false}
        return true // local transport handoff only
      }catch{close();return false}
      finally{active=null;pending=null;busy=false}
    }
  })
}
