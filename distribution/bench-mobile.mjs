// Usage: node distribution/bench-mobile.mjs <extracted baseline root with mobile dependencies>
import { resolve,join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture } from '../mobile/test/fixture.mjs'
import assert from 'node:assert/strict'

const base=await import(pathToFileURL(join(resolve(process.argv[2]),'mobile/test/fixture.mjs')))
const clean=[], registry={after:fn=>clean.push(fn)}
const total=5000, samples=35
const p95=a=>+a.sort((a,b)=>a-b)[Math.ceil(.95*a.length)-1].toFixed(4)
try{
  const runs=[]
  for(const make of [base.fixture,fixture]){
    const f=await make(registry,{pushIntervalMs:0})
    const start=performance.now()
    f.store.transaction(()=>{
      for(let i=0;i<total;i++)f.store.put({id:'A-'+String(i+1).padStart(3,'0'),version:1,attempt:1,
        state:'completed',goal:'样本 '+i+' '+('x'.repeat(1500)),result:{version:1,summary:'ok'}})
      for(let i=0;i<100000;i++)f.store.event(null,'noise')
    })
    const seedMs=performance.now()-start
    const first=performance.now()
    assert.equal(f.queue.syncNotifications().unreadCount,total)
    console.log(JSON.stringify({stage:'init',seedMs,firstMs:performance.now()-first}))
    runs.push(f)
  }
  for(const name of ['sync','tasks','home','changed','search']){
    const durations=[[],[]]
    for(let i=-3;i<samples;i++){
      const output=[]
      for(const j of i%2?[0,1]:[1,0]){
        const f=runs[j]
        if(name==='changed')f.store.change('A-010',{state:'attention',attempt:i+8})
        const q={op:name==='search'?'tasks':name,query:name==='search'?'样本 495':'',page:0}
        const start=performance.now()
        const r=['sync','changed'].includes(name)?f.queue.syncNotifications():f.queue.request(q)
        const ms=performance.now()-start
        if(i>=0)durations[j].push(ms)
        output[j]=JSON.stringify(r,(k,v)=>['heartbeat','updatedAt','createdAt'].includes(k)||k==='id'&&typeof v==='string'&&!v.startsWith('A-')?undefined:v)
      }
      assert.equal(output[0],output[1],name)
    }
    const [before,after]=durations.map(p95)
    console.log(JSON.stringify({name,total,samples,before,after,ratio:+(before/after).toFixed(2)}))
  }
} finally {for(const fn of clean.reverse())fn()}
