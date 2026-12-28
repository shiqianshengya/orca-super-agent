// Offline actor. Each mode receives a new directory under S3 work; never open a user's DB.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import net from 'node:net';import child from 'node:child_process';import dgram from 'node:dgram';
import {syncBuiltinESMExports} from 'node:module';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
const [mode,source,dir,ddlFile]=process.argv.slice(2);
const work=resolve(import.meta.dirname,'../../work')+sep;
assert(resolve(dir).startsWith(work)&&!existsSync(dir));mkdirSync(dir,{recursive:true});
const timestamp=1780000000000,RealDate=Date;
globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[timestamp]))}static now(){return timestamp}};
const noExternal=()=>{throw Error('External action unavailable in snapshot actor')};net.Socket.prototype.connect=noExternal;dgram.createSocket=noExternal;for(const k of ['spawn','spawnSync','fork','exec','execSync','execFile','execFileSync'])child[k]=noExternal;globalThis.fetch=noExternal;
let serial=0;crypto.randomUUID=()=>'00000000-0000-4000-8000-'+String(++serial).padStart(12,'0');syncBuiltinESMExports();
const {Store,Controller}=await import(pathToFileURL(join(source,'outputs/orca-super-agent/controller.mjs')));
const ddl=db=>db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
if(mode==='schema'){const store=new Store(dir);console.log(JSON.stringify(ddl(store.db)));store.close();process.exit(0)}
const sql=JSON.parse(readFileSync(ddlFile));const tmpDb=new DatabaseSync(join(dir,'tasks.sqlite'));
for(const kind of ['table','index','trigger','view'])for(const row of sql.filter(s=>s.type===kind))tmpDb.exec(row.sql);
const legacy={id:'T-OLD',state:'queued',version:1,goal:'合成旧行',attempt:0,readOnly:true};
if(mode!=='empty'){
 tmpDb.prepare('INSERT INTO tasks(id,data) VALUES(?,?)').run(legacy.id,JSON.stringify(legacy));
 tmpDb.prepare('INSERT INTO events(seq,task_id,kind,at,payload,dedupe) VALUES(7,?,?,?,?,?)').run(legacy.id,'legacy_synthetic',new Date().toISOString(),'{"case":"stable"}','s3-fixed');
}
if(mode==='rich'){
 const has=name=>sql.some(r=>r.type==='table'&&r.name===name);
 const id='T-PIN',run={kind:'supervised',taskId:id,version:3,attempt:2,workerId:'w',launchToken:'tag',dispatchId:'D-original',sessionId:'S-original',worktreeId:'W-original'};
 const data={id,version:3,attempt:2,runVersion:3,workerId:'w',state:'cancel_pending',goal:'synthetic retained cancellation',run,workerReceipt:run,launchToken:'tag',stopRequest:{requestId:'K-original',owner:'retired',retryAt:1780000999000,count:1},evidence:{version:3,attempt:1,summary:'retained report'}};
 tmpDb.prepare('INSERT INTO tasks VALUES(?,?)').run(id,JSON.stringify(data));
 for(const [kind,payload] of [['budget_reserved',{units:4,dispatchKey:'K1',rootId:id}],['stop_requested',{requestId:'K-original',dispatchId:run.dispatchId}],['report',{taskId:id,version:3,attempt:1,summary:'retained report'}]])tmpDb.prepare('INSERT INTO events(task_id,kind,at,payload) VALUES(?,?,?,?)').run(id,kind,new Date().toISOString(),JSON.stringify(payload));
 if(has('dispatch_audit')){const fields=tmpDb.prepare('PRAGMA table_info(dispatch_audit)').all().map(r=>r.name),values={task_id:id,version:3,attempt:2,intent:JSON.stringify({dispatchKey:'K1',operationId:'O1',workerId:'w',version:3,attempt:2}),receipt:JSON.stringify(run),usage:JSON.stringify({dispatchKey:'K1',units:4})};const cols=fields.filter(f=>f in values);tmpDb.prepare('INSERT INTO dispatch_audit('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')').run(...cols.map(f=>values[f]))}
 if(has('quota_pauses'))tmpDb.prepare('INSERT INTO quota_pauses(provider,until_ms) VALUES(?,?)').run('synthetic',1780000999000);
 if(has('controller'))tmpDb.exec("INSERT INTO controller(singleton,owner,pid,heartbeat) VALUES(1,'retired',770001,'2020-01-01T00:00:00.000Z')");
 if(has('controller_grant'))tmpDb.exec("INSERT INTO controller_grant VALUES(1,'retired','super-legacy',770002)");
 if(has('watchdog_owner'))tmpDb.exec("INSERT INTO watchdog_owner VALUES(1,'super-legacy',770002,'2020-01-01T00:00:00.000Z')");
 if(has('watchdog_ticket'))tmpDb.exec("INSERT INTO watchdog_ticket VALUES(1,'super-legacy',770002,770001,'unused-legacy')");
 if(has('coordinator_recovery'))tmpDb.prepare('INSERT INTO coordinator_recovery VALUES(?,?)').run('run-original',JSON.stringify({runtimeId:'old',handle:'term_prior',requestId:'corr'}));
}
tmpDb.close();
const db=new Store(dir);
function snap(){
 return {tasks:db.db.prepare('SELECT id,data FROM tasks ORDER BY id').all(),
  events:db.db.prepare('SELECT seq,task_id,kind,at,payload,dedupe FROM events ORDER BY seq').all(),
  audit:db.db.prepare('SELECT rowid, task_id,version,attempt,intent,receipt,usage FROM dispatch_audit ORDER BY rowid').all()};
}
if(mode==='rich'){
 const dump=conn=>Object.fromEntries(['tasks','events','dispatch_audit','quota_pauses','controller','controller_grant','watchdog_owner','watchdog_ticket','coordinator_recovery'].map(k=>[k,conn.prepare('SELECT * FROM '+k+' ORDER BY rowid').all()]));
 const result={schema:ddl(db.db),post:dump(db.db),externalCalls:0};
 assert.equal(db.get('T-PIN').run.dispatchId,'D-original');assert.equal(db.get('T-PIN').state,'cancel_pending');assert.equal(db.get('T-PIN').stopRequest.requestId,'K-original');assert.equal(result.post.events.filter(x=>x.kind==='budget_reserved').length,1);
 for(const k of ['controller','controller_grant','watchdog_owner','watchdog_ticket','coordinator_recovery','dispatch_audit','quota_pauses'])assert.equal(result.post[k].length,Number(sql.some(row=>row.type==='table'&&row.name===k)),k);
 db.close();const reopened=new Store(dir);result.reopen=dump(reopened.db);assert.deepEqual(result.reopen,result.post);reopened.close();console.log(JSON.stringify(result));process.exit(0);
}
if(mode==='empty'||mode==='legacy'){
 const result={schema:ddl(db.db),after:snap()};db.close();const reopened=new Store(dir);
 result.reopen=ddl(reopened.db);reopened.close();console.log(JSON.stringify(result));process.exit(0);
}
let lookups=0,launches=0,stops=0;
const calls=[],run={kind:'supervised',taskId:'T-CASE',version:3,attempt:2,workerId:'w',launchToken:'token',worktreeId:'tree',worktreePath:'C:/synthetic/path',dispatchId:'dispatch',sessionId:'session'};
const seed={id:'T-CASE',goal:'synthetic receipt',state:mode==='cancel'?'cancel_pending':'attention',version:3,runVersion:3,attempt:2,workerId:'w',launchToken:'token',worktreeId:'tree',worktreePath:'C:/synthetic/old',run:null,launchUncertain:true,instructions:[]};
const executor={async recover(){calls.push('lookup');lookups++;if(mode==='unknown')return null;if(mode==='mismatched')return {...run,workerId:'other'};if(mode==='legacy-receipt')return {workerId:'w',worktreeId:'tree',sessionId:'T-CASE:2'};return run},
 async launch(){launches++;throw Error('unexpected external launch')},
 async stop(receipt,{issue}){calls.push('stop');return issue(()=>{stops++;return {confirmed:true,dispatchId:receipt.dispatchId}})}};
const c=new Controller({},db,executor);c.start();
db.put(seed,'fixture_seed',{original:'task'});db.statement('INSERT INTO dispatch_audit(task_id,version,attempt,intent) VALUES(?,?,?,?)')
.run(seed.id,3,2,JSON.stringify({operationId:'original',dispatchKey:'fixed',startedAt:timestamp-7}));
const states={before:snap()};
await c.recover(db.get(seed.id));states.after=snap();
const adopted=db.get(seed.id);
if(mode==='mismatched'||mode==='unknown'){
 assert.equal(adopted.run,null);assert.equal(db.audit(seed.id)[0].receipt,null);
 assert.equal(db.history(seed.id,9,'launch_recovered').length,0);assert.equal(adopted.state,'attention');
 if(mode==='mismatched')assert.match(adopted.detail,/回执与原任务/);
 else assert.deepEqual(states.after,states.before);
}else{
 assert.equal(db.history(seed.id,9,'launch_recovered').length,1);assert.equal(adopted.launchUncertain,false);
 assert.equal(adopted.state,mode==='cancel'?'cancel_pending':'running');
 assert.equal(adopted.run.sessionId,mode==='legacy-receipt'?'T-CASE:2':'session');
 assert.equal(db.audit(seed.id)[0].receipt.sessionId,adopted.run.sessionId);
 if(mode==='cancel'){
  assert.equal(typeof adopted.cancelTarget,'string');
  await c.observeCancellation(adopted,{state:'running',dispatchId:'another'});states.wrongTarget=snap();assert.equal(stops,0);assert.equal(db.get(seed.id).state,'cancel_pending');
  await c.observeCancellation(db.get(seed.id),{state:'running',dispatchId:'dispatch',sessionId:'session'});
  assert.equal(stops,1);assert.equal(db.get(seed.id).state,'cancelled');states.stopped=snap();
 }
}
assert.equal(launches,0);assert.equal(lookups,1);
c.close();db.close();const reopened=new Store(dir);states.reopened={task:reopened.get(seed.id),audit:reopened.audit(seed.id),history:reopened.history(seed.id,50)};reopened.close();
console.log(JSON.stringify({states,calls,launches,stops,lookups}));