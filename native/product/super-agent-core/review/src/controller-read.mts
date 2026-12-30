import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {digest} from './policy-decisions.mjs';

// The SQL schemas constrain these projections to the stated row shapes. These
// types do not accept wire claims as proof or change legacy JSON decoding.
export interface PatrolConfig {
  dataDir:string;
  staleMs:number;
  orcaRunId?:string|undefined;
}
interface PatrolRun {
  orcaRunId:string;
  taskId:string;
  version:number;
  attempt:number;
  dispatchId?:string|null;
}
interface PatrolTask {
  id:string;
  version:number;
  attempt:number;
  state:string;
  phase?:string;
  workerId?:string;
  updatedAt:string;
  run?:PatrolRun|null;
}
interface PatrolOwner {
  pid?:unknown;
  heartbeat?:unknown;
}
export const observableStates = ['running', 'cancel_pending', 'report_pending'];
export const activeStates = ['routing', 'launching', ...observableStates];

// Scheduled checks need current receipts, never historical inbox bodies.
// No Store initialization, controller lease or write on this read path.
export function patrolSnapshot(config:PatrolConfig, retired:ReadonlySet<string>) {
  const db = new DatabaseSync(join(config.dataDir, 'tasks.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const owner = db.prepare('SELECT pid,heartbeat FROM controller').get() as PatrolOwner|undefined;
    const age = Date.now() - Date.parse(owner?.heartbeat as string);
    const healthy = age >= 0 && age <= config.staleMs && controllerAlive(owner);
    const active = db.prepare(`SELECT data FROM tasks WHERE ${stateIn(activeStates)} ORDER BY id`).all(...activeStates)
      .map(({ data }) => {
        const { id, version, attempt, state, phase, workerId, updatedAt, run } = JSON.parse(data as string) as PatrolTask;
        const dispatchId = run?.orcaRunId === config.orcaRunId && run?.taskId === id &&
          run!.version === version && run!.attempt === attempt ? run!.dispatchId : null;
        return { id, version, attempt, state, phase, workerId, updatedAt, dispatchId: dispatchId ?? null };
      });
    const candidates = [];
    if (healthy && retired.size) {
      const rows = db.prepare(`SELECT a.task_id,a.receipt FROM dispatch_audit a JOIN tasks t ON t.id=a.task_id
        WHERE a.receipt IS NOT NULL AND json_extract(t.data,'$.state') IN ('completed','cancelled')
        AND json_type(t.data,'$.run') IS NOT 'object' AND NOT coalesce(json_extract(t.data,'$.launchUncertain'),0)`);
      const busy = new Set(active.map(a => a.dispatchId));
      for (const { task_id, receipt } of rows.iterate()) {
        const { dispatchId } = JSON.parse(receipt as string) as {dispatchId?:string|null};
        if (dispatchId && retired.has(dispatchId) && !busy.has(dispatchId)) {
          candidates.push({ id: task_id as string, dispatchId });
          busy.add(dispatchId);
        }
      }
    }
    return { healthy, active, candidates };
  } finally { db.close(); }
}
export const taskState = "json_extract(data, '$.state')";
export const stateIn = (states:readonly string[]) => `${taskState} IN (${states.map(() => '?').join(', ')})`;
export function controllerAlive(status:PatrolOwner|null|undefined) {
  if (!status) return false;
  try { process.kill(status.pid as number, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

// A mobile client must open only an already initialized desktop database.
// Never create/repair desktop schema or a scope on that entry point.
export function mobileQueueSnapshot(db:DatabaseSync,projectPath:string,mode:string){
  const tables={
    tasks:['id','data'],events:['seq','task_id','kind','at','payload','dedupe'],
    controller:['singleton','owner','pid','heartbeat'],controller_grant:['singleton','controller','supervisor','parent'],
    watchdog_ticket:['singleton','owner','parent','child','nonce'],watchdog_owner:['singleton','owner','pid','heartbeat'],
    subscriptions:['thread','task_id'],database_scope:['singleton','scope'],
    pending_reviews:['thread','payload'],quota_pauses:['provider','until_ms'],
    dispatch_audit:['task_id','version','attempt','intent','receipt','usage'],
    coordinator_recovery:['run_id','data'],dirty_task_groups:['id'],
    approval_cards:['id','task_id','version','kind','data']
  };
  const schema=db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name').all();
  for(const [name,columns] of Object.entries(tables)){
    const available=new Set(db.prepare('PRAGMA table_info('+name+')').all().map(row=>row.name));
    if(!columns.every(col=>available.has(col)))throw Error('原队列 schema 未由桌面端初始化：'+name);
  }
  for(const name of ['protect_criteria','mark_group_insert','mark_group_update']){
    if(!schema.some(row=>row.type==='trigger'&&row.name===name))throw Error('原队列 schema 缺少保护触发器：'+name);
  }
  const scope=JSON.stringify({path:process.platform==='win32'?projectPath.toLowerCase():projectPath,mode});
  if(db.prepare('SELECT scope FROM database_scope WHERE singleton=1').get()?.scope!==scope)
    throw Error('原队列 scope 不存在或不匹配，需要在桌面端核实。');
  if(db.prepare('PRAGMA journal_mode').get()?.journal_mode!=='wal')
    throw Error('原队列尚未进入桌面端 WAL 模式。');
  return digest([scope,schema]);
}
