import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { LocalMailbox } from './local-mailbox.mjs'
import { protocol } from './worker-link.mjs'
import { canonicalHash, plain, positive, record, requireThat, safeId, type Binding } from './scope.mjs'
import type { Packet } from './delivery.mjs'
import type { Intent } from './ports.cjs'
import type { Progress } from './supervisor.mjs'
import { originalEpoch,sameCommonEpoch,type CommonEpoch } from './common-epoch.mjs'

type Enqueue = { id:string, goal:string, priority:number, kind:'assist'|'window'|'model', target:string }
export type AgentLinkOptions = {
  send:(message:object)=>void, current:()=>boolean, onEvent?:(event:Record<string,unknown>)=>void, commonEpoch?:CommonEpoch
}
/** One inherited channel per Worker process. No socket, discovery, eval or global credential. */
export class AgentLink extends EventEmitter {
  readonly #mail:LocalMailbox
  readonly #options:AgentLinkOptions
  readonly #epoch:CommonEpoch|undefined
  #correlation=''
  #attached=false
  #closed=false
  constructor(binding:Binding,path:string,options:AgentLinkOptions) {
    super()
    this.#options=options
    this.#epoch=options.commonEpoch?originalEpoch(options.commonEpoch,binding):undefined
    this.#mail=new LocalMailbox(path,binding,options.current,this.#epoch)
  }
  get registered() {return !this.#closed && this.#attached && this.#options.current()}
  private send(body:object) {
    requireThat(this.#options.current() && !this.#closed && this.#correlation,'connection expired')
    this.#options.send({protocol,correlation:this.#correlation,scope:this.#mail.scope,...body})
  }
  submit(q:Enqueue) {
    requireThat(this.registered && safeId(q.id) && ['assist','window','model'].includes(q.kind) &&
      Number.isInteger(q.priority) && q.priority>=0 && q.priority<=2 && (!q.target||safeId(q.target)),
      'not registered or invalid question')
    const payload={id:q.id,goal:plain(q.goal),priority:q.priority,kind:q.kind,target:q.target}
    const op=this.#mail.prepareQuestion(q.id,payload)
    if(op==='status')this.send({type:op,id:q.id})
    else this.send({type:op,...payload})
    return op
  }
  progress(event:Progress) {
    requireThat(this.registered && event.scope===this.#mail.scope,'unregistered progress')
    this.send({type:'progress',id:randomUUID(),event})
  }
  acknowledge(id:string,reason:string) {
    requireThat(this.registered && safeId(id),'unregistered reply')
    this.send({type:'ack',id,reason:plain(reason,220)})
  }
  disconnect() {
    if(this.registered)this.send({type:'bye',id:randomUUID()})
    this.close()
  }
  close() {
    if(this.#closed)return
    this.#closed=true
    this.#attached=false
    this.#mail.close()
    this.emit('closed')
  }
  accept(wire:unknown) {
    if(this.#closed || !record(wire) || wire.protocol!==protocol) return
    requireThat(this.#options.current() && JSON.stringify(wire).length<=32768 && wire.scope===this.#mail.scope &&
      safeId(wire.correlation),'foreign transport')
    if(wire.type==='bind') {
      requireThat(!this.#correlation,'already bound')
      requireThat(this.#epoch?sameCommonEpoch(wire.admission,this.#epoch):wire.admission===undefined,'common epoch binding mismatch')
      this.#correlation=wire.correlation
      this.send({type:'hello',pid:process.pid,after:this.#mail.cursor})
      return
    }
    requireThat(wire.correlation===this.#correlation,'connection changed')
    if(wire.type==='registered') {
      requireThat(!this.#attached && safeId(wire.agentId) && safeId(wire.sessionId),'registration mismatch')
      this.#attached=true
      for(const id of this.#mail.pending())this.send({type:'status',id})
      this.emit('ready',{agentId:wire.agentId,sessionId:wire.sessionId})
      return
    }
    requireThat(this.registered,'unbound link')
    if(wire.type==='event') {
      requireThat(record(wire.event) && positive(wire.event.seq) && safeId(wire.event.job),'bad subscription')
      if(wire.event.seq<=this.#mail.cursor)return
      this.#options.onEvent?.(wire.event)
      this.#mail.advance(wire.event.seq)
      return
    }
    requireThat(safeId(wire.id),'missing original id')
    if(wire.type==='receipt') {
      const r=wire.value
      if(record(r) && r.id===wire.id && positive(r.at) && r.state!=='unknown')this.#mail.acknowledge(wire.id)
      this.emit('receipt',{id:wire.id,value:r})
      return
    }
    requireThat(wire.type==='original' && (wire.op==='capability'||wire.op==='mutate'||wire.op==='status') &&
      record(wire.intent) && record(wire.packet),'unknown protocol')
    const request=wire.intent as Intent
    requireThat(this.#epoch?sameCommonEpoch(wire.admission,this.#epoch):wire.admission===undefined,'common epoch binding mismatch')
    const {value,inserted}=this.#mail.receiveOnce(wire.op,request,wire.packet as Packet)
    this.emit('original',{op:wire.op,operationId:request.operationId,channelId:wire.id,committed:!!value})
    this.send({type:'response',id:wire.id,value})
    if(wire.op==='mutate' && value && inserted)this.emit('mail',{id:request.operationId,mail:wire.packet.body})
  }
}
