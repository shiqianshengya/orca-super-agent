import { fork } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync,writeFileSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkerHub } from '../work/agent/worker-link.mjs'
import { grant,Owner,LiveAgent,workspace,dbPath,canonicalHash,evidenceRoot } from './environment.mjs'

const mode=process.argv[2]??'parallel'
assert.ok(['parallel','crash','recover'].includes(mode))
const root=process.argv[3]??workspace('workers')
assert.ok(root.startsWith(evidenceRoot+'\\')&&!root.includes('..'))
const data=join(root,'session.json')
const owner=new Owner()
const [a,b]=mode==='recover'?JSON.parse(readFileSync(data,'utf8')):[grant(root,'A'),grant(root,'B')]
if(mode!=='recover'){
  a.mailboxResource=b.mailboxResource='one-isolated-mailbox'
  writeFileSync(data,JSON.stringify([a,b]))
}
owner.add(a);owner.add(b)
const events=[]
const peers=new Map()
const hub=new WorkerHub((binding,child)=>peers.get(canonicalHash(binding))===child)
const agent=new LiveAgent(dbPath(root),owner,{receivers:hub,maxParallel:4})
const db=agent.db
const until=async(fn,label,ms=10000)=>{
  const cutoff=performance.now()+ms
  while(!fn()) {
    const fault=events.find(e=>e.test==='worker-error')
    if(fault)throw Error(fault.stack)
    if(performance.now()>=cutoff||agent.identity.lifecycle==='faulted') {
      throw Error('timeout '+label+' '+JSON.stringify({events:events.slice(-8),jobs:db.all('SELECT id,state,effect,result FROM jobs'),
        log:db.all('SELECT job,state,action,evidence FROM timeline ORDER BY seq DESC LIMIT 9')}))
    }
    await delay(5)
  }
}
const has=(test,id)=>events.find(e=>e.test===test&&e.id===id)
async function connect(g,hold='') {
  const child=fork(new URL('./isolated-worker.mjs',import.meta.url),[],{windowsHide:true,execArgv:[],
    env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,ORCA_BACKGROUND_LAUNCH:'1',TEMP:root,TMP:root},
    stdio:['ignore','ignore','pipe','ipc']})
  peers.set(canonicalHash(g.binding),child)
  child.stderr.on('data',b=>process.stderr.write(b))
  child.on('message',e=>{if(e.test)events.push(e)})
  child.send({test:'initialize',binding:g.binding,root,expires:g.expires,hold})
  await until(()=>events.some(e=>e.pid===child.pid&&e.test==='initialized'),'worker init')
  hub.connect(agent,g.binding,child)
  await until(()=>hub.connected(g.binding)&&events.some(e=>e.pid===child.pid&&e.test==='registered'),'binding')
  return child
}
const q=(child,id)=>child.send({test:'question',id})
const state=id=>db.get(id)?.state
const timeline=()=>db.all('SELECT * FROM timeline ORDER BY seq')
const save=()=>{
  writeFileSync(join(root,mode+'-events.json'),JSON.stringify(events,null,2))
  writeFileSync(join(root,mode+'-timeline.json'),JSON.stringify(timeline(),null,2))
}
function countInbox(id) {
  const read=new DatabaseSync(join(root,'worker-inbox.sqlite'),{readOnly:true})
  try {return read.prepare('SELECT count(*) n FROM inbox WHERE operation=?').get(id).n}
  finally {read.close()}
}
function report(ids,more={}) {
  const log=timeline()
  const details=ids.map(id=>{
    const row=db.get(id)
    const received=has('receipt',id)
    const local=log.find(e=>e.job===id&&e.tool==='OrcaLive')
    const visible=events.find(e=>e.job===id&&e.test==='event')
    const original=events.filter(e=>e.operationId===id&&e.test==='original')
    return {id,state:row.state,committed:countInbox(id),
      submitToDurableAckMs:received?Number(received.elapsed.toFixed(2)):null,
      queueToRunningMs:local?local.at-row.created:null,queueToFirstWorkerStatusMs:visible?visible.at-row.created:null,
      queueToCompletionMs:row.state==='done'?row.updated-row.created:null,
      calls:original.map(e=>e.op),statusEvents:events.filter(e=>e.job===id&&e.test==='event').length}
  })
  const summary={mode,root,agentPid:process.pid,node:process.version,workerPids:[...peers.values()].map(c=>c.pid),details,...more}
  writeFileSync(join(root,mode+'-metrics.json'),JSON.stringify(summary,null,2))
  console.log(JSON.stringify(summary))
}
try {
  const first=await connect(a,mode==='parallel'?'primary':mode==='crash'?'interrupted':'')
  const second=await connect(b)
  assert.notEqual(first.pid,second.pid)
  if(mode==='parallel') {
    q(first,'primary')
    await until(()=>events.some(e=>e.test==='after-commit'),'first commit')
    assert.equal(countInbox('primary'),1)
    assert.equal(db.get('primary').effect,'message.send')
    q(second,'second')
    q(first,'parallel-read')
    await until(()=>['second','parallel-read'].every(id=>db.get(id)?.result && state(id)==='queued'),'parallel reads')
    const before=timeline()
    const waiting=db.all('SELECT * FROM locks WHERE mode=\'write\'')
    assert.equal(countInbox('second'),0)
    assert.equal(countInbox('parallel-read'),0)
    assert.ok(waiting.some(r=>r.resource==='outbox/one-isolated-mailbox'&&r.job==='primary'))
    const interval=id=>{
      const read=before.filter(r=>r.job===id && r.tool==='PowerShell')
      assert.equal(read.length,2)
      return [read[0].at,read[1].at]
    }
    const x=interval('second'),y=interval('parallel-read')
    const overlap=Math.min(x[1],y[1])-Math.max(x[0],y[0])
    assert.ok(overlap>0,'read intervals must actually overlap')
    const ids=['primary','second','parallel-read']
    first.send({test:'release'})
    await until(()=>ids.every(id=>state(id)==='done'&&events.some(e=>e.job===id&&e.state==='done')),'verified delivery')
    for(const id of ids) {
      assert.equal(countInbox(id),1)
      assert.equal(events.filter(e=>e.test==='original'&&e.operationId===id&&e.op==='mutate').length,1)
      assert.ok(has('receipt',id)?.value.at>0)
      const seq=events.filter(e=>e.test==='event'&&e.job===id).map(e=>e.seq)
      assert.ok(seq.length>=5&&seq.every((v,i)=>!i||v>seq[i-1]))
    }
    const liveOps=events.filter(e=>e.test==='original'&&e.op!=='capability')
    assert.deepEqual(liveOps.map(x=>x.op),['mutate','status','mutate','status','mutate','status'])
    q(first,'primary')
    await until(()=>events.some(e=>e.id==='primary'&&e.action==='status'),'duplicate lookup')
    await until(()=>events.filter(e=>e.id==='primary'&&e.test==='receipt').length===2,'original status')
    assert.equal(countInbox('primary'),1)
    report(ids,{overlapMs:overlap,locksAtConflict:waiting,deliberatelyHeldPrimaryAck:true})
  } else if(mode==='crash') {
    q(first,'interrupted')
    await until(()=>events.some(e=>e.test==='after-commit'),'receipt gap')
    assert.equal(countInbox('interrupted'),1)
    assert.equal(db.get('interrupted').state,'running')
    assert.equal(db.get('interrupted').effect,'message.send')
    save()
    report(['interrupted'],{intentionalCrash:74})
    process.exit(74)
  } else {
    await until(()=>state('interrupted')==='done','reconcile after process exit')
    const calls=events.filter(e=>e.operationId==='interrupted'&&e.test==='original')
    assert.deepEqual(calls.map(e=>e.op),['status'])
    const all=readFileSync(join(root,'worker-A.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
    assert.deepEqual(all.map(e=>e.op),['capability','mutate','status'])
    assert.equal(countInbox('interrupted'),1)
    assert.equal(db.all('SELECT * FROM sent').length,1)
    assert.equal(db.all('SELECT * FROM locks').length,0)
    report(['interrupted'],{combinedCalls:all.map(e=>e.op)})
  }
} finally {
  save()
  await Promise.all([...peers.values()].map(async child=>{
    if(child.connected) {
      const closed=once(child,'exit')
      child.send({test:'close'})
      const [exit]=await closed
      assert.equal(exit,0)
    }
  }))
  assert.equal(hub.connected(a.binding),false)
  assert.equal(hub.connected(b.binding),false)
  hub.close()
  await agent.close()
}
