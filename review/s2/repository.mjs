// A fresh child per run. All Git/gh calls are trapped before the engine imports node:child_process.
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {promisify} from 'node:util'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,appendFileSync,readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const old=process.argv.includes('--before')
const [mode,dir,phase]=process.argv.slice(3)
const base=resolve(old?(process.env.S2_EXPORT||'work/base'):'','outputs/orca-super-agent')
const modulePath=pathToFileURL(join(base,'controller.mjs'))
const count=dir=>readFileSync(join(dir,'writes'),'utf8').trim().split('\n').filter(Boolean).length
if(!mode){
  const {Store}=await import(modulePath)
  for(const test of ['transfer','crash','timeout','visible']){
    const path=mkdtempSync(resolve('work','repo-'))
    writeFileSync(join(path,'writes'),'')
    const db=new Store(path)
    const {id}=db.create('唯一动作，只创建 GitHub 私有仓库',{requiresGitHub:true})
    const records=[]
    for(const run of ['initial','fresh','absent','lookup','changed','approved']){
      if(test==='transfer'&&run!=='initial')break
      if(!['initial','fresh'].includes(run)){
        const key=db.get(id).repositoryIntent?.key
        db.update(id,['changed','approved'].includes(run)?'已核实并采用 fixture/demo '+key:'核对原建仓回执')
      }
      const result=cp.spawnSync(process.execPath,['--no-warnings',import.meta.filename,old?'--before':'--after',test,path,run],
        {encoding:'utf8',windowsHide:true,timeout:8000,env:{S2_EXPORT:process.env.S2_EXPORT,SystemRoot:process.env.SystemRoot,TEMP:path,HOME:path,USERPROFILE:path}})
      assert.equal(result.status,test==='crash'&&run==='initial'?77:0,result.stderr)
      const item=db.get(id)
      records.push({run,status:result.status,state:item.state,unknown:!!item.repositoryIntent,writes:count(path),
        intents:db.history(id,10,'repository_intent').length,events:db.history(id).map(x=>x.kind),source:item.githubRepo?.source})
    }
    db.close()
    console.log(JSON.stringify({node:process.version,old,test,records}))
    if(test==='transfer')assert.equal(count(path),Number(old))
    else if(old&&test==='crash')assert.equal(records[1].writes,2)
    else if(!old){
      assert.equal(records[1].state,'needs_input')
      assert(records[1].unknown)
      assert.equal(records[1].intents,1)
      assert.equal(count(path),1)
      for(const record of records.slice(2,5)){
        assert.equal(record.state,'needs_input')
        assert(record.unknown)
        assert.equal(record.writes,1)
      }
      assert.equal(records[5].source,'acknowledged')
      assert.equal(records[5].state,'completed')
      assert(!records[5].unknown)
    }
  }
}else{
  let db,c
  const fake=()=>{throw Error('no executable permitted')}
  fake[promisify.custom]=async (bin,args)=>{
    if(bin==='fake-git'&&args[0]==='remote')return {stdout:''}
    assert.equal(bin,'fake-gh')
    if(args[3]==='user')return {stdout:'fixture'}
    if(args[0]==='api'){
      if(['lookup','changed','approved'].includes(phase)||(mode==='visible'&&phase==='initial'&&count(dir)))return {stdout:JSON.stringify({full_name:'fixture/demo',private:true})}
      if(mode==='transfer'&&count(dir)===0){
        // Recreate the exact routing state under a new grant (ABA).
        db.release(c.owner)
        db.acquire('new')
        db.change('A-001',{state:'routing'},'successor_claim',{})
      }
      throw Object.assign(Error('not visible'),{stderr:'HTTP 404'})
    }
    assert.deepEqual(args,['repo','create','fixture/demo','--private'])
    appendFileSync(join(dir,'writes'),'created\n',{flush:true})
    if(mode==='crash'&&phase==='initial')process.exit(77)
    if(mode==='timeout'||mode==='visible')throw Error('ack lost')
    return {stdout:''}
  }
  cp.execFile=fake
  syncBuiltinESMExports()
  const {Store,Controller}=await import(modulePath)
  db=new Store(dir)
  c=new Controller({projectPath:dir,github:{repository:phase==='changed'?'other':'demo'},workers:[],ghPath:'fake-gh',gitPath:'fake-git'},db,{})
  c.start()
  await c.route(db.get('A-001'))
  c.close()
  db.close()
}
