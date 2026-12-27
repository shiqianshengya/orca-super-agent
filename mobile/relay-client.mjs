import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {createServer,request} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {createInterface} from 'node:readline/promises'
import {stdin,stdout} from 'node:process'

const enrollment='https://mobile.qssghhyapi.xyz'
const dir=join(process.env.LOCALAPPDATA,'OrcaMobileCenter')
const file=join(dir,'relay-device.json')
export function identity(){
  try{
    const d=JSON.parse(readFileSync(file,'utf8'))
    if(!/^[a-f0-9]{32}$/.test(d.id)||!/^[A-Za-z0-9_-]{43}$/.test(d.token)||
      d.origin!=='https://m-'+d.id+'.qssghhyapi.xyz')throw Error('Invalid relay identity')
    return d
  }catch(e){if(e.code==='ENOENT')return;throw e}
}
export async function enroll(){
  if(identity())return identity()
  const rl=createInterface({input:stdin,output:stdout})
  let invite
  try{invite=(await rl.question('请输入管理员提供的一次性邀请码 ')).trim()}finally{rl.close()}
  const r=await fetch(enrollment+'/enroll',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'content-type':'application/json'},body:JSON.stringify({invite})})
  if(!r.ok)throw Error('配对失败，请检查邀请码。')
  const d=await r.json()
  if(!/^[a-f0-9]{32}$/.test(d.id)||!/^[A-Za-z0-9_-]{43}$/.test(d.token)||
    d.origin!=='https://m-'+d.id+'.qssghhyapi.xyz')throw Error('Invalid relay response')
  mkdirSync(dir,{recursive:true})
  writeFileSync(file,JSON.stringify(d),{flag:'wx',mode:0o600})
  return d
}
// The relay can request only the mobile listener. No admin port or arbitrary URL is accepted.
export function runRelay(device,local,signal,onState=()=>{},requestRelay=fetch){
  const dest=new URL(local)
  if(dest.hostname!=='127.0.0.1'||dest.protocol!=='http:')throw Error('Invalid local listener')
  const headers={authorization:'Bearer '+device.token,'content-type':'application/json'}
  const allowed=/^\/(?:|index\.html|api|ui\.js|style\.css|app\.webmanifest|sw\.js|icon-(?:180|192|512)\.png|ocean\.svg)(?:\?[^#]*)?$/
  async function forward(job){
    if(!job || !['GET','HEAD','POST'].includes(job.method)||!allowed.test(job.path)||
      (job.method==='POST'&&job.path!=='/api'))throw Error('Invalid relay job')
    const h={host:new URL(device.origin).host,'x-forwarded-proto':'https'}
    for(const k of ['origin','content-type','cookie','x-orca-client','sec-fetch-site','user-agent','accept-encoding'])
      if(typeof job.headers?.[k]==='string')h[k]=job.headers[k]
    const bytes=Buffer.from(job.data||'','base64')
    if(bytes.length>64000)throw Error('Invalid relay body')
    return await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:dest.port,path:job.path,method:job.method,headers:h,timeout:18000},res=>{
        const chunks=[];let size=0
        res.on('data',b=>{size+=b.length;if(size>2*1024*1024){res.destroy(Error('Response too large'));return}chunks.push(b)})
        res.on('error',reject)
        res.on('end',()=>resolve({id:job.id,status:res.statusCode,headers:res.headers,data:Buffer.concat(chunks).toString('base64')}))
      })
      req.on('timeout',()=>req.destroy(Error('timeout')));req.on('error',reject);req.end(bytes)
    })
  }
  async function post(path,value){
    const r=await requestRelay(device.origin+path,{method:'POST',headers,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(28000)]),
      body:value===undefined?undefined:JSON.stringify(value)})
    if(!r.ok)throw Error('relay HTTP '+r.status)
    return r.json()
  }
  return Promise.all(Array.from({length:4},async()=>{
    let failures=0
    while(!signal.aborted){
      try{
        const job=await post('/_relay/poll')
        onState(true);failures=0
        if(job){
          let result
          try{result=await forward(job)}catch{result={id:job.id,status:503,headers:{'content-type':'application/json'},data:Buffer.from('{"error":"连接中断，请先核对操作结果。"}').toString('base64')}}
          // A lost reply is never replayed to the local queue.
          await post('/_relay/reply',result)
        }
      }catch{
        if(signal.aborted)break
        onState(false)
        await delay(Math.min(30000,1000*2**Math.min(failures++,5)),undefined,{signal}).catch(()=>{})
      }
    }
  }))
}
if(process.argv[2]==='enroll')enroll().then(()=>console.log('电脑已绑定独立手机入口。')).catch(e=>{console.error(e.message);process.exitCode=1})
