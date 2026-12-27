// Run on the relay host behind a trusted HTTPS tunnel. One process per database.
import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {mkdirSync,readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'

const hash=s=>createHash('sha256').update(s).digest('hex')
const token=()=>randomBytes(32).toString('base64url')
const id=()=>randomBytes(16).toString('hex')
const equal=(a,b)=>typeof a==='string' && typeof b==='string' && a.length===b.length &&
  timingSafeEqual(Buffer.from(a),Buffer.from(b))
const base='qssghhyapi.xyz'
const enrollment='mobile.'+base
const deviceHost=h=>new RegExp('^m-([a-f0-9]{32})\\.'+base.replaceAll('.','\\.')+'$').exec(h)?.[1]
const allowed=p=>/^\/(?:|index\.html|api|ui\.js|style\.css|app\.webmanifest|sw\.js|icon-(?:180|192|512)\.png|ocean\.svg)$/.test(p)
const reply=(res,status,data)=>{
  if(res.destroyed || res.writableEnded)return
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
  res.end(JSON.stringify(data))
}
async function body(req,limit){
  const chunks=[];let n=0
  for await(const chunk of req){n+=chunk.length;if(n>limit)throw Error('size');chunks.push(chunk)}
  return Buffer.concat(chunks)
}
export function database(file){
  mkdirSync(dirname(file),{recursive:true,mode:0o700})
  const db=new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,hash TEXT NOT NULL,created INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);`)
  return db
}
export function invite(db){
  const code=token()
  db.prepare('INSERT INTO invites VALUES (?,?)').run(hash(code),Date.now()+86400000)
  return code
}
export function relay({file,download,port=47634,domain=base}={}){
  if(domain!==base)throw Error('Unexpected relay domain')
  const db=database(file), live=new Map(), attempts=new Map()
  function state(key){
    if(!live.has(key))live.set(key,{queue:[],pending:new Map(),polls:[]})
    return live.get(key)
  }
  function deliver(s){
    while(s.queue.length && s.polls.length){
      const poll=s.polls.shift(), job=s.queue.shift()
      if(poll.destroyed || !s.pending.has(job.id)){if(s.pending.has(job.id))s.queue.unshift(job);continue}
      reply(poll,200,job)
    }
  }
  function authorized(key,req){
    const value=req.headers.authorization
    if(typeof value!=='string'||!/^Bearer [A-Za-z0-9_-]{43}$/.test(value))return false
    const row=db.prepare('SELECT hash FROM devices WHERE id=? AND revoked=0').get(key)
    return !!row && equal(row.hash,hash(value.slice(7)))
  }
  const server=createServer({maxHeaderSize:16384,requestTimeout:35000,headersTimeout:10000},async(req,res)=>{
    const host=req.headers.host||'', path=(req.url||'').split('?')[0]
    res.setHeader('x-content-type-options','nosniff')
    try{
      if(host===enrollment){
        if(req.method==='GET' && path==='/download' && download){
          const bytes=readFileSync(download)
          res.writeHead(200,{'content-type':'application/zip','content-disposition':'attachment; filename="Orca-Mobile-Windows.zip"','cache-control':'no-store'})
          return res.end(bytes)
        }
        if(req.method==='GET' && path==='/'){
          res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'})
          return res.end('<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orca 手机控制中心</title><h1>Orca 手机控制中心</h1><p>先在自己的 Windows 电脑安装 Orca Super-Agent 和 Node.js 22.13 或更新版本。下载并解压后运行 Install-Relay.cmd，输入管理员提供的一次性邀请码。</p><a href="/download">下载 Windows 安装包</a>')
        }
        if(req.method!=='POST'||path!=='/enroll')return reply(res,404,{error:'not found'})
        const ip=req.headers['cf-connecting-ip']||req.socket.remoteAddress
        const minute=Math.floor(Date.now()/60000), k=String(ip)+':'+minute
        for(const key of attempts.keys())if(!key.endsWith(':'+minute))attempts.delete(key)
        const n=(attempts.get(k)||0)+1;attempts.set(k,n)
        if(n>20)return reply(res,429,{error:'稍后再试'})
        const q=JSON.parse((await body(req,1024)).toString())
        if(typeof q.invite!=='string'||q.invite.length!==43)return reply(res,403,{error:'邀请码无效'})
        const key=id(), secret=token(), now=Date.now()
        db.exec('BEGIN IMMEDIATE')
        try{
          const used=db.prepare('DELETE FROM invites WHERE hash=? AND expires>?').run(hash(q.invite),now)
          if(used.changes!==1){db.exec('ROLLBACK');return reply(res,403,{error:'邀请码无效或已使用'})}
          db.prepare('INSERT INTO devices(id,hash,created) VALUES (?,?,?)').run(key,hash(secret),now)
          db.exec('COMMIT')
        }catch(e){db.exec('ROLLBACK');throw e}
        return reply(res,200,{id:key,token:secret,origin:'https://m-'+key+'.'+base})
      }
      const key=deviceHost(host)
      if(!key)return reply(res,404,{error:'not found'})
      if(path.startsWith('/_relay/')){
        if(!authorized(key,req))return reply(res,401,{error:'unauthorized'})
        const s=state(key)
        if(req.method==='POST' && path==='/_relay/poll'){
          if(s.polls.length>=8)return reply(res,429,{error:'too many polls'})
          s.polls.push(res)
          const timer=setTimeout(()=>{s.polls=s.polls.filter(p=>p!==res);reply(res,200,null)},20000)
          res.once('close',()=>{clearTimeout(timer);s.polls=s.polls.filter(p=>p!==res)})
          deliver(s);return
        }
        if(req.method==='POST' && path==='/_relay/reply'){
          const q=JSON.parse((await body(req,4*1024*1024)).toString())
          const job=s.pending.get(q.id)
          if(!job||!Number.isInteger(q.status)||q.status<200||q.status>599||typeof q.data!=='string')return reply(res,404,{error:'expired'})
          const bytes=Buffer.from(q.data,'base64')
          if(bytes.length>2*1024*1024)return reply(res,413,{error:'size'})
          s.pending.delete(q.id);clearTimeout(job.timer)
          const out=job.res
          if(!out.destroyed){
            for(const h of ['content-type','cache-control','content-security-policy','referrer-policy','x-content-type-options',
              'x-frame-options','strict-transport-security','permissions-policy','set-cookie','vary','content-encoding','x-orca-center'])
              if(q.headers?.[h])out.setHeader(h,q.headers[h])
            out.writeHead(q.status);out.end(job.method==='HEAD'?undefined:bytes)
          }
          return reply(res,200,{ok:true})
        }
        return reply(res,404,{error:'not found'})
      }
      if(!['GET','HEAD','POST'].includes(req.method)||!allowed(path)||req.url.length>256||
        (req.method==='POST' && req.url!=='/api'))return reply(res,404,{error:'not found'})
      if(!db.prepare('SELECT 1 FROM devices WHERE id=? AND revoked=0').get(key))return reply(res,404,{error:'not found'})
      if(req.method==='POST' && req.headers.origin!=='https://'+host)return reply(res,403,{error:'origin'})
      const bytes=await body(req,64000), s=state(key)
      if(s.pending.size>=64)return reply(res,503,{error:'busy'})
      const jobId=id(), headers={}
      for(const h of ['origin','content-type','cookie','x-orca-client','sec-fetch-site','user-agent','accept-encoding'])
        if(req.headers[h])headers[h]=req.headers[h]
      const timer=setTimeout(()=>{s.pending.delete(jobId);reply(res,503,{error:'电脑暂时离线，请先核对操作结果。'})},25000)
      s.pending.set(jobId,{res,timer,method:req.method})
      s.queue.push({id:jobId,method:req.method,path:req.url,headers,data:bytes.toString('base64')})
      res.once('close',()=>{
        clearTimeout(timer);s.pending.delete(jobId)
        s.queue=s.queue.filter(j=>j.id!==jobId)
      })
      deliver(s)
    }catch{reply(res,400,{error:'invalid request'})}
  })
  server.listen(port,'127.0.0.1')
  return {server,close(){for(const s of live.values()){for(const p of s.polls)p.destroy();for(const j of s.pending.values()){clearTimeout(j.timer);reply(j.res,503,{error:'offline'})}}server.close();db.close()}}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const file=process.env.ORCA_RELAY_DB||'/var/lib/orca-mobile-relay/relay.sqlite'
  if(process.argv[2]==='invite'){const db=database(file);console.log(invite(db));db.close()}
  else relay({file,download:'/opt/orca-mobile-relay/Orca-Mobile-Windows.zip'})
}
