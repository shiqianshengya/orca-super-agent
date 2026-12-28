import {createServer} from 'node:http'
import {createHash, randomBytes, randomInt, timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {brotliCompressSync,gzipSync} from 'node:zlib'
import QRCode from 'qrcode'
import {Problem} from './queue.mjs'
import {fixedAddress} from './probe.mjs'
import {allowedPushEndpoint,sendWebPush} from './notify.mjs'

const digest = s => createHash('sha256').update(s).digest()
const lifetime = 7 * 86400
const files = new Map()
for(const [file,mime] of Object.entries({
  '/index.html':'text/html; charset=utf-8','/ui.js':'text/javascript; charset=utf-8','/style.css':'text/css',
  '/app.webmanifest':'application/manifest+json','/sw.js':'text/javascript','/icon-192.png':'image/png',
  '/icon-512.png':'image/png','/icon-180.png':'image/png','/ocean.svg':'image/svg+xml'
})) files.set(file,{mime,bytes:readFileSync(new URL('./public'+file,import.meta.url))})
// Keep the first screen to one round trip on high latency mobile connections.
const dataUri=(type,buf)=>'data:'+type+';base64,'+buf.toString('base64')
const mark=dataUri('image/svg+xml',readFileSync(new URL('./icon.svg',import.meta.url)))
const style=files.get('/style.css').bytes.toString().replace('/ocean.svg',dataUri('image/svg+xml',files.get('/ocean.svg').bytes))
const styleHash="'sha256-"+digest(style.replaceAll('\r\n','\n')).toString('base64')+"'"
const index=files.get('/index.html')
const page=index.bytes.toString().replaceAll('/icon-192.png',mark)
  .replace('src="/ui.js"', 'src="/ui.js?v='+digest(files.get('/ui.js').bytes).toString('hex').slice(0,16)+'"')
  .replace('<link rel="stylesheet" href="/style.css">',()=>'<style>'+style+'</style>')
function bundle(content,mime=index.mime){
  const bytes=Buffer.from(content)
  return {mime,bytes,gzip:gzipSync(bytes),br:brotliCompressSync(bytes)}
}
const first=bundle(page.replace('<html ','<html data-pair '))
files.set('/ui.js',bundle(files.get('/ui.js').bytes,files.get('/ui.js').mime))
files.set('/index.html',bundle(page.replace('<div id="welcome">','<div id="welcome" hidden>')))
files.set('/',files.get('/index.html'))
const adminFiles=new Map(['index.html','admin.js','style.css'].map((name,i)=>[i?'/'+name:'/',{
  mime:['text/html; charset=utf-8','text/javascript; charset=utf-8','text/css'][i],
  bytes:readFileSync(new URL('./admin/'+name,import.meta.url))}]))

const bind=(server,port)=>new Promise((resolve,reject)=>{
  server.once('error',reject)
  server.listen(port,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port))
})
function send(res,status,object) {
  const data=Buffer.from(JSON.stringify(object))
  const gzip=data.length>1024 && /\bgzip\b/i.test(res.req.headers['accept-encoding']||'')
  if(gzip)res.setHeader('content-encoding','gzip')
  res.writeHead(status,{'content-type':'application/json; charset=utf-8'})
  res.end(gzip?gzipSync(data,{level:3}):data)
}
function fail(message,status=403) { throw new Problem(message,status) }
const marker=randomBytes(16).toString('hex')
function handler(originFor,assets,api,testing=()=>undefined) {
  return createServer({maxHeaderSize:16384,requestTimeout:12000,headersTimeout:8000}, async (req,res)=>{
    const app=assets===files
    res.setHeader('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self' "+(app?styleHash:'')+"; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; img-src 'self' data:; connect-src 'self'")
    res.setHeader('referrer-policy','no-referrer')
    res.setHeader('x-content-type-options','nosniff')
    res.setHeader('x-frame-options','DENY')
    res.setHeader('cache-control','no-store')
    res.setHeader('permissions-policy','geolocation=(), microphone=(), camera=()')
    try {
      const origin=originFor() || testing()
      if (!origin || req.headers.host !== new URL(origin).host ||
          (origin.startsWith('https:') && req.headers['x-forwarded-proto'] !== 'https')) fail('入口未启用。')
      if(origin.startsWith('https:')) res.setHeader('strict-transport-security','max-age=86400')
      const path=req.url.split('?')[0]
      if(!originFor() && !(req.method==='HEAD' && req.url==='/')){
        if(req.method==='GET' && ['/','/index.html'].includes(path)){
          res.writeHead(503,{'content-type':'text/html; charset=utf-8','retry-after':'10'})
          return res.end('<meta charset="utf-8"><meta http-equiv="refresh" content="10"><p>入口正在验证，10 秒后自动重连。</p>')
        }
        fail('入口未启用。')
      }
      if (['GET','HEAD'].includes(req.method) && assets.has(path)) {
        if(req.method==='HEAD')res.setHeader('x-orca-center',marker)
        const asset=app && (path==='/' || path==='/index.html') && !req.headers.cookie ? first : assets.get(path)
        const {mime}=asset
        const accepts=req.headers['accept-encoding']||''
        const encoding=asset.br && (/\bbr\b/.test(accepts)?'br':/\bgzip\b/.test(accepts)?'gzip':null)
        if(encoding)res.setHeader('content-encoding',encoding)
        if(asset.br)res.setHeader('vary','accept-encoding')
        if(app && path==='/ui.js')res.setHeader('cache-control','private, max-age=3600')
        const bytes=encoding ? asset[encoding] : asset.bytes
        res.writeHead(200,{'content-type':mime,'content-length':bytes.length})
        return res.end(req.method==='HEAD'?null:bytes)
      }
      if(req.method!=='POST'||req.url!=='/api') fail('未找到。',404)
      if(req.headers.origin!==origin || req.headers['x-orca-client']!=='mobile-2' ||
          req.headers['content-type']!=='application/json' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')) fail('来源不匹配。')
      const chunks=[]
      let size=0
      for await (const chunk of req) {
        size+=chunk.length
        if(size>64000) fail('内容过长。',413)
        chunks.push(chunk)
      }
      let data
      try {data=JSON.parse(Buffer.concat(chunks).toString('utf8'))} catch {fail('请求格式无效。',400)}
      if(!data || Array.isArray(data) || typeof data.op!=='string') fail('请求格式无效。',400)
      if(originFor()!==origin)fail('入口已变更。',409)
      send(res,200,await api(data,req,res))
    } catch(e) {
      if(e instanceof Problem) send(res,e.status,{error:e.message})
      else send(res,500,{error:'连接队列失败，请在电脑检查原队列与调度者。'})
    }
  })
}

export async function gateway(queue,{adminPort=0,localOnly=false,fixedOrigin,phonePort=0,clock=Date.now,onStop=()=>{},fetchImpl,pushHosts,pushIntervalMs=15000}={}) {
  if(fixedOrigin!==undefined)fixedAddress(fixedOrigin)
  if(localOnly && fixedOrigin || phonePort && (!fixedOrigin || phonePort===adminPort))throw Error('Invalid phone listener')
  let pending
  let publicOrigin, pairedOrigin, adminOrigin, qr, secret, expires=0, attempts=0, closed=false, pushTimer=null
  const devices=new Map()
  const cursors=new Map()
  function revoke(key,d){
    devices.delete(key)
    for(const [url,c] of cursors)if(c.id===d.id)cursors.delete(url)
    // A busy database must not leave a revoked session or an active push cursor.
    try{queue.removePushSubscription?.({deviceId:d.id})}catch{}
  }
  let invitation
  const roleOf = d => d.role ?? 'owner'
  const identity = d => ({...d, role:roleOf(d), memberId:d.memberId ?? d.id})
  const roster = () => [...devices.values()].map(identity)
  function manage(q, source, issuer) {
    if (q.op==='issue') {
      if (!publicOrigin) fail('移动入口尚未启用。',409)
      const role = q.role ?? 'owner'
      if (!['owner','member'].includes(role)) fail('设备角色无效。',400)
      const member = roster().find(d=>d.memberId===q.memberId)
      if (q.memberId!==undefined && !member) fail('成员不存在。',404)
      invitation={role,memberId:member?.memberId,issuer}
      secret=String(randomInt(1_000_000_000_000)).padStart(12,'0')
      expires=clock()+5*60000
      attempts=0
      return {code:secret,expires}
    }
    if (q.op==='members') return {devices:roster()}
    if (q.op==='usage') return queue.usage()
    const entry=[...devices].find(([,d])=>d.id===q.id)
    if (!entry) {
      if (q.op==='revoke' && source==='admin') return {ok:true}
      fail('设备不存在。',404)
    }
    const [key,d]=entry
    if (q.op==='set_role') {
      if (!['owner','member'].includes(q.role)) fail('设备角色无效。',400)
      d.role=q.role
    } else {
      revoke(key,d)
      audit({action:'revoke',targetDeviceId:d.id,targetDeviceName:d.name,source})
    }
    return {ok:true}
  }
  const name=localOnly?'orca-test':'__Host-orca-mobile'
  const cookie=(res,token,max)=>res.setHeader('set-cookie',name+'='+token+'; Path=/; SameSite=Strict; HttpOnly; Max-Age='+max+(localOnly?'':'; Secure'))
  const purge=()=>{for(const [id,d] of devices)if(d.expires<=clock())revoke(id,d)}
  const audit=(entry)=>{try{queue.recordAudit?.(entry)}catch{}}
  let pushing=false
  async function dispatchPush(){
    if(closed || pushing || !queue.syncNotifications)return {sent:0}
    pushing=true
    try { return await deliver() } finally { pushing=false }
  }
  async function deliver(){
    purge()
    queue.syncNotifications()
    if(!cursors.size || !publicOrigin)return {sent:0}
    let sent = 0
    const vapid=queue.vapidKeys()
    for(const sub of queue.pushSubscriptions()){
      const c=cursors.get(sub.endpoint)
      if(!c || c.id!==sub.deviceId || sub.origin!==publicOrigin)continue
      for(const {seq,...note} of queue.noticesAfter(c.seq)){
        if(closed || cursors.get(sub.endpoint)!==c || sub.origin!==publicOrigin || c.expires<=clock())break
        // Commit the redacted original identity before emitting bytes. No native negative-receipt API.
        const op=queue.reservePush?.(sub,note.id)
        if(!op){c.seq=seq;continue}
        const pending=queue.issuePush?.(op,sub,note.id,()=>!closed&&cursors.get(sub.endpoint)===c&&
          sub.origin===publicOrigin&&c.expires>clock()&&[...devices.values()].some(device=>device.id===sub.deviceId&&device.expires>clock()),
          ()=>sendWebPush(sub,note,vapid,fetchImpl,pushHosts))
        if(!pending)break
        const res=await pending
        queue.settlePush(op,res.ok?'provider-accepted':res.expired?'expired':'unknown')
        if(closed || cursors.get(sub.endpoint)!==c)break
        if(res.expired){
          cursors.delete(sub.endpoint)
          queue.removePushSubscription(sub)
        }
        c.seq=seq
        if(!res.ok)continue
        sent++
      }
    }
    return { sent }
  }
  const mobile=handler(()=>publicOrigin,files,(q,req,res)=>{
    purge()
    if(q.op==='pair') {
      if(!secret || clock()>=expires || attempts>=6) fail('请在电脑配对页生成新配对码。',401)
      if (invitation.issuer && (!devices.has(invitation.issuer) || roleOf(devices.get(invitation.issuer))!=='owner')) {
        fail('配对码签发设备已失去 owner 权限。',401)
      }
      const code=String(q.code??'').replace(/\s/g,'')
      if(!timingSafeEqual(digest(secret),digest(code))) {
        attempts++
        fail('配对码不正确，请检查电脑上的数字。',401)
      }
      secret=null
      const token=randomBytes(32).toString('base64url')
      const device={id:randomBytes(12).toString('hex'),name:/iPhone|iPad/.test(req.headers['user-agent'])?'iPhone / iPad':
        /Harmony|OpenHarmony|HUAWEI/i.test(req.headers['user-agent'])?'HarmonyOS':'移动浏览器',paired:clock(),expires:clock()+lifetime*1000}
      device.role=invitation.role
      device.memberId=invitation.memberId ?? device.id
      invitation=undefined
      devices.set(digest(token).toString('hex'),device)
      cookie(res,token,lifetime)
      audit({action:'pair',deviceId:device.id,deviceName:device.name,outcome:'success'})
      return {ok:true,home:queue.request({op:'home'})}
    }
    const value=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)
    const key=digest(value || '').toString('hex')
    const session=devices.get(key)
    if(!session) fail('请连接这台电脑。',401)
    if (['issue_pair','revoke','set_role','members','usage'].includes(q.op)) {
      if (roleOf(session)!=='owner') fail('此操作需要 owner 权限。')
      return manage(q.op==='issue_pair' ? {...q,op:'issue'} : q,'mobile',key)
    }
    if(q.op==='logout') {
      revoke(key,session); cookie(res,'',0)
      audit({action:'revoke',targetDeviceId:session.id,targetDeviceName:session.name,source:'mobile'})
      return {ok:true}
    }
    if(q.op==='session') return identity(session)
    if(q.op==='push_subscribe'){
      if (!allowedPushEndpoint(q.subscription?.endpoint,pushHosts)) fail('推送地址未获电脑授权，请使用站内通知。',403)
      const binding=cursors.get(q.subscription.endpoint)
      if(binding && binding.id!==session.id)fail('该推送订阅已绑定其他设备。',409)
    }
    const payload = (q.op==='push_subscribe' || q.op==='push_unsubscribe')
      ? { ...q, deviceId: session.id, origin: publicOrigin }
      : q
    const result=queue.request(payload,session)
    if(q.op==='push_subscribe'){
      const url=q.subscription.endpoint
      if(cursors.get(url)?.id!==session.id)cursors.set(url,{id:session.id,expires:session.expires,seq:queue.lastNotice()})
    } else if(q.op==='push_unsubscribe'){
      for(const [url,c] of cursors)if(c.id===session.id && (!q.endpoint||q.endpoint===url))cursors.delete(url)
    }
    // Telemetry failure must not lead to retrying a committed operation.
    try { queue.recordUsage?.(session,q.op) } catch {}
    if(['submit','answer','supplement','pause','unpause','rework','decide'].includes(q.op)) {
      audit({
        action: q.op,
        taskId: q.op==='submit' ? result.id : q.id,
        version: q.op==='submit' ? result.version : (result.version ?? q.version),
        cardId: q.op==='decide'?q.cardId:undefined,
        decision: q.op==='decide'?q.decision:undefined,
        status: result.status,
        questionId: q.op==='answer'?q.questionId:undefined,
        scope: q.op==='rework'?q.scope:undefined,
        childId: q.op==='rework'?q.childId:undefined,
        deviceId: session.id,
        deviceName: session.name,
      })
    }
    if(q.snapshot===true && ['submit','answer','rework','supplement','review','decide','pause','unpause'].includes(q.op)){
      // A committed operation must not turn into a retry if the read afterwards fails.
      const id=q.op==='submit' ? result.id : q.id
      try { return {id,detail:queue.request({op:'detail',id})} } catch { return {id} }
    }
    return result
  },()=>pending || fixedOrigin)
  const admin=handler(()=>adminOrigin,adminFiles,(q)=>{
    purge()
    if (['issue','revoke','set_role'].includes(q.op)) {
      manage(q,'admin')
    } else if (['members','usage'].includes(q.op)) {
      return manage(q,'admin')
    } else if(q.op==='stop') {
      devices.clear();secret=null
      setTimeout(onStop,100)
      return {stopped:true}
    } else if(q.op!=='status') fail('不支持的操作。',400)
    return {fixed:!!fixedOrigin,url:publicOrigin,qr,code:secret && expires>clock() && attempts<6 ? secret : null,inviteRole:invitation?.role,expires,devices:roster()}
  })
  // The local console and the tunnel have separate HTTP listeners and disjoint routes.
  const internal=await bind(mobile,phonePort)
  try { adminOrigin=await bind(admin,adminPort) } catch(e) { mobile.close(); throw e }
  function validate(origin){
    if(!(localOnly ? origin===internal : fixedOrigin ? origin===fixedOrigin :
      /^https:\/\/[a-z0-9-]{8,63}\.app\.lhr\.life$/.test(origin))) throw Error('Invalid mobile origin')
  }
  function prepare(origin){
    validate(origin)
    if(publicOrigin && publicOrigin!==origin)unpublish()
    pending=origin
  }
  async function publish(origin) {
    validate(origin)
    qr=await QRCode.toDataURL(origin,{width:296,margin:3,errorCorrectionLevel:'M'})
    if(pairedOrigin!==origin){
      secret=null;invitation=undefined
      for(const [key,d] of devices)revoke(key,d)
      pairedOrigin=origin
    }
    publicOrigin=origin;pending=undefined
  }
  function unpublish(origin) {
    if(origin && publicOrigin!==origin && pending!==origin)return
    publicOrigin=undefined;pending=undefined;qr=undefined;secret=null;invitation=undefined
  }
  if(localOnly) await publish(internal)
  if(pushIntervalMs > 0) {
    pushTimer = setInterval(()=>{ dispatchPush().catch(()=>{}) }, pushIntervalMs)
    pushTimer.unref()
  }
  return {internal,adminOrigin,marker,prepare,publish,unpublish,dispatchPush,close() {
    if(closed)return
    closed=true
    if(pushTimer) clearInterval(pushTimer)
    devices.clear()
    for(const server of [admin,mobile]) { server.close(); server.closeAllConnections() }
    queue.close()
  }}
}
