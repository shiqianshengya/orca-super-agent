import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, normalize } from 'node:path'
import { canonical, canonicalHash, plain, positive, redact, requireThat, safeId,
  type Grant, type Lease, type Source } from './scope.mjs'
import type { Journal } from './ports.cjs'
import { WindowAuthorityLedger,type WindowAuthorityRow } from './window-authority.mjs'

export type State = 'unbound'|'queued'|'running'|'paused'|'approval'|'checking'|'done'|'cancelled'|'failed'|'expired'
export type Kind = 'assist'|'ask'|'advise'|'preference'|'window'|'model'
export type Submission = {
  id:string, goal:string, kind:Kind, priority:number, parent?:string, target?:string
}
export type Row = {
  id:string, scope:string, actor:string, source:Source, digest:string, goal:string, priority:number, kind:Kind,
  target:string, parent:string|null, state:State, created:number, updated:number, deadline:number,
  cursor:number, plan:string, result:string, effect:string, paused:number, cancelled:number, attempts:number,
  ready:number, started:number, grant_id:string, revision:number
}
export type Resources = { key:string, mode:'read'|'write' }[]
export type Note = {
  tool:string, action:string, target:string, evidence:string, next:string,
  trust:'verified'|'worker'|'unknown'|'queued'|'proposal'
}
export type Domain = 'task'|'preference'|'experience'
export type UiControlAction = 'pause'|'resume'|'stop'
export type UiControlReceipt = {id:string,scope:string,actor:string,grant_id:string,revision:number,action:UiControlAction,at:number}
export type Memory = { domain:Domain, summary:string, source:string, at:number, expires:number, scope:string, grant_id:string }
const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=3000;
  PRAGMA synchronous=FULL;
  PRAGMA journal_mode=WAL;
  PRAGMA trusted_schema=OFF;
  PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS jobs(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, actor TEXT NOT NULL, source TEXT NOT NULL,
    digest TEXT NOT NULL, goal TEXT NOT NULL, priority INTEGER NOT NULL, kind TEXT NOT NULL,
    target TEXT NOT NULL, parent TEXT REFERENCES jobs(id), state TEXT NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, deadline INTEGER NOT NULL,
    cursor INTEGER NOT NULL DEFAULT 0, plan TEXT NOT NULL DEFAULT '[]', result TEXT NOT NULL DEFAULT '',
    effect TEXT NOT NULL DEFAULT '', paused INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0,
    grant_id TEXT NOT NULL, revision INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ready_jobs ON jobs(state,ready,priority,created);
  CREATE INDEX IF NOT EXISTS job_scope ON jobs(scope,source,created);
  CREATE TABLE IF NOT EXISTS locks(
    resource TEXT NOT NULL, job TEXT NOT NULL REFERENCES jobs(id), mode TEXT NOT NULL,
    PRIMARY KEY(resource,job)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS timeline(
    seq INTEGER PRIMARY KEY, job TEXT NOT NULL REFERENCES jobs(id), at INTEGER NOT NULL, state TEXT NOT NULL,
    tool TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, evidence TEXT NOT NULL,
    next TEXT NOT NULL, trust TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS job_timeline ON timeline(job,seq);
  CREATE TABLE IF NOT EXISTS events(
    seq INTEGER PRIMARY KEY, task_id TEXT, kind TEXT NOT NULL, payload TEXT NOT NULL, dedupe TEXT UNIQUE NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS memories(
    domain TEXT NOT NULL, scope TEXT NOT NULL, summary TEXT NOT NULL, source TEXT NOT NULL,
    at INTEGER NOT NULL, expires INTEGER NOT NULL, grant_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    PRIMARY KEY(domain,scope,fingerprint)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS progress(
    scope TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, tag TEXT NOT NULL,
    fingerprint TEXT NOT NULL, milestone TEXT NOT NULL, tool TEXT NOT NULL, target TEXT NOT NULL,
    verified INTEGER NOT NULL, event_hash TEXT NOT NULL, PRIMARY KEY(scope,seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS notices(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, problem TEXT NOT NULL, phase TEXT NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, ref TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '',
    UNIQUE(scope,problem,phase)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sent(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, sent_at INTEGER NOT NULL, kind TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS window_authorities(
    grant_id TEXT PRIMARY KEY, scope TEXT NOT NULL UNIQUE, grant_digest TEXT NOT NULL,
    registered_at INTEGER NOT NULL, provider_seen INTEGER NOT NULL DEFAULT 0 CHECK(provider_seen IN (0,1)),
    retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)), retired_at INTEGER,
    CHECK((retired=0 AND retired_at IS NULL) OR (retired=1 AND retired_at IS NOT NULL))
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS window_authority_no_replace BEFORE INSERT ON window_authorities
    WHEN EXISTS(SELECT 1 FROM window_authorities WHERE grant_id=NEW.grant_id OR scope=NEW.scope)
    BEGIN SELECT RAISE(ABORT,'window authorization already recorded'); END;
  CREATE TRIGGER IF NOT EXISTS window_authority_no_delete BEFORE DELETE ON window_authorities
    BEGIN SELECT RAISE(ABORT,'window authorization retirement retained'); END;
  CREATE TRIGGER IF NOT EXISTS window_authority_identity_immutable BEFORE UPDATE OF grant_id,scope,grant_digest,registered_at ON window_authorities
    WHEN NEW.grant_id IS NOT OLD.grant_id OR NEW.scope IS NOT OLD.scope OR
      NEW.grant_digest IS NOT OLD.grant_digest OR NEW.registered_at IS NOT OLD.registered_at
    BEGIN SELECT RAISE(ABORT,'window authorization identity immutable'); END;
  CREATE TRIGGER IF NOT EXISTS window_authority_monotonic BEFORE UPDATE OF provider_seen,retired,retired_at ON window_authorities
    WHEN NEW.provider_seen<OLD.provider_seen OR NEW.retired<OLD.retired OR
      (OLD.retired=1 AND (NEW.retired_at IS NOT OLD.retired_at OR NEW.provider_seen IS NOT OLD.provider_seen))
    BEGIN SELECT RAISE(ABORT,'window authorization cannot revive'); END;
  CREATE TABLE IF NOT EXISTS window_operations(
    job TEXT PRIMARY KEY REFERENCES jobs(id), scope TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
    request_json TEXT NOT NULL, receipt_id TEXT UNIQUE, receipt_json TEXT, receipt_revision INTEGER NOT NULL DEFAULT 0,
    CHECK((receipt_id IS NULL AND receipt_json IS NULL AND receipt_revision=0) OR
      (receipt_id IS NOT NULL AND receipt_json IS NOT NULL AND receipt_revision>0))
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS window_operation_original_no_replace BEFORE INSERT ON window_operations
    WHEN EXISTS(SELECT 1 FROM window_operations WHERE job=NEW.job OR fingerprint=NEW.fingerprint OR
      (NEW.receipt_id IS NOT NULL AND receipt_id=NEW.receipt_id))
    BEGIN SELECT RAISE(ABORT,'original window operation already held'); END;
  CREATE TRIGGER IF NOT EXISTS window_operation_original_no_change BEFORE UPDATE OF job,scope,fingerprint,request_json ON window_operations
    WHEN NEW.job IS NOT OLD.job OR NEW.scope IS NOT OLD.scope OR NEW.fingerprint IS NOT OLD.fingerprint OR NEW.request_json IS NOT OLD.request_json
    BEGIN SELECT RAISE(ABORT,'original window operation immutable'); END;
  CREATE TRIGGER IF NOT EXISTS window_operation_no_delete BEFORE DELETE ON window_operations
    BEGIN SELECT RAISE(ABORT,'original window operation retained'); END;
  CREATE TRIGGER IF NOT EXISTS window_operation_receipt_no_change BEFORE UPDATE OF receipt_id,receipt_json,receipt_revision ON window_operations
    WHEN (OLD.receipt_id IS NOT NULL AND
      (NEW.receipt_id IS NOT OLD.receipt_id OR NEW.receipt_json IS NOT OLD.receipt_json OR NEW.receipt_revision IS NOT OLD.receipt_revision))
      OR (NEW.receipt_id IS NOT NULL AND EXISTS(SELECT 1 FROM window_operations WHERE receipt_id=NEW.receipt_id AND job<>NEW.job))
    BEGIN SELECT RAISE(ABORT,'window receipt conflict'); END;
  CREATE TABLE IF NOT EXISTS ui_control_receipts(
    id TEXT PRIMARY KEY,scope TEXT NOT NULL,actor TEXT NOT NULL,grant_id TEXT NOT NULL,revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('pause','resume','stop')),at INTEGER NOT NULL
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS ui_control_no_replace BEFORE INSERT ON ui_control_receipts
    WHEN EXISTS(SELECT 1 FROM ui_control_receipts WHERE id=NEW.id)
    BEGIN SELECT RAISE(ABORT,'original UI control receipt retained'); END;
  CREATE TRIGGER IF NOT EXISTS ui_control_no_update BEFORE UPDATE ON ui_control_receipts
    BEGIN SELECT RAISE(ABORT,'original UI control receipt immutable'); END;
  CREATE TRIGGER IF NOT EXISTS ui_control_no_delete BEFORE DELETE ON ui_control_receipts
    BEGIN SELECT RAISE(ABORT,'original UI control receipt retained'); END;
  CREATE TABLE IF NOT EXISTS approvals(
    job TEXT PRIMARY KEY REFERENCES jobs(id), at INTEGER NOT NULL, reason TEXT NOT NULL, revision INTEGER NOT NULL
  ) STRICT;
`
const final = new Set<State>(['done','failed','expired','cancelled'])
export const terminal = (s:State) => final.has(s)
const retention = { task:7, preference:90, experience:30 }
export function memoryScope(domain:Domain,g:Grant):string {
  const b=g.binding
  return canonicalHash(domain==='task' ? [domain,b] :
    [domain,b.queueScope,b.ownerId,b.userId,b.projectId,domain==='experience'?b.worktreeId:'user'])
}
export function checkDbPath(path:string) {
  requireThat(isAbsolute(path) && normalize(path)===path && realpathSync.native(dirname(path))===dirname(path),
    'unsafe database location')
  // No automatic migration from the unpublished longer candidate layout, even without a main anchor.
  for(const name of [path+'.window-authority',path+'.window-authority-journal',path+'.window-authority-wal',path+'.window-authority-shm'])
    requireThat(!lstatSync(name,{throwIfNoEntry:false}),'unreleased window authority layout present')
  for(const name of [path,path+'-wal',path+'-shm',path+'-journal',path+'.owner',path+'.owner-journal',path+'.wa',path+'.wa-journal',path+'.wa-wal',path+'.wa-shm']) {
    const st=lstatSync(name,{throwIfNoEntry:false})
    requireThat(!st || (st.isFile() && !st.isSymbolicLink() && st.nlink===1), 'unsafe database file')
  }
}
export class Store implements Journal {
  readonly #db:DatabaseSync
  readonly #owner:DatabaseSync
  readonly now:()=>number
  readonly id:string
  readonly session=randomUUID()
  #inTransaction=false
  #windowLedger:WindowAuthorityLedger|undefined
  readonly #path:string
  constructor(path:string,clock:()=>number=Date.now) {
    checkDbPath(path)
    this.#path=path
    this.now=clock
    this.#owner=new DatabaseSync(path+'.owner')
    let opened:DatabaseSync|undefined
    try {
      // One queue owner per profile. Other processes only hold inherited IPC handles.
      this.#owner.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
      this.#db=opened=new DatabaseSync(path)
      const version=this.#db.prepare('PRAGMA user_version').get()?.user_version
      requireThat(version===0 || version===1,'unsupported database version')
      this.#db.exec(schema)
      this.id=this.transaction(()=>{
        this.#db.exec('PRAGMA user_version=1')
        this.run("INSERT OR IGNORE INTO meta VALUES('id',?)",randomUUID())
        this.run("INSERT OR IGNORE INTO meta VALUES('paused','0')")
        this.run("DELETE FROM memories WHERE expires<=?",clock())
        this.run("UPDATE jobs SET state=CASE WHEN effect='' THEN 'queued' ELSE 'checking' END, updated=? WHERE state='running'",clock())
        this.run("DELETE FROM locks WHERE job IN (SELECT id FROM jobs WHERE effect='')")
        return this.one<{v:string}>("SELECT v FROM meta WHERE k='id'")!.v
      })
      // Do not add a second SQLite file for ordinary profiles which never had a window grant.
      // A crash-created unanchored file or any historical authority must still be reconciled.
      if(this.one("SELECT v FROM meta WHERE k='window-authority-ledger'")||
        this.one('SELECT grant_id FROM window_authorities LIMIT 1')||lstatSync(path+'.wa',{throwIfNoEntry:false}))
        this.initializeWindowLedger()
    } catch(error) { try{this.#windowLedger?.close()}finally{try{opened?.close()}finally{this.#owner.close()}};throw error }
  }
  close() {try {this.syncWindowAuthorities()}finally{try{this.#windowLedger?.close()}finally{try{this.#db.close()}finally{this.#owner.close()}}}}
  statement(sql:string) { return this.#db.prepare(sql) }
  transaction<T>(fn:()=>T):T {
    requireThat(!this.#inTransaction,'nested transaction')
    this.#db.exec('BEGIN IMMEDIATE')
    this.#inTransaction=true
    try {
      const value=fn()
      requireThat(!(value instanceof Promise),'async transaction')
      this.#db.exec('COMMIT')
      return value
    } catch(error) {
      this.#db.exec('ROLLBACK')
      throw error
    } finally {this.#inTransaction=false;this.syncWindowAuthorities()}
  }
  one<T>(sql:string,...p:SQLInputValue[]) {return this.statement(sql).get(...p) as T|undefined}
  all<T>(sql:string,...p:SQLInputValue[]) {return this.statement(sql).all(...p) as T[]}
  run(sql:string,...p:SQLInputValue[]) {return Number(this.statement(sql).run(...p).changes)}
  event(id:string|null,kind:string,payload:unknown,dedupe:string) {
    requireThat(this.#inTransaction,'ledger requires a transaction')
    return this.run('INSERT INTO events(task_id,kind,payload,dedupe) VALUES(?,?,?,?)',id,kind,canonical(payload),dedupe)
  }
  private initializeWindowLedger(){
    if(this.#windowLedger)return
    requireThat(!this.#inTransaction,'window authority anchor requires independent initialization')
    checkDbPath(this.#path)
    const expected=this.one<{v:string}>("SELECT v FROM meta WHERE k='window-authority-ledger'")?.v
    const ledger=new WindowAuthorityLedger(this.#path+'.wa',this.id,expected,this.all<WindowAuthorityRow>('SELECT * FROM window_authorities'),this.now)
    try{
      if(!expected)this.run("INSERT INTO meta(k,v) VALUES('window-authority-ledger',?)",ledger.id)
      this.#windowLedger=ledger
      this.syncWindowAuthorities()
    }catch(error){this.#windowLedger=undefined;ledger.close();throw error}
  }
  private get windowLedger(){requireThat(this.#windowLedger,'window authority unavailable');return this.#windowLedger}
  windowAuthorityKnown(scope:string,grantId:string){
    if(!this.#windowLedger&&this.one('SELECT grant_id FROM window_authorities WHERE grant_id=? OR scope=?',grantId,scope))
      this.initializeWindowLedger()
    return this.#windowLedger?.known(scope,grantId)===true
  }
  registerWindowAuthority(scope:string,grant:Grant){
    requireThat(grant.actions.includes('window')&&canonicalHash(grant.binding)===scope,'window authority identity')
    this.initializeWindowLedger()
    const result=this.windowLedger.register(scope,grant);this.syncWindowAuthorities();return result
  }
  windowAuthorityActive(scope:string,grant:Grant){return this.windowLedger.active(scope,grant)}
  observeWindowAttachment(scope:string,id:string,fn:()=>Grant|null){
    const result=this.windowLedger.attachment(scope,id,fn);this.syncWindowAuthorities();return result
  }
  observeWindowOwner(scope:string,grant:Grant,fn:()=>boolean){
    const result=this.windowLedger.check(scope,grant,'owner',fn);this.syncWindowAuthorities();return result
  }
  observeWindowTeam(scope:string,grant:Grant,fn:()=>boolean){
    const result=this.windowLedger.check(scope,grant,'team',fn);this.syncWindowAuthorities();return result
  }
  observeWindowProvider(scope:string,grant:Grant,fn:()=>boolean){
    const result=this.windowLedger.check(scope,grant,'provider',fn);this.syncWindowAuthorities();return result
  }
  // Main ledger is only an immutable audit projection, never the authority.
  private syncWindowAuthorities(){
    if(this.#inTransaction||!this.#windowLedger)return
    for(const r of this.#windowLedger.rows()){
      const old=this.one<WindowAuthorityRow>('SELECT * FROM window_authorities WHERE grant_id=? OR scope=?',r.grant_id,r.scope)
      if(!old)this.run('INSERT INTO window_authorities(grant_id,scope,grant_digest,registered_at,provider_seen,retired,retired_at) VALUES(?,?,?,?,?,?,?)',
        r.grant_id,r.scope,r.grant_digest,r.registered_at,r.provider_seen,r.retired,r.retired_at)
      else{
        requireThat(old.grant_id===r.grant_id&&old.scope===r.scope&&old.grant_digest===r.grant_digest&&
          old.registered_at===r.registered_at&&old.provider_seen<=r.provider_seen&&old.retired<=r.retired&&
          (!old.retired||old.retired_at===r.retired_at),'window authority projection conflict')
        if(old.provider_seen!==r.provider_seen||old.retired!==r.retired)
          this.run('UPDATE window_authorities SET provider_seen=?,retired=?,retired_at=? WHERE grant_id=?',
            r.provider_seen,r.retired,r.retired_at,r.grant_id)
      }
    }
  }
  get paused() {return this.one<{v:string}>("SELECT v FROM meta WHERE k='paused'")?.v!=='0'}
  scopePaused(scope:string) {return this.one<{v:string}>('SELECT v FROM meta WHERE k=?','scope-paused:'+scope)?.v==='1'}
  setScopePause(scope:string,paused:boolean) {
    requireThat(this.#inTransaction&&(scope===''||/^[a-f0-9]{64}$/.test(scope)),'scope pause requires transaction')
    this.run("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",'scope-paused:'+scope,paused?'1':'0')
  }
  get(id:string) {return this.one<Row>('SELECT * FROM jobs WHERE id=?',id)}
  note(id:string,n:Note) {
    requireThat(this.run(`INSERT INTO timeline(job,at,state,tool,action,target,evidence,next,trust)
      SELECT id,?,state,?,?,?,?,?,? FROM jobs WHERE id=?`,this.now(),redact(n.tool,40),redact(n.action,80),
      redact(n.target,110),redact(n.evidence),redact(n.next,150),n.trust,id)===1,'missing task')
  }
  receive(input:Submission,link:Lease|null) {
    return this.transaction(()=>this.insert(input,link))
  }
  insert(input:Submission,link:Lease|null) {
    requireThat(this.#inTransaction && safeId(input.id) && Number.isInteger(input.priority) &&
      input.priority>=0 && input.priority<=3 && ['assist','ask','advise','preference','window','model'].includes(input.kind) &&
      (!input.target || safeId(input.target)), 'invalid question')
    const goal=plain(input.goal)
    const {id,priority,kind}=input
    const source=link?.source??'user',scope=link?.scope??'',actor=link?.actor??''
    const target=input.target??'',parent=input.parent??null
    requireThat(link ? link.validity() : (kind==='assist'&&!parent&&!target), 'no intake authority')
    requireThat((!['ask','advise'].includes(kind) || source==='supervisor') &&
      (kind!=='preference' || source==='user') && (source!=='worker' || priority<=2),'unauthorized question type')
    const digest=canonicalHash({goal,id,scope,actor,priority,source,kind,target,parent})
    const prior=this.get(id)
    if (prior) {
      requireThat(prior.digest===digest,'operation reused with different intent')
      return {id,duplicate:true,at:prior.created,state:prior.state}
    }
    const now=this.now()
    if (parent) requireThat(safeId(parent) && this.get(parent)?.scope===scope,'invalid parent')
    const recent=this.one<{n:number}>('SELECT count(*) n FROM jobs WHERE actor=? AND created>?',actor,now-60_000)!.n
    const pending=this.one<{n:number}>("SELECT count(*) n FROM jobs WHERE state NOT IN ('done','failed','expired','cancelled')")!.n
    requireThat(recent<60 && pending<500,'intake limit')
    const paused=this.scopePaused(scope)?1:0
    const state:State=link?(paused?'paused':'queued'):'unbound'
    const deadline=link?Math.min(link.grant.expires,now+link.grant.maxMs):now+86_400_000
    this.run(`INSERT INTO jobs(id,scope,actor,source,digest,goal,priority,kind,target,parent,state,created,updated,deadline,grant_id,revision,paused)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,scope,actor,source,digest,goal,priority,kind,target,parent,state,
      now,now,deadline,link?.grant.binding.grantSHA256??'',link?.grant.revision??0,paused)
    this.note(id,{tool:'SQLite',action:'持久化问题',target:source,evidence:'本机入列 '+id.slice(0,12),
      next:link?'核验当前授权并规划':'等待 Owner Main 绑定任务与会话',trust:'queued'})
    return {id,duplicate:false,at:now,state}
  }
  acquire(id:string,resources:Resources) {
    requireThat(this.#inTransaction,'leases must be atomic')
    for(const {key,mode} of resources) {
      if (this.one("SELECT job FROM locks WHERE resource=? AND job<>? AND (mode='write' OR ?='write')",key,id,mode))
        return false
    }
    for(const {key,mode} of resources)
      this.run('INSERT OR REPLACE INTO locks VALUES(?,?,?)',key,id,mode)
    return true
  }
  release(id:string) {
    requireThat(this.#inTransaction && this.get(id)?.effect==='','unresolved effect remains fenced')
    this.run('DELETE FROM locks WHERE job=?',id)
  }
  remember(link:Lease,domain:Domain,summary:string,source:string) {
    requireThat(this.#inTransaction && link.validity() && link.grant.actions.includes('memory') &&
      (domain!=='preference' || link.source==='user') && safeId(source),'memory not authorized')
    const at=this.now(),expires=at+retention[domain]*86_400_000
    requireThat(positive(expires),'expiration')
    const value=plain(summary,400),scope=memoryScope(domain,link.grant)
    this.run(`INSERT OR REPLACE INTO memories(domain,scope,summary,source,at,expires,grant_id,fingerprint)
      VALUES(?,?,?,?,?,?,?,?)`,domain,scope,value,source,at,expires,link.grant.binding.grantSHA256,canonicalHash(value))
  }
  recall(link:Lease,domain:Domain) {
    if (!link.validity() || !link.grant.actions.includes('memory')) return []
    return this.all<Memory>(`SELECT domain,summary,source,at,expires,scope,grant_id FROM memories
      WHERE domain=? AND scope=? AND expires>? ORDER BY at DESC LIMIT 24`,domain,memoryScope(domain,link.grant),this.now())
  }
  forget(link:Lease,domain:Domain) {
    requireThat(link.validity() && link.source==='user' && link.grant.actions.includes('memory'),'forget denied')
    return this.run('DELETE FROM memories WHERE domain=? AND scope=?',domain,memoryScope(domain,link.grant))
  }
}
