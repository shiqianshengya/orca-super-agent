import ports from './ports.cjs'
import { canonical, canonicalHash, exact, isHash, plain, positive, requireThat, safeId,
  type Binding, type Element, type Lease, type WindowGrant } from './scope.mjs'
import type { Row, Store } from './store.mjs'

export type Target = Omit<WindowGrant,'controls'|'expires'>
export type Selection = {target:Target, control:{index:number,automationId:string,runtimeId:number[]},
  foreground:number, enabled:boolean, password:boolean, visible:boolean, focused:boolean, escaped:boolean,
  controlType:'Button'|'Edit'}
export type ControlRequest = {
  operationId:string, scope:string, expires:number, target:Target, control:Element,
  tool:'click'|'set_value', restoreWindow:false, noScreenshot:true, fingerprint:string
}
export type ControlProof = {
  operationId:string, scope:string, fingerprint:string, receiptId:string, revision:number,
  outcome:'applied', path:'accessibility', observedSHA256:string, target:Target, effects:1
}
export interface WindowsPort {
  registered(binding:Binding):boolean
  inspect(request:ControlRequest,signal:AbortSignal):Promise<Selection|null>
  execute(request:ControlRequest,signal:AbortSignal):Promise<ControlProof|null>
  status(request:ControlRequest,signal:AbortSignal):Promise<ControlProof|null>
}
export class FocusLost extends Error {}
function makeRequest(row:Row,link:Lease):ControlRequest {
  const grant=link.grant.window
  requireThat(grant && row.kind==='window' && link.grant.actions.includes('window') &&
    row.scope===link.scope && row.target && link.team() && link.validity(),'window not granted')
  const {controls,expires,...targetFields}=grant
  const target=Object.freeze(targetFields)
  const selected=controls.find(c=>c.id===row.target)
  requireThat(selected&&controls.filter(c=>c.id===row.target).length===1,'unapproved control')
  const runtimeId=Array.isArray(selected.runtimeId)?selected.runtimeId.slice():[];Object.freeze(runtimeId)
  const control=Object.freeze({...selected,runtimeId})
  requireThat(
    positive(target.pid) && positive(target.hwnd) && positive(target.thread) && positive(target.osSession) &&
    /^[1-9]\d{12,19}$/.test(target.processStart) && isHash(target.executableSHA256) &&
    safeId(target.desktop) && safeId(target.windowClass) && String(target.hwnd)===link.grant.binding.windowId &&
    positive(control.index) && safeId(control.automationId) && safeId(control.expectedId) &&
    Array.isArray(control.runtimeId) && control.runtimeId.length>0 && control.runtimeId.length<=32 &&
    control.runtimeId.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=2147483648) &&
    isHash(control.expectedSHA256) && ['click','setValue'].includes(control.action) &&
    !/password|credential|auth|login|account|send|post|publish|install|pay|delete|token|secret|private|chat|terminal|shell/i.test(
      control.automationId+' '+control.expectedId),'unapproved control')
  if(control.action==='setValue') {
    requireThat(control.value===plain(control.value,160) && !/[\r\n\t]/.test(control.value),'unsafe value')
  } else requireThat(control.value===undefined,'click with value')
  const tool=ports.bridgeTool(control.action)
  requireThat((tool==='click'||tool==='set_value') && !ports.isReplayableTool(tool),'unsupported action')
  const body={operationId:row.id,scope:row.scope,expires:Math.min(row.deadline,expires),
    target,control,tool:tool as 'click'|'set_value',restoreWindow:false as const,noScreenshot:true as const}
  return Object.freeze({...body,fingerprint:canonicalHash(body)})
}
function matchesProof(v:unknown,q:ControlRequest):v is ControlProof {
  return exact(v,['operationId','scope','fingerprint','receiptId','revision','outcome','path',
    'observedSHA256','target','effects']) && v.operationId===q.operationId && v.scope===q.scope &&
    v.fingerprint===q.fingerprint && safeId(v.receiptId) && v.receiptId!==q.operationId && positive(v.revision) &&
    v.outcome==='applied' && v.path==='accessibility' && v.observedSHA256===q.control.expectedSHA256 &&
    canonical(v.target)===canonical(q.target) && v.effects===1
}
function proofSnapshot(value:unknown,request:ControlRequest):ControlProof|null {
  try{const copy:unknown=JSON.parse(canonical(value));return matchesProof(copy,request)?copy:null}catch{return null}
}
type WindowRecord={
  job:string,scope:string,fingerprint:string,request_json:string,receipt_id:string|null,
  receipt_json:string|null,receipt_revision:number
}
export class ScopedDesktop {
  readonly #queue=new ports.DesktopScriptRequestQueue(2500,()=>{})
  readonly #host:WindowsPort
  readonly #methods:WindowsPort
  constructor(host:WindowsPort) {
    this.#host=host
    this.#methods=Object.freeze({registered:host.registered,inspect:host.inspect,execute:host.execute,status:host.status})
  }
  private stable(){
    return this.#host.registered===this.#methods.registered&&this.#host.inspect===this.#methods.inspect&&
      this.#host.execute===this.#methods.execute&&this.#host.status===this.#methods.status
  }
  private registered(db:Store,link:Lease) {
    if(!db.windowAuthorityActive(link.scope,link.grant))return false
    return db.observeWindowProvider(link.scope,link.grant,()=>this.stable()&&link.validity()&&link.team()&&
      this.#methods.registered.call(this.#host,link.grant.binding)===true&&this.stable()&&link.team()&&link.validity()&&this.stable())
  }
  async perform(db:Store,row:Row,link:Lease,signal:AbortSignal,onlyRead:boolean) {
    const request=makeRequest(row,link)
    const {control,target}=request
    const sameRow=()=>{
      const current=db.get(row.id)
      return current&&current.id===row.id&&current.scope===link.scope&&row.scope===link.scope&&
        current.actor===row.actor&&current.actor===link.actor&&current.source===row.source&&current.source===link.source&&
        current.digest===row.digest&&current.target===row.target&&current.kind==='window'&&
        current.grant_id===row.grant_id&&current.grant_id===link.grant.binding.grantSHA256&&
        current.revision===row.revision&&current.revision===link.grant.revision&&current.deadline===row.deadline?current:undefined
    }
    const ownsLocks=()=>{
      const expected=['desktop-input','window/'+String(target.hwnd),'control/'+String(target.hwnd)+'/'+row.target]
      return expected.every(key=>{
        const locks=db.all<{job:string,mode:string}>('SELECT job,mode FROM locks WHERE resource=?',key)
        return locks.length===1&&locks[0]?.job===row.id&&locks[0]?.mode==='write'
      })
    }
    const stored=()=>db.one<WindowRecord>('SELECT * FROM window_operations WHERE job=?',row.id)
    const original=()=>{
      const current=sameRow(),saved=stored()
      const sent=db.one<{id:string,scope:string,kind:string}>('SELECT id,scope,kind FROM sent WHERE id=?',row.id)
      return !!current&&current.effect==='control'&&ownsLocks()&&!!saved&&saved.job===row.id&&
        saved.scope===link.scope&&saved.fingerprint===request.fingerprint&&saved.request_json===canonical(request)&&
        sent?.id===row.id&&sent.scope===link.scope&&sent.kind==='control'
    }
    const validLocal=(admitted:boolean)=>{
      if(signal.aborted||!db.windowAuthorityActive(link.scope,link.grant)||!this.stable())return false
      const current=sameRow()
      return !!current&&current.state==='running'&&!current.paused&&!current.cancelled&&!db.paused&&!db.scopePaused(row.scope)&&
        db.now()<request.expires&&ownsLocks()&&
        (admitted?original():current.effect===''&&!stored())
    }
    const valid=(admitted:boolean)=>!signal.aborted&&this.registered(db,link)&&link.validity()&&validLocal(admitted)
    const read=async():Promise<ControlProof|null>=>{
      if(signal.aborted||!original()||!this.registered(db,link)||!original())return null
      const result=await this.#methods.status.call(this.#host,request,signal)
      if(signal.aborted||!this.registered(db,link)||!original())return null
      return proofSnapshot(result,request)
    }
    const remember=(value:ControlProof)=>{
      try{
        db.transaction(()=>{
          requireThat(original()&&matchesProof(value,request),'window original missing')
          const saved=stored()!
          if(saved.receipt_id!==null){
            requireThat(saved.receipt_id===value.receiptId&&saved.receipt_revision<=value.revision&&
              saved.receipt_json!==null&&matchesProof(JSON.parse(saved.receipt_json),request),'conflicting window receipt')
            return
          }
          requireThat(db.run('UPDATE window_operations SET receipt_id=?,receipt_json=?,receipt_revision=? WHERE job=? AND receipt_id IS NULL',
            value.receiptId,canonical(value),value.revision,row.id)===1,'window receipt conflict')
        })
        return value
      }catch{return null}
    }
    if(onlyRead){const history=await read();return history?remember(history):null}
    const params={app:'pid:'+target.pid,...ports.desktopActionWindowTarget(target.hwnd,undefined,null),
      elementIndex:control.index,...(control.action==='click'?{clickCount:1,mouseButton:'left'}:{value:control.value})}
    await ports.validateComputerProviderActionParams(control.action,params,'win32')
    return this.#queue.enqueue(async()=>{
      requireThat(valid(false),'control lease invalid')
      const snapshot=await this.#methods.inspect.call(this.#host,request,signal)
      if(!valid(false)||!exact(snapshot,['target','control','foreground','enabled','password','visible','focused','escaped','controlType'])||
        snapshot.foreground!==target.hwnd||snapshot.escaped!==false||snapshot.focused!==true||
        canonical(snapshot.target)!==canonical(target))throw new FocusLost('foreground, identity or authority changed')
      requireThat(exact(snapshot.control,['index','automationId','runtimeId']),'invalid control snapshot')
      const controlSnapshot=snapshot.control as Selection['control']
      const element=ports.elementParam({elements:[controlSnapshot]},control.index)
      requireThat(snapshot.visible===true&&snapshot.enabled===true&&snapshot.password===false&&
        snapshot.controlType===(control.action==='click'?'Button':'Edit')&&
        canonical(element)===canonical({index:control.index,automationId:control.automationId,runtimeId:control.runtimeId}),
        'target element changed')
      // Observe and persist trusted registration outside the action transaction. The transaction
      // checks only current local authority/locks; revalidate the source after durable reservation.
      requireThat(valid(false),'control revoked before admission')
      db.transaction(()=>{
        requireThat(validLocal(false)&&db.run("UPDATE jobs SET effect='control',updated=? WHERE id=? AND effect=''",
          db.now(),row.id)===1,'duplicate control')
        db.run("INSERT INTO sent VALUES(?,?,?,'control')",row.id,link.scope,db.now())
        db.run('INSERT INTO window_operations(job,scope,fingerprint,request_json) VALUES(?,?,?,?)',
          row.id,link.scope,request.fingerprint,canonical(request))
        db.note(row.id,{tool:'Windows UI Automation',action:request.tool==='click'?'invoke':'set value',
          target:control.automationId,evidence:'original operation reserved',next:'query original receipt',trust:'verified'})
      })
      requireThat(valid(true),'control revoked after original admission')
      const ack=proofSnapshot(await this.#methods.execute.call(this.#host,request,signal),request)
      if(!valid(true)||!ack)return null
      const history=await read()
      return history&&ack.receiptId===history.receiptId&&history.revision>=ack.revision?remember(history):null
    })
  }
}
