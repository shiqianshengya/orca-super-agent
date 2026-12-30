import { performance } from 'node:perf_hooks'
import ports from './ports.cjs'
import type { Principal } from './ports.cjs'
import { validModelAuthorization, type ModelAuthorization } from './formal-model-authorization.mjs'

export type Source = 'user' | 'super' | 'worker' | 'supervisor'
export type Binding = Readonly<Principal & {
  projectId:string, ownerId:string, userId:string, superId:string, actorId:string, workerId:string,
  taskId:string, runId:string, runVersion:number, dispatchId:string, dispatchKey:string, attempt:number,
  worktreeId:string, launchToken:string, sessionId:string, windowId:string, goalRevision:number,
  budgetSHA256:string, grantSHA256:string
}>
export type Document = Readonly<{
  id:string, kind:'file'|'log', root:string, relative:string, sha256:string
} | {
  id:string, kind:'web', url:string, sha256:string
}>
export type Element = Readonly<{
  index:number, automationId:string, runtimeId:number[], id:string, action:'click'|'setValue',
  value?:string, expectedId:string, expectedSHA256:string
}>
export type WindowGrant = Readonly<{
  hwnd:number, pid:number, processStart:string, executableSHA256:string, osSession:number,
  thread:number, windowClass:string, desktop:string, expires:number, controls:Element[]
}>
export type Grant = Readonly<{
  binding:Binding, goal:string, expires:number, actions:readonly ('read'|'web'|'message'|'memory'|'model'|'window')[],
  documents:readonly Document[], window?:WindowGrant, mailboxResource?:string, modelId?:string, modelAuthorization?:ModelAuthorization, allowedMilestones:readonly string[],
  maxSteps:number, maxMs:number, revision:number
}>
export interface OwnerAuthority {
  // Implemented by the trusted embedding, never by a wire message.
  current(binding:Binding):Grant|null
  verifyEvent(binding:Binding, event:unknown):boolean
  teamAllowsComputerUse(binding:Binding):boolean
}
export type Lease = Readonly<{
  source:Source, actor:string, scope:string, grant:Grant, validity:()=>boolean, team:()=>boolean,
  verify:(event:unknown)=>boolean
}>
// This private membership/deadline witness is assigned only to an actual
// Registry lease. It is NOT independent owner authority and cannot grant or
// revive a lease; it only stops synchronous reentry between source callbacks.
const localLeaseFences=new WeakMap<Lease,()=>boolean>()
export function localScopeCurrent(link:Lease):boolean{
  try{return localLeaseFences.get(link)?.()===true}catch{return false}
}
export const {canonical,canonicalHash,bytesHash,isHash,identifier} = ports
export const positive = (x:unknown):x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0
export function requireThat(value:unknown,reason:string):asserts value {
  if (!value) throw Error(reason)
}
export function record(v:unknown):v is Record<string,unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
}
export function exact(v:unknown,keys:readonly string[]):v is Record<string,unknown> {
  return record(v) && Reflect.ownKeys(v).length === keys.length && keys.every(k => {
    const d = Object.getOwnPropertyDescriptor(v,k)
    return d?.enumerable && 'value' in d
  })
}
export const safeId = (id:unknown):id is string => identifier(id) && /^[\w][\w.:-]{0,119}$/.test(id)
const ids = ['projectId','ownerId','userId','superId','actorId','workerId','taskId','runId',
  'dispatchId','dispatchKey','worktreeId','launchToken','sessionId','windowId','receiverId','runtimeId','queueScope'] as const
const counters = ['runVersion','attempt','goalRevision'] as const
export function validBinding(b:unknown):b is Binding {
  return exact(b,[...ids,...counters,'budgetSHA256','grantSHA256']) && ids.every(k=>identifier(b[k])) &&
    counters.every(k=>positive(b[k])) && isHash(b.budgetSHA256) && isHash(b.grantSHA256)
}
const secret = /(?:password|passphrase|passwd|token|session[_ -]?key|authorization|cookie|client[_ -]?secret|api[_ -]?key|bearer|access[_ -]?key|private[_ -]?key|密码|密钥|私钥|口令|验证码|令牌)\s*["']?\s*(?::|=|：|为|是|\s)\s*["']?\S+|(?:sk-|gh[pousr]_|AKIA|AIza|xox[baprs]-)[a-zA-Z0-9_./+-]{8,}|-----BEGIN [\w ]*PRIVATE KEY-----|[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{12,}\.[a-zA-Z0-9_-]{10,}|https?:\/\/[^\s/?#]+@[^\s/?#]+|[A-Za-z0-9+/_=-]{48,}/iu
export function redact(value:unknown,limit=240):string {
  if (typeof value !== 'string' || secret.test(value)) return '[敏感内容已隐藏]'
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu,' ')
    .replace(/\s+/g,' ').trim().slice(0,limit)
}
export function plain(value:unknown,max=1200):string {
  requireThat(typeof value === 'string' && value.length <= max && value.trim() &&
    !secret.test(value) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value),
    'invalid or sensitive input')
  return redact(value,max)
}
function deepFreeze<T>(obj:T):T {
  if (obj !== null && typeof obj === 'object') {
    for (const entry of Object.values(obj)) deepFreeze(entry)
    Object.freeze(obj)
  }
  return obj
}
function validateGrant(g:Grant) {
  requireThat(validBinding(g.binding) && positive(g.expires) && positive(g.maxSteps) && g.maxSteps <= 12 &&
    positive(g.maxMs) && g.maxMs <= 600_000 && positive(g.revision) && g.revision===g.binding.goalRevision &&
    Array.isArray(g.actions) && g.actions.every(x=>['read','web','memory','model','window','message'].includes(x)) &&
    Array.isArray(g.documents) && g.documents.length <= 32 && Array.isArray(g.allowedMilestones) &&
    g.allowedMilestones.every(safeId), 'incomplete authority')
  plain(g.goal)
  const keys = new Set<string>()
  for (const d of g.documents) {
    requireThat(safeId(d.id) && !keys.has(d.id) && isHash(d.sha256) &&
      ['file','web','log'].includes(d.kind),'unbound document')
    keys.add(d.id)
  }
  if (g.window) requireThat(String(g.window.hwnd) === g.binding.windowId &&
    g.window.expires <= g.expires, 'window mismatch')
  if (g.mailboxResource!==undefined) requireThat(safeId(g.mailboxResource),'mailbox mismatch')
  if (g.modelId) requireThat(safeId(g.modelId),'model mismatch')
  if(g.modelAuthorization!==undefined) requireThat(g.actions.includes('model')&&validModelAuthorization(g.modelAuthorization,g),'independent model approval required')
}
export interface WindowAuthorityLifecycle {
  windowAuthorityKnown(scope:string,grantId:string):boolean
  registerWindowAuthority(scope:string,grant:Grant):boolean
  windowAuthorityActive(scope:string,grant:Grant):boolean
  observeWindowAttachment(scope:string,id:string,fn:()=>Grant|null):Grant|null
  observeWindowOwner(scope:string,grant:Grant,fn:()=>boolean):boolean
  observeWindowTeam(scope:string,grant:Grant,fn:()=>boolean):boolean
}
export class Registry {
  readonly #authority:OwnerAuthority
  readonly #live = new Map<string,Lease>()
  readonly #attaching = new Set<string>()
  readonly #retiredWindowGrants=new Set<string>()
  readonly #retiredWindowOwnerGrants=new Set<string>()
  readonly #now:()=>number
  constructor(authority:OwnerAuthority,clock:()=>number=Date.now,private readonly windows?:WindowAuthorityLifecycle) {
    this.#authority=authority
    this.#now=clock
  }
  attach(binding:Binding,source:Source):Lease {
    requireThat(validBinding(binding) && ['user','super','worker','supervisor'].includes(source),'identity')
    // Snapshot original A before any external callback, never pass the
    // caller's mutable object through current(). Reserve the original key
    // before evaluating an old lease (whose validity can itself reenter).
    const originalBytes=canonical(binding),original:Binding=deepFreeze(JSON.parse(originalBytes))
    requireThat(validBinding(original),'identity')
    const scope=canonicalHash(original),key=scope+'/'+source
    requireThat(!this.#attaching.has(key),'scope attachment already in progress')
    const prior=this.#live.get(key)
    this.#attaching.add(key)
    try{return this.#attachReserved(binding,original,originalBytes,source,scope,key,prior)}
    finally{this.#attaching.delete(key)}
  }
  #attachReserved(caller:Binding,original:Binding,originalBytes:string,source:Source,scope:string,key:string,prior:Lease|undefined):Lease {
    const authority=this.#authority,existingId=original.grantSHA256
    const same=()=>{
      try{return this.#attaching.has(key)&&this.#live.get(key)===prior&&validBinding(caller)&&canonical(caller)===originalBytes}
      catch{return false}
    }
    const read=()=>{
      if(!same())return null
      const supplied=authority.current(original)
      return same()?supplied:null
    }
    const known=this.windows?.windowAuthorityKnown(scope,existingId)===true
    requireThat(same(),'original scope attachment changed')
    const supplied=known?this.windows!.observeWindowAttachment(scope,existingId,read):read()
    if(known)requireThat(supplied,'window authorization retired or conflicting; window authorization cannot be repurposed')
    requireThat(same()&&supplied&&canonical(supplied.binding)===originalBytes,'owner not current')
    const serialized=canonical(supplied)
    const grant:Grant=deepFreeze(JSON.parse(serialized))
    validateGrant(grant)
    requireThat(canonical(grant.binding)===originalBytes&&same(),'original scope attachment changed')
    const actor=source==='user'?original.userId:source==='super'?original.superId:source==='worker'?original.actorId:'orca-live'
    const remaining=grant.expires-this.#now()
    const deadline=performance.now()+remaining
    const priorValid=prior?.validity()===true
    const ready=()=>same()&&remaining>0&&this.#now()<grant.expires&&performance.now()<deadline&&same()
    requireThat(!priorValid&&ready(),'expired or duplicate binding; original scope attachment changed')
    const windowed=grant.actions.includes('window')
    const grantId=grant.binding.grantSHA256
    if(windowed)requireThat(!this.#retiredWindowGrants.has(grantId)&&this.windows?.registerWindowAuthority(scope,grant),'window authorization retired or conflicting')
    else if(this.windows)requireThat(!this.windows.windowAuthorityKnown(scope,grantId),'window authorization cannot be repurposed')
    const retireWindow=()=>{
      this.#retiredWindowGrants.add(grantId)
      // The independent ledger has observed the authorization before this in-memory flag.
    }
    const retireOwner=()=>{this.#retiredWindowOwnerGrants.add(grantId);retireWindow()}
    const stillBound=()=>this.#live.get(key)===lease&&(!windowed||!this.#retiredWindowOwnerGrants.has(grantId))
    const locallyCurrent=()=>stillBound()&&this.#now()<grant.expires&&performance.now()<deadline&&stillBound()
    const validity=():boolean=>{
      if(this.#live.get(key)!==lease)return false
      if(windowed&&this.#retiredWindowOwnerGrants.has(grantId))return false
      let valid=false
      try {
        // Authority can synchronously detach/replace the original lease or
        // block past either deadline. The durable window observer must see
        // that loss inside its own observation, not just an in-memory denial.
        const check=()=>locallyCurrent()&&canonical(authority.current(grant.binding))===serialized&&locallyCurrent()
        valid=windowed?this.windows!.observeWindowOwner(scope,grant,check):check()
        if(valid&&!locallyCurrent()){
          valid=false
          if(windowed)this.windows!.observeWindowOwner(scope,grant,()=>false)
        }
      } catch {valid=false}
      if(windowed&&!valid)retireOwner()
      return valid
    }
    const team=()=>{
      if(!validity())return false
      if(!windowed){
        try{return authority.teamAllowsComputerUse(grant.binding)===true&&validity()&&locallyCurrent()}
        catch{return false}
      }
      // An observed window-specific retirement must not silently disable still-valid non-window
      // actions of this already-bound owner. New or renewed window authority needs an independent grant.
      if(this.#retiredWindowGrants.has(grantId))return false
      let allowed=false
      try{
        allowed=this.windows!.observeWindowTeam(scope,grant,()=>authority.teamAllowsComputerUse(grant.binding)===true&&validity())
        if(allowed&&(!locallyCurrent()||this.#retiredWindowGrants.has(grantId))){
          allowed=false
          this.windows!.observeWindowTeam(scope,grant,()=>false)
        }
      }catch{allowed=false}
      if(!allowed)retireWindow()
      return allowed
    }
    const lease:Lease=Object.freeze({source,actor,scope,grant,validity,team,
      verify:(event:unknown)=>{
        if(!validity())return false
        try{return authority.verifyEvent(grant.binding,event)===true&&validity()&&locallyCurrent()}
        catch{return false}
      }})
    if(!ready()){
      // Any lost original identity/deadline AFTER an actual durable window
      // attachment must also be observed by that ledger before returning.
      if(windowed){
        this.#retiredWindowOwnerGrants.add(grantId);this.#retiredWindowGrants.add(grantId)
        this.windows!.observeWindowOwner(scope,grant,()=>false)
      }
      throw Error('original scope attachment changed')
    }
    this.#live.set(key,lease)
    localLeaseFences.set(lease,locallyCurrent)
    return lease
  }
  detach(link:Lease) {
    const key=link.scope+'/'+link.source
    if (this.#live.get(key)===link) this.#live.delete(key)
  }
  check(link:Lease) {
    requireThat(this.#live.get(link.scope+'/'+link.source)===link && link.validity(),'stale binding')
  }
  resolve(scope:string,source:Source) {
    const link=this.#live.get(scope+'/'+source)
    return link?.validity()?link:undefined
  }
  clear() { this.#live.clear() }
}
