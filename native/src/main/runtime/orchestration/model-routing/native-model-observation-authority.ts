import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { types } from 'node:util'
import type SyncDatabase from '../../../sqlite/sync-database'
import { canonicalRunV2, exact } from '../db/runs/native-run-v2-canonical-wire'
import {
  boundedEnvelope, decideModelRoutingShadow, ModelRoutingRegistry, type RouteAuthority,
  type RouteEvidence, type ShadowDecision, type ShadowRequest
} from './verified-model-routing'

/** Private, independently enrolled provider/owner attestation. This domain can only
 * register a shadow observation, never spend money, start a worker or release a prior operation. */
export const MODEL_OBSERVATION_DOMAIN = 'orca.native-model-routing-observation/v1'
export const MODEL_OBSERVATION_RIGHT = 'observe-original-worker-route-only'
const MAX_WIRE = 64 * 1024
const MAX_ROWS = 8192
const MAX_EPOCHS = 512
const hex = (x:unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const id = (x:unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/.test(x)
const pos = (x:unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0
const sha = (x:string|Uint8Array) => createHash('sha256').update(x).digest('hex')
type Signer = Readonly<{
  domain:typeof MODEL_OBSERVATION_DOMAIN; runtimeId:string; callerFingerprint:string
  authorityId:string; signerPin:string; signerEpoch:number
  publicKeyDer:Uint8Array; notBefore:number; notAfter:number
}>
export interface NativeModelObservationSource {
  currentSigner(): Signer|null
  /** The real registered source must independently return the exact still-current
   * signed observation; returning a local estimate or catalog listing is not valid. */
  currentWire(evidenceId:string): string|null
}
type BoundSigner = Readonly<{ key:KeyObject; authorityId:string; pin:string; epoch:number; from:number; to:number }>
/** Only the existing owner DB operations needed by this policy. The composition supplies
 * the actual OrchestrationDb, never a caller-created DB or a second model queue. */
type NativeObservationDb=Readonly<{
  db:SyncDatabase
  getRun(runId:string):{consumer_generation:number}|null|undefined
  getMutationReceipt(callerFingerprint:string,requestId:string):unknown
}>
type Binding = Readonly<{ db:NativeObservationDb; runtimeId:string; callerFingerprint:string
  source:NativeModelObservationSource; current:()=>boolean; currentRunSignerPin:()=>string|null }>
type Proof = Readonly<{ evidence:RouteEvidence; wireSha:string; sourceRecordSha:string; quoteReceiptSha:string; latencyReceiptSha:string }>
type Registration = { register(wire:string):boolean; evaluate(request:ShadowRequest): ObservedDecision; close():void }
type ObservedDecision = Readonly<{ decision:ShadowDecision; observationSha256?:string }>
const registrations = new WeakMap<NativeObservationDb,Registration>()
const empty = new ModelRoutingRegistry(()=>null)

const epochTable = 'native_model_observation_epochs'
const proofTable = 'native_model_observations'
const schema = [
  'CREATE TABLE IF NOT EXISTS '+epochTable+' (caller TEXT NOT NULL, authority TEXT NOT NULL, epoch INTEGER NOT NULL, pin TEXT NOT NULL, runtime TEXT NOT NULL, PRIMARY KEY(caller,authority,epoch));',
  'CREATE TABLE IF NOT EXISTS '+proofTable+' (caller TEXT NOT NULL, authority TEXT NOT NULL, evidence_id TEXT NOT NULL, epoch INTEGER NOT NULL, route_scope TEXT NOT NULL, seq INTEGER NOT NULL, wire_sha TEXT NOT NULL, PRIMARY KEY(caller,authority,evidence_id), UNIQUE(caller,authority,epoch,route_scope,seq));',
  ...[epochTable,proofTable].flatMap(t=>[
    'CREATE TRIGGER IF NOT EXISTS '+t+'_immutable_update BEFORE UPDATE ON '+t+" BEGIN SELECT RAISE(ABORT,'model observation immutable'); END;",
    'CREATE TRIGGER IF NOT EXISTS '+t+'_immutable_delete BEFORE DELETE ON '+t+" BEGIN SELECT RAISE(ABORT,'model observation immutable'); END;"
  ]),
  'CREATE TRIGGER IF NOT EXISTS native_model_epoch_no_replace BEFORE INSERT ON '+epochTable+' WHEN EXISTS(SELECT 1 FROM '+epochTable+" WHERE caller=NEW.caller AND authority=NEW.authority AND epoch>=NEW.epoch) BEGIN SELECT RAISE(ABORT,'model authority epoch already consumed'); END;",
  'CREATE TRIGGER IF NOT EXISTS native_model_observation_no_replace BEFORE INSERT ON '+proofTable+' WHEN EXISTS(SELECT 1 FROM '+proofTable+" WHERE caller=NEW.caller AND authority=NEW.authority AND (evidence_id=NEW.evidence_id OR (epoch=NEW.epoch AND route_scope=NEW.route_scope AND seq>=NEW.seq))) BEGIN SELECT RAISE(ABORT,'model observation already consumed'); END;"
].join('\n')

function durable(db:NativeObservationDb):boolean {
  return db.db.prepare('PRAGMA database_list').all().some(r=>r.name==='main'&&typeof r.file==='string'&&r.file.length>0)&&
    ['wal','delete','persist','truncate'].includes(String(db.db.prepare('PRAGMA journal_mode').get()?.journal_mode))
}
/** Use the original native SQLite connection. No second task queue, database,
 * executor, network operation or model-side invocation is created here. */
function fullTransaction(db:NativeObservationDb, write:()=>boolean):boolean {
  let locked=false, raised=false, result=false, sync=0
  try {
    if (!durable(db)||db.db.isTransaction) return false
    const n=db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if(typeof n!=='number'||!Number.isInteger(n)||n<0||n>3)return false
    sync=n
    if(n<2){db.db.exec('PRAGMA synchronous=FULL');raised=true}
    const level=db.db.prepare('PRAGMA synchronous').get()?.synchronous
    if(typeof level!=='number'||level<2)return false
    db.db.exec('BEGIN IMMEDIATE');locked=true
    if(!write())return false
    db.db.exec('COMMIT');locked=false;result=true
  } catch { result=false }
  finally {
    if(locked){try{db.db.exec('ROLLBACK')}catch{result=false}}
    if(raised){try{db.db.exec('PRAGMA synchronous='+sync)}catch{result=false}}
  }
  return result
}
function signer(b:Binding, read:NativeModelObservationSource['currentSigner']):BoundSigner|null {
  const s=read.call(b.source),now=Date.now()
  if(!s||s.domain!==MODEL_OBSERVATION_DOMAIN||s.runtimeId!==b.runtimeId||s.callerFingerprint!==b.callerFingerprint||
    !id(s.authorityId)||!hex(s.signerPin)||!pos(s.signerEpoch)||!pos(s.notBefore)||!pos(s.notAfter)||
    s.notBefore>now||s.notAfter<=now||!(s.publicKeyDer instanceof Uint8Array)||s.publicKeyDer.length>128)return null
  const snapshot={authorityId:s.authorityId,pin:s.signerPin,epoch:s.signerEpoch,from:s.notBefore,to:s.notAfter}
  const der=Buffer.from(s.publicKeyDer)
  if(sha(der)!==snapshot.pin)return null
  const key=createPublicKey({key:der,format:'der',type:'spki'})
  return key.asymmetricKeyType==='ed25519'&&key.export({format:'der',type:'spki'}).equals(der)?{key,...snapshot}:null
}
function localScope(b:Binding,e:RouteEvidence):boolean {
  return e.scope.runtimeId===b.runtimeId&&e.scope.callerFingerprint===b.callerFingerprint&&
    b.db.getRun(e.scope.runId)?.consumer_generation===e.scope.generation
}
function parse(b:Binding,s:BoundSigner,wire:string):Proof|null {
  if(typeof wire!=='string'||Buffer.byteLength(wire)>MAX_WIRE)return null
  const v:unknown=JSON.parse(wire)
  if(!exact(v,['payload','signature'])||canonicalRunV2(v)!==wire||typeof v.signature!=='string')return null
  const p=v.payload,now=Date.now()
  if(!exact(p,['domain','right','signerPin','signerEpoch','issuedAt','expiresAt','sourceRecordSha','quoteReceiptSha','latencyReceiptSha','evidence'])||
    p.domain!==MODEL_OBSERVATION_DOMAIN||p.right!==MODEL_OBSERVATION_RIGHT||
    p.signerPin!==s.pin||p.signerEpoch!==s.epoch||!pos(p.issuedAt)||!pos(p.expiresAt)||
    p.issuedAt<s.from||p.issuedAt>now||p.expiresAt<=now||p.expiresAt>s.to||p.expiresAt-p.issuedAt>3600000||
    !hex(p.sourceRecordSha)||!hex(p.quoteReceiptSha)||!hex(p.latencyReceiptSha)||
    !boundedEnvelope(p.evidence)||!id(p.evidence.evidenceId)||p.evidence.authorityId!==s.authorityId||
    p.evidence.authorityEpoch!==s.epoch||!localScope(b,p.evidence))return null
  const sig=Buffer.from(v.signature,'base64')
  if(sig.length!==64||sig.toString('base64')!==v.signature||!verify(null,Buffer.from(MODEL_OBSERVATION_DOMAIN+'\0'+canonicalRunV2(p)),s.key,sig))return null
  return {evidence:p.evidence,wireSha:sha(wire),sourceRecordSha:p.sourceRecordSha,quoteReceiptSha:p.quoteReceiptSha,latencyReceiptSha:p.latencyReceiptSha}
}
function routeScope(e:RouteEvidence):string {return sha(canonicalRunV2([e.scope,e.identity]))}
function hold(request:ShadowRequest):ObservedDecision {return{decision:decideModelRoutingShadow(request,empty,Date.now())}}

export function installNativeModelObservation(b:Binding):Registration|null {
  if(registrations.has(b.db)||!hex(b.callerFingerprint)||!b.source||
    typeof b.source.currentSigner!=='function'||types.isAsyncFunction(b.source.currentSigner)||
    typeof b.source.currentWire!=='function'||types.isAsyncFunction(b.source.currentWire))return null
  const signerRead=b.source.currentSigner,wireRead=b.source.currentWire
  let pinned:BoundSigner|null=null,runPinAtAdmission:string|null=null,retired=false,busy=false
  const same=()=>!retired&&b.current()===true&&b.source.currentSigner===signerRead&&b.source.currentWire===wireRead
  const current=():boolean=>{
    try{
      if(!same()||!pinned){retired=true;return false}
      const runPin=b.currentRunSignerPin()
      const next=signer(b,signerRead)
      const matched=hex(runPin)&&runPin===runPinAtAdmission&&runPin!==pinned.pin&&next!==null&&next.pin===pinned.pin&&next.epoch===pinned.epoch&&
        next.authorityId===pinned.authorityId&&next.from===pinned.from&&next.to===pinned.to&&
        Date.now()>=pinned.from&&Date.now()<pinned.to&&b.currentRunSignerPin()===runPin&&same()&&
        b.db.db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?').get('local_authenticated_transport')?.caller_fingerprint===b.callerFingerprint
      if(!matched)retired=true
      return matched
    }catch{retired=true;return false}
  }
  try{
    if(!same())return null
    runPinAtAdmission=b.currentRunSignerPin()
    pinned=signer(b,signerRead)
    if(!pinned||!current())return null
    const s=pinned
    if(!fullTransaction(b.db,()=>{
      if(!current())return false
      b.db.db.exec(schema)
      if(Number(b.db.db.prepare('SELECT COUNT(*) AS n FROM '+epochTable).get()?.n)>=MAX_EPOCHS)return false
      b.db.db.prepare('INSERT INTO '+epochTable+'(caller,authority,epoch,pin,runtime) VALUES(?,?,?,?,?)').run(b.callerFingerprint,s.authorityId,s.epoch,s.pin,b.runtimeId)
      return current()
    }))return null
    const epochCurrent=()=>{
      if(!current())return false
      const row=b.db.db.prepare('SELECT epoch,pin,runtime FROM '+epochTable+' WHERE caller=? AND authority=? ORDER BY epoch DESC LIMIT 1').get(b.callerFingerprint,s.authorityId)
      if(row?.epoch!==s.epoch||row.pin!==s.pin||row.runtime!==b.runtimeId){retired=true;return false}
      return true
    }
    const inspect=(e:RouteEvidence):Proof|null=>{
      if(!epochCurrent())return null
      const wire=wireRead.call(b.source,e.evidenceId)
      if(typeof wire!=='string'||!epochCurrent())return null
      const proof=parse(b,s,wire)
      if(!proof||canonicalRunV2(proof.evidence)!==canonicalRunV2(e)||!epochCurrent())return null
      const row=b.db.db.prepare('SELECT wire_sha,seq,route_scope,epoch FROM '+proofTable+' WHERE caller=? AND authority=? AND evidence_id=? AND seq=(SELECT MAX(seq) FROM '+proofTable+' WHERE caller=? AND authority=? AND epoch=? AND route_scope=?)').get(b.callerFingerprint,s.authorityId,e.evidenceId,b.callerFingerprint,s.authorityId,s.epoch,routeScope(e))
      return row?.wire_sha===proof.wireSha&&row.seq===e.sequence&&row.route_scope===routeScope(e)&&row.epoch===s.epoch?proof:null
    }
    const source:RouteAuthority=Object.freeze({id:s.authorityId,epoch:s.epoch,verify:(e:RouteEvidence)=>!!inspect(e)})
    const registry=new ModelRoutingRegistry(()=>epochCurrent()?source:null)
    const registration:Registration={
      register(wire){
        if(busy)return false
        busy=true
        try{
          if(!epochCurrent())return false
          const proof=parse(b,s,wire)
          if(!proof||wireRead.call(b.source,proof.evidence.evidenceId)!==wire||!epochCurrent())return false
          const e=proof.evidence
          // No retrospective observation of an original native request already accepted.
          const committed=fullTransaction(b.db,()=>{
            if(!epochCurrent()||!localScope(b,e)||b.db.getMutationReceipt(e.scope.callerFingerprint,e.scope.requestId)||
              Number(b.db.db.prepare('SELECT COUNT(*) AS n FROM '+proofTable).get()?.n)>=MAX_ROWS)return false
            b.db.db.prepare('INSERT INTO '+proofTable+'(caller,authority,evidence_id,epoch,route_scope,seq,wire_sha) VALUES(?,?,?,?,?,?,?)')
              .run(b.callerFingerprint,s.authorityId,e.evidenceId,s.epoch,routeScope(e),e.sequence,proof.wireSha)
            return epochCurrent()&&wireRead.call(b.source,e.evidenceId)===wire&&epochCurrent()&&!!parse(b,s,wire)
          })
          return committed&&epochCurrent()&&registry.register(e)
        }catch{return false}
        finally{busy=false}
      },
      evaluate(request){
        // A durable existing native receipt is never a fresh routing operation, even if
        // a caller enters through another path with the same original request identity.
        if(request.scope&&b.db.getMutationReceipt(request.scope.callerFingerprint,request.scope.requestId)) {
          return hold({...request,operation:'unknown'})
        }
        if(busy||!epochCurrent())return hold(request)
        busy=true
        try{
          const decision=decideModelRoutingShadow(request,registry,Date.now())
          const rec=decision.recommendation
          if(!rec||!request.scope)return{decision}
          const evidence=registry.snapshot(request.scope).records.find(e=>e.evidenceId===rec.evidenceId)
          const proof=evidence&&inspect(evidence)
          return proof&&epochCurrent()?{decision,observationSha256:proof.wireSha}:hold(request)
        }catch{return hold(request)}
        finally{busy=false}
      },
      close(){retired=true;if(registrations.get(b.db)===registration)registrations.delete(b.db)}
    }
    registrations.set(b.db,registration)
    return registration
  }catch{return null}
}
export function evaluateNativeModelObservation(db:NativeObservationDb|undefined,request:ShadowRequest):ObservedDecision {
  return (db&&registrations.get(db))?.evaluate(request)??hold(request)
}