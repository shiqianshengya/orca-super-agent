import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,readFileSync,writeFileSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {Writable} from 'node:stream'
import {canonicalHash} from '../work/agent/scope.mjs'
import {makePacket,requestFor} from '../work/agent/delivery.mjs'
import {installCommonEpoch,retireCommonEpoch} from '../work/agent/common-epoch.mjs'
import {bindExistingLocalMailboxPipe} from '../work/agent/transport/original-owned-pipe.mjs'
// Review harness only. An independent local fixture owner prepares the exact
// binding/epoch and original intent before child start. No actual production grants.
const [mode,root,variant='normal',role]=process.argv.slice(2)
const read=()=>JSON.parse(readFileSync(join(root,'fixture.json'),'utf8'))
if(mode==='setup'){
  mkdirSync(root)
  const binding={projectId:'OrcaLive',ownerId:'owner-main',userId:'user1',superId:'super1',actorId:'actor-A',workerId:'worker-A',taskId:'task-A',runId:'run-A',runVersion:1,dispatchId:'dispatch-A',dispatchKey:'dispatch-key-A',attempt:1,worktreeId:'isolation',launchToken:'launch-id-A',sessionId:'session-A',windowId:'1234',goalRevision:1,receiverId:'isolated-worker-mailbox-A',runtimeId:'runtime-A',queueScope:'isolation',budgetSHA256:canonicalHash([root,10]),grantSHA256:canonicalHash([root,'independent-review-grant'])}
  const scope=canonicalHash(binding),expires=Date.now()+(variant==='short'?3500:10*60_000)
  const epoch={scope,grantSHA256:binding.grantSHA256,epoch:1,authorityId:canonicalHash([root,'review-only independent owner+transport']),expiresAt:expires}
  const path=join(root,'mail.sqlite'),db=new DatabaseSync(path);db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=3000;')
  assert.equal(installCommonEpoch(db,epoch),true);db.close()
  const lease={source:'super',actor:binding.actorId,scope,grant:{binding,actions:['message'],expires}}
  const row={id:'original-question',source:'worker',actor:binding.actorId,digest:canonicalHash('original-question'),kind:'ask',goal:'Check local receipt'}
  const packet=makePacket(row,lease,'message.send'),intent=requestFor(row,lease,packet)
  const fixture={reviewOnly:true,path:realpathSync.native(path),scope,epoch,epochSHA256:canonicalHash(epoch),binding,intent,packet}
  writeFileSync(join(root,'fixture.json'),JSON.stringify(fixture),{flag:'wx'})
  for(const op of ['capability','mutate','status'])writeFileSync(join(root,op+'.json'),JSON.stringify({op,intent,packet}),{flag:'wx'})
  console.log('independently prepared exact local review scope')
}else if(mode==='child'){
  const f=read();assert.equal(f.reviewOnly,true)
  if(variant==='held-clock'){const wall=Date.now();Date.now=()=>wall} // test-only process clock, never system time
  // Test-only loss/corruption injection on ORIGINAL output, not the local inbox
  // or commit path; no credential or raw challenge is logged.
  let output=process.stdout
  if(variant==='lost'||variant==='bad-challenge')output=new Writable({write(chunk,_enc,cb){
    const line=chunk.toString('ascii')
    if(variant==='lost'&&line.includes('|res|'))process.exit(74)
    const bytes=variant==='bad-challenge'&&line.includes('|challenge|')?Buffer.from(line.slice(0,-3)+(line.at(-3)==='a'?'b':'a')+line.slice(-2)):chunk
    process.stdout.write(bytes,cb)
  }})
  let authorizations=0;const admitted=bindExistingLocalMailboxPipe(process.stdin,output,Object.freeze({path:f.path,binding:f.binding,epoch:f.epoch,current:()=>true,
    authorize:(op,intent,packet)=>['capability','mutate','status'].includes(op)&&variant!=='deny'&&(variant!=='withdraw-after-precheck'||++authorizations===1)&&canonicalHash(intent)===canonicalHash(f.intent)&&canonicalHash(packet)===canonicalHash(f.packet)}))
  assert.ok(admitted)
  process.stdin.once('end',()=>{admitted.close();process.exit(0)})
}else if(mode==='retire'){
  const f=read(),db=new DatabaseSync(f.path);db.exec('PRAGMA synchronous=FULL;PRAGMA busy_timeout=3000;')
  assert.equal(retireCommonEpoch(db,f.epoch,variant),true);db.close();console.log('retired '+variant)
}else if(mode==='inspect'){
  const f=read(),db=new DatabaseSync(f.path,{readOnly:true});const tables=db.prepare("SELECT name FROM sqlite_master WHERE name='inbox'").all()
  const rows=tables.length?db.prepare('SELECT operation,request,scope,receipt_id,reply FROM inbox').all():[]
  const epoch=db.prepare('SELECT owner_retired,transport_retired FROM orcalive_common_admission_epochs').get();db.close()
  console.log(JSON.stringify({count:rows.length,rows,epoch}))
}else throw Error('test fixture mode')
