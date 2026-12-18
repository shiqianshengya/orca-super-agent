import {spawn} from 'node:child_process'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

const origin='http://127.0.0.1:47631/'
async function online(){
  try{
    const res=await fetch(origin,{signal:AbortSignal.timeout(1800),redirect:'error'})
    const html=await res.text()
    return res.ok && html.includes('id="issue"') && html.includes('src="admin.js"')
  }catch{return false}
}
if(!await online()){
  const root=join(process.env.LOCALAPPDATA,'OrcaMobileCenter')
  mkdirSync(root,{recursive:true})
  const log=join(root,'startup.log')
  const child=spawn(process.execPath,['--no-warnings','start.mjs'],{
    cwd:import.meta.dirname,windowsHide:true,detached:true,stdio:'ignore'})
  let failed=false
  child.once('error',()=>{failed=true})
  child.unref()
  for(let n=0;n<45 && !failed && child.exitCode===null;n++){
    await delay(220)
    if(await online())break
  }
  if(!await online())throw Error('Cannot open mobile center. Check '+log)
}
console.log('Orca mobile pairing: '+origin)
