import { DatabaseSync } from 'node:sqlite'
import { lstatSync,realpathSync } from 'node:fs'
import { canonicalHash, exact,isHash,positive,requireThat,validBinding,type Binding } from './scope.mjs'

// This is a receiver-side durable admission fence, not a signer, permission
// grant or transport authentication. Only an independently enrolled embedding
// may install an original epoch; there is no registration request on Worker IPC.
// Both external authorities MUST commit retirement here before publishing loss.
// All participating processes use the SAME protected receiver DB; a copied DB
// or independent callbacks cannot supply this guarantee.
export type CommonEpoch = Readonly<{scope:string,grantSHA256:string,epoch:number,authorityId:string,expiresAt:number}>
export type CommonEpochBinding = Readonly<{path:string,epoch:CommonEpoch}>
type Role = 'owner'|'transport'
const fields=['scope','grantSHA256','epoch','authorityId','expiresAt'] as const
export function validCommonEpoch(value:unknown):value is CommonEpoch {
  return exact(value,fields)&&isHash(value.scope)&&isHash(value.grantSHA256)&&
    positive(value.epoch)&&isHash(value.authorityId)&&positive(value.expiresAt)
}
export function sameCommonEpoch(a:unknown,b:CommonEpoch):boolean {
  return validCommonEpoch(a)&&fields.every(key=>a[key]===b[key])
}
export function originalEpoch(value:CommonEpoch,binding:Binding):CommonEpoch {
  requireThat(validCommonEpoch(value)&&validBinding(binding)&&value.scope===canonicalHash(binding)&&
    value.grantSHA256===binding.grantSHA256,'common epoch identity mismatch')
  return Object.freeze({...value})
}
const table='orcalive_common_admission_epochs'
const schema=`
CREATE TABLE IF NOT EXISTS ${table}(
  scope TEXT PRIMARY KEY, grant_id TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL CHECK(epoch>0),
  authority_id TEXT NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>0),
  owner_retired INTEGER NOT NULL DEFAULT 0 CHECK(owner_retired IN (0,1)),
  transport_retired INTEGER NOT NULL DEFAULT 0 CHECK(transport_retired IN (0,1))
) STRICT;
CREATE TRIGGER IF NOT EXISTS orcalive_common_admission_no_replace BEFORE INSERT ON ${table}
 WHEN EXISTS(SELECT 1 FROM ${table} WHERE scope=NEW.scope OR grant_id=NEW.grant_id)
 BEGIN SELECT RAISE(ABORT,'common epoch cannot be reissued'); END;
CREATE TRIGGER IF NOT EXISTS orcalive_common_admission_no_delete BEFORE DELETE ON ${table}
 BEGIN SELECT RAISE(ABORT,'common epoch retirement retained'); END;
CREATE TRIGGER IF NOT EXISTS orcalive_common_admission_immutable BEFORE UPDATE ON ${table}
 WHEN NEW.scope IS NOT OLD.scope OR NEW.grant_id IS NOT OLD.grant_id OR NEW.epoch IS NOT OLD.epoch OR
 NEW.authority_id IS NOT OLD.authority_id OR NEW.expires_at IS NOT OLD.expires_at OR
 NEW.owner_retired<OLD.owner_retired OR NEW.transport_retired<OLD.transport_retired
 BEGIN SELECT RAISE(ABORT,'common epoch cannot revive'); END;
`
function durable(db:DatabaseSync):boolean {
  return db.prepare('PRAGMA database_list').all().some(r=>r.name==='main'&&typeof r.file==='string'&&r.file.length>0)&&
    ['wal','delete','persist','truncate'].includes(String(db.prepare('PRAGMA journal_mode').get()?.journal_mode))&&
    Number(db.prepare('PRAGMA synchronous').get()?.synchronous)>=2
}
// Keep the actual receiving transaction and the authority record together.
// No callbacks from either independent source are called by this SQL check.
export function commonEpochDatabase(db:DatabaseSync):boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
}
export function commonEpochCurrent(db:DatabaseSync,ticket:CommonEpoch):boolean {
  if(!validCommonEpoch(ticket))return false
  try{
    const r=db.prepare('SELECT * FROM '+table+' WHERE scope=?').get(ticket.scope)
    return !!r&&r.grant_id===ticket.grantSHA256&&r.epoch===ticket.epoch&&r.authority_id===ticket.authorityId&&
      r.expires_at===ticket.expiresAt&&r.owner_retired===0&&r.transport_retired===0&&Date.now()<ticket.expiresAt
  }catch{return false}
}
// Node22 has no DatabaseSync.isTransaction. Establish the transaction
// ourselves, and use a private connection-specific marker, never infer a
// lock from a Boolean API not supplied by that runtime.
const writing=new WeakSet<DatabaseSync>()
export function requireCommonEpochTransaction(db:DatabaseSync,ticket:CommonEpoch):void {
  requireThat(writing.has(db)&&durable(db)&&commonEpochCurrent(db,ticket),'common epoch retired or unavailable')
}
export function withCommonEpochTransaction<T>(db:DatabaseSync,ticket:CommonEpoch|undefined,action:()=>T):T {
  requireThat(!writing.has(db),'duplicate receiver transaction')
  db.exec('BEGIN IMMEDIATE')
  writing.add(db)
  try{
    if(ticket)requireCommonEpochTransaction(db,ticket)
    else requireThat(!commonEpochDatabase(db),'guarded receiver database requires original epoch')
    const result=action()
    if(ticket)requireCommonEpochTransaction(db,ticket)
    else requireThat(!commonEpochDatabase(db),'guarded receiver database requires original epoch')
    db.exec('COMMIT')
    return result
  }catch(error){try{db.exec('ROLLBACK')}catch{};throw error}
  finally{writing.delete(db)}
}
// The owner-main registrar must already have checked two independently
// authenticated grants and protected the shared DB. This method creates no
// grant and must not be exposed to parsed IPC, a worker or a profile setting.
// An existing epoch cannot be reactivated even by the same caller.
export function installCommonEpoch(db:DatabaseSync,ticket:CommonEpoch):boolean {
  if(!validCommonEpoch(ticket)||ticket.expiresAt<=Date.now()||writing.has(db) || db.isTransaction===true)return false
  let begun=false
  try{
    if(!durable(db))return false
    db.exec('BEGIN IMMEDIATE');begun=true
    db.exec(schema)
    if(Number(db.prepare('SELECT COUNT(*) AS n FROM '+table).get()?.n)>=65536)return false
    db.prepare('INSERT INTO '+table+' VALUES(?,?,?,?,?,0,0)').run(ticket.scope,ticket.grantSHA256,ticket.epoch,ticket.authorityId,ticket.expiresAt)
    db.exec('COMMIT');begun=false
    return true
  }catch{return false}
  finally{if(begun)try{db.exec('ROLLBACK')}catch{}}
}
export function retireCommonEpoch(db:DatabaseSync,ticket:CommonEpoch,role:Role):boolean {
  if(!validCommonEpoch(ticket)||!['owner','transport'].includes(role)||writing.has(db) || db.isTransaction===true)return false
  let begun=false
  try{
    if(!durable(db))return false
    db.exec('BEGIN IMMEDIATE');begun=true
    // Retirement is sticky even after expiry and idempotent; unrelated epochs
    // cannot be substituted. A failed retirement is NOT an authorization.
    const col=role==='owner'?'owner_retired':'transport_retired'
    const n=db.prepare('UPDATE '+table+' SET '+col+'=1 WHERE scope=? AND grant_id=? AND epoch=? AND authority_id=? AND expires_at=?')
      .run(ticket.scope,ticket.grantSHA256,ticket.epoch,ticket.authorityId,ticket.expiresAt).changes
    if(Number(n)!==1)return false
    db.exec('COMMIT');begun=false
    return true
  }catch{return false}
  finally{if(begun)try{db.exec('ROLLBACK')}catch{}}
}
export class CommonEpochReader {
  readonly #db:DatabaseSync
  readonly ticket:CommonEpoch
  #closed=false
  #retired=false
  constructor(original:CommonEpochBinding,binding:Binding){
    const path=original.path,ticket=originalEpoch(original.epoch,binding)
    const st=lstatSync(path)
    requireThat(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&realpathSync.native(path)===path,'protected original epoch database required')
    this.ticket=ticket
    this.#db=new DatabaseSync(path,{readOnly:true})
    this.#db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF;')
  }
  current():boolean {
    if(this.#closed||this.#retired)return false
    if(!commonEpochCurrent(this.#db,this.ticket)){this.#retired=true;return false}
    return true
  }
  close():void {if(!this.#closed){this.#closed=true;this.#db.close()}}
}
