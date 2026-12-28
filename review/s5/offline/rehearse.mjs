// Bounded two-installation lifecycle, always underneath the new lab created by drill.ps1.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {Peer,sample,policy} from '../peer.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync,
  realpathSync, readdirSync, renameSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname, relative, resolve, sep } from 'node:path';

const [evidence, drill, node22] = process.argv.slice(2);
assert.match(evidence, /^offline-[a-f0-9]{8}$/);
assert.match(drill, /^drill-[a-f0-9]{8}$/);
const root = resolve(import.meta.dirname, '../../..');
const lab = join(root,'work',evidence);
const dir = join(lab,drill);
assert.equal(realpathSync(dir), dir);
assert.equal(process.env.S4_CLI_LOG, join(dir,'fixture-calls.txt'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = file => sha256(readFileSync(file));
const json = file => JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/, ''));
const result = json(join(lab, 'packages.json'));
const git = (...args) => execFileSync('git', args, { cwd:root, encoding:'utf8' }).trim();
assert.equal(result.buildExit,0);
assert.equal(result.candidate,git('rev-parse','HEAD'));
assert.equal(git('remote'),'');
const log = join(dir,'steps.jsonl');
const record = item => appendFileSync(log, JSON.stringify(item) + '\n', { flush:true });
const binaries = [node22, process.execPath];
let count = 0;
function command(exe, args, { input, expectFailure = false, expectStderr, verification } = {}) {
  const prefix = String(++count).padStart(3,'0');
  const env = verification ? {...process.env,S5_VERIFY_ROOT:verification.root,S5_VERIFY_PIN:verification.pin,S5_VERIFY_SCRIPT:join(root,'distribution/Verify-Release.ps1')} : process.env;
  const run = spawnSync(exe,args,{cwd:dir,env,windowsHide:true,timeout:40000,input,maxBuffer:8e6});
  assert.ifError(run.error);
  writeFileSync(join(dir,prefix+'.stdout.raw'),run.stdout);
  writeFileSync(join(dir,prefix+'.stderr.raw'),run.stderr);
  record({prefix,exe,args,input,expectFailure,expectStderr,verification,exit:run.status,signal:run.signal,
    stdoutSHA256:sha256(run.stdout),stderrSHA256:sha256(run.stderr)});
  assert.equal(run.signal,null);
  assert.equal(run.status !== 0,expectFailure,'Unexpected process exit ' + prefix + ': ' + run.stderr.toString().slice(0,500));
  if(expectStderr) assert.equal(new TextDecoder('utf8',{fatal:true}).decode(run.stderr).split(/\r?\n/,1)[0],expectStderr);
  return new TextDecoder('utf8',{fatal:true}).decode(run.stdout).trim();
}
assert.deepEqual(binaries.map(exe=>command(exe,['--version'])),['v22.13.1','v26.14.0']);
const releases = {};
for (const tag of ['old','candidateBuild']) {
  const src = join(lab,tag+'-bundle');
  const meta = result[tag];
  assert.equal(hash(join(src,'bundle-manifest.json')),meta.manifestSHA256);
  const manifest = json(join(src,'bundle-manifest.json'));
  assert.equal(manifest.version,meta.version);
  const files = new Map(manifest.files.map(row=>[row.path,row.sha256]));
  const runtime = manifest.runtimeFiles;
  assert.equal(runtime.length,meta.runtime);
  assert.equal(new Set(runtime).size,runtime.length);
  for (const file of runtime) {
    assert.match(file,/^(?:orca-super-agent\/[\w.-]+\.(?:mjs|json)|orca-approval-card\/src\/(?:review.tsx|worker.mjs)|run-queue.ps1|setup-dispatcher.ps1|dispatcher.md|Verify-Release.ps1|configure-continuity.mjs)$/);
    assert.equal(hash(join(src,file)),files.get(file));
  }
  releases[tag] = {tag,src,meta,files,runtime};
}
const { old, candidateBuild:next } = releases;
const generated = readdirSync(join(root,'review/src')).filter(f=>f.endsWith('.mts')).map(f=>f.replace(/\.mts$/,'.mjs'));
for (const name of generated) {
  const key = 'orca-super-agent/'+name;
  assert.equal(next.runtime.filter(f=>f === key).length,1);
  assert.equal(next.files.get(key),hash(join(root,'outputs',key)));
}
assert.equal(next.files.get('orca-approval-card/orca-plugin.json'), old.files.get('orca-approval-card/orca-plugin.json'));

// Inspect the PE's embedded resource bytes without launching the EXE.
function checkLauncher() {
  const zip = join(lab,next.meta.zip);
  const fd = openSync(zip,'r');
  const header = Buffer.alloc(80);
  try { assert.equal(readSync(fd,header,0,header.length,0),header.length); } finally { closeSync(fd); }
  const binary = readFileSync(join(lab,result.launcher.file));
  assert.equal(sha256(binary),result.launcher.sha256);
  const start = binary.indexOf(header);
  assert.ok(start > 0);
  assert.equal(binary.indexOf(header,start+1),-1);
  const embedded = binary.subarray(start,start+statSync(zip).size);
  assert.equal(sha256(embedded),next.meta.sha256);
  return {offset:start,bytes:embedded.length,embeddedSHA256:sha256(embedded),executed:false};
}
function checkMobile() {
  const zip = join(lab,result.mobile.file);
  assert.equal(hash(zip),result.mobile.sha256);
  const staged = readdirSync(lab).filter(f=>f.startsWith('mobile-build-'));
  assert.equal(staged.length,1);
  const names = execFileSync('tar.exe',['-tf',zip],{encoding:'utf8'}).trimEnd().split(/\r?\n/)
    .filter(file=>!file.endsWith('/')).map(file=>file.replace(/^\.\//,''));
  assert.equal(new Set(names.map(s=>s.toLowerCase())).size,names.length);
  for (const name of names) {
    assert(name && !/[\\:]/.test(name) && !name.startsWith('/') && !name.split('/').includes('..'));
    assert(!/(^|\/)(?:\.env|\.npmrc|state|project\.json|local\.(?:json|mjs)|\.git)(\/|$)|\.(?:sqlite.*|key|pem|db|log)$/i.test(name));
  }
  const unpacked = join(dir,'mobile-check');
  mkdirSync(unpacked);
  execFileSync('tar.exe',['-xf',zip,'-C',unpacked],{windowsHide:true});
  const expected = readdirSync(join(lab,staged[0]),{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
    .map(e=>relative(join(lab,staged[0]),join(e.parentPath,e.name)).split(sep).join('/'));
  assert.deepEqual([...names].sort(),expected.sort());
  const lock = json(join(root,'mobile/package-lock.json'));
  const modules = new Set();
  for (const name of names) {
    const file = join(unpacked,name);
    assert.equal(realpathSync(file),file);
    assert.ok(lstatSync(file).isFile());
    const bytes = hash(file);
    assert.equal(bytes,hash(join(lab,staged[0],name)));
    if (!name.startsWith('node_modules/')) assert.equal(bytes,hash(join(root,'mobile',name)));
    else if (!name.startsWith('node_modules/.')) {
      const pkg = name.split('/').slice(0,2).join('/');
      assert.ok(lock.packages[pkg] && !lock.packages[pkg].dev);
      modules.add(pkg);
      assert.equal(bytes,hash(join(root,'mobile',name)));
    }
  }
  const production = Object.entries(lock.packages).filter(([key,meta])=>key && !meta.dev).map(([key])=>key);
  assert.deepEqual([...modules].sort(),production.sort());
  for (const binary of binaries) {
    for (const file of names.filter(name=>!name.startsWith('node_modules/') && name.endsWith('.mjs'))) {
      command(binary,['--check',join(unpacked,file)]);
    }
  }
  return {files:names.length,productionDependencies:modules.size,sha256:result.mobile.sha256};
}
const launcher = checkLauncher();
const mobile = checkMobile();
record({launcher,mobile,generated});

const {pendingOperations,operate}=await import(pathToFileURL(join(next.src,'orca-super-agent/operation-journal.mjs')));
const localFiles = ['project.json','queue-target.txt','node-path.txt','orca-approval-card/src/local.json',
  'orca-approval-card/orca-plugin.json','watchdog.pause','delivery-policy.json'];
const instance = id => {
  assert(['alpha','beta','fresh'].includes(id));
  const folder = join(dir,id);
  assert.equal(realpathSync(folder),folder);
  const config = join(folder,'project.json');
  const project = join(dir,id+'-project');
  const target = join(folder,'queue-target.txt');
  const database = join(folder,'state/tasks.sqlite');
  const engine = join(folder,'orca-super-agent');
  const settings = json(config);
  assert.equal(settings.repoId,'synthetic-'+id);
  assert.equal(settings.projectPath,project);
  assert.equal(settings.dataDir,'./state');
  assert.equal(realpathSync(database),database);
  assert.equal(readFileSync(target,'utf8'),config);
  const binding = json(join(folder,'orca-approval-card/src/local.json'));
  assert.equal(binding.project,config);
  assert.equal(binding.bridge,join(engine,'approval-panel-api.mjs'));
  assert.equal(readFileSync(join(folder,'node-path.txt'),'utf8'),binding.node);
  assert.equal(binding.node,process.execPath);
  writeFileSync(join(folder,'delivery-policy.json'),JSON.stringify({ preserveBinding:id === 'beta', fixture:id }),{flag:'wx'});
  return { id,folder,project,config,target,database,engine,binding };
};
const alpha = instance('alpha'), beta = instance('beta'), fresh = instance('fresh');
assert.notEqual(json(join(alpha.folder,'orca-approval-card/orca-plugin.json')).id,
  json(join(beta.folder,'orca-approval-card/orca-plugin.json')).id);
const agent = (inst,binary,...args) => JSON.parse(command(binary,
  ['--no-warnings',join(inst.engine,'agent.mjs'),...args,'--config',inst.config,'--json']));
function mcp(inst,binary,name,parameters) {
  const input = JSON.stringify({ id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:parameters} }) + '\n';
  const output = JSON.parse(command(binary,['--no-warnings',join(inst.engine,'queue-mcp.mjs'),inst.target],{input}));
  assert.equal(output.jsonrpc,'2.0');assert.equal(output.id,1);assert.equal(output.error,undefined);assert.ok(output.result);
  assert.ok(output.result.isError===undefined||output.result.isError===false);
  assert.equal(output.result.content.length,1);assert.equal(output.result.content[0].type,'text');
  return JSON.parse(output.result.content[0].text);
}
function initialize(inst) {
  const goal = 'Synthetic receipt ' + inst.id;
  const requestId = 's5-same-key-two-queues';
  const row = agent(inst,node22,'new',goal,'--request-id',requestId);
  assert.equal(row.id,'A-001');
  assert.equal(mcp(inst,process.execPath,'submit_task',{ goal,requestId }).id,row.id);
  assert.equal(agent(inst,node22,'cancel',row.id).state,'cancelled');
  // Only this newly initialized synthetic queue is seeded with a completed ledger row.
  const db = new DatabaseSync(inst.database);
  try {
    const dispatchKey = 'dispatch-'+inst.id;
    const operationId = 'op-'+inst.id;
    db.prepare('INSERT INTO dispatch_audit(task_id,version,attempt,intent,receipt,usage) VALUES(?,?,?,?,?,?)')
      .run(row.id,1,1,JSON.stringify({ operationId,dispatchKey,startedAt:1780000000000 }),
        JSON.stringify({ dispatchId:dispatchKey }),JSON.stringify({ operationId,dispatchKey,outcome:'cancelled' }));
  } finally { db.close(); }
}
function capture(inst) {
  const settings = Object.fromEntries(localFiles.map(name=>[name,hash(join(inst.folder,name))]));
  const db = new DatabaseSync(inst.database,{readOnly:true});
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    const schema = db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const tables = {};
    for (const {type,name} of schema) {
      if (type !== 'table') continue;
      assert.match(name,/^[a-z_0-9]+$/i);
      tables[name] = db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all();
    }
    const tasks = tables.tasks.map(t=>JSON.parse(t.data));
    const unresolvedV2=pendingOperations({statement:sql=>db.prepare(sql)});
    const blocked = Boolean(unresolvedV2.length || tables.controller.length || tables.watchdog_owner.length || tables.watchdog_ticket.length ||
      tasks.some(t => !['completed','cancelled'].includes(t.state) || t.run || t.lateReport || t.stopRequest ||
        t.launchUncertain || t.repositoryIntent || t.routerIntent || t.nodeLease || t.stopAttempted) ||
      tables.dispatch_audit.some(row => !row.usage) || tables.coordinator_recovery.length ||
      tables.approval_cards.some(row=>!['applied','rejected','expired'].includes(JSON.parse(row.data).status)) ||
      tables.mobile_push_attempts?.some(row=>['admitted','unknown'].includes(row.state)));
    const stat = statSync(inst.database,{bigint:true});
    return { settings,unresolvedV2,databaseId:String(stat.dev)+'/'+String(stat.ino),blocked,taskCount:tasks.length,
      eventSequence:tables.events.map(e=>[e.seq,e.kind]),ledger:tables.dispatch_audit.length,
      schemaSHA256:sha256(JSON.stringify(schema)),rowsSHA256:sha256(JSON.stringify(tables)) };
  } finally { db.close(); }
}
function verify(inst, release, expectStderr = null) {
  // Windows PowerShell 5.1 defaults to an OEM code page even for redirected pipes.
  // Use a fixed command and pass all values as data, never interpolated shell text.
  const script = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference="Stop"; & $env:S5_VERIFY_SCRIPT -Root $env:S5_VERIFY_ROOT -TrustedManifestSHA256 $env:S5_VERIFY_PIN';
  command('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',script],
    {verification:{root:inst.folder,pin:release.meta.manifestSHA256},expectFailure:!!expectStderr,expectStderr});
  if (expectStderr) return;
  assert.equal(hash(join(inst.folder,'bundle-manifest.json')),release.meta.manifestSHA256);
  for (const name of release.runtime) assert.equal(hash(join(inst.folder,name)),release.files.get(name));
  for (const name of next.runtime) if (!release.files.has(name)) assert.equal(existsSync(join(inst.folder,name)),false);
}
function inspect(inst, release, phase) {
  verify(inst,release);
  for (const binary of binaries) {
    const rows = agent(inst,binary,'status');
    assert.equal(rows.length,1);
    assert.equal(rows[0].goal,'Synthetic receipt '+inst.id);
    assert.equal(rows[0].state,'cancelled');
    if(release===next)assert.deepEqual(agent(inst,binary,'pending-effects'),[]);
    const ledger = agent(inst,binary,'ledger',rows[0].id);
    assert.equal(ledger.length,1);
    assert.equal(ledger[0].receipt.dispatchId,'dispatch-'+inst.id);
    assert.equal(agent(inst,binary,'patrol','--local').active,0);
    const board = JSON.parse(command(binary,['--no-warnings',inst.binding.bridge,inst.config,'list']));
    assert.equal(board.ok,true);
    const view = mcp(inst,binary,'task_status',{taskId:rows[0].id});
    assert.equal(view.project,inst.project);
    assert.equal(view.tasks.length,1);
    assert.equal(view.tasks[0].goal,rows[0].goal);
  }
  const frozen = capture(inst);
  assert.deepEqual(frozen,inst.baseline);
  record({ phase,instance:inst.id,sha:release.meta.sha,...frozen });
}
function installRuntime(inst, release, cut = false) {
  // The fixture keeps executable files separate from instance-specific bindings and the SQLite files.
  const before = capture(inst);
  assert.equal(before.blocked,false,'Unresolved actions: hold the current version');
  assert.deepEqual(before,inst.baseline);
  for (const name of release.runtime) {
    const source = join(release.src,name);
    const dest = join(inst.folder,name);
    assert.equal(realpathSync(dirname(dest)),dirname(dest));
    assert.equal(hash(source),release.files.get(name));
    if (existsSync(dest)) {
      assert.equal(realpathSync(dest),dest);
      if (hash(dest) === release.files.get(name)) continue;
    }
    copyFileSync(source,dest);
    if (cut) {
      record({phase:'interrupted-before-manifest',instance:inst.id,file:name});
      return;
    }
  }
  for (const name of next.runtime) if (!release.files.has(name)) {
    const dest = join(inst.folder,name);
    if (!existsSync(dest)) continue;
    assert.equal(realpathSync(dest),dest);
    assert.equal(hash(dest),next.files.get(name));
    const archive = join(dir,'quarantine-'+inst.id,name);
    mkdirSync(dirname(archive),{recursive:true});
    assert.equal(realpathSync(dirname(archive)),dirname(archive));
    assert.equal(existsSync(archive),false);
    renameSync(dest,archive);
  }
  copyFileSync(join(release.src,'bundle-manifest.json'),join(inst.folder,'bundle-manifest.json'));
  assert.deepEqual(capture(inst),before);
}
for (const inst of [alpha,beta]) {
  initialize(inst);
  inst.baseline = capture(inst);
  assert.equal(inst.baseline.blocked,false);
  inspect(inst,old,'old');
}
assert.notEqual(alpha.baseline.databaseId,beta.baseline.databaseId);
assert.notEqual(alpha.baseline.rowsSHA256,beta.baseline.rowsSHA256);
verify(fresh,next);
assert.equal(capture(fresh).taskCount,0);
// Prove rollback refusal on the V2 receiver ledger alone, with zero live
// tasks. The sender loses the ACK *after* a separately durable effect.
for(const binary of binaries)assert.deepEqual(agent(fresh,binary,'pending-effects'),[]);
const {Store}=await import(pathToFileURL(join(fresh.engine,'controller.mjs')));
const freezeDb=new Store(join(fresh.folder,'state'));
const pin={receiverId:'offline-fixture',runtimeId:'gen-1',queueScope:freezeDb.queueIdentity()};
const receiverDir=join(dir,'synthetic-receiver');mkdirSync(receiverDir);
const receiver=new Peer(receiverDir,pin);
const check=sample({taskId:'synthetic-setup',operationId:'offline-1',dispatchKey:'offline-key'},'message.send',pin);
try{
  receiver.afterCommit=()=>{throw Error('lost response after commit')};
  const unknown=await operate(freezeDb,check,receiver,policy());
  assert.equal(unknown.state,'unknown');assert.equal(receiver.count(),1);
  fresh.baseline=capture(fresh);
  assert.equal(fresh.baseline.taskCount,0);assert.equal(fresh.baseline.unresolvedV2.length,1);
  for(const binary of binaries)assert.deepEqual(agent(fresh,binary,'pending-effects'),fresh.baseline.unresolvedV2);
  assert.throws(()=>installRuntime(fresh,old),/Unresolved actions/);
  assert.deepEqual(capture(fresh),fresh.baseline);
  verify(fresh,next);
  record({phase:'v2-ledger-alone-blocked-rollback',instance:'fresh',...fresh.baseline});
  const confirmed=await operate(freezeDb,check,receiver,policy({current:()=>false}),true);
  assert.equal(confirmed.state,'applied');assert.equal(receiver.calls().length,1);assert.equal(receiver.count(),1);
  for(const binary of binaries)assert.deepEqual(agent(fresh,binary,'pending-effects'),[]);
  assert.equal(capture(fresh).blocked,false);
  record({phase:'original-message-reconciled-without-resend',instance:'fresh',calls:receiver.calls(),effects:receiver.count()});
}finally{receiver.close();freezeDb.close()}

const blocked = agent(fresh,node22,'new','Synthetic outstanding stop','--request-id','s5-held-action');
const db = new DatabaseSync(fresh.database);
try {
  db.prepare("UPDATE tasks SET data=json_set(data,'$.state','cancel_pending','$.stopRequest',json(?)) WHERE id=?")
    .run(JSON.stringify({ requestId:'held',phase:'admitted',frozen:true }),blocked.id);
} finally { db.close(); }
fresh.baseline = capture(fresh);
assert.throws(()=>installRuntime(fresh,old),/Unresolved actions/);
verify(fresh,next);
assert.deepEqual(capture(fresh),fresh.baseline);
record({phase:'blocked-rollback',instance:'fresh',...fresh.baseline});

installRuntime(alpha,next,true);
verify(alpha,old,'内容不同 orca-super-agent/agent.mjs');
verify(alpha,next,'Manifest does not match the independently trusted digest.');
installRuntime(alpha,old);
inspect(alpha,old,'recovered-old-after-interruption');
inspect(beta,old,'peer-after-interruption');
installRuntime(alpha,next);
inspect(alpha,next,'upgrade-first');
inspect(beta,old,'peer-still-old');
installRuntime(beta,next);
inspect(beta,next,'upgrade-second');
inspect(alpha,next,'peer-still-new');
installRuntime(beta,old);
inspect(beta,old,'rollback-second');
inspect(alpha,next,'peer-during-rollback');
installRuntime(alpha,old);
inspect(alpha,old,'rollback-first');
inspect(beta,old,'rollback-complete');
assert.deepEqual(capture(fresh),fresh.baseline);
const calls = readFileSync(process.env.S4_CLI_LOG,'utf8').trim().split(/\r?\n/);
assert.deepEqual(calls,['alpha','beta','fresh','fresh'].flatMap(id=>[id+' status',id+' repo-show']));
assert.equal(existsSync(process.env.S4_BLOCK_LOG),false);
const summary = { candidate:result.candidate, reference:result.reference, launcher,mobile,generated,
  nodeVersions:['22.13.1','26.14.0'], commands:count, syntheticReadCalls:calls, fixtures:['alpha','beta'],
  interruption:'mixed versions rejected and previous manifest restored', pending:'rollback blocked by independent unknown message and by admitted stop',
  final:'both old, profiles/row digests/file IDs unchanged', release:'NO-GO' };
writeFileSync(join(dir,'result.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
console.log('PASS',JSON.stringify(summary));
