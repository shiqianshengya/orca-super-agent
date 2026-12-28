
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {execFileSync,spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
const root=process.cwd(),sha=process.argv[2],hash=b=>createHash('sha256').update(b).digest('hex');
assert(root.endsWith('orca-ts-audit-1228-s5-contract'));assert.match(sha,/^[a-f0-9]{40}$/);
const git=(...a)=>execFileSync('git',a,{cwd:root,encoding:'utf8'}).trim();assert.equal(git('rev-parse','HEAD'),sha);assert.equal(git('remote'),'');
const ev=fs.mkdtempSync(path.join(root,'work','s4-process-proof-'+process.versions.node+'-')),source=path.join(ev,'source'),tmp=path.join(ev,'tmp');fs.mkdirSync(source);fs.mkdirSync(tmp);
const archive=path.join(ev,'source.tar');git('archive','-o',archive,sha,'outputs/orca-super-agent','review/s2','distribution/configure-continuity.mjs');execFileSync('tar.exe',['-xf',archive,'-C',source]);
fs.mkdirSync(path.join(source,'work'));const dir=path.join(source,'review','s2'),raw=n=>fs.readFileSync(path.join(dir,n),'utf8').replaceAll('\r\n','\n'),replace=(s,a,b)=>{assert.equal(s.split(a).length,2,a);return s.replace(a,()=>b)};
let l=raw('lab.mjs'),a=raw('actor.mjs');
l=replace(l,"const cases=[...transfers,...faults,'supervised-unknown','supervised-safe']","const cases=['supervised-safe','supervised-proof']");
l=replace(l,"new URL('./actor.mjs',import.meta.url)","new URL('./s4-proof-actor.mjs',import.meta.url)");
l=replace(l,"USERPROFILE:dir,HOME:dir}})","USERPROFILE:dir,HOME:dir,NODE_OPTIONS:process.env.NODE_OPTIONS,S4_BLOCK_LOG:process.env.S4_BLOCK_LOG}})");
l=replace(l,"     }else{\n       assert.equal(final.post,2)\n       assert.equal(final.writes,1)\n       assert(order.includes('sink:dedupe'))\n     }","     }else if(name==='supervised-safe'){\n       assert.equal(final.post,1);assert.equal(final.writes,1);assert.equal(final.lookup,3);\n       assert.equal(actors[0].commands,1);assert(!final.events.includes('launch_replay_admitted'));\n     }else{\n       assert.equal(final.post,1);assert.equal(final.writes,1);assert.equal(first.receipts,1);assert.equal(actors[0].commands,2);\n       assert.equal(final.events.filter(kind=>kind==='launch_replay_admitted').length,1);\n       assert.equal(final.lookup,3);\n     }");
a=replace(a,"  const ok=result=>done(null,JSON.stringify({ok:true,result}))","  const ok=result=>done(null,JSON.stringify({ok:true,result,_meta:{runtimeId:'fixture'}}))");
a=replace(a,"        const receipt=await http('POST',key,payload)\n        if(commands===1)return done(null,JSON.stringify({ok:false,error:{code:'unknown',message:'lost',\n          data:{orchestrationRequestId:'request-id',...(scenario==='supervised-safe'?{retrySafe:true}:{})}}}))\n        assert(argv.includes('--retry-request')&&argv.includes('request-id'))\n        return ok({...receipt,runId})",`        if(scenario==='supervised-proof'){
          if(commands===1){
            const first=new Store(dir);try{
              const admitted=first.history('A-001',20,'launch_request_admitted')
              assert.equal(admitted.length,1);assert.match(admitted[0].payload.requestSHA256,/^[a-f0-9]{64}$/);assert.match(admitted[0].payload.contentSHA256,/^[a-f0-9]{64}$/)
            }finally{first.close()}
            return done(null,JSON.stringify({ok:false,error:{code:'unknown',message:'explicit receiver not started',
              data:{orchestrationRequestId:'request-id',executionStarted:false,retrySafe:true}},_meta:{runtimeId:'fixture'}}))
          }
          assert(argv.includes('--retry-request')&&argv.includes('request-id'))
          const peer=new Store(dir);try{
            const receipts=peer.history('A-001',20,'launch_replay_admitted')
            assert.equal(receipts.length,1);assert.equal(receipts[0].payload.receiverId,'request-id')
            assert.equal(receipts[0].payload.executionStarted,false)
          }finally{peer.close()}
          const receipt=await http('POST',key,payload)
          return ok({...receipt,runId,orchestrationRequestId:'request-id'})
        }
        const receipt=await http('POST',key,payload)
        if(commands===1)return done(null,JSON.stringify({ok:false,error:{code:'unknown',message:'lost',
          data:{orchestrationRequestId:'request-id',...(scenario==='supervised-safe'?{retrySafe:true}:{})}}}))
        assert(argv.includes('--retry-request')&&argv.includes('request-id'))
        return ok({...receipt,runId})`);
fs.writeFileSync(path.join(dir,'s4-proof-lab.mjs'),l);fs.writeFileSync(path.join(dir,'s4-proof-actor.mjs'),a);
// Re-run all original direct transfer/fault and supervised-unknown
// assertions with an explicit synthetic receiver generation. The old
// supervised-safe assertion remains unchanged in the original lab and
// is separately contrasted with the stricter supplemental proof.
let pinLab=raw('lab.mjs'),pinActor=raw('actor.mjs');
pinLab=replace(pinLab,"const cases=[...transfers,...faults,'supervised-unknown','supervised-safe']","const cases=[...transfers,...faults,'supervised-unknown']");
pinLab=replace(pinLab,"new URL('./actor.mjs',import.meta.url)","new URL('./s4-pin-actor.mjs',import.meta.url)");
pinLab=replace(pinLab,"USERPROFILE:dir,HOME:dir}})","USERPROFILE:dir,HOME:dir,NODE_OPTIONS:process.env.NODE_OPTIONS,S4_BLOCK_LOG:process.env.S4_BLOCK_LOG}})");
pinActor=replace(pinActor,"  const ok=result=>done(null,JSON.stringify({ok:true,result}))","  const ok=result=>done(null,JSON.stringify({ok:true,result,_meta:{runtimeId:'fixture'}}))");
pinActor=replace(pinActor,"workerId:active.workerId,launchToken:active.launchToken,dispatchId:key,sessionId:key,worktreeId:'fixture::'+dir","workerId:active.workerId,launchToken:active.launchToken,dispatchId:key,sessionId:key,runtimeId:'fixture',worktreeId:'fixture::'+dir");
fs.writeFileSync(path.join(dir,'s4-pin-lab.mjs'),pinLab);fs.writeFileSync(path.join(dir,'s4-pin-actor.mjs'),pinActor);

const env={};for(const key of ['SystemRoot','WINDIR','ComSpec','PATHEXT','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','ProgramFiles','ProgramFiles(x86)','ProgramW6432'])if(process.env[key])env[key]=process.env[key];
const win=process.env.SystemRoot,gitExe=execFileSync(path.join(win,'System32','where.exe'),['git.exe'],{encoding:'utf8'}).split(/\r?\n/)[0];
Object.assign(env,{Path:[path.dirname(process.execPath),path.dirname(gitExe),path.join(win,'System32'),win,path.join(win,'System32','WindowsPowerShell/v1.0')].join(';'),TEMP:tmp,TMP:tmp,USERPROFILE:tmp,HOME:tmp,APPDATA:tmp,LOCALAPPDATA:tmp,ProgramData:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'file',NPM_CONFIG_OFFLINE:'true',ORCA_BACKGROUND_LAUNCH:'1',CI:'true',NODE_OPTIONS:'--require="'+path.join(root,'review/s4/local-only.cjs').replaceAll('\\','/')+'"',S4_BLOCK_LOG:path.join(ev,'network-blocks.txt')});
const checks=[];const decode=b=>new TextDecoder('utf8',{fatal:true}).decode(b);
for(const [label,script] of [['original-after-repository','repository.mjs'],['direct-pin-process','s4-pin-lab.mjs'],['new-proof-process','s4-proof-lab.mjs']]){
 const args=['--no-warnings',path.join(dir,script),'--after'],r=spawnSync(process.execPath,args,{cwd:source,env,timeout:180000,maxBuffer:16e6});
 const out=r.stdout??Buffer.alloc(0),err=r.stderr??Buffer.alloc(0);fs.writeFileSync(path.join(ev,label+'.stdout.raw'),out);fs.writeFileSync(path.join(ev,label+'.stderr.raw'),err);
 const rows=decode(out).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
 checks.push({label,args,exit:r.status,signal:r.signal,error:r.error?.message??null,stdoutSHA256:hash(out),stderrSHA256:hash(err),rows:rows.length,records:rows});console.log(label,r.status,rows.length);
}
const result={sha,node:process.version,dir:ev,originalLabSHA256:hash(fs.readFileSync(path.join(dir,'lab.mjs'))),originalActorSHA256:hash(fs.readFileSync(path.join(dir,'actor.mjs'))),supplementalLabSHA256:hash(Buffer.from(l)),supplementalActorSHA256:hash(Buffer.from(a)),pinnedOriginalLabSHA256:hash(Buffer.from(pinLab)),pinnedOriginalActorSHA256:hash(Buffer.from(pinActor)),checks,blockedNetwork:fs.existsSync(env.S4_BLOCK_LOG)};
fs.writeFileSync(path.join(ev,'result.json'),JSON.stringify(result,null,2));console.log('EVIDENCE',ev);process.exitCode=checks.some(x=>x.exit!==0)||result.blockedNetwork?1:0;
