import test from 'node:test'
import assert from 'node:assert/strict'
import {Registry} from '../work/agent/scope.mjs'
import {Store} from '../work/agent/store.mjs'
import {Supervisor} from '../work/agent/supervisor.mjs'
import {workspace,dbPath,grant,canonicalHash} from './environment.mjs'

// Finite, deterministic Cartesian cases on ACTUAL Registry/Store/Supervisor.
// Each case creates a separate real SQLite DB. No network or user data.
function fixture(t){
 const root=workspace('authority-property')
 let now=Date.now(),g=grant(root,'A',now),hook=()=>{},available=true
 const db=new Store(dbPath(root),()=>now)
 const owner={current(b){hook();return available?g:null},verifyEvent(){hook();return true},teamAllowsComputerUse(){hook();return true}}
 const registry=new Registry(owner,()=>now,db)
 t.after(()=>db.close())
 return {db,owner,registry,g,root,now:()=>now,hook:f=>{hook=f},advance:n=>{now+=n},expire:()=>{now=g.expires+1},withdraw:()=>{available=false}}
}
const roles=['user','super','worker','supervisor']
const effects=['normal','wrong-grant','mutate-input','mutate-captured','throw','same-key-reentry','independent-key']
for(const role of roles)for(const effect of effects){
 test('property attach original scope/source '+role+' / '+effect,t=>{
  const f=fixture(t),caller={...f.g.binding},expected=canonicalHash(caller),base=f.owner.current.bind(f.owner)
  if(effect==='normal'){
    const l=f.registry.attach(caller,role)
    assert.equal(l.scope,expected);assert.equal(l.source,role);assert.equal(l.validity(),true);return
  }
  if(effect==='same-key-reentry'){
    const prior=f.registry.attach(caller,role)
    let calls=0,nested,outer,denied=false,nestedDenied=false
    f.hook(()=>{if(++calls===2){f.registry.detach(prior);try{nested=f.registry.attach(caller,role)}catch{nestedDenied=true}}})
    try{outer=f.registry.attach(caller,role)}catch{denied=true}
    assert.ok(denied&&nestedDenied);assert.equal(nested,undefined);assert.equal(outer,undefined)
    f.hook(()=>{});assert.equal(prior.validity(),false)
  }else if(effect==='independent-key'){
    const other=grant(f.root,'B',f.now());let nested
    f.owner.current=b=>{
      if(canonicalHash(b)===expected){if(!nested)nested=f.registry.attach(other.binding,role);return f.g}
      return other
    }
    const original=f.registry.attach(caller,role)
    assert.ok(nested&&nested.validity()&&original.validity());assert.equal(original.scope,expected)
    return
  }else{
    if(effect==='wrong-grant')f.owner.current=b=>({...f.g,binding:{...b,taskId:'different-task'}})
    if(effect==='mutate-input')f.owner.current=b=>{b.taskId='different-task';return {...f.g,binding:{...b}}}
    if(effect==='mutate-captured')f.owner.current=()=>{caller.taskId='different-task';return {...f.g,binding:{...caller}}}
    if(effect==='throw')f.owner.current=()=>{throw Error('independent source unavailable')}
    assert.throws(()=>f.registry.attach(caller,role))
    if(effect==='mutate-input')assert.equal(canonicalHash(caller),expected)
  }
  // An independent later valid original request can proceed: reservation
  // released after denial, not a cross-role/global lock or automatic revival.
  f.owner.current=base
  const originalAgain=f.registry.attach({...f.g.binding},role)
  assert.equal(originalAgain.scope,expected);assert.equal(originalAgain.validity(),true)
 })
}
for(const operation of ['validity','team','verify'])for(const transition of ['normal','detach','withdraw','expire','throw']){
 test('property live original lease '+operation+' / '+transition,t=>{
  const f=fixture(t),lease=f.registry.attach(f.g.binding,'user')
  let hit=false
  f.hook(()=>{if(hit)return;hit=true
    if(transition==='detach')f.registry.detach(lease)
    if(transition==='withdraw')f.withdraw()
    if(transition==='expire')f.expire()
    if(transition==='throw')throw Error('independent source failed')
  })
  // Verify/team also call validity first; this property proves lack of any
  // permission following an earlier current-source failure, while the
  // dedicated original regression covers their own late callback.
  const value=operation==='verify'?lease.verify({fixture:'inert'}):lease[operation]()
  assert.equal(value,transition==='normal')
  assert.equal(hit,true)
 })
}
function progress(f,worker,seq,milestone){
 return {scope:worker.scope,seq,at:f.now(),phase:'working',tool:'PowerShell',target:'fixture.log',action:'check',
   outputSHA256:canonicalHash('inert property case'),milestone,completed:0,retry:0,retryLimit:0,until:0,proof:'inert'}
}
function counts(f,worker,seq){
 return {newProgress:f.db.one('SELECT count(*) n FROM progress WHERE scope=? AND seq=?',worker.scope,seq).n,
  notices:f.db.one('SELECT count(*) n FROM notices WHERE scope=?',worker.scope).n,
  jobs:f.db.one('SELECT count(*) n FROM jobs WHERE scope=?',worker.scope).n,
  oldProgress:f.db.one('SELECT count(*) n FROM progress WHERE scope=? AND seq<?',worker.scope,seq).n}
}
for(const mode of ['drift','loop'])for(const transition of ['normal','worker','advisor','both','wall-deadline','throw','withdraw']){
 test('property atomic triggering SQLite '+mode+' / '+transition,t=>{
   const f=fixture(t),worker=f.registry.attach(f.g.binding,'worker'),advisor=f.registry.attach(f.g.binding,'supervisor')
   const supervisor=new Supervisor(f.db),seq=mode==='drift'?2:4,milestone=mode==='drift'?'different':'investigate'
   for(let n=1;n<seq;n++){supervisor.observe(worker,advisor,progress(f,worker,n,milestone));f.advance(mode==='drift'?6000:10010)}
   let last=false
   f.hook(()=>{if(!last&&f.db.one('SELECT count(*) n FROM notices WHERE scope=?',worker.scope).n===1){
     last=true
     if(transition==='worker'||transition==='both')f.registry.detach(worker)
     if(transition==='advisor'||transition==='both')f.registry.detach(advisor)
     if(transition==='wall-deadline')f.expire()
     if(transition==='throw')throw Error('independent advisor failed inside actual insert')
     if(transition==='withdraw')f.withdraw()
   }})
   let result,error
   try{result=supervisor.observe(worker,advisor,progress(f,worker,seq,milestone))}catch(e){error=e}
   assert.equal(last,true,'actual callback reached after notice before job commit')
   const ok=transition==='normal'
   assert.equal(Boolean(result),ok);assert.equal(Boolean(error),!ok)
   assert.deepEqual(counts(f,worker,seq),{newProgress:+ok,notices:+ok,jobs:+ok,oldProgress:seq-1})
 })
}