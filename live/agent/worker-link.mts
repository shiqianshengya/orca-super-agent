import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { LiveAgent } from './agent.mjs'
import { canonicalHash, exact, localScopeCurrent, plain, positive, record, requireThat, safeId, type Binding, type Lease } from './scope.mjs'
import type { Intent, Reply, Receiver } from './ports.cjs'
import type { DeliveryResult, Packet, ReceiverDirectory } from './delivery.mjs'
import type { Progress } from './supervisor.mjs'
import { CommonEpochReader,type CommonEpochBinding } from './common-epoch.mjs'

type Pending = { finish:(value:unknown)=>void }
type Connection = {
  binding:Binding, child:ChildProcess, correlation:string, scope:string, link?:Lease,
  waiting:Map<string,Pending>, epoch?:CommonEpochReader, unsubscribe?:()=>void, detach:()=>void
}
export const protocol='orca-live.local-worker/1'
export type TransportAdmission = (binding:Binding,child:ChildProcess)=>boolean
function write(c:Connection,body:object) {
  requireThat(c.child.connected && c.child.exitCode===null,'worker disconnected')
  c.child.send({protocol,correlation:c.correlation,scope:c.scope,...body},error=>{if(error)c.detach()})
}
export class WorkerHub implements ReceiverDirectory {
  readonly #peers=new Map<string,Connection>()
  readonly #retiredChildren=new WeakSet<ChildProcess>()
  readonly #connectingScopes=new Set<string>()
  readonly #connectingChildren=new WeakSet<ChildProcess>()
  readonly #admit:TransportAdmission
  #closed=false
  constructor(admit:TransportAdmission) {this.#admit=admit}
  // No asynchronous IPC or provider operation may use a cached admission.
  // Recheck this exact connection and original ChildProcess around callbacks
  // which may synchronously revoke/retire the original host connection.
  private originalCurrent(c:Connection):boolean {
    try{return !this.#closed&&this.#peers.get(c.scope)===c&&!this.#retiredChildren.has(c.child)&&
      c.child.connected&&positive(c.child.pid)&&c.child.exitCode===null&&c.child.signalCode===null&&canonicalHash(c.binding)===c.scope}
    catch{return false}
  }
  private admitted(c:Connection):boolean {
    if(!this.originalCurrent(c)){c.detach();return false}
    let allowed=false
    try{allowed=this.#admit(c.binding,c.child)===true}catch{}
    if(!allowed||!this.originalCurrent(c)){c.detach();return false}
    return true
  }
  private active(c:Connection,link:Lease|undefined):link is Lease {
    if(!link||c.link!==link||!this.admitted(c))return false
    let valid=false
    try{valid=link.validity()}catch{}
    if(!valid||c.link!==link||!this.originalCurrent(c)){c.detach();return false}
    // The independent owner callback may revoke transport admission without
    // immediately closing the ChildProcess/map. Recheck the actual transport
    // once, then both original local identities/deadlines. These two
    // independently mutable callbacks are not a jointly atomic authority;
    // production must supply its own qualified common revocation fence.
    if(!this.admitted(c)||c.link!==link||!localScopeCurrent(link)||!this.originalCurrent(c)||
      (c.epoch&&!c.epoch.current())){
      c.detach();return false
    }
    return true
  }
  private writeCurrent(c:Connection,body:object){
    requireThat(this.originalCurrent(c)&&(!c.epoch||c.epoch.current()),'original worker disconnected or common epoch retired')
    write(c,body)
  }
  connect(agent:LiveAgent,binding:Binding,child:ChildProcess,common?:CommonEpochBinding) {
    const scope=canonicalHash(binding)
    const vacant=()=>!this.#closed&&!this.#retiredChildren.has(child)&&child.connected&&positive(child.pid)&&
      child.exitCode===null&&child.signalCode===null&&canonicalHash(binding)===scope&&!this.#peers.has(scope)&&
      ![...this.#peers.values()].some(c=>c.child===child)
    requireThat(vacant()&&!this.#connectingScopes.has(scope)&&!this.#connectingChildren.has(child),'owner process admission required')
    this.#connectingScopes.add(scope);this.#connectingChildren.add(child)
    let allowed=false
    try{allowed=this.#admit(binding,child)===true}catch{}
    finally{this.#connectingScopes.delete(scope);this.#connectingChildren.delete(child)}
    requireThat(allowed&&vacant(),'owner process admission required')
    let closed=false
    // The common authority is supplied directly by the trusted embedding,
    // never learned from hello/registered or a wire message. Legacy
    // cooperating workers remain local-only; no formal activation.
    const epoch=common?new CommonEpochReader(common,binding):undefined
    if(epoch&&!epoch.current()){epoch.close();throw Error('common epoch not current')}
    const c:Connection={binding,child,scope,correlation:randomUUID(),waiting:new Map(),...(epoch?{epoch}:{}),detach:()=>{
      if(closed) return
      closed=true
      c.epoch?.close()
      this.#retiredChildren.add(child)
      // Retire before unsubscribe/owner callbacks, so they cannot revive or
      // send through this original child during teardown.
      if(this.#peers.get(scope)===c)this.#peers.delete(scope)
      clearTimeout(helloDeadline)
      c.unsubscribe?.()
      child.off('message',receive)
      child.off('disconnect',c.detach)
      child.off('exit',c.detach)
      child.off('error',c.detach)
      if(c.link)agent.disconnect(c.link)
      for(const request of c.waiting.values())request.finish(null)
      c.waiting.clear()
    }}
    const helloDeadline=setTimeout(c.detach,5000)
    const receive=(wire:unknown)=>{
      if(closed || !record(wire) || wire.protocol!==protocol) return
      const {type,id}=wire
      try {
        if(!this.admitted(c)||wire.scope!==scope||wire.correlation!==c.correlation||
          JSON.stringify(wire).length>32_768){c.detach();return}
        if(type==='hello') {
          requireThat(!c.link && wire.pid===child.pid && Number.isSafeInteger(wire.after) &&
            Number(wire.after)>=0,'peer mismatch')
          const link=agent.register(binding,'worker')
          // Registration itself invokes independent owner callbacks. If they
          // retired this transport during registration, discard the new lease.
          if(!this.originalCurrent(c)){agent.disconnect(link);c.detach();return}
          c.link=link
          if(!this.active(c,link))return
          clearTimeout(helloDeadline)
          this.writeCurrent(c,{type:'registered',agentId:agent.identity.agentId,sessionId:agent.identity.sessionId})
          const unsubscribe=agent.subscribe(link,Number(wire.after),event=>{
            if(!this.active(c,link))return
            try{this.writeCurrent(c,{type:'event',event})}catch{c.detach()}
          })
          if(this.originalCurrent(c))c.unsubscribe=unsubscribe
          else unsubscribe()
          return
        }
        const link=c.link
        requireThat(this.active(c,link)&&safeId(id),'unregistered worker')
        if(type==='response') {
          const pending=c.waiting.get(id)
          if(pending)pending.finish(wire.value)
          return
        }
        const reply=(value:unknown)=>{if(this.active(c,link))this.writeCurrent(c,{type:'receipt',id,value})}
        if(type==='submit') {
          requireThat(exact(wire,['protocol','correlation','scope','type','id','goal','priority','kind','target']) &&
            ['assist','window','model'].includes(String(wire.kind)) && typeof wire.kind==='string' &&
            typeof wire.priority==='number' && typeof wire.target==='string' && (!wire.target || safeId(wire.target)),
            'bad submission')
          reply(agent.submit(link,{id,goal:plain(wire.goal),priority:wire.priority,
            kind:wire.kind as 'assist'|'window'|'model',target:wire.target}))
        } else if(type==='status') {
          const prior=agent.db.get(id)
          reply(prior && prior.scope===scope && prior.source==='worker'?
            {id,state:prior.state,at:prior.created,result:prior.result}:{id,state:'unknown'})
        } else if(type==='progress') {
          requireThat(record(wire.event),'bad progress')
          reply(agent.observe(link,wire.event as Progress))
        } else if(type==='ack') {
          reply({accepted:agent.acknowledge(link,id,plain(wire.reason,220))})
        } else if(type==='bye') {
          reply({unbound:true})
          c.detach()
        } else c.detach()
      } catch {
        if(!this.active(c,c.link))c.detach()
        else if(safeId(id)){try{this.writeCurrent(c,{type:'receipt',id,value:{state:'denied'}})}catch{c.detach()}}
      }
    }
    this.#peers.set(scope,c)
    child.on('message',receive)
    child.once('disconnect',c.detach)
    child.once('exit',c.detach)
    child.once('error',c.detach)
    try {this.writeCurrent(c,{type:'bind',...(c.epoch?{admission:c.epoch.ticket}:{})})} catch(e) {c.detach();throw e}
    return c.detach
  }
  connected(binding:Binding){
    const c=this.#peers.get(canonicalHash(binding))
    return !!c&&this.active(c,c.link)
  }
  close(){this.#closed=true;for(const c of this.#peers.values())c.detach()}
  original(binding:Binding,packet:Packet,signal:AbortSignal):Receiver<DeliveryResult>|null {
    const c=this.#peers.get(canonicalHash(binding))
    if(!c||packet.kind!=='message.send'||!this.active(c,c.link))return null
    const link=c.link
    const call=<T,>(op:'capability'|'mutate'|'status',intent:Intent):Promise<T|null>=>{
      if(signal.aborted||!this.active(c,link)||signal.aborted||c.waiting.size>=8)return Promise.resolve(null)
      const id=randomUUID()
      return new Promise(resolve=>{
        const timeout=setTimeout(()=>finish(null),5000)
        const abort=()=>finish(null)
        const finish=(value:unknown)=>{
          clearTimeout(timeout)
          c.waiting.delete(id)
          signal.removeEventListener('abort',abort)
          resolve(value as T|null)
        }
        c.waiting.set(id,{finish})
        signal.addEventListener('abort',abort,{once:true})
        try{
          if(signal.aborted||c.link!==link||!localScopeCurrent(link)||!this.originalCurrent(c)){finish(null);return}
          this.writeCurrent(c,{type:'original',id,op,intent,packet,...(c.epoch?{admission:c.epoch.ticket}:{})})
        }catch{finish(null);c.detach()}
      })
    }
    return {
      principal:{receiverId:binding.receiverId,runtimeId:binding.runtimeId,queueScope:binding.queueScope},
      capability:i=>call<unknown>('capability',i),
      mutate:(i,retry)=>retry?Promise.resolve(null):call<Reply<DeliveryResult>>('mutate',i),
      status:i=>call<Reply<DeliveryResult>>('status',i)
    }
  }
}
