import {fork} from 'node:child_process'
import {EventEmitter,once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import test from 'node:test'
import {strict as assert} from 'node:assert'
import {Store,controllerAlive} from '../outputs/orca-super-agent/controller.mjs'
import {SupervisorChild} from '../outputs/orca-super-agent/supervision.mjs'

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'ts-queue-'))
  const db=new Store(dir),other=new Store(dir)
  assert(db.claimWatchdog('one'))
  t.after(()=>{db.close();other.close();rmSync(dir,{recursive:true,force:true,maxRetries:8})})
  return {db,other,dir}
}

test('late exit/error in both orders cannot retire a replacement, including a failed spawn',t=>{
  const {db,other}=setup(t)
  other.db.exec('pragma busy_timeout=0')
  for(const noPid of [true,false])for(let bits=0;bits<32;bits++){
    const slot=new SupervisorChild()
    const old=Object.assign(new EventEmitter(),{pid:noPid?undefined:401})
    const next=Object.assign(new EventEmitter(),{pid:402})
    const launch=child=>slot.restart(db,'one',controllerAlive,()=>{
      assert.throws(()=>other.releaseWatchdog('one'),/locked/)
      return child
    },()=>{})
    assert.equal(launch(old),!noPid)
    if(noPid)old.emit('error',Error('ENOENT'))
    else{
      old.emit('error',Error('IPC'))
      assert.equal(slot.current,old)
      old.emit('exit',0)
    }
    assert(launch(next))
    for(let i=0;i<5;i++){
      if(bits&(1<<i))old.emit('exit',1)
      else old.emit('error',Error('late'))
      assert.equal(slot.current,next)
      assert.equal(launch(old),false)
    }
    next.emit('exit',0)
    assert.equal(slot.current,undefined)
  }
})

for(const fault of ['none','transfer','rollback','new-ticket','other-live']){
  test('real child before acquire: '+fault,{timeout:15000},async t=>{
    const {db,other,dir}=setup(t)
    const slot=new SupervisorChild()
    let child,ready,done
    const launch=ticket=>{
      child=fork(new URL('./admission-child.mjs',import.meta.url),[dir,ticket],{execArgv:['--no-warnings'],windowsHide:true})
      ready=once(child,'message');done=once(child,'exit')
      return child
    }
    if(fault==='rollback')db.event=()=>{throw Error('forced rollback')}
    const action=()=>slot.restart(db,'one',controllerAlive,launch,e=>assert.fail(e.message))
    if(fault==='rollback')assert.throws(action,/forced rollback/)
    else assert(action())
    t.after(()=>{if(child.exitCode===null)child.kill()})
    assert.equal((await ready)[0],'waiting')
    if(fault==='transfer'){db.releaseWatchdog('one');assert(other.claimWatchdog('two'))}
    if(fault==='new-ticket')other.db.exec("UPDATE watchdog_ticket SET nonce='replacement'")
    if(fault==='other-live')other.acquire('manual')
    const result=once(child,'message')
    child.send('proceed')
    const [m]=await result
    assert.equal(m.acquired,fault==='none')
    if(m.acquired)assert.equal(m.replay,false)
    else assert.match(m.message,fault==='other-live'?/已有总控/:/Stale or invalid/)
    assert.equal((await done)[0],0)
    assert.equal(slot.current,undefined)
    assert.equal(db.statement('select count(*) n from dispatch_audit').get().n,0)
    assert.equal(db.history(null,2,'controller_restart_requested').length,fault==='rollback'?0:1)
  })
}
test('actual agent child acquires one ticket and recovers after a kill on an empty queue',{timeout:32000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ts-actual-'))
  const config=join(dir,'project.json')
  writeFileSync(config,JSON.stringify({mode:'peer',projectPath:dir,dataDir:join(dir,'q'),peerPath:process.execPath,pollMs:500,
    workers:[{id:'fixture',agent:'peer',roles:['any']}]}))
  const db=new Store(join(dir,'q'))
  const parent=fork(new URL('../outputs/orca-super-agent/agent.mjs',import.meta.url),
    ['watchdog','--follow','--recover','--config',config],{windowsHide:true,execArgv:['--no-warnings']})
  const finished=once(parent,'exit')
  async function poll(fn,limit=21000){
    for(const start=Date.now();Date.now()-start<limit;){if(fn())return;await sleep(100)}
    assert.fail('no expected process change')
  }
  try{
    await poll(()=>db.controller()&&controllerAlive(db.controller()),6000)
    const first=db.controller()
    const request=db.history(null,1,'controller_restart_requested')[0]
    assert.equal(request.payload.pid,first.pid)
    assert.equal(db.statement('select count(*) n from watchdog_ticket').get().n,0)
    process.kill(first.pid,'SIGKILL')
    await poll(()=>db.controller()?.owner!==first.owner&&controllerAlive(db.controller()))
    assert.equal(db.history(null,10,'controller_restart_requested').length,2)
    assert.equal(db.statement('select count(*) n from dispatch_audit').get().n,0)
  }finally{
    if(parent.connected)parent.send('stop')
    await finished
    await poll(()=>!db.controller(),4000)
    db.close();rmSync(dir,{recursive:true,force:true,maxRetries:6})
  }
})
