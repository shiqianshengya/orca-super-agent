import { createHash, createPublicKey, verify } from 'node:crypto'
import { types } from 'node:util'
import { OrchestrationDb } from '../orchestration-db'
import { resolveDeclaredCallerParty } from '../../addressing/orchestration-party'
import type { PinnedTerminalIdentity } from '../../../rpc/super-agent-native-host-rpc'
import { canonicalRunV2, parseNativeRunCreateIntent } from './super-agent-native-run-create'
import type {
  VerifiedNativeRunOwnerGrant, VerifiedNativeRunOwnerGrantSource
} from './super-agent-native-run-owner'

/**
 * Proposed isolated private run-owner grant registration protocol. This is not
 * the product Authenticode identity, an RPC, a general config key loader, or a
 * receiver proof. No actual qualified host signer/transport is wired today.
 *
 * The main-process qualified owner must supply the private authority below.
 * Never derive one from parsed request data, local DB rows, renderer or E2EE.
 */
export const NATIVE_RUN_GRANT_PROTOCOL = 'orca.native-run-owner-grant/v1' as const
const MAX_WIRE_BYTES = 64 * 1024
const MAX_GRANT_LIFETIME_MS = 24 * 60 * 60 * 1000
const MAX_GRANT_HISTORY = 8192 // conservative initial profile; no automatic deletion/reset
const proofTable = 'super_agent_native_run_owner_signed_grants'
const createProofTable = 'CREATE TABLE IF NOT EXISTS ' + proofTable + ' (' +
  'principal TEXT NOT NULL, epoch INTEGER NOT NULL CHECK(typeof(epoch) = \'integer\' AND epoch > 0), proof_sha256 TEXT NOT NULL,' +
  'wire TEXT NOT NULL, PRIMARY KEY(principal,epoch))'

export interface ApprovedRunGrantSigner {
  readonly protocol: typeof NATIVE_RUN_GRANT_PROTOCOL
  readonly runtimeId: string
  readonly callerFingerprint: string
  /** SHA-256 of exact Ed25519 public SPKI DER supplied by approved host registry. */
  readonly signerPin: string
  readonly signerEpoch: number
  readonly publicKeyDer: Uint8Array
  readonly notBefore: number
  readonly notAfter: number
}
export interface NativeRunGrantWriterAuthority {
  /** The already opened native owner DB, not getOrchestrationDb() or a path. */
  currentDb(): OrchestrationDb | null
  isHostCurrent(runtimeId: string, callerFingerprint: string): boolean
  /** Independently qualified actual registered signer; absent/retired must return null. */
  currentSigner(): ApprovedRunGrantSigner | null
  /** A private authenticated request lease, synchronously rechecked under same DB lock. */
  isRegistrationCurrent(binding: Readonly<{
    runtimeId: string; callerFingerprint: string; signerPin: string; signerEpoch: number; requestSHA256: string
  }>): boolean
  /** Independently current registered grant proof, not inferred from the SQLite
   * row or signer key alone; reads synchronously without yielding or mutating DB. */
  isGrantCurrent(binding: Readonly<{
    principal: Grant['principal']; callerFingerprint: string; signerPin: string;
    signerEpoch: number; grantEpoch: number; ownerProofSHA256: string; grantSHA256: string
  }>): boolean
  /** Current exact no-mint owner graph; no lazy adoption/PTY commands. */
  readPinnedTerminalIdentity(handle: string): PinnedTerminalIdentity | null
}
export type NativeRunGrantWriteResult = 'committed' | 'refused' | 'unknown'
export interface NativeRunGrantWriter {
  /** Registration result ONLY, never a native operation receipt or retry permission. */
  register(wire: string): NativeRunGrantWriteResult
  readonly source: VerifiedNativeRunOwnerGrantSource
  close(): void
}
type Composition = Readonly<{
  db: OrchestrationDb
  runtimeId: string
  callerFingerprint: string
  authority: NativeRunGrantWriterAuthority
}>
type Grant = VerifiedNativeRunOwnerGrant
type Principal = Grant['principal']
type GrantFields = Pick<Grant,'grantSHA256'|'target'|'coordinator'|'processIncarnation'|'workspaceId'>
type Payload = {
  protocol: typeof NATIVE_RUN_GRANT_PROTOCOL
  action: 'grant'|'revoke'
  principal: Principal
  runtimeId: string
  callerFingerprint: string
  signerPin: string
  signerEpoch: number
  epoch: number
  previousEpoch: number
  previousProofSHA256: string|null
  issuedAt: number
  expiresAt: number
  grant: GrantFields|null
}
type Parsed = Readonly<{payload:Payload;wire:string;proofSHA256:string;body:string;grant:Grant|null}>
type CurrentRow = {epoch:number;expires_at:number;revoked:number;body:string}
type ProofRow = {epoch:number;proof_sha256:string;wire:string}
type Signer = ApprovedRunGrantSigner & { readonly key: ReturnType<typeof createPublicKey> }
const activeWriters = new WeakSet<OrchestrationDb>()
const sha = (v:string|Uint8Array) => createHash('sha256').update(v).digest('hex')
const hex = (x:unknown):x is string => typeof x==='string' && /^[a-f0-9]{64}$/.test(x)
const identifier = (x:unknown):x is string => typeof x==='string' && /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(x)
const bounded = (x:unknown):x is string => typeof x==='string' && x.length>0 && x.length<=1024 && !/[\x00\r\n]/.test(x)
const positive = (x:unknown):x is number => typeof x==='number' && Number.isSafeInteger(x) && x>0
const plain = (x:unknown):x is Record<string,unknown> => x!==null && typeof x==='object' &&
  Object.getPrototypeOf(x)===Object.prototype
function exact(x:unknown,keys:readonly string[]):x is Record<string,unknown> {
  return plain(x) && Reflect.ownKeys(x).length===keys.length && keys.every(k=>{
    const d=Object.getOwnPropertyDescriptor(x,k)
    return !!d?.enumerable && 'value' in d
  })
}
const canonicalHash = (v:unknown)=>sha(canonicalRunV2(v))
function principalOf(v:unknown):Principal|null {
  if(!exact(v,['receiverId','queueScope','runtimeId']) ||
      !identifier(v.receiverId) || !identifier(v.queueScope) || !identifier(v.runtimeId)) return null
  return {receiverId:v.receiverId,queueScope:v.queueScope,runtimeId:v.runtimeId}
}
function fieldsOf(v:unknown):GrantFields|null {
  if(!exact(v,['grantSHA256','target','coordinator','processIncarnation','workspaceId']) ||
      !hex(v.grantSHA256) || !bounded(v.processIncarnation) || !bounded(v.workspaceId) ||
      !exact(v.target,['scope','handle','objective','operationId']) ||
      v.target.scope!=='initial-supervision' || !identifier(v.target.handle) ||
      !identifier(v.target.operationId) ||
      v.target.objective!=='Local Super-agent durable worker management [orca-supervision:' +
        v.target.operationId + ']' ||
      !exact(v.coordinator,['terminalHandle','paneKey','orcaSessionId']) ||
      v.coordinator.terminalHandle!==v.target.handle || !bounded(v.coordinator.paneKey) ||
      !(v.coordinator.orcaSessionId===null || identifier(v.coordinator.orcaSessionId))) return null
  // Exact validated fields are cloned via canonical serialization. The native
  // caller-party check below authenticates the branded orcaSessionId, not this cast.
  return JSON.parse(canonicalRunV2(v)) as GrantFields
}
function signerOf(v:ApprovedRunGrantSigner|null, runtimeId:string, caller:string, now:number):Signer|null {
  if(!v || v.protocol!==NATIVE_RUN_GRANT_PROTOCOL || v.runtimeId!==runtimeId ||
      v.callerFingerprint!==caller || !hex(v.signerPin) || !positive(v.signerEpoch) ||
      !positive(v.notBefore) || !positive(v.notAfter) || now<v.notBefore || now>=v.notAfter ||
      !(v.publicKeyDer instanceof Uint8Array) || v.publicKeyDer.byteLength>128 ||
      v.publicKeyDer.byteLength===0) return null
  const der=Buffer.from(v.publicKeyDer)
  if(sha(der)!==v.signerPin) return null
  const key=createPublicKey({key:der,format:'der',type:'spki'})
  if(key.asymmetricKeyType!=='ed25519' || !der.equals(key.export({format:'der',type:'spki'}))) return null
  return Object.freeze({protocol:v.protocol,runtimeId,callerFingerprint:caller,signerPin:v.signerPin,
    signerEpoch:v.signerEpoch,publicKeyDer:der,notBefore:v.notBefore,notAfter:v.notAfter,key})
}
function parseSigned(wire:unknown, signer:Signer, now:number, current:boolean):Parsed|null {
  if(typeof wire!=='string' || Buffer.byteLength(wire)>MAX_WIRE_BYTES) return null
  const raw:unknown=JSON.parse(wire)
  if(!exact(raw,['payload','signature']) || canonicalRunV2(raw)!==wire ||
      typeof raw.signature!=='string' || !/^[A-Za-z0-9+/]{86}==$/.test(raw.signature)) return null
  const sig=Buffer.from(raw.signature,'base64')
  if(sig.byteLength!==64 || sig.toString('base64')!==raw.signature) return null
  const p=raw.payload
  if(!exact(p,['protocol','action','principal','runtimeId','callerFingerprint','signerPin',
    'signerEpoch','epoch','previousEpoch','previousProofSHA256','issuedAt','expiresAt','grant']) ||
      p.protocol!==NATIVE_RUN_GRANT_PROTOCOL || (p.action!=='grant' && p.action!=='revoke') ||
      p.runtimeId!==signer.runtimeId || p.callerFingerprint!==signer.callerFingerprint ||
      p.signerPin!==signer.signerPin || p.signerEpoch!==signer.signerEpoch ||
      !positive(p.epoch) || p.epoch>MAX_GRANT_HISTORY || !Number.isSafeInteger(p.previousEpoch) || p.previousEpoch!==p.epoch-1 ||
      (p.epoch===1?p.previousProofSHA256!==null:!hex(p.previousProofSHA256)) ||
      !positive(p.issuedAt) || !positive(p.expiresAt) || p.issuedAt>now ||
      p.expiresAt<=p.issuedAt || p.expiresAt-p.issuedAt>MAX_GRANT_LIFETIME_MS ||
      p.issuedAt<signer.notBefore || p.expiresAt>signer.notAfter ||
      (current && p.expiresAt<=now)) return null
  const principal=principalOf(p.principal)
  if(!principal || principal.runtimeId!==signer.runtimeId) return null
  const fields=p.action==='grant'?fieldsOf(p.grant):null
  if(p.action==='grant'?!fields:p.grant!==null || p.epoch===1) return null
  // Domain separation is fixed and independent of transport configuration.
  const signedBytes=Buffer.from(NATIVE_RUN_GRANT_PROTOCOL+'\x00'+canonicalRunV2(p))
  if(!verify(null,signedBytes,signer.key,sig)) return null
  const payload=JSON.parse(canonicalRunV2(p)) as Payload
  const proofSHA256=sha(wire)
  const grant:Grant|null=fields?{
    ...fields,principal,callerFingerprint:signer.callerFingerprint,
    epoch:payload.epoch,expiresAt:payload.expiresAt,ownerProofSHA256:proofSHA256
  }:null
  const body=canonicalRunV2(grant??{
    principal,callerFingerprint:payload.callerFingerprint,epoch:payload.epoch,
    expiresAt:payload.expiresAt,ownerProofSHA256:proofSHA256,revoked:true
  })
  return {payload,wire,proofSHA256,body,grant}
}

export function createNativeRunGrantWriter(input?:Composition):NativeRunGrantWriter|null {
  if(!input || !(input.db instanceof OrchestrationDb) ||
      !identifier(input.runtimeId) || !hex(input.callerFingerprint) || !input.authority) return null
  const { db, runtimeId, callerFingerprint, authority }=input
  const required=['currentDb','isHostCurrent','currentSigner','isRegistrationCurrent',
    'isGrantCurrent','readPinnedTerminalIdentity'] as const
  if(required.some(k=>typeof authority[k]!=='function' || types.isAsyncFunction(authority[k]))) return null
  let signer:Signer
  try {
    if(authority.currentDb()!==db || authority.isHostCurrent(runtimeId,callerFingerprint)!==true) return null
    const approved=signerOf(authority.currentSigner(),runtimeId,callerFingerprint,Date.now())
    if(!approved) return null
    signer=approved
  }catch{return null}
  let closed=false
  let lastObservedTime=Date.now()
  const removeListener=db.onClose(()=>{closed=true})
  function close(){if(!closed){closed=true;removeListener()}}
  function currentSigner():Signer|null {
    if(closed) return null
    if(authority.currentDb()!==db || authority.isHostCurrent(runtimeId,callerFingerprint)!==true){
      close();return null
    }
    const now=Date.now()
    if(now<lastObservedTime){close();return null}
    lastObservedTime=now
    const candidate=signerOf(authority.currentSigner(),runtimeId,callerFingerprint,now)
    if(!candidate || candidate.signerPin!==signer.signerPin || candidate.signerEpoch!==signer.signerEpoch ||
        candidate.notBefore!==signer.notBefore || candidate.notAfter!==signer.notAfter ||
        !Buffer.from(candidate.publicKeyDer).equals(Buffer.from(signer.publicKeyDer))){
      close();return null
    }
    return candidate
  }
  function callerMatches():boolean {
    const row=db.db.prepare('SELECT caller_fingerprint FROM mutation_caller_identities WHERE transport=?')
      .get('local_authenticated_transport') as {caller_fingerprint?:unknown}|undefined
    return row?.caller_fingerprint===callerFingerprint
  }
  function bindingMatches(grant:Grant):boolean {
    const handle=grant.coordinator.terminalHandle
    const pinned=authority.readPinnedTerminalIdentity(handle)
    if(!exact(pinned,['runtimeId','handle','paneKey','processIncarnation','workspaceId']) ||
        pinned.runtimeId!==runtimeId || pinned.handle!==handle ||
        pinned.paneKey!==grant.coordinator.paneKey || pinned.processIncarnation!==grant.processIncarnation ||
        pinned.workspaceId!==grant.workspaceId) return false
    const party=resolveDeclaredCallerParty(handle,db)
    return party.terminalHandle===handle && party.address===handle &&
      party.orcaSessionId===grant.coordinator.orcaSessionId
  }
  // This is a single original physical coordinator slot for initial-supervision,
  // not a global "same objective" policy or a ban on ordinary/manual Runs.
  // Different signed principals may share neither the original pane/incarnation
  // nor an unresolved original native receipt. A wall-clock expiry is not
  // retirement. Same-principal epoch updates and separately pinned panes remain
  // independent. An old receipt carries no authenticated retirement proof:
  // even a ready initial Run is not proof that its downstream effects stopped.
  // The caller must later prove retirement independently or use a new slot.
  // Foreign rows only deny; they never grant or transfer authority.
  function slotExclusive(principal:string,grant:Grant):boolean {
    const otherGrant=db.db.prepare(
      'SELECT 1 FROM super_agent_run_v2_owner_grants WHERE principal<>? AND revoked=0 AND '+
      '(CASE WHEN json_valid(body)=0 THEN 1 '+
      "WHEN COALESCE(json_type(body,'$.coordinator.paneKey'),'')<>'text' OR "+
      "COALESCE(json_type(body,'$.processIncarnation'),'')<>'text' OR "+
      "COALESCE(json_type(body,'$.principal.runtimeId'),'')<>'text' THEN 1 "+
      "WHEN json_extract(body,'$.processIncarnation')=? AND "+
      "(json_extract(body,'$.coordinator.paneKey')=? OR json_extract(body,'$.principal.runtimeId')=?) "+
      'THEN 1 ELSE 0 END)=1 LIMIT 1'
    ).get(principal,grant.processIncarnation,grant.coordinator.paneKey,grant.principal.runtimeId)
    if(otherGrant) return false
    // The old response receipt binds the original pane across process/epoch
    // changes, but cannot establish that a replaced incarnation retired it.
    const otherReceipt=db.db.prepare(
      'SELECT 1 FROM super_agent_run_v2_receipts WHERE principal<>? AND '+
      '(CASE WHEN json_valid(binding)=0 THEN 1 '+
      "WHEN COALESCE(json_type(binding,'$.paneKey'),'')<>'text' THEN 1 "+
      "WHEN json_extract(binding,'$.paneKey')=? THEN 1 ELSE 0 END)=1 LIMIT 1"
    ).get(principal,grant.coordinator.paneKey)
    if(otherReceipt)return false
    // A moved pane cannot be used to disguise the same native process. The
    // original signed history is retained on revocation; compare the original
    // receipt's grant hash to that history. A matching historical process
    // receipt is a refusal only, never proof of a reusable/adoptable effect.
    const hasHistory=db.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(proofTable)
    const otherProcessReceipt=hasHistory&&db.db.prepare(
      'SELECT 1 FROM super_agent_run_v2_receipts AS r JOIN '+proofTable+' AS p ON p.principal=r.principal '+
      "WHERE r.principal<>? AND json_extract(p.wire,'$.payload.grant.grantSHA256')=json_extract(r.intent,'$.grantSHA256') AND "+
      "json_extract(p.wire,'$.payload.grant.processIncarnation')=? AND "+
      "json_extract(p.wire,'$.payload.principal.runtimeId')=? LIMIT 1"
    ).get(principal,grant.processIncarnation,grant.principal.runtimeId)
    return !otherProcessReceipt
  }
  function existing(principal:string):CurrentRow|undefined {
    return db.db.prepare('SELECT epoch,expires_at,revoked,body FROM super_agent_run_v2_owner_grants WHERE principal=?')
      .get(principal) as CurrentRow|undefined
  }
  function latest(principal:string):ProofRow|undefined {
    // Read-only source must not create a schema or infer authority from an unsigned row.
    const table=db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(proofTable)
    return table?db.db.prepare('SELECT epoch,proof_sha256,wire FROM '+proofTable+' WHERE principal=? ORDER BY epoch DESC LIMIT 1')
      .get(principal) as ProofRow|undefined:undefined
  }
  function priorMatches(principal:string,row:CurrentRow,proof:ProofRow,key:Signer):Parsed|null {
    const parsed=parseSigned(proof.wire,key,Date.now(),false)
    if(!parsed || parsed.proofSHA256!==proof.proof_sha256 || parsed.payload.epoch!==proof.epoch ||
        canonicalRunV2(parsed.payload.principal)!==principal || row.epoch!==proof.epoch ||
        row.expires_at!==parsed.payload.expiresAt || row.body!==parsed.body ||
        row.revoked!==(parsed.grant?0:1)) return null
    // An active pointer with a broken append-only epoch chain is not proof of a
    // legitimate first registration/replacement. Check bounded contiguous history
    // and exact immediate predecessor evidence; never recreate a missing prefix.
    const span=db.db.prepare('SELECT COUNT(*) AS n,COUNT(DISTINCT epoch) AS unique_epochs,SUM(CASE WHEN typeof(epoch)=\'integer\' AND epoch>0 THEN 0 ELSE 1 END) AS invalid_epochs,MIN(epoch) AS low,MAX(epoch) AS high FROM '+proofTable+' WHERE principal=?')
      .get(principal) as {n:number;unique_epochs:number;invalid_epochs:number;low:number;high:number}|undefined
    if(!span || Number(span.n)!==proof.epoch || Number(span.unique_epochs)!==proof.epoch || Number(span.invalid_epochs)!==0 || Number(span.low)!==1 || Number(span.high)!==proof.epoch) return null
    if(proof.epoch>1){
      const predecessor=db.db.prepare('SELECT epoch,proof_sha256,wire FROM '+proofTable+' WHERE principal=? AND epoch=?')
        .get(principal,proof.epoch-1) as ProofRow|undefined
      const previous=predecessor && parseSigned(predecessor.wire,key,Date.now(),false)
      if(!predecessor || !previous || predecessor.epoch!==proof.epoch-1 ||
          canonicalRunV2(previous.payload.principal)!==principal ||
          previous.payload.epoch!==predecessor.epoch || previous.proofSHA256!==predecessor.proof_sha256 ||
          predecessor.proof_sha256!==parsed.payload.previousProofSHA256) return null
    }
    return parsed
  }
  function registeredGrantMatches(grant:Grant,key:Signer):boolean {
    return authority.isGrantCurrent(Object.freeze({
      principal:Object.freeze({...grant.principal}),
      callerFingerprint,signerPin:key.signerPin,signerEpoch:key.signerEpoch,
      grantEpoch:grant.epoch,ownerProofSHA256:grant.ownerProofSHA256,grantSHA256:grant.grantSHA256
    }))===true
  }
  function current(intentInput:unknown):Grant|null {
    if(activeWriters.has(db)) return null
    try{
      const intent=parseNativeRunCreateIntent(intentInput),key=currentSigner()
      if(!intent || !key || intent.runtimeId!==runtimeId || !callerMatches()) return null
      const principal=canonicalRunV2({receiverId:intent.receiverId,queueScope:intent.queueScope,runtimeId})
      const row=existing(principal),proof=latest(principal)
      if(!row || row.revoked!==0 || !proof) return null
      const parsed=priorMatches(principal,row,proof,key)
      if(!parsed?.grant || parsed.payload.expiresAt<=Date.now() ||
          parsed.grant.grantSHA256!==intent.grantSHA256 || canonicalHash(parsed.grant.target)!==intent.targetSHA256 ||
          !slotExclusive(principal,parsed.grant) ||
          !registeredGrantMatches(parsed.grant,key) || !bindingMatches(parsed.grant) ||
          !currentSigner() || !callerMatches() || !registeredGrantMatches(parsed.grant,key)) return null
      const lastRow=existing(principal),lastProof=latest(principal)
      if(!lastRow || !lastProof || lastRow.epoch!==row.epoch || lastRow.expires_at!==row.expires_at ||
          lastRow.revoked!==0 || lastRow.body!==row.body || lastProof.epoch!==proof.epoch ||
          lastProof.proof_sha256!==proof.proof_sha256 || lastProof.wire!==proof.wire ||
          !slotExclusive(principal,parsed.grant)) return null
      return JSON.parse(parsed.body) as Grant
    }catch{return null}
  }
  function register(wire:string):NativeRunGrantWriteResult{
    if(closed || activeWriters.has(db)) return 'refused'
    activeWriters.add(db)
    let transaction=false,commitEntered=false
    let result:NativeRunGrantWriteResult='refused'
    try{
      if(db.db.isTransaction) return 'refused'
      const key=currentSigner(),parsed=key && parseSigned(wire,key,Date.now(),true)
      if(!key || !parsed) return 'refused'
      const request=Object.freeze({runtimeId,callerFingerprint,signerPin:key.signerPin,
        signerEpoch:key.signerEpoch,requestSHA256:parsed.proofSHA256})
      const requestCurrent=()=>!!currentSigner() &&
        authority.isRegistrationCurrent(request)===true && callerMatches() &&
        parsed.payload.expiresAt>Date.now()
      if(!requestCurrent()) return 'refused'
      db.db.exec('BEGIN IMMEDIATE');transaction=true
      if(!requestCurrent() || (parsed.grant && !bindingMatches(parsed.grant))) throw new Error('native grant registration refused')
      const principal=canonicalRunV2(parsed.payload.principal)
      if(parsed.grant&&!slotExclusive(principal,parsed.grant))throw new Error('native coordinator slot already reserved')
      const old=existing(principal),proof=latest(principal)
      if(old || proof){
        if(!old || !proof || !priorMatches(principal,old,proof,key) ||
            parsed.payload.previousEpoch!==old.epoch || parsed.payload.previousProofSHA256!==proof.proof_sha256 ||
            parsed.payload.epoch!==old.epoch+1) throw new Error('native grant registration refused')
      }else if(parsed.payload.epoch!==1 || !parsed.grant || parsed.payload.previousProofSHA256!==null) throw new Error('native grant registration refused')
      // Additive proof schema created only inside a successfully authenticated write.
      db.db.exec(createProofTable)
      const revoked=parsed.grant?0:1
      const receipt=db.db.prepare('INSERT INTO '+proofTable+'(principal,epoch,proof_sha256,wire) VALUES(?,?,?,?)')
        .run(principal,parsed.payload.epoch,parsed.proofSHA256,parsed.wire)
      if(Number(receipt.changes)!==1) throw new Error('signed proof insert mismatch')
      const changed=old
        ? db.db.prepare('UPDATE super_agent_run_v2_owner_grants SET epoch=?,expires_at=?,revoked=?,body=? WHERE principal=? AND epoch=? AND expires_at=? AND revoked=? AND body=?')
            .run(parsed.payload.epoch,parsed.payload.expiresAt,revoked,parsed.body,principal,old.epoch,old.expires_at,old.revoked,old.body)
        : db.db.prepare('INSERT INTO super_agent_run_v2_owner_grants(principal,epoch,expires_at,revoked,body) VALUES(?,?,?,?,?)')
            .run(principal,parsed.payload.epoch,parsed.payload.expiresAt,revoked,parsed.body)
      if(Number(changed.changes)!==1 || !requestCurrent() || (parsed.grant && !bindingMatches(parsed.grant)) ||
          !requestCurrent() || (parsed.grant && !slotExclusive(principal,parsed.grant))) throw new Error('native grant registration refused')
      commitEntered=true
      db.db.exec('COMMIT');transaction=false
      result='committed'
    }catch{result=commitEntered?'unknown':'refused'}
    finally {
      if(transaction){
        try{db.db.exec('ROLLBACK')}catch{close();result='unknown'}
      }
      activeWriters.delete(db)
    }
    return result
  }
  return Object.freeze({register,source:Object.freeze({current}),close})
}