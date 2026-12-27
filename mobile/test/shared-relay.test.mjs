import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {relay,database,invite} from '../relay-server.mjs'
import {runRelay} from '../relay-client.mjs'
import {fixture} from './fixture.mjs'

test('isolated devices, one-use enrollment and lost replies never duplicate writes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'orca-relay-')),file=join(dir,'relay.sqlite')
  const db=database(file), first=invite(db),second=invite(db)
  const r=relay({file,port:0})
  await once(r.server,'listening')
  const port=r.server.address().port
  const call=(url,opts={})=>new Promise((resolve,reject)=>{
    const u=new URL(url),headers={...opts.headers,host:u.host}
    const q=request({hostname:'127.0.0.1',port,path:u.pathname+u.search,method:opts.method||'GET',headers,signal:opts.signal},res=>{
      const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>{
        const h=new Headers()
        for(const [k,v] of Object.entries(res.headers))if(v)h.set(k,Array.isArray(v)?v[0]:v)
        resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:h}))
      })
    })
    q.on('error',reject);q.end(opts.body)
  })
  const enroll=code=>call('https://mobile.qssghhyapi.xyz/enroll',{method:'POST',body:JSON.stringify({invite:code})})
  const a=await (await enroll(first)).json(),b=await (await enroll(second)).json()
  assert.notEqual(a.origin,b.origin)
  assert.equal((await enroll(first)).status,403)
  assert.equal((await call(b.origin+'/_relay/poll',{method:'POST',headers:{authorization:'Bearer '+a.token}})).status,401)
  const f=await fixture(t,{localOnly:false,fixedOrigin:a.origin,pushIntervalMs:0})
  f.service.prepare(a.origin);await f.service.publish(a.origin)
  const stop=new AbortController()
  const running=runRelay(a,f.service.internal,stop.signal,()=>{},call)
  try{
    const post=(op,data={},cookie='')=>call(a.origin+'/api',{method:'POST',headers:{
      origin:a.origin,'content-type':'application/json','x-orca-client':'mobile-2',cookie},body:JSON.stringify({op,...data})})
    assert.equal((await post('home')).status,401)
    const paired=await post('pair',{code:(await f.admin('issue')).code})
    assert.equal(paired.status,200)
    const cookie=paired.headers.get('set-cookie').split(';')[0]
    const args={text:'isolated',requestId:'mobile-'+'a'.repeat(32)}
    const one=await (await post('submit',args,cookie)).json()
    const two=await (await post('submit',args,cookie)).json()
    assert.equal(one.id,two.id)
    assert.equal(f.store.list().length,1)
    assert.equal((await call(a.origin+'/admin.js')).status,404)
    assert.equal((await call(b.origin+'/api',{method:'POST',headers:{origin:a.origin},body:'{}'})).status,403)
    assert.equal((await call(a.origin+'/_relay/secret',{method:'POST'})).status,401)
  }finally{
    stop.abort();await running
    r.close();db.close();rmSync(dir,{recursive:true,force:true})
  }
})
