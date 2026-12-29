import { createHash, randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalRunV2, deny, exact } from './native-run-v2-canonical-wire'
export { canonicalRunV2 } from './native-run-v2-canonical-wire'

export const SUPER_AGENT_RUN_V2_SCHEMA = `
CREATE TABLE IF NOT EXISTS super_agent_run_v2_receipts (
  principal TEXT NOT NULL,
  dispatch_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  queue_scope TEXT NOT NULL UNIQUE,
  intent TEXT NOT NULL,
  target TEXT NOT NULL,
  native_run_id TEXT NOT NULL UNIQUE,
  binding TEXT NOT NULL,
  ready INTEGER NOT NULL CHECK(ready IN (0,1)),
  reconciliation TEXT NOT NULL CHECK(reconciliation IN ('pending','entered','ready')),
  reply TEXT NOT NULL,
  PRIMARY KEY(principal,dispatch_key),
  UNIQUE(principal,operation_id)
);
CREATE TABLE IF NOT EXISTS super_agent_run_v2_owner_grants (
  principal TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL CHECK(epoch > 0),
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL CHECK(revoked IN (0,1)),
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS super_agent_native_original_read_grants (
  identity TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL CHECK(epoch > 0),
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL CHECK(revoked IN (0,1)),
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS super_agent_run_v2_waiter_lifecycle (
  principal TEXT NOT NULL,
  dispatch_key TEXT NOT NULL,
  intent TEXT NOT NULL,
  binding TEXT NOT NULL,
  result TEXT NOT NULL,
  grant_epoch INTEGER NOT NULL,
  owner_proof_sha256 TEXT NOT NULL,
  cancelled_terminal INTEGER NOT NULL CHECK(cancelled_terminal >= 0),
  cancelled_dispatch INTEGER NOT NULL CHECK(cancelled_dispatch >= 0),
  PRIMARY KEY(principal,dispatch_key)
);
`

const pins = ['receiverId', 'queueScope', 'runtimeId'] as const
const hashes = ['targetSHA256', 'resourceSHA256', 'grantSHA256', 'budgetSHA256',
  'argumentsSHA256', 'contentSHA256', 'contextSHA256'] as const
type Principal = Record<(typeof pins)[number], string>
export type Intent = Principal & Record<(typeof hashes)[number],string> & {
  protocol: 'receiver-envelope/v2'; kind: 'run.create'; taskId: string
  runVersion: number; attempt: number; launchToken: string
  operationId: string; dispatchKey: string; requestSHA256: string
}
type Target = { scope: 'initial-supervision'; handle: string; objective: string; operationId: string }
export type RunResult = { runId: string; handle: string; objective: string; operationId: string }
type Receipt = { proof: { intent: Intent; state: 'applied'; requestId: string; revision: 1;
  receiptId: string; resultSHA256: string; effects: 1 }; result: RunResult }
export type Binding = { terminalHandle:string; paneKey:string; orcaSessionId:OrcaSessionId|null; consumerGeneration:number; sessionGeneration:number|null }
type ReceiptRow = { intent: string; target: string; native_run_id: string; binding:string; ready: number; reconciliation:'pending'|'entered'|'ready'; reply: string }

// Must originate in the authenticated native host's grant store, not RPC/task data.
export type TrustedRunCreateGrant = {
  principal: Principal
  grantSHA256: string
  target: Target
  coordinator: { terminalHandle: string; paneKey: string; orcaSessionId: OrcaSessionId | null }
}
export type NativeRunCreateAuthority = {
  currentGrant(intent: Readonly<Intent>): TrustedRunCreateGrant | null
  canReadOriginal(intent: Readonly<Intent>): boolean
  // The actual owner captures the original live waiter identities before the
  // Run insertion, synchronously under the original SQLite admission lock.
  // The staged local port without a real owner is not a registered RPC.
  prepareCreated?(intent: Readonly<Intent>, grant: TrustedRunCreateGrant): () => void
  // Native owner must reconcile the exact original coordinator's waiter lifecycle.
  // Idempotent, only for the original binding, never a fresh native mutation.
  reconcileCreated(intent: Readonly<Intent>, result: Readonly<RunResult>, binding: Readonly<Binding>): 'completed'|'not-started'|'unknown'
}

const identifier = (x: unknown): x is string =>
  typeof x === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(x)
const hash = (x: string | Uint8Array): string => createHash('sha256').update(x).digest('hex')
const isHash = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const digest = (v: unknown): string => hash(canonicalRunV2(v))
function intentOf(value: unknown): Intent {
  const keys = [...pins,...hashes,'protocol','kind','taskId','runVersion','attempt','launchToken',
    'operationId','dispatchKey','requestSHA256']
  if (!exact(value,keys) || value.protocol !== 'receiver-envelope/v2' ||
      value.kind !== 'run.create' || !pins.every(k=>identifier(value[k])) ||
      !hashes.every(k=>isHash(value[k])) || !isHash(value.requestSHA256) ||
      value.taskId !== 'coordinator' || value.runVersion !== 1 || value.attempt !== 1 ||
      !identifier(value.operationId) || value.operationId !== value.dispatchKey ||
      value.launchToken !== value.dispatchKey) return deny()
  const {requestSHA256,...body} = value
  if (digest(body) !== requestSHA256) return deny()
  return Object.freeze(JSON.parse(canonicalRunV2(value)) as Intent)
}
/** Internal exact request validation reused by the native response grant fence. */
export function parseNativeRunCreateIntent(value: unknown): Intent | null {
  try { return intentOf(value) } catch { return null }
}
function targetOf(value: unknown, i: Intent): Target {
  if (!exact(value,['scope','handle','objective','operationId']) ||
      value.scope !== 'initial-supervision' || !identifier(value.handle) ||
      !identifier(value.operationId) ||
      i.operationId !== value.operationId + '-run.create' ||
      value.objective !== 'Local Super-agent durable worker management [orca-supervision:' + value.operationId + ']' ||
      digest(value) !== i.targetSHA256 ||
      digest(['coordinator','initial-supervision']) !== i.resourceSHA256 ||
      digest(null) !== i.budgetSHA256 ||
      digest(['run.create',i.operationId,value,['coordinator','initial-supervision']]) !== i.contextSHA256) return deny()
  return JSON.parse(canonicalRunV2(value)) as Target
}

type NativeDb = OrchestrationDb

// Internal owner port. Not a public RPC or configuration-loadable adapter.
// The Run and its original V2 receipt are committed in the SAME native DB transaction.
export function nativeRunCreateV2(db: NativeDb, authority: NativeRunCreateAuthority) {
  function grant(i: Intent): TrustedRunCreateGrant {
    const g = authority.currentGrant(i)
    if (!g || !pins.every(k=>g.principal[k]===i[k]) || g.grantSHA256!==i.grantSHA256) return deny()
    const target = targetOf(g.target,i)
    if (g.coordinator.terminalHandle !== target.handle || typeof g.coordinator.paneKey!=='string' || !g.coordinator.paneKey || (g.coordinator.orcaSessionId!==null && !identifier(g.coordinator.orcaSessionId))) return deny()
    return g
  }
  const principalKey = (i: Intent): string =>
    canonicalRunV2(Object.fromEntries(pins.map(k=>[k,i[k]])))
  function original(i: Intent): { reply: Receipt; binding: Binding; ready: boolean; reconciliation:ReceiptRow['reconciliation'] } | null {
    const row = db.db.prepare('SELECT intent,target,native_run_id,binding,ready,reconciliation,reply FROM super_agent_run_v2_receipts WHERE principal=? AND dispatch_key=?')
      .get(principalKey(i),i.dispatchKey) as ReceiptRow | undefined
    if (!row) return null
    if (row.intent !== canonicalRunV2(i)) return deny()
    const target = targetOf(JSON.parse(row.target),i)
    if (canonicalRunV2(target)!==row.target || (row.ready!==0 && row.ready!==1) || !['pending','entered','ready'].includes(row.reconciliation) || (row.ready===1)!==(row.reconciliation==='ready')) return deny()
    const r: unknown = JSON.parse(row.reply)
    if (!exact(r,['proof','result']) ||
        !exact(r.proof,['intent','state','requestId','revision','receiptId','resultSHA256','effects']) ||
        !exact(r.result,['runId','handle','objective','operationId']) ||
        canonicalRunV2(r)!==row.reply ||
        canonicalRunV2(r.proof.intent)!==row.intent || r.proof.state!=='applied' ||
        r.proof.revision!==1 || r.proof.effects!==1 ||
        !identifier(r.proof.requestId) || !/^native_req_[a-f0-9-]{36}$/.test(r.proof.requestId) ||
        !identifier(r.proof.receiptId) || !/^native_receipt_[a-f0-9-]{36}$/.test(r.proof.receiptId) ||
        new Set([r.proof.requestId,r.proof.receiptId,i.operationId]).size!==3 ||
        !isHash(r.proof.resultSHA256) || digest(r.result)!==r.proof.resultSHA256 ||
        typeof r.result.runId!=='string' || !/^run_[a-f0-9]{12}$/.test(r.result.runId) ||
        r.result.runId!==row.native_run_id || r.result.handle!==target.handle ||
        r.result.objective!==target.objective || r.result.operationId!==target.operationId) return deny()
    const binding: unknown=JSON.parse(row.binding)
    if (!exact(binding,['terminalHandle','paneKey','orcaSessionId','consumerGeneration','sessionGeneration']) || canonicalRunV2(binding)!==row.binding || binding.terminalHandle!==target.handle || typeof binding.paneKey!=='string' || !binding.paneKey || (binding.orcaSessionId!==null&&!identifier(binding.orcaSessionId)) || binding.consumerGeneration!==1 || binding.sessionGeneration!==1) return deny()
    const native=db.getRun(row.native_run_id)
    // No retired/deleted/rebound history is promoted without an authoritative tombstone.
    // Preserve the fence; the operation becomes unknown instead of being repeated.
    if (!native || native.id!==row.native_run_id || native.objective!==target.objective || native.coordinator_handle!==binding.terminalHandle || native.coordinator_pane_key!==binding.paneKey || native.coordinator_orca_session_id!==binding.orcaSessionId || native.consumer_generation!==binding.consumerGeneration || native.coordinator_orca_session_id_generation!==binding.sessionGeneration) return deny()
    return {reply:r as unknown as Receipt,binding:binding as unknown as Binding,ready:row.ready===1,reconciliation:row.reconciliation}
  }
  function finish(i: Intent, originalReply: Receipt): Receipt | null {
    // A durable, exclusive claim precedes the owner lifecycle callback: a
    // crash/unknown after entry leaves frozen state, never repeats it blindly.
    try {
      const record=original(i)
      if(!record || record.ready) return record?.reply??null
      if(record.reconciliation!=='pending' || canonicalRunV2(record.reply)!==canonicalRunV2(originalReply)) return null
      const g=grant(i)
      if (g.coordinator.terminalHandle!==record.binding.terminalHandle ||
          g.coordinator.paneKey!==record.binding.paneKey ||
          g.coordinator.orcaSessionId!==record.binding.orcaSessionId) return null
      const claimed=db.db.prepare("UPDATE super_agent_run_v2_receipts SET reconciliation='entered' WHERE principal=? AND dispatch_key=? AND intent=? AND reply=? AND binding=? AND ready=0 AND reconciliation='pending'")
        .run(principalKey(i),i.dispatchKey,canonicalRunV2(i),canonicalRunV2(originalReply),canonicalRunV2(record.binding))
      if(Number(claimed.changes)!==1) return null
      const outcome=authority.reconcileCreated(i,Object.freeze({...record.reply.result}),Object.freeze({...record.binding}))
      if (outcome==='not-started') {
        // Exact native owner attests it never entered the lifecycle effect.
        db.db.prepare("UPDATE super_agent_run_v2_receipts SET reconciliation='pending' WHERE principal=? AND dispatch_key=? AND ready=0 AND reconciliation='entered'")
          .run(principalKey(i),i.dispatchKey)
        return null
      }
      if(outcome!=='completed')return null
      const current=original(i)
      const currentGrant=grant(i)
      if(!current || canonicalRunV2(current.binding)!==canonicalRunV2(record.binding) ||
        currentGrant.coordinator.terminalHandle!==record.binding.terminalHandle ||
        currentGrant.coordinator.paneKey!==record.binding.paneKey ||
        currentGrant.coordinator.orcaSessionId!==record.binding.orcaSessionId) return null
      db.db.prepare("UPDATE super_agent_run_v2_receipts SET ready=1,reconciliation='ready' WHERE principal=? AND dispatch_key=? AND ready=0 AND reconciliation='entered'")
        .run(principalKey(i),i.dispatchKey)
      const check=original(i)
      return check?.ready?check.reply:null
    } catch { return null }
  }
  return Object.freeze({
    capability(value: unknown) {
      try {
        const i = intentOf(value)
        grant(i)
        return { protocol:'orca.contract/v2',receiverId:i.receiverId,queueScope:i.queueScope,
          runtimeId:i.runtimeId,kind:i.kind,targetSHA256:i.targetSHA256,
          conditional:true,durableKey:true,operationStatus:true }
      } catch { return null }
    },
    status(value: unknown) {
      const i = intentOf(value)
      if (!authority.canReadOriginal(i)) return deny()
      const record=original(i)
      return record?.ready?record.reply:null // Absence never authorizes a retry.
    },
    // Reserved for trusted runtime recovery, not a publicly registered RPC.
    reconcileOriginal(value: unknown) {
      const i=intentOf(value)
      grant(i)
      const record=original(i)
      return !record?null:record.ready?record.reply:finish(i,record.reply)
    },
    admit(value: unknown, retryId: unknown, packet: unknown) {
      const i = intentOf(value)
      if (retryId !== undefined || !exact(packet,['argv','content','target'])) return deny()
      const target = targetOf(packet.target,i)
      const argv = ['orchestration','run-create','--from',target.handle,'--objective',target.objective]
      if (canonicalRunV2(packet.argv)!==canonicalRunV2(argv) ||
          hash(JSON.stringify(argv))!==i.argumentsSHA256 || !(packet.content instanceof Uint8Array) ||
          Reflect.ownKeys(packet.content).some(k=>typeof k!=='string'||!/^\d+$/.test(k)) ||
          hash(JSON.stringify(argv))!==i.contentSHA256) return deny()
      const typed=Object.getPrototypeOf(Uint8Array.prototype)
      const size=Object.getOwnPropertyDescriptor(typed,'length')?.get?.call(packet.content)
      if (size!==Buffer.byteLength(JSON.stringify(argv))) return deny()
      const bytes=new Uint8Array(size)
      Uint8Array.prototype.set.call(bytes,packet.content)
      if (hash(bytes)!==i.contentSHA256) return deny()
      // SQLite serializes the owner write with the receipt. No await inside the transaction.
      let committed: Receipt
      let abandonCapture: (() => void) | undefined
      db.db.exec('BEGIN IMMEDIATE')
      try {
        const g = grant(i)
        if (canonicalRunV2(g.target)!==canonicalRunV2(target)) return deny()
        const prior = original(i)
        if (prior) {
          db.db.exec('COMMIT')
          return prior.ready?prior.reply:null
        }
        // The original initial-supervision queue has one durable incarnation.
        // A different runtime, operation key or principal cannot create a second Run.
        if(db.db.prepare('SELECT 1 FROM super_agent_run_v2_receipts WHERE queue_scope=?').get(i.queueScope)) return deny()
        abandonCapture = authority.prepareCreated?.(i, g)
        const runId = 'run_' + randomUUID().replaceAll('-','').slice(0,12)
        db.insertRunRow(runId,{objective:target.objective,coordinatorHandle:g.coordinator.terminalHandle,
          coordinatorPaneKey:g.coordinator.paneKey,coordinatorOrcaSessionId:g.coordinator.orcaSessionId})
        const readback = db.getRun(runId)
        if (!readback || readback.id!==runId || readback.objective!==target.objective ||
            readback.coordinator_handle!==g.coordinator.terminalHandle ||
            readback.coordinator_pane_key!==g.coordinator.paneKey ||
            readback.coordinator_orca_session_id!==g.coordinator.orcaSessionId || readback.consumer_generation!==1 || readback.coordinator_orca_session_id_generation!==1) return deny()
        const binding:Binding={terminalHandle:g.coordinator.terminalHandle,paneKey:g.coordinator.paneKey,orcaSessionId:g.coordinator.orcaSessionId,consumerGeneration:readback.consumer_generation,sessionGeneration:readback.coordinator_orca_session_id_generation}
        const result = {runId,handle:target.handle,objective:target.objective,operationId:target.operationId}
        const reply: Receipt = {proof:{intent:i,state:'applied',requestId:'native_req_'+randomUUID(),
          revision:1,receiptId:'native_receipt_'+randomUUID(),resultSHA256:digest(result),effects:1},result}
        db.db.prepare("INSERT INTO super_agent_run_v2_receipts(principal,dispatch_key,operation_id,queue_scope,intent,target,native_run_id,binding,ready,reconciliation,reply) VALUES(?,?,?,?,?,?,?,?,0,'pending',?)")
          .run(principalKey(i),i.dispatchKey,i.operationId,i.queueScope,canonicalRunV2(i),canonicalRunV2(target),runId,canonicalRunV2(binding),canonicalRunV2(reply))
        db.db.exec('COMMIT')
        committed=reply
      } catch (e) {
        db.db.exec('ROLLBACK')
        abandonCapture?.()
        throw e
      }
      try { return finish(i,committed) }
      finally { abandonCapture?.() }
    }
  })
}
