import test from 'node:test'
import assert from 'node:assert/strict'
import {Registry} from '../work/agent/scope.mjs'
import {Store} from '../work/agent/store.mjs'
import {Supervisor} from '../work/agent/supervisor.mjs'
import {workspace,dbPath,grant,canonicalHash} from './environment.mjs'

function setup(t,{window=false,short=false,role='user'}={}){
 const root=workspace('scope-callback'),path=dbPath(root)
 let now=Date.now(),currentHook=()=>{},eventHook=()=>{},teamHook=()=>{}
 const g=grant(root,'A',now)
 if(short)g.expires=now+250
 if(window){
   g.actions.push('window')
   g.window={hwnd:1234,pid:4321,thread:12,osSession:1,processStart:'133000000000000000',
     executableSHA256:canonicalHash('toy exe'),windowClass:'ToyWindow',desktop:'ToyDesk',
     expires:g.expires,controls:[{index:1,automationId:'ToyButton',runtimeId:[42,1],id:'toy-click',
       action:'click',expectedId:'ToyResult',expectedSHA256:canonicalHash('clicked')}]}
 }
 let current=g
 const authority={
   current(){currentHook();return current},
   verifyEvent(){eventHook();return true},
   teamAllowsComputerUse(){teamHook();return true}
 }
 const db=new Store(path,()=>now),registry=new Registry(authority,()=>now,db)
 let closed=false
 const close=()=>{if(!closed){closed=true;db.close()}}
 t.after(close)
 const lease=registry.attach(g.binding,role)
 return {root,path,db,registry,lease,g,authority,now:()=>now,close,
   currentHook:f=>{currentHook=f},eventHook:f=>{eventHook=f},teamHook:f=>{teamHook=f},
   expire:()=>{now=g.expires+1},withdraw:()=>{current=null}}
}

test('real Registry current callback detaching the exact ordinary lease cannot still return valid',t=>{
 const f=setup(t)
 f.currentHook(()=>f.registry.detach(f.lease))
 assert.equal(f.lease.validity(),false)
 assert.equal(f.lease.validity(),false)
})

test('real Registry current callback clearing the original scope cannot return valid',t=>{
 const f=setup(t)
 f.currentHook(()=>f.registry.clear())
 assert.equal(f.lease.validity(),false)
})

test('wall deadline crossed within independent current callback cannot return valid',t=>{
 const f=setup(t)
 f.currentHook(()=>f.expire())
 assert.equal(f.lease.validity(),false)
})

test('real monotonic deadline crossed inside current callback cannot return valid with frozen wall clock',t=>{
 const f=setup(t,{short:true})
 assert.equal(f.lease.validity(),true)
 f.currentHook(()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,400))
 assert.equal(f.lease.validity(),false)
})

test('event verification that withdraws the exact owner grant cannot accept it',t=>{
 const f=setup(t)
 f.eventHook(()=>f.withdraw())
 assert.equal(f.lease.verify({fixture:'inert'}),false)
})

test('event verification that detaches the exact original lease cannot accept it',t=>{
 const f=setup(t)
 f.eventHook(()=>f.registry.detach(f.lease))
 assert.equal(f.lease.verify({fixture:'inert'}),false)
})

test('event verification that crosses its deadline cannot accept it',t=>{
 const f=setup(t)
 f.eventHook(()=>f.expire())
 assert.equal(f.lease.verify({fixture:'inert'}),false)
})

test('ordinary team callback that retires exact original scope cannot accept it',t=>{
 const f=setup(t)
 f.teamHook(()=>f.registry.detach(f.lease))
 assert.equal(f.lease.team(),false)
})

test('event and ordinary team callback exceptions fail closed without accepting or throwing to callers',t=>{
 const f=setup(t)
 f.eventHook(()=>{throw Error('independent source unavailable')})
 f.teamHook(()=>{throw Error('independent source unavailable')})
 assert.doesNotThrow(()=>assert.equal(f.lease.verify({fixture:'inert'}),false))
 assert.doesNotThrow(()=>assert.equal(f.lease.team(),false))
})

test('real durable window owner retirement discovered inside current callback cannot be revived on restart',t=>{
 const f=setup(t,{window:true})
 f.currentHook(()=>f.registry.detach(f.lease))
 const valid=f.lease.validity()
 const durable=f.db.windowAuthorityActive(f.lease.scope,f.lease.grant)
 f.currentHook(()=>{})
 f.close()
 const reopened=new Store(f.path,f.now)
 let resurrected=false
 try{const newRegistry=new Registry(f.authority,f.now,reopened);try{newRegistry.attach(f.g.binding,'user');resurrected=true}catch{}}
 finally{reopened.close()}
 console.log('actual window old scope valid='+valid+' durableActive='+durable+' reopened='+resurrected)
 assert.deepEqual([valid,durable,resurrected],[false,false,false])
})

function progress(f){
 return {scope:f.lease.scope,seq:1,at:f.now(),phase:'working',tool:'PowerShell',target:'fixture.log',action:'check',
  outputSHA256:canonicalHash('inert fixture'),milestone:'investigate',completed:0,retry:0,retryLimit:0,until:0,proof:'inert'}
}
for(const role of ['worker','supervisor']){
 test('real SQLite Supervisor does not persist progress if verification callback retires the '+role,t=>{
   const f=setup(t,{role:'worker'}),advisor=f.registry.attach(f.g.binding,'supervisor')
   f.eventHook(()=>f.registry.detach(role==='worker'?f.lease:advisor))
   const supervisor=new Supervisor(f.db)
   let denied=false
   try{supervisor.observe(f.lease,advisor,progress(f))}catch{denied=true}
   const rows=f.db.all('SELECT verified FROM progress WHERE scope=?',f.lease.scope)
   console.log('actual event retired='+role+' denied='+denied+' persisted='+JSON.stringify(rows))
   assert.equal(denied,true)
   assert.equal(rows.length,0)
 })
}

test('unchanged current owner can still verify, authorize team and persist ordinary actual fixture event',t=>{
 const f=setup(t,{role:'worker'}),advisor=f.registry.attach(f.g.binding,'supervisor')
 assert.equal(f.lease.validity(),true);assert.equal(f.lease.team(),true)
 assert.equal(f.lease.verify({fixture:'inert'}),true)
 new Supervisor(f.db).observe(f.lease,advisor,progress(f))
 assert.equal(f.db.all('SELECT verified FROM progress WHERE scope=?',f.lease.scope)[0]?.verified,1)
})
test('real Supervisor rechecks both local lease memberships after the last independent advisor callback',t=>{
 const f=setup(t,{role:'worker'}),advisor=f.registry.attach(f.g.binding,'supervisor')
 let postEventCalls=0
 f.eventHook(()=>f.currentHook(()=>{if(++postEventCalls===3)f.registry.detach(f.lease)}))
 let denied=false
 try{new Supervisor(f.db).observe(f.lease,advisor,progress(f))}catch{denied=true}
 const rows=f.db.all('SELECT verified FROM progress WHERE scope=?',f.lease.scope)
 assert.equal(denied,true)
 assert.equal(rows.length,0)
})

test('real ordinary current but unverified fixture event is retained without promotion',t=>{
 const f=setup(t,{role:'worker'}),advisor=f.registry.attach(f.g.binding,'supervisor')
 f.authority.verifyEvent=()=>false
 new Supervisor(f.db).observe(f.lease,advisor,progress(f))
 assert.equal(f.db.all('SELECT verified FROM progress WHERE scope=?',f.lease.scope)[0]?.verified,0)
})