import test from 'node:test';import assert from 'node:assert/strict';import {tmpdir} from 'node:os';import {DatabaseSync} from 'node:sqlite';import {createHash} from 'node:crypto';import {Approvals} from '../../outputs/orca-super-agent/approvals.mjs';
import fs,{mkdirSync,mkdtempSync,rmSync,writeFileSync,cpSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {join,resolve} from 'node:path';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {connectQueue} from '../../mobile/queue.mjs';
test('S4 mobile pins one byte snapshot and never reads B or records usage there',async()=>{
const root=mkdtempSync(join(tmpdir(),'mobile-atomic-config-')),engine=join(root,'orca-super-agent'),project=join(root,'synthetic-project'),dataA=join(root,'queue-a'),dataB=join(root,'queue-b');mkdirSync(project);cpSync(join(process.cwd(),'outputs/orca-super-agent'),engine,{recursive:true,filter:p=>!p.endsWith('.test.mjs')});
const configA={mode:'orca',projectPath:project,dataDir:dataA,maxParallel:1,maxAttempts:4,staleMs:60000,workers:[{id:'w',agent:'fixture',roles:['any']}]};const configB={...configA,dataDir:dataB};
const configPath=join(root,'project.json'),panel=join(root,'orca-approval-card','src');writeFileSync(configPath,JSON.stringify(configA));writeFileSync(join(root,'queue-target.txt'),configPath);mkdirSync(panel,{recursive:true});writeFileSync(join(panel,'local.json'),JSON.stringify({project:configPath}));
const a=new Store(dataA),b=new Store(dataB);a.verifyScope(project,'orca');b.verifyScope(project,'orca');new Approvals(a,configA);new Approvals(b,configB);a.create('A: paired original queue');b.create('B: unrelated synthetic queue');
const old=fs.readFileSync;let configReads=[];let q,err;try{
 // Exactly one source read sees B while the surrounding digest reads see A.
 // This simulates A→B→A file replacement at the read boundary, using only
 // test-injected bytes; candidate files and actual queues remain unchanged.
 fs.readFileSync=function(file,options){if(typeof file==='string'&&resolve(file)===resolve(configPath)){const asText=options==='utf8'||options?.encoding==='utf8';configReads.push(asText?'B UTF8 loadConfig':'A bytes digest');if(asText)return JSON.stringify(configB)}return old.apply(this,arguments)};syncBuiltinESMExports();
 q=await connectQueue(root,{pushHosts:new Set()});
 }catch(e){err=e.message}finally{fs.readFileSync=old;syncBuiltinESMExports()}
 let detail,usage;try{if(q){detail=q.request({op:'detail',id:'A-001'},{role:'owner'});q.recordUsage({id:'synthetic-device'},'detail');usage=b.statement("SELECT 1 FROM sqlite_master WHERE name='mobile_usage'").get()?b.statement('SELECT count FROM mobile_usage WHERE device_id=?').get('synthetic-device'):undefined}}finally{q?.close();a.close();b.close()}
const bad=Boolean(q)&&(!JSON.stringify(detail).includes('A: paired original queue')||Boolean(usage?.count));console.log(JSON.stringify({mode:'A→B→A config read boundary, same project/mode different SQLite',expected:'bind A or freeze, never read/write B',actual:{configReads,detail,usage,err,originalConfigStillA:JSON.parse(old(configPath,'utf8')).dataDir===dataA},bad}));try{assert.equal(bad,false)}finally{rmSync(root,{recursive:true,force:true,maxRetries:6})}

});

for(const defect of ['scope-missing','scope-other','schema-old','initialized'])test('S4 mobile existing queue preflight '+defect,async()=>{
 const root=mkdtempSync(join(tmpdir(),'s4-mobile-existing-')),engine=join(root,'orca-super-agent'),project=join(root,'project'),dataDir=join(root,'data'),file=join(dataDir,'tasks.sqlite'),configPath=join(root,'project.json'),panel=join(root,'orca-approval-card','src');
 const config={mode:'orca',projectPath:project,dataDir,maxParallel:1,maxAttempts:4,staleMs:60000,workers:[{id:'w',agent:'fixture',roles:['any']}]};
 mkdirSync(project);mkdirSync(dataDir);mkdirSync(panel,{recursive:true});cpSync(join(process.cwd(),'outputs/orca-super-agent'),engine,{recursive:true,filter:p=>!p.endsWith('.test.mjs')});
 writeFileSync(configPath,JSON.stringify(config));writeFileSync(join(root,'queue-target.txt'),configPath);writeFileSync(join(panel,'local.json'),JSON.stringify({project:configPath}));
 if(defect==='schema-old'){const d=new DatabaseSync(file);d.exec('CREATE TABLE database_scope(singleton INTEGER PRIMARY KEY,scope TEXT NOT NULL)');d.prepare('INSERT INTO database_scope VALUES(1,?)').run(JSON.stringify({path:process.platform==='win32'?project.toLowerCase():project,mode:'orca'}));d.close()}
 else{const d=new Store(dataDir);new Approvals(d,config);if(defect!=='scope-missing')d.verifyScope(defect==='scope-other'?join(root,'another-project'):project,'orca');d.close()}
 const digest=()=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');const before=digest();let q;
 try{
  if(defect==='initialized'){q=await connectQueue(root,{pushHosts:new Set()});assert.ok(q.request({op:'home'}));}
  else{await assert.rejects(async()=>{q=await connectQueue(root,{pushHosts:new Set()});},/queue|scope|schema|队列|数据|核实/i);assert.equal(digest(),before,'rejected existing SQLite must not be modified');}
 }finally{q?.close();rmSync(root,{recursive:true,force:true,maxRetries:6})}
});
test('S4 mobile file identity changes during read-only preflight, no writable open and no SQLite bytes changed',async()=>{
  const root=mkdtempSync(join(tmpdir(),'s4-mobile-file-identity-')),project=join(root,'project'),dataDir=join(root,'data'),engine=join(root,'orca-super-agent'),panel=join(root,'orca-approval-card','src'),file=join(dataDir,'tasks.sqlite'),configPath=join(root,'project.json');
  const config={mode:'orca',projectPath:project,dataDir,staleMs:60000,maxParallel:1,maxAttempts:4,workers:[{id:'w',agent:'fixture',roles:['any']}]};
  mkdirSync(project);mkdirSync(panel,{recursive:true});cpSync(join(process.cwd(),'outputs/orca-super-agent'),engine,{recursive:true,filter:p=>!p.endsWith('.test.mjs')});
  writeFileSync(configPath,JSON.stringify(config));writeFileSync(join(root,'queue-target.txt'),configPath);writeFileSync(join(panel,'local.json'),JSON.stringify({project:configPath}));
  const db=new Store(dataDir);db.verifyScope(project,'orca');new Approvals(db,config);db.create('original queue');db.close();
  const originalBytes=fs.readFileSync(file),oldStat=fs.statSync,log=join(root,'opens.jsonl'),copied=join(engine,'controller.mjs');
  const originalEngine=fs.readFileSync(copied,'utf8');
  assert.ok(originalEngine.includes("import { DatabaseSync } from 'node:sqlite';"));
  writeFileSync(copied,originalEngine.replace("import { DatabaseSync } from 'node:sqlite';","import { DatabaseSync } from './sqlite-probe.mjs';"));
  writeFileSync(join(engine,'sqlite-probe.mjs'),"import {DatabaseSync as Native} from 'node:sqlite';import {appendFileSync} from 'node:fs';export const DatabaseSync=new Proxy(Native,{construct(target,args){appendFileSync("+JSON.stringify(log)+",JSON.stringify({path:String(args[0]),readOnly:args[1]?.readOnly===true})+'\\n');return Reflect.construct(target,args)}});");
  let seen=0,q;
  try{
    // The injected identity changes after opening the read-only snapshot,
    // but before the writable open; it is not an OS adversarial race proof.
    fs.statSync=function(target,options){
      const actual=oldStat.apply(this,arguments);
      if(typeof target==='string'&&resolve(target).toLowerCase()===resolve(file).toLowerCase()&&options?.bigint&&++seen>=4)
        Object.defineProperty(actual,'ino',{value:actual.ino+1n});
      return actual;
    };
    syncBuiltinESMExports();
    await assert.rejects(async()=>{q=await connectQueue(root,{pushHosts:new Set()})},/队列|binding|identity|核实/i);
    const opens=fs.readFileSync(log,'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert.equal(seen,4);assert.equal(opens.length,1);assert.equal(opens[0].readOnly,true);
    assert.equal(Buffer.compare(originalBytes,fs.readFileSync(file)),0);
  }finally{q?.close();fs.statSync=oldStat;syncBuiltinESMExports();rmSync(root,{recursive:true,force:true,maxRetries:6})}
});
