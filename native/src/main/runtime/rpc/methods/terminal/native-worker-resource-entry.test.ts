import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {describe,it,expect,vi} from 'vitest'
import {OrchestrationDb} from '../../../orchestration/db/orchestration-db'
import {TERMINAL_LIFECYCLE_METHODS} from './terminal-lifecycle-methods'
import type {RpcContext} from '../../core'
import {nativeWorkerStopFence} from '../../../orchestration/db/worker-dispatch/native-worker-stop-fence'
import {WORKER_STOP_FENCE_DOMAIN,parseNativeWorkerIntent,type NativeWorkerPreparationAuthority} from '../../../orchestration/db/worker-dispatch/native-worker-preparation'
import {stopEntryTarget,targetHash} from '../../../orchestration/db/worker-dispatch/native-worker-entry'
import {canonicalRunV2} from '../../../orchestration/db/runs/super-agent-native-run-create'

const hash=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex')
const runtimeId='isolated_native_runtime'
const callerFingerprint=hash('isolated fixture caller')
function target(db:OrchestrationDb){
  db.db.prepare('INSERT INTO mutation_caller_identities(transport,caller_fingerprint) VALUES(?,?)')
    .run('local_authenticated_transport',callerFingerprint)
  const run=db.createRun({objective:'isolated fixture',coordinatorHandle:'owner',coordinatorPaneKey:null})
  const task=db.createTask({runId:run.id,spec:'worker fixture'})
  const {dispatch}=db.createStartingWorkerDispatch({taskId:task.id,startOptions:{},runtimeEpoch:runtimeId,creator:{kind:'system'},maxDepth:3})
  db.prepareStartingWorkerAuthority({dispatchId:dispatch.id,handle:'term_worker',paneKey:'tab:leaf',processIncarnation:'pty:instance',
    worktreeId:'worktree_fixture',effects:[],setupState:'ready',terminalOwnership:'created'})
  db.markWorkerDispatchReady(dispatch.id)
  const d=db.getDispatchContextById(dispatch.id)!,w=db.getWorkerDispatch(dispatch.id)!
  const body={protocol:'receiver-envelope/v2',kind:'worker.stop',runtimeId,receiverId:'fixture',queueScope:'fixture',
    taskId:task.id,attempt:1,runVersion:1,launchToken:'fixture_launch',operationId:'fixture_op',dispatchKey:'fixture_dispatch',
    ...Object.fromEntries(['targetSHA256','resourceSHA256','grantSHA256','budgetSHA256','argumentsSHA256','contentSHA256','contextSHA256'].map(k=>[k,hash(k)]))}
  const i=parseNativeWorkerIntent({...body,requestSHA256:hash(canonicalRunV2(body))})!
  const keys=generateKeyPairSync('ed25519'),publicKeyDer=keys.publicKey.export({format:'der',type:'spki'}),signerPin=hash(publicKeyDer)
  const now=Date.now(),domain=WORKER_STOP_FENCE_DOMAIN
  const signer:NonNullable<ReturnType<NativeWorkerPreparationAuthority['currentSigner']>>={
    domain,runtimeId,callerFingerprint,signerPin,signerEpoch:1,publicKeyDer,notBefore:now-10000,notAfter:now+100000
  }
  const payload={domain,rights:'fence-single-ready-local-worker-without-provider-effects',callerFingerprint,signerPin,signerEpoch:1,
    grantEpoch:1,issuedAt:now-100,expiresAt:now+50000,intent:i,
    native:{method:'orchestration.workerStop',requestId:'stopf_135464ff-5359-4d19-bf46-aa38008b82a6',payloadHash:hash('fixture payload'),
      runId:run.id,taskId:task.id,dispatchId:dispatch.id,stopPinSHA256:targetHash('orchestration.workerStop',runtimeId,stopEntryTarget(d,w))}}
  const wire=canonicalRunV2({payload,signature:sign(null,Buffer.from(domain+'\0'+canonicalRunV2(payload)),keys.privateKey).toString('base64')})
  return {id:dispatch.id,fence:()=>nativeWorkerStopFence({db,runtimeId,callerFingerprint,
    authority:{currentSigner:()=>signer,currentGrantWire:()=>wire},currentFirstHandoff:()=>true},i,1,()=>true,true)}
}

function methods(db:OrchestrationDb) {
  const paneByHandle=new Map([['term_worker','tab:leaf'],['term_result','tab:extra']])
  const createTerminal=vi.fn(async()=>({handle:'term_result',worktreeId:'worktree_fixture',isReattach:false}))
  const splitTerminal=vi.fn(async()=>({handle:'term_result'}))
  let release!:()=>void
  const held=new Promise<void>(r=>{release=r})
  const runtime={
    getExistingOrchestrationDb:()=>db,
    getTerminalPaneKey:(h:string)=>paneByHandle.get(h)??null,
    getTerminalHandleForPaneKey:(k:string)=>[...paneByHandle].find(([,v])=>v===k)?.[0]??null,
    tabListHolderOf:vi.fn(async()=>{await held;return undefined}),
    dedupeTerminalCreate:vi.fn(async(_peer:unknown,_w:unknown,_id:unknown,_reconcile:unknown,fn:()=>Promise<unknown>)=>fn()),
    createTerminal,splitTerminal
  }
  const context={runtime,caller:{kind:'local-cli'},orchestrationCompatibilityEvidence:{terminalHandle:'term_worker'}} as unknown as RpcContext
  const call=(name:string,params:unknown,ctx=context)=>{
    const method=TERMINAL_LIFECYCLE_METHODS.find(m=>m.name===name)!
    // Exercise the actual registered handler and its schema; provider execution is a controlled fixture.
    const parse=method.params as unknown as {parse(v:unknown):unknown}
    const handle=method.handler as unknown as (p:unknown,c:RpcContext)=>Promise<unknown>
    return handle(parse.parse(params),ctx)
  }
  return {call,release,runtime,createTerminal,splitTerminal,context}
}

describe('actual terminal RPC resource entry relative to the original native scope',()=>{
  it('records a worker create before the first provider await; a lost or late result cannot race an empty scope',async()=>{
    const db=new OrchestrationDb(':memory:')
    try{
      const z=target(db),fixture=methods(db)
      // While tabListHolderOf awaits, actual terminal.create has already registered this original admission.
      const pending=fixture.call('terminal.create',{worktree:'id:worktree_fixture'})
      expect(fixture.runtime.tabListHolderOf).toHaveBeenCalledOnce()
      expect(fixture.createTerminal).not.toHaveBeenCalled()
      expect(db.db.prepare("SELECT count(*) AS n FROM native_worker_scope_events WHERE dispatch_id=? AND kind='terminal-create'").get(z.id)?.n).toBe(1)
      expect(z.fence()).toEqual({state:'unknown',reason:'denied-or-unavailable'})
      fixture.release()
      await pending
      expect(fixture.createTerminal).toHaveBeenCalledOnce()
      expect(db.db.prepare("SELECT dispatch_id FROM worker_bound_terminals WHERE terminal_handle='term_result'").get()?.dispatch_id).toBe(z.id)
    }finally{db.close()}
  })
  it('refuses terminal.create and split in the actual route before either provider invocation once scope is sealed',async()=>{
    const db=new OrchestrationDb(':memory:')
    try{
      const z=target(db),fixture=methods(db)
      expect(z.fence()).toMatchObject({nativeEntry:'stop-fenced',state:'unknown'})
      await expect(fixture.call('terminal.create',{worktree:'id:worktree_fixture'})).rejects.toMatchObject({code:'consumer_fenced'})
      await expect(fixture.call('terminal.split',{terminal:'term_worker'})).rejects.toMatchObject({code:'consumer_fenced'})
      expect(fixture.runtime.tabListHolderOf).not.toHaveBeenCalled()
      expect(fixture.createTerminal).not.toHaveBeenCalled()
      expect(fixture.splitTerminal).not.toHaveBeenCalled()
      // Explicit independent user terminal is outside original worker-owned scope.
      fixture.release()
      await expect(fixture.call('terminal.create',{worktree:'id:worktree_fixture'},
        {...fixture.context,caller:{kind:'desktop'},orchestrationCompatibilityEvidence:undefined})).resolves.toBeTruthy()
      expect(fixture.createTerminal).toHaveBeenCalledOnce()
      expect(db.db.prepare('SELECT count(*) AS n FROM worker_bound_terminals').get()?.n).toBe(0)
    }finally{db.close()}
  })
})
