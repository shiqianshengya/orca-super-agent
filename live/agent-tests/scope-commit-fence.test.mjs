import test from 'node:test'
import assert from 'node:assert/strict'
import {Registry} from '../work/agent/scope.mjs'
import {Store} from '../work/agent/store.mjs'
import {Supervisor} from '../work/agent/supervisor.mjs'
import {workspace,dbPath,grant,canonicalHash} from './environment.mjs'

function fixture(t){
 const root=workspace('commit-fence')
 let now=Date.now(),hook=()=>{}
 const g=grant(root,'A',now),db=new Store(dbPath(root),()=>now)
 const owner={current(binding){hook(binding);return g},verifyEvent(){return true},teamAllowsComputerUse(){return true}}
 const registry=new Registry(owner,()=>now,db)
 t.after(()=>db.close())
 return {g,db,owner,registry,now:()=>now,advance:ms=>{now+=ms},hook:f=>{hook=f}}
}
function event(f,worker,seq,milestone){
 return {scope:worker.scope,seq,at:f.now(),phase:'working',tool:'PowerShell',target:'fixture.log',action:'check',
  outputSHA256:canonicalHash('inert fixture'),milestone,completed:0,retry:0,retryLimit:0,until:0,proof:'inert'}
}
function counts(f,worker,seq){
 return {
   triggerProgress:f.db.one('SELECT count(*) n FROM progress WHERE scope=? AND seq=?',worker.scope,seq).n,
   notices:f.db.one('SELECT count(*) n FROM notices WHERE scope=?',worker.scope).n,
   jobs:f.db.one('SELECT count(*) n FROM jobs WHERE scope=?',worker.scope).n,
   oldProgress:f.db.one('SELECT count(*) n FROM progress WHERE scope=? AND seq<?',worker.scope,seq).n
 }
}
for(const mode of ['drift','loop']){
 test('real SQLite '+mode+' final advisor insert callback retiring worker rolls back whole triggering transaction',t=>{
   const f=fixture(t),worker=f.registry.attach(f.g.binding,'worker'),advisor=f.registry.attach(f.g.binding,'supervisor')
   const supervisor=new Supervisor(f.db),milestone=mode==='drift'?'different':'investigate',seq=mode==='drift'?2:4
   for(let i=1;i<seq;i++){supervisor.observe(worker,advisor,event(f,worker,i,milestone));f.advance(mode==='drift'?6000:10010)}
   let retiredDuringInsert=false
   // Exact trigger: notices row exists in SAME uncommitted SQLite transaction,
   // before Store.insert has admitted advisor's job. Actual independent owner
   // callback retires worker, while advisor grant is still valid.
   f.hook(()=>{if(!retiredDuringInsert&&f.db.one('SELECT count(*) n FROM notices WHERE scope=?',worker.scope).n===1){
     retiredDuringInsert=true;f.registry.detach(worker)
   }})
   let denied=false
   try{supervisor.observe(worker,advisor,event(f,worker,seq,milestone))}catch{denied=true}
   const observed=counts(f,worker,seq)
   console.log('actual '+mode+' after last insert callback retired='+retiredDuringInsert+' denied='+denied+' rows='+JSON.stringify(observed))
   assert.equal(retiredDuringInsert,true)
   assert.equal(denied,true)
   assert.deepEqual(observed,{triggerProgress:0,notices:0,jobs:0,oldProgress:seq-1})
 })
}
test('real ordinary current drift still inserts verified progress, notice and advisor job once',t=>{
 const f=fixture(t),worker=f.registry.attach(f.g.binding,'worker'),advisor=f.registry.attach(f.g.binding,'supervisor')
 const supervisor=new Supervisor(f.db)
 supervisor.observe(worker,advisor,event(f,worker,1,'different'));f.advance(6000)
 const result=supervisor.observe(worker,advisor,event(f,worker,2,'different'))
 assert.equal(result.status,'ask')
 assert.deepEqual(counts(f,worker,2),{triggerProgress:1,notices:1,jobs:1,oldProgress:1})
})

test('Registry cannot attach binding B if independent current mutates the exact caller binding A',t=>{
 const f=fixture(t),caller={...f.g.binding},original=canonicalHash(caller)
 let issued
 f.owner.current=b=>{b.taskId='different-task-B';return {...f.g,binding:{...b}}}
 try{issued=f.registry.attach(caller,'user')}catch{}
 console.log('actual mutable A->B issued='+Boolean(issued)+' originalScopeChanged='+(canonicalHash(caller)!==original))
 assert.equal(issued,undefined)
 assert.equal(canonicalHash(caller),original)
})

test('Registry cannot attach binding B if owner callback mutates captured caller A and returns B',t=>{
 const f=fixture(t),caller={...f.g.binding}
 let issued
 f.owner.current=()=>{caller.taskId='different-task-B';return {...f.g,binding:{...caller}}}
 try{issued=f.registry.attach(caller,'user')}catch{}
 assert.equal(issued,undefined)
})

test('Registry same-key reentry during prior original validity callback cannot overwrite nested lease',t=>{
 const f=fixture(t),prior=f.registry.attach(f.g.binding,'user')
 let calls=0,nested,outer,nestedDenied=false,outerDenied=false
 f.hook(()=>{if(++calls===2){
   f.registry.detach(prior)
   try{nested=f.registry.attach(f.g.binding,'user')}catch{nestedDenied=true}
 }})
 try{outer=f.registry.attach(f.g.binding,'user')}catch{outerDenied=true}
 f.hook(()=>{})
 console.log('actual old lease reentry nestedIssued='+Boolean(nested)+' nestedCurrent='+(nested?.validity()??false)+' outerIssued='+Boolean(outer))
 assert.equal(nestedDenied,true)
 assert.equal(outerDenied,true)
 assert.equal(nested,undefined)
 assert.equal(outer,undefined)
 assert.equal(prior.validity(),false)
 // Explicit later original attachment is independent, proving finally freed
 // the same-key reservation (not a broad permanent owner lock).
 const fresh=f.registry.attach(f.g.binding,'user')
 assert.equal(fresh.validity(),true)
})