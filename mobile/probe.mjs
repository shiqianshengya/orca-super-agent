// A process marker confirms that the relay still reaches this instance. It grants no access.
export async function probe(origin, marker, signal, request=fetch){
  try{
    const deadline=AbortSignal.timeout(origin.startsWith('https:')?15000:5000)
    const r=await request(origin,{method:'HEAD',redirect:'error',cache:'no-store',
      signal:signal?AbortSignal.any([signal,deadline]):deadline})
    return r.status===200 && !!marker && r.headers.get('x-orca-center')===marker
  }catch{return false}
}

export function relayHealth(){
  let misses=0
  return ok=>{
    misses=ok?0:misses+1
    return misses>=3
  }
}
