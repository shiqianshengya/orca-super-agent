// A trusted embedding application owns the native Peer. Only the inherited
// fork channel is used. No module, command, address or proof is taken from config.
import {randomUUID} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';
import {identifier,validIntent,canonical,canonicalHash,kinds,type Intent,type Principal,type OperationKind} from './contract-v2.mjs';
import {channel,currentStop,type Peer} from './native-v2.mjs';
import {admittedTransmission,type Journal,type Reply} from './operation-journal.mjs';

const protocol='orca-private-fork/v2';
const remote=new WeakSet<Peer>();
const fail=():never=>{throw Error('V2 receiver unavailable or ownership changed')};
type Dict=Record<string,unknown>;
type Result=Reply<unknown>|null;
function validatedKinds(list:unknown):readonly OperationKind[]|undefined {
  if(list===undefined)return;
  if(!Array.isArray(list)||!list.every((k):k is OperationKind=>kinds.some(kind=>k===kind))||new Set(list).size!==list.length)return fail();
  return Object.freeze([...list]);
}
type Queue=Journal & {
  queueIdentity():string;
  get(id:string):Dict;
  pausedBy(task:Dict):unknown;
};
function pinOf(value:unknown,scope:string):Principal{
  const p=value as Principal;
  if(!p||!identifier(p.receiverId)||!identifier(p.runtimeId)||!identifier(scope)||p.queueScope!==scope)return fail();
  return Object.freeze({receiverId:p.receiverId,queueScope:scope,runtimeId:p.runtimeId});
}
function validateHandoff(db:Queue,i:Intent,retry:string|undefined,pid:number){
  if(!admittedTransmission(db,i,retry)||db.queueIdentity()!==i.queueScope)return fail();
  const grant=db.statement(`SELECT c.owner,c.pid,g.parent FROM controller c JOIN controller_grant g ON c.owner=g.controller
    WHERE g.supervisor IS NULL OR EXISTS(SELECT 1 FROM watchdog_owner w WHERE w.owner=g.supervisor AND w.pid=g.parent)`).get();
  if(grant?(grant.pid!==pid&&grant.parent!==pid):db.statement('SELECT 1 FROM controller').get())return fail();
  if(i.kind!=='worker.start'&&i.kind!=='agent.launch'){
    if(i.grantSHA256!==canonicalHash([grant?.owner??null,i.queueScope]))return fail();
    if((i.kind==='worker.stop'||i.kind==='terminal.close')&&
       (!grant||!currentStop(db,db.get(i.taskId),i)))return fail();
    return;
  }
  if(!grant||i.grantSHA256!==canonicalHash(grant.owner))return fail();
  const t=db.get(i.taskId);
  if(t.state!=='launching'||t.run||t.launchToken!==i.launchToken||t.attempt!==i.attempt||
      t.version!==i.runVersion||t.runVersion!==i.runVersion||db.pausedBy(t))return fail();
  const pending=db.statement(`SELECT intent FROM dispatch_audit WHERE task_id=? AND version=? AND attempt=?
    AND receipt IS NULL AND usage IS NULL`).get(i.taskId,i.runVersion,i.attempt);
  if(typeof pending?.intent!=='string')return fail();
  const a=JSON.parse(pending.intent);
  if(a.operationId!==i.operationId||a.dispatchKey!==i.dispatchKey||a.version!==i.runVersion||a.attempt!==i.attempt)return fail();
}
function mutation(db:Queue,peer:Peer,i:Intent,data:Dict,pid:number){
  const {argv,content,retryId,target}=data;
  if(!Array.isArray(argv)||!argv.every(a=>typeof a==='string')||typeof content!=='string'||
     (retryId!==undefined&&!identifier(retryId)))return fail();
  const bytes=Buffer.from(content,'base64');
  if(bytes.toString('base64')!==content)return fail();
  const port=channel(peer,argv,bytes,target);
  return db.transaction(()=>{
    validateHandoff(db,i,retryId,pid);
    // A watchdog proxy forwards, only the last host claims this transmission.
    if(!remote.has(peer)){
      const key=canonicalHash([i.kind,i.dispatchKey,retryId??null]);
      if(Number(db.event(i.taskId,'native_ipc_handoff',{operationId:i.operationId,retryId:retryId??null},
        'native-ipc:'+key))!==1)return fail();
    }
    // The native receiver is still responsible for fencing in its own commit.
    return {pending:port.mutate(i,retryId)};
  }).pending;
}
export function bindReceiverChild(child:ChildProcess,db:Queue,peer:Peer){
  const pin=pinOf(peer.principal,db.queueIdentity()),pid=child.pid;
  if(!pid||!child.connected)return fail();
  let session:string|undefined;
  const registeredKinds=validatedKinds(peer.registeredKinds);
  const current=()=>child.connected&&db.queueIdentity()===pin.queueScope&&canonical(pin)===canonical(peer.principal)&&
    (registeredKinds===undefined?peer.registeredKinds===undefined:canonical(registeredKinds)===canonical(peer.registeredKinds));
  async function handle(m:Dict){
    if(!current()||!identifier(m.session))return fail();
    if(m.method==='hello'&&!session&&m.scope===pin.queueScope){session=m.session;return registeredKinds===undefined?pin:{...pin,registeredKinds:[...registeredKinds]}}
    if(m.session!==session||!session)return fail();
    if(m.method==='read')return peer.read(m.query);
    const i=m.intent;
    if(!validIntent(i)||i.queueScope!==pin.queueScope||i.runtimeId!==pin.runtimeId||i.receiverId!==pin.receiverId||(registeredKinds!==undefined&&!registeredKinds.includes(i.kind)))return fail();
    switch(m.method){
      case 'capability':return peer.capability(i);
      case 'status':return peer.status(i);
      case 'mutate':return mutation(db,peer,i,m,pid!);
      default:return fail();
    }
  }
  function receive(m:Dict){
    if(m?.protocol!==protocol||!identifier(m.id))return;
    const send=(ok:boolean,value?:unknown)=>{
      if(!child.connected)return;
      try{child.send({protocol,session:m.session,id:m.id,ok,value},()=>{})}catch{/* resolve by original status only */}
    };
    void handle(m).then(value=>send(current(),value)).catch(()=>send(false));
  }
  const close=()=>{session=undefined;child.off('message',receive);child.off('disconnect',close);child.off('exit',close)};
  child.on('message',receive).once('disconnect',close).once('exit',close);
  return close;
}

// The random session and call IDs correlate replies; trust comes from the
// launching process and private pipe, never from the IDs themselves.
export async function inheritReceiver(scope:string){
  if(!process.send||!process.connected)return;
  const session=randomUUID();
  const pending=new Map<string,(ok:boolean,value?:unknown)=>void>();
  let closed=false;
  function receive(m:Dict){
    if(m?.protocol===protocol&&m.session===session&&identifier(m.id))pending.get(m.id)?.(m.ok===true,m.value);
  }
  function close(){
    closed=true;
    process.off('message',receive).off('disconnect',close);
    for(const settle of pending.values())settle(false);
  }
  process.on('message',receive).once('disconnect',close);
  function call<T=unknown>(method:string,body:Dict):Promise<T>{
    return new Promise((resolve,reject)=>{
      if(closed||!process.send||!process.connected)return fail();
      const id=randomUUID();
      const done=(ok:boolean,value?:unknown)=>{
        if(!pending.delete(id))return;
        clearTimeout(timer);
        if(ok)resolve(value as T);else reject(Error('V2 receiver did not confirm '+method));
      };
      const timer=setTimeout(()=>done(false),method==='hello'?3000:30000);
      pending.set(id,done);
      try{process.send({protocol,session,id,method,...body},(err:Error|null)=>{if(err)done(false)})}catch{done(false)}
    });
  }
  try{
    const hello=await call<Dict>('hello',{scope});
    const principal=pinOf(hello,scope);
    const registeredKinds=validatedKinds(hello.registeredKinds);
    const peer:Peer={principal,
      ...(registeredKinds===undefined?{}:{registeredKinds}),
      read:query=>call('read',{query}),
      capability:intent=>call('capability',{intent}),
      status:intent=>call<Result>('status',{intent}),
      mutate:(intent,retryId,{argv,content,target})=>call<Result>('mutate',{intent,retryId,argv,target,
        content:Buffer.from(content).toString('base64')})};
    remote.add(peer);
    return {peer,close};
  }catch{close();return}
}
