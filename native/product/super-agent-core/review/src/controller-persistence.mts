import {DatabaseSync,type StatementSync,type SQLInputValue,type SQLOutputValue} from 'node:sqlite';
import {join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {digest} from './policy-decisions.mjs';
import {diskCoordinates} from './disk-identity.mjs';
import {unresolvedEffects,type Journal} from './operation-journal.mjs';
import * as ledger from './sqlite-dispatch.mjs';
import type {Task,AuditRow,EventRow,DispatchIntent,DispatchUsage,EventPayload} from './controller-types.mjs';
import {taskState,stateIn,activeStates,observableStates,mobileQueueSnapshot} from './controller-read.mjs';

type Row=Record<string,SQLOutputValue>;
interface StatementReader {
  statement(sql:string):StatementSync;
}
interface QueueReader extends StatementReader {
  originalFileIdentity?:string|undefined;
}
interface QueueTransaction extends StatementReader {
  db:DatabaseSync;
  verifyMobileBinding?:()=>void;
}
interface QueueEffects extends StatementReader {
  queueIdentity():string;
  transaction<T>(run:()=>T,options?:{deferred?:boolean}):T;
}
interface QueueTaskReader extends StatementReader {
  find(id:string):Task|undefined;
  get(id:string):Task;
  queryTasks(sql:string,...params:SQLInputValue[]):Task[];
  candidates(states:readonly string[],index:string,extra:string):Task[];
}
type TaskWatcher=QueueTaskReader&{db:DatabaseSync};
type QueueWriter=StatementReader&{event(id:string|null,kind:string,payload?:unknown,dedupe?:string|null):unknown};
type QueueConfig={dataDir:string;projectPath:string;mode:string};
type ListOptions={recentRoots?:boolean|undefined;states?:string[]|undefined;groups?:boolean|undefined;requestingApproval?:boolean|undefined};
type CoordinatorRecord={
  op?:string;phase?:string;runtimeId?:string;handle?:string;requestId?:string;
  binding?:{orcaCoordinatorHandle:string;orcaRunId:string};blocked?:string;runStarted?:boolean;expectedRunId?:string;
};
type Checkpoint=Record<string,unknown>&{handle:string;runtimeId:string};

type AuditRecord=AuditRow;
type AuditReader=StatementReader&{audit(id:string|null,limit?:number):AuditRecord[]};
export function readTask<T>(row:Row):T;
export function readTask<T>(row:Row|undefined):T|undefined;
export function readTask<T>(row:Row|undefined):T|undefined{
  return row && JSON.parse(row.data as string) as T;
}
export const now=()=>new Date().toISOString();

export const hasChildren = "json_type(data, '$.childIds') = 'array'";
export const uncertainDispatch = "json_extract(data, '$.launchUncertain') = 1";
export const hasRun = "json_type(data, '$.run') = 'object'";
export const hasLateReport = "json_type(data, '$.lateReport') = 'object'";
export const approvalCandidates = `${taskState} = 'completed' AND json_type(data, '$.worktreePath') = 'text'
  AND instr(coalesce(json_extract(data, '$.instructions[#-1].text'), json_extract(data, '$.goal')), '分支') > 0`;

export function readPendingEffects(config:QueueConfig,identifyQueue:(reader:QueueReader)=>string){
    const db=new DatabaseSync(join(config.dataDir,'tasks.sqlite'),{readOnly:true});
    try{
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500; BEGIN');
      const path=process.platform==='win32'?config.projectPath.toLowerCase():config.projectPath;
      const recorded=db.prepare('SELECT scope FROM database_scope WHERE singleton=1').get();
      const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('database_scope','events')").all();
      if(tables.length!==2||recorded?.scope!==JSON.stringify({path,mode:config.mode}))
        throw Error('原队列与配置不匹配，禁止读取其他项目。');
      const reader={statement:(sql:string)=>db.prepare(sql)};
      const scope=identifyQueue(reader);
      const rows=unresolvedEffects(reader,scope);
      if(rows.some(r=>r.queueScope!==scope)||scope!==identifyQueue(reader))
        throw Error('操作账与原队列身份不一致，停止核对。');
      return rows;
    }finally{db.close()}
  }

export function queueIdentity(this:QueueReader){
    const file=this.statement("PRAGMA database_list").all().find(row=>row.name==='main')?.file;
    const identity=digest(['desktop-queue/v2',...diskCoordinates(file as string,'file')]);
    if(this.originalFileIdentity&&this.originalFileIdentity!==identity)throw Error('原队列文件已替换。');
    return identity;
  }

export function transaction<T>(this:QueueTransaction,run:()=>T,{ deferred = false }:{deferred?:boolean}={}){
    if(!this.verifyMobileBinding)return ledger.transaction(this.db, run, deferred);
    return ledger.transaction(this.db,()=>{
      this.verifyMobileBinding!();
      const result=run();
      this.verifyMobileBinding!();
      return result;
    },deferred);
  }

export function verifyScope(this:StatementReader,projectPath:string,mode:string,{existingOnly=false}:{existingOnly?:boolean}={}){
    const path = process.platform === 'win32' ? projectPath.toLowerCase() : projectPath;
    const scope = JSON.stringify({ path, mode });
    const read = this.statement('SELECT scope FROM database_scope WHERE singleton = 1');
    let existing = read.get();
    if(!existing&&!existingOnly){
      this.statement('INSERT OR IGNORE INTO database_scope VALUES (1, ?)').run(scope);
      existing = read.get();
    }
    if (existing?.scope !== scope) throw new Error('dataDir 已用于另一项目或执行模式，请给当前配置指定独立的 dataDir。');
  }

export function find(this:StatementReader,id:string){
    return readTask<Task>(this.statement('SELECT data FROM tasks WHERE id = ?').get(id.toUpperCase()));
  }

export function get(this:QueueTaskReader,id:string){
    const task = this.find(id);
    if (!task) throw new Error(`找不到任务 ${id}`);
    return task;
  }

export function pausedBy(this:QueueTaskReader,task:Pick<Task,'id'|'parentId'|'pausedAt'>){
    if (task.pausedAt) return task.id;
    if (task.parentId && this.get(task.parentId as string).pausedAt) return task.parentId;
    return null;
  }

export function pendingReceiverOperations(this:QueueEffects){
    return this.transaction(()=>unresolvedEffects(this,this.queueIdentity()),{deferred:true});
  }

export function coordinatorCheckpoint(this:StatementReader,runId:string){
    const row=this.statement("SELECT seq,payload FROM events WHERE task_id IS NULL AND kind='coordinator_rebound' AND json_extract(payload,'$.runId')=? ORDER BY seq DESC LIMIT 1").get(runId);
    return row?{seq:row.seq as number,...JSON.parse(row.payload as string) as Checkpoint}:null;
  }

export function coordinatorRecovery(this:StatementReader,runId:string){
    return readTask<CoordinatorRecord>(this.statement('SELECT data FROM coordinator_recovery WHERE run_id = ?').get(runId)) ?? null;
  }

export function setCoordinatorRecovery(this:StatementReader,runId:string,pending:CoordinatorRecord|null|undefined){
    if (!pending) return this.statement('DELETE FROM coordinator_recovery WHERE run_id = ?').run(runId);
    this.statement('INSERT OR REPLACE INTO coordinator_recovery VALUES (?, ?)').run(runId, JSON.stringify(pending));
  }

export function queryTasks(this:StatementReader,sql:string,...params:SQLInputValue[]){
    return this.statement(sql).all(...params).map(readTask<Task>) as Task[];
  }

export function list(this:QueueTaskReader,{ recentRoots = false, states = [], groups = false, requestingApproval = false }:ListOptions={}){
    if (recentRoots) return this.queryTasks(`SELECT data FROM (SELECT rowid, data FROM tasks
      WHERE json_extract(data, '$.parentId') IS NULL ORDER BY rowid DESC LIMIT 8) ORDER BY rowid`);
    if (requestingApproval) return this.queryTasks(`SELECT data FROM tasks INDEXED BY task_approval_candidates
      WHERE ${approvalCandidates} ORDER BY rowid`);
    const filter = groups ? hasChildren : null;
    const where = filter ?? (states.length ? stateIn(states) : '1');
    return this.queryTasks(`SELECT data FROM tasks WHERE ${where} ORDER BY rowid`, ...(filter ? [] : states));
  }

export function candidates(this:QueueTaskReader,states:readonly string[],index:string,extra:string){
    return this.queryTasks(`SELECT data FROM (
      SELECT rowid, data FROM tasks WHERE ${stateIn(states)}
      UNION ALL SELECT rowid, data FROM tasks INDEXED BY ${index}
        WHERE ${extra} AND (${stateIn(states)}) IS NOT TRUE
    ) ORDER BY rowid`, ...states, ...states);
  }

export function dispatchCandidates(this:QueueTaskReader,states=['queued', ...activeStates]){
    return this.candidates(states, 'task_uncertain_dispatch', uncertainDispatch);
  }

export function observationCandidates(this:QueueTaskReader){
    return this.candidates(observableStates, 'tasks_with_late_report',
      `${hasLateReport} AND ${taskState} IN ('needs_input', 'cancelled')`);
  }

export function activeRuns(this:QueueTaskReader){
    return this.queryTasks(`SELECT data FROM tasks INDEXED BY tasks_with_run WHERE ${hasRun} ORDER BY rowid`);
  }

export function watchSettled(this:TaskWatcher,notify:(task:Task)=>void){
    // One row per changed task. SQLite allocates the next rowid before resolving the id conflict.
    this.db.exec(`CREATE TABLE IF NOT EXISTS task_transitions(seq INTEGER PRIMARY KEY, id TEXT UNIQUE);
      ${['INSERT', 'UPDATE'].map((action) => `
        CREATE TRIGGER IF NOT EXISTS track_state_${action} AFTER ${action} ON tasks
        ${action === 'UPDATE' ? "WHEN json_extract(old.data,'$.state') IS NOT json_extract(new.data,'$.state')" : ''}
        BEGIN
          INSERT INTO task_transitions(id) VALUES(new.id) ON CONFLICT(id) DO UPDATE SET seq=excluded.seq;
        END;`).join('\n')}`);
    let cursor = this.statement('SELECT coalesce(max(seq), 0) AS seq FROM task_transitions') .get()!.seq as number;
    const previous = new Map(this.statement(`SELECT id, ${taskState} AS state FROM tasks INDEXED BY tasks_by_state`)
      .all().map(({ id, state }) => [id, state]));
    const delta = this.statement(`SELECT seq, tasks.id, ${taskState} AS state FROM task_transitions
      CROSS JOIN tasks USING(id) WHERE seq > ? ORDER BY tasks.rowid`);
    return () => {
      // Keep the cursor open while the callback reads the same SQLite snapshot.
      let next = cursor;
      for (const { seq, id, state } of delta.iterate(cursor)) {
        if (previous.get(id) !== state && ['completed', 'cancelled', 'needs_input', 'attention'].includes(state as string)) notify(this.get(id as string));
        previous.set(id, state);
        next = Math.max(seq as number, next);
      }
      cursor = next;
    };
  }

export function put(this:QueueWriter,task:Task,kind?:string,payload?:unknown){
    task.updatedAt = now();
    this.statement('INSERT INTO tasks VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(task.id, JSON.stringify(task));
    if (kind) this.event(task.id, kind, payload);
  }

export function event(this:StatementReader,id:string|null,kind:string,payload:unknown={},dedupe:string|null=null){
    return this.statement('INSERT OR IGNORE INTO events(task_id, kind, at, payload, dedupe) VALUES(?, ?, ?, ?, ?)')
      .run(id, kind, now(), JSON.stringify(payload), dedupe).changes;
  }

export function audit(this:StatementReader,id:string|null,limit=40):AuditRecord[]{
    return this.statement('SELECT rowid AS seq,* FROM dispatch_audit WHERE task_id=? ORDER BY rowid DESC LIMIT ?')
      .all(id,limit).reverse().map(({seq,intent,receipt,usage}) => ({
        seq:seq as number,intent:JSON.parse(intent as string) as DispatchIntent,receipt:JSON.parse(receipt as string) as AuditRow['receipt'],usage:JSON.parse(usage as string) as DispatchUsage|null
      }));
  }

export function history(this:AuditReader,id:string|null,limit=40,kind?:string):EventRow[]{
    if (kind === 'dispatch_intent' || kind === 'dispatch_usage') {
      return this.audit(id,limit).flatMap(({seq,intent,usage}) => {
        const payload=kind==='dispatch_intent'?intent:usage;
        return payload ? [{seq,kind,payload,at:new Date((payload.startedAt??payload.finishedAt) as number).toISOString()}] : [];
      });
    }
    const rows = this.statement(`
      SELECT * FROM (SELECT seq, kind, at, payload FROM events WHERE task_id IS ?
      ${kind ? 'AND kind = ?' : ''}
      ORDER BY seq DESC LIMIT ?) ORDER BY seq
    `).all(...(kind ? [id, kind, limit] : [id, limit]));
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload as string) as EventPayload })) as EventRow[];
  }

export function routingFeedback(this:StatementReader){
    const workers:Record<string,Record<string,{samples:SQLOutputValue|undefined;passed:SQLOutputValue|undefined}>> = {};
    for (const { phase, workerId, samples, passed } of this.statement(`
      SELECT json_extract(payload, '$.phase') AS phase, json_extract(payload, '$.workerId') AS workerId,
        COUNT(*) AS samples, SUM(json_extract(payload, '$.passed')) AS passed
      FROM (SELECT payload FROM events WHERE kind = 'routing_sample' ORDER BY seq DESC LIMIT 240)
      GROUP BY phase, workerId
    `).all()) {
      (workers[phase as string] ??= Object.create(null))[workerId as string] = { samples, passed };
    }
    return workers;
  }

export const unplannedRoots = `(${taskState} = 'queued' AND
  (instr(json_extract(data,'$.goal'), 'SUPER_AGENT_PLAN') = 1 OR instr(json_extract(data,'$.goal'), '目标与范围') > 0) AND (
  NULLIF(json_extract(data, '$.parentId'), '') IS NOT NULL OR ${hasChildren}
  OR json_extract(data, '$.attempt') != 0 OR json_extract(data, '$.requiresGitHub') = 1
  OR json_array_length(data, '$.instructions') > 0
) IS NOT TRUE) IS TRUE`;

interface QueueConstruction {
  db?:DatabaseSync;
  originalFileIdentity?:string;
  verifyMobileBinding?:()=>void;
  queueIdentity():string;
  transaction<T>(run:()=>T):T;
}
interface ExistingMobile {
  projectPath:string;
  mode:string;
  verifyBinding:()=>void;
}
export function initializeStore(this:QueueConstruction,directory:string,{existingMobile}:{existingMobile?:ExistingMobile|undefined}={}){
    if(existingMobile){
      const {projectPath,mode,verifyBinding}=existingMobile,file=join(directory,'tasks.sqlite');
      verifyBinding();
      // Keep the read-only SQLite handle / snapshot live across the writable
      // open. It checks schema and durable scope before issuing any DDL.
      const preflight=new DatabaseSync(file,{readOnly:true});
      try {
        preflight.exec('PRAGMA busy_timeout=1500; BEGIN');
        const snapshot=mobileQueueSnapshot(preflight,projectPath,mode);
        verifyBinding();
        // node:sqlite 26 supports SQLite URI mode=rw (no creation); 22 does
        // not. The supported 22 path requires the existing file identity and
        // live read handle. Hostile OS-level path exchanges are unsupported.
        const writable=Number(process.versions.node.split('.')[0])>=26?pathToFileURL(file).href+'?mode=rw':file;
        this.db=new DatabaseSync(writable);
        try{
          verifyBinding();
          if(mobileQueueSnapshot(this.db,projectPath,mode)!==snapshot)throw Error('原队列 schema 在打开时变化。');
          this.originalFileIdentity=this.queueIdentity();
          this.verifyMobileBinding=verifyBinding;
          verifyBinding();
        }catch(error){this.db.close();throw error}
      }finally{preflight.close()}
      return;
    }
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(join(directory, 'tasks.sqlite'));
    try{this.originalFileIdentity=this.queueIdentity()}catch(error){this.db.close();throw error}
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS protect_criteria BEFORE UPDATE OF data ON tasks
      WHEN json_type(old.data, '$.acceptance')='array' AND (
        json_extract(old.data,'$.acceptance') IS NOT json_extract(new.data,'$.acceptance') OR
        json_extract(old.data,'$.constraints') IS NOT json_extract(new.data,'$.constraints') OR
        json_extract(old.data,'$.readOnly') IS NOT json_extract(new.data,'$.readOnly'))
      BEGIN SELECT RAISE(ABORT,'Frozen acceptance or scope changed'); END;
      CREATE INDEX IF NOT EXISTS root_number ON tasks(CAST(SUBSTR(id,3) AS INTEGER)) WHERE instr(id, '.') = 0;
      CREATE INDEX IF NOT EXISTS tasks_by_state ON tasks(${taskState});
      CREATE INDEX IF NOT EXISTS pending_plans ON tasks(id) WHERE ${unplannedRoots};
      CREATE INDEX IF NOT EXISTS task_groups ON tasks(id) WHERE ${hasChildren};
      CREATE INDEX IF NOT EXISTS task_approval_candidates ON tasks(id) WHERE ${approvalCandidates};
      CREATE INDEX IF NOT EXISTS task_uncertain_dispatch ON tasks(id) WHERE ${uncertainDispatch};
      CREATE INDEX IF NOT EXISTS tasks_with_run ON tasks(id) WHERE ${hasRun};
      CREATE INDEX IF NOT EXISTS tasks_with_late_report ON tasks(id) WHERE ${hasLateReport};
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, task_id TEXT, kind TEXT NOT NULL, at TEXT NOT NULL,
        payload TEXT NOT NULL, dedupe TEXT UNIQUE
      );
      CREATE INDEX IF NOT EXISTS events_by_task ON events(task_id, seq);
      CREATE INDEX IF NOT EXISTS events_by_kind ON events(kind, seq);
      CREATE INDEX IF NOT EXISTS events_by_task_kind ON events(task_id, kind, seq);
      CREATE TABLE IF NOT EXISTS controller (singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        owner TEXT NOT NULL, pid INTEGER NOT NULL, heartbeat TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS controller_grant (singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        controller TEXT NOT NULL, supervisor TEXT, parent INTEGER);
      CREATE TABLE IF NOT EXISTS watchdog_ticket (singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        owner TEXT NOT NULL,parent INTEGER NOT NULL,child INTEGER NOT NULL,nonce TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS watchdog_owner (singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        owner TEXT NOT NULL, pid INTEGER NOT NULL, heartbeat TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS subscriptions (
        thread TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id)
      );
      CREATE TABLE IF NOT EXISTS database_scope (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1), scope TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_reviews (
        thread TEXT PRIMARY KEY, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS quota_pauses (provider TEXT PRIMARY KEY, until_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS dispatch_audit (
        task_id TEXT NOT NULL, version INTEGER NOT NULL, attempt INTEGER NOT NULL,
        intent TEXT NOT NULL, receipt TEXT, usage TEXT, PRIMARY KEY(task_id,version,attempt)
      );
      CREATE TABLE IF NOT EXISTS coordinator_recovery (run_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    `);
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dirty_task_groups'").get()) {
      this.transaction(() => this.db!.exec(`
        CREATE TABLE IF NOT EXISTS dirty_task_groups (id TEXT PRIMARY KEY);
        INSERT OR IGNORE INTO dirty_task_groups SELECT id FROM tasks WHERE ${hasChildren};
        ${['INSERT', 'UPDATE'].map((action) => `
          CREATE TRIGGER IF NOT EXISTS mark_group_${action.toLowerCase()} AFTER ${action} ON tasks BEGIN
            INSERT INTO dirty_task_groups
            SELECT json_extract(new.data, '$.parentId') WHERE json_type(new.data, '$.parentId') = 'text'
            UNION ALL SELECT new.id WHERE json_type(new.data, '$.childIds') = 'array'
            ON CONFLICT(id) DO NOTHING;
          END;
        `).join('\n')}
      `));
    }
  }
