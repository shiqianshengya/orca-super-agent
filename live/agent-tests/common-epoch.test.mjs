import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {WorkerHub} from '../work/agent/worker-link.mjs'
import {installCommonEpoch,retireCommonEpoch,commonEpochCurrent} from '../work/agent/common-epoch.mjs'
import {makePacket,requestFor} from '../work/agent/delivery.mjs'
import {Owner,grant,workspace,dbPath,canonicalHash,LiveAgent} from './environment.mjs'

const childUrl=new URL('./common-epoch-child.mjs',import.meta.url)
async function setup(t,callback=()=>true){
 const root=workspace('epoch'),owner=new Owner(),g=owner.add(grant(root)),path=join(root,'mail.sqlite')
 const authority=new DatabaseSync(path)
 authority.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=3000;')
 const ticket={scope:canonicalHash(g.binding),grantSHA256:g.binding.grantSHA256,epoch:7,authorityId:canonicalHash(['test-actual-common-epoch',root]),expiresAt:g.expires}
 assert.equal(installCommonEpoch(authority,ticket),true)
 const children=[]
 const hub=new WorkerHub((b,c)=>callback({b,c,owner,authority,ticket}))
 const agent=new LiveAgent(dbPath(root),owner,{receivers:hub,auto:false})
 const advisor=agent.register(g.binding,'super')
 const count=()=>Number(authority.prepare("SELECT COUNT(*) n FROM inbox").get().n)
 const connect=async()=>{
  const child=fork(childUrl,[],{windowsHide:true,execArgv:[],stdio:['ignore','ignore','pipe','ipc']})
  const events=[];children.push(child)
  child.stderr.on('data',b=>process.stderr.write(b));child.on('message',e=>events.push(e))
  const until=async f=>{const end=Date.now()+7000;while(!events.find(f)){
    if(child.exitCode!==null||Date.now()>end)throw Error('child event missing '+JSON.stringify(events.map(e=>e.test||e.type)))
    await delay(5)
  }return events.find(f)}
  await until(e=>e.test==='child')
  child.send({test:'initialize',binding:g.binding,path,epoch:ticket})
  await until(e=>e.test==='initialized')
  hub.connect(agent,g.binding,child,{path,epoch:ticket})
  await until(e=>e.test==='ready')
  return {child,events,until,send:x=>child.send(x)}
 }
 t.after(async()=>{
  hub.close()
  for(const child of children){
   if(child.exitCode!==null||child.signalCode!==null)continue
   const ended=once(child,'exit')
   if(child.connected)child.send({test:'close'})
   await ended
  }
  await agent.close();authority.close()
 })
 const operation=(id='q-one')=>{
  const row={id,source:'worker',actor:g.binding.actorId,digest:canonicalHash(id),kind:'ask',goal:'Check local receipt'}
  const packet=makePacket(row,advisor,'message.send'),intent=requestFor(row,advisor,packet)
  const abort=new AbortController()
  return {packet,intent,abort,receiver:hub.original(g.binding,packet,abort.signal)}
 }
 return {root,owner,g,path,authority,ticket,hub,agent,count,connect,operation}
}

test('same old last transport callback retires owner in durable receiver epoch before sending; no original wire',async t=>{
 let armed=false,ownerRead=false,withdrawn=false
 const s=await setup(t,({owner,authority,ticket})=>{
  if(armed&&ownerRead&&!withdrawn){
   assert.equal(retireCommonEpoch(authority,ticket,'owner'),true)
   owner.enabled=false;withdrawn=true
  }
  return true
 })
 const original=s.owner.current.bind(s.owner)
 s.owner.current=b=>{const v=original(b);if(armed)ownerRead=true;return v}
 const c=await s.connect(),op=s.operation()
 assert.ok(op.receiver)
 armed=true
 const actual=await op.receiver.mutate(op.intent)
 assert.equal(actual,null);assert.equal(withdrawn,true);assert.equal(s.count(),0)
 c.send({test:'barrier',id:'end'})
 const b=await c.until(e=>e.test==='barrier'&&e.id==='end')
 assert.equal(b.mutates,0);assert.equal(c.events.filter(e=>e.test==='wire').length,0)
 console.log('actual durable owner retirement before original write: wire=0 inbox=0')
})
for(const role of ['owner','transport'])test('real original already sent but common '+role+' retires before receiving commit; no effect',async t=>{
 const s=await setup(t),c=await s.connect();c.send({test:'hold'});await c.until(e=>e.test==='holding')
 const op=s.operation();assert.ok(op.receiver)
 const pending=op.receiver.mutate(op.intent)
 await c.until(e=>e.test==='held')
 assert.equal(s.count(),0)
 assert.equal(retireCommonEpoch(s.authority,s.ticket,role),true)
 c.send({test:'release'})
 await c.until(e=>e.test==='denied'&&e.op==='mutate')
 op.abort.abort()
 assert.equal(await pending,null);assert.equal(s.count(),0)
 assert.equal(commonEpochCurrent(s.authority,s.ticket),false)
 assert.equal(installCommonEpoch(s.authority,s.ticket),false)
 assert.equal(installCommonEpoch(s.authority,{...s.ticket,epoch:8}),false)
 console.log('actual in-flight original retired at receiver: wire=1 inbox=0 original result unknown')
})
test('valid original commits before retirement; exact replay returns original proof without second durable or notification effect',async t=>{
 const s=await setup(t),c=await s.connect(),op=s.operation()
 assert.ok(op.receiver)
 const receipt=await op.receiver.mutate(op.intent)
 assert.equal(receipt.proof.state,'applied');assert.equal(s.count(),1)
 await c.until(e=>e.test==='mail')
 const wire=(await c.until(e=>e.test==='wire')).wire
 c.send({test:'replay',original:wire})
 c.send({test:'barrier',id:'dup'})
 const b=await c.until(e=>e.test==='barrier'&&e.id==='dup')
 assert.equal(b.mutates,2);assert.equal(b.mail,1);assert.equal(s.count(),1)
 assert.equal(retireCommonEpoch(s.authority,s.ticket,'transport'),true)
 c.send({test:'replay',original:wire})
 await c.until(e=>e.test==='denied'&&e.op==='mutate')
 assert.equal(s.count(),1)
 assert.equal(await op.receiver.status(op.intent),null)
 console.log('actual original inbox=1 notification=1; retired old read/write denied, no retry grant')
})
test('child cannot substitute epoch, authority identity or omit guarded original',async t=>{
 const s=await setup(t),c=await s.connect(),op=s.operation()
 c.send({test:'hold'});await c.until(e=>e.test==='holding')
 const pending=op.receiver.mutate(op.intent)
 const wire=(await c.until(e=>e.test==='wire')).wire
 for(const admission of [{...s.ticket,epoch:8},{...s.ticket,authorityId:'f'.repeat(64)},undefined]){
  c.send({test:'replay',original:{...wire,admission}})
 }
 c.send({test:'barrier',id:'wrong'})
 await c.until(e=>e.test==='barrier'&&e.id==='wrong')
 assert.equal(s.count(),0);assert.equal(c.events.filter(e=>e.test==='denied').length,3)
 c.send({test:'release'})
 const r=await pending
 assert.equal(r.proof.state,'applied');assert.equal(s.count(),1)
})
test('post-commit lost ACK and actual receiver exit: original durable proof after restart, no second emission; retired cannot revive',async t=>{
 const s=await setup(t),c=await s.connect(),op=s.operation()
 c.send({test:'drop'});await c.until(e=>e.test==='dropping')
 const result=op.receiver.mutate(op.intent)
 await c.until(e=>e.test==='dropped')
 assert.equal(s.count(),1)
 const end=once(c.child,'exit')
 c.send({test:'crash'})
 assert.deepEqual(await end,[74,null])
 assert.equal(await result,null)
 const next=await s.connect()
 const recovered=s.operation()
 assert.equal(recovered.intent.requestSHA256,op.intent.requestSHA256)
 const status=await recovered.receiver.status(recovered.intent)
 assert.equal(status.proof.state,'applied');assert.equal(s.count(),1)
 const originalWire=(await next.until(e=>e.test==='wire')).wire
 assert.equal(originalWire.op,'status')
 assert.equal(next.events.filter(e=>e.test==='mail'||e.op==='mutate').length,0)
 assert.equal(retireCommonEpoch(s.authority,s.ticket,'owner'),true)
 assert.equal(installCommonEpoch(s.authority,s.ticket),false)
 assert.equal(await recovered.receiver.mutate(recovered.intent),null)
 console.log('actual child exit74 after commit; new process queried only original status; inbox=1')
})

test('guarded receiver refuses omitted ticket and late legacy upgrade; durable retirement cannot be SQL-replaced',async t=>{
 const s=await setup(t)
 const {LocalMailbox}=await import('../work/agent/local-mailbox.mjs')
 assert.throws(()=>new LocalMailbox(s.path,s.g.binding,()=>true),/epoch/)
 const role='owner'
 assert.equal(retireCommonEpoch(s.authority,s.ticket,role),true)
 assert.throws(()=>s.authority.exec("UPDATE orcalive_common_admission_epochs SET owner_retired=0"),/cannot revive/)
 assert.throws(()=>s.authority.exec("DELETE FROM orcalive_common_admission_epochs"),/retirement retained/)
 assert.throws(()=>s.authority.prepare("INSERT OR REPLACE INTO orcalive_common_admission_epochs VALUES(?,?,?,?,?,0,0)")
   .run(s.ticket.scope,s.ticket.grantSHA256,s.ticket.epoch,s.ticket.authorityId,s.ticket.expiresAt),/cannot be reissued/)
 assert.equal(commonEpochCurrent(s.authority,s.ticket),false)
 const legacyPath=join(s.root,'legacy-open.sqlite')
 const legacy=new LocalMailbox(legacyPath,s.g.binding,()=>true)
 const writer=new DatabaseSync(legacyPath)
 writer.exec('PRAGMA synchronous=FULL;PRAGMA busy_timeout=3000;')
 try{
   assert.equal(installCommonEpoch(writer,s.ticket),true)
   const op=s.operation()
   assert.throws(()=>legacy.receive('mutate',op.intent,op.packet),/common epoch/)
   assert.equal(Number(writer.prepare('SELECT COUNT(*) n FROM inbox').get().n),0)
 }finally{legacy.close();writer.close()}
})
