// Inject a cooperative release and new claim after the first successful renewal.
// No direct SQL edits, no real worker, process oracles read an empty temporary queue.
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {strict as assert} from 'node:assert'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {syncBuiltinESMExports} from 'node:module'
import cp from 'node:child_process'
const project=join(import.meta.dirname,'..')
const dir=mkdtempSync(join(tmpdir(),'orca-transfer-'))
const realFork=cp.fork
let spawned=[]
cp.fork=(...args)=>{
  const child=realFork(...args)
  spawned.push({child,done:once(child,'exit')})
  return child
}
syncBuiltinESMExports()
try{
  const archive=join(dir,'base.tar')
  execFileSync('git',['archive','0630495','-o',archive,'outputs/orca-super-agent'],{cwd:project})
  execFileSync('tar.exe',['-xf',archive,'-C',dir])
  const records=[]
  for(const [name,src] of [['0630495',dir],['TS',project]]){
    const lib=join(src,'outputs','orca-super-agent')
    const {Store,Controller}=await import(pathToFileURL(join(lib,'controller.mjs')))
    const {main}=await import(pathToFileURL(join(lib,'agent.mjs')))
    const temp=join(dir,name),file=join(temp,'project.json'),state=join(temp,'queue')
    mkdirSync(temp)
    writeFileSync(file,JSON.stringify({mode:'peer',dataDir:state,projectPath:temp,peerPath:process.execPath,
      workers:[{id:'fixture',agent:'local',roles:['any']}]}))
    const other=new Store(state)
    const before=Controller.prototype.watchdog
    let transferred=false
    Controller.prototype.watchdog=function(){
      const status=before.call(this)
      const prior=this.store.statement('select owner from watchdog_owner').get()
      assert(prior)
      this.store.releaseWatchdog(prior.owner)
      assert(other.claimWatchdog('successor'))
      transferred=true
      return status
    }
    spawned=[]
    try{
      await main(['watchdog','--follow','--once','--recover','--config',file])
      for(const {done} of spawned)await done
      assert(transferred)
      const record={name,afterRenewTransfer:transferred,forks:spawned.length,
        restartEvents:other.history(null,10,'controller_restart_requested').length,
        owner:other.statement('select owner from watchdog_owner').get()?.owner,
        tasks:other.list().length,dispatches:other.statement('select count(*) n from dispatch_audit').get().n}
      records.push(record)
      console.log(record)
      assert.equal(record.owner,'successor')
      assert.equal(record.dispatches,0)
      assert.equal(record.tasks,0)
    }finally{Controller.prototype.watchdog=before;other.close()}
  }
  writeFileSync(join(import.meta.dirname,'evidence/transfer.json'),JSON.stringify({node:process.version,records},null,2)+'\n')
  assert.deepEqual(records.map(r=>[r.forks,r.restartEvents]),[[1,1],[0,0]])
}finally{
  cp.fork=realFork;syncBuiltinESMExports()
  for(const {child} of spawned)if(child.exitCode===null&&!child.killed)child.kill()
  rmSync(dir,{recursive:true,force:true,maxRetries:6})
}
