// A process marker confirms that the relay still reaches this instance. It grants no access.
export async function check(origin, marker, signal, request=fetch){
  try{
    const deadline=AbortSignal.timeout(origin.startsWith('https:')?15000:5000)
    const r=await request(origin,{method:'HEAD',redirect:'error',cache:'no-store',
      signal:signal?AbortSignal.any([signal,deadline]):deadline})
    if(r.status!==200)return 'http-'+r.status
    return marker && r.headers.get('x-orca-center')===marker?'ok':'marker-mismatch'
  }catch(e){
    if(signal?.aborted)return 'aborted'
    return e.name==='TimeoutError'?'timeout':'transport'
  }
}

export async function probe(...args){return await check(...args)==='ok'}

// Never accept a hostname from the request, a redirect, or tunnel output in fixed mode.
export function fixedAddress(value) {
  if(typeof value!=='string'||value.length>261||
    !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)||
    /\.(?:localhost|local|lhr\.life|trycloudflare\.com)$/.test(value)||
    new URL(value).origin!==value)throw Error('Invalid fixed HTTPS origin')
  return value
}

export function relaySchedule(now, fixed=false) {
  const deadline=now+90000, lost=relayHealth()
  let online=false, next=0, confirming=false
  return {
    due:time=>time>=next,
    result(time,ok){
      const disconnected=lost(ok)
      // A failed probe must not collapse the interval to the 5s local polling loop.
      next=time+30000
      if(ok){
        if(fixed && !online && !confirming){
          confirming=true
          next=time+4000
          return 'wait'
        }
        confirming=false
        const event=online?'healthy':'publish'
        online=true
        return event
      }
      confirming=false
      if(!online)next=time+(fixed?10000:5000)
      if(online?disconnected:time>=deadline){
        online=false
        return fixed?'offline':'reconnect'
      }
      return 'wait'
    }
  }
}

export function relayHealth(){
  let misses=0
  return ok=>{
    misses=ok?0:misses+1
    return misses>=3
  }
}
