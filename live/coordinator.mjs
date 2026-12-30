// Product: owned stdio-only coordinator. No network, pixels, DB, model or input adapter.
import {CaptureContract} from './contract/dist/capture-contract.mjs';
import {WorkerBoundary} from './contract/core/dist/worker-boundary.mjs';
import {performance} from 'node:perf_hooks';
const worker=new WorkerBoundary(null); // explicit: production Orca receiver NOT installed
const capture=new CaptureContract();
const now=()=>Math.floor(performance.now());
let token=null,done=false,seq=0,pending='',watchdog=null;
function stopWatchdog(){if(watchdog!==null){clearInterval(watchdog);watchdog=null}}
const response=(t,s,n)=>process.stdout.write(['orca.coord/1',t,s,n].join('\t')+'\n');
function terminate(reason,t=token,n=seq){if(done)return;done=true;stopWatchdog();if(capture.view.state!=='expired')capture.stop('faulted');if(t)response(t,reason,n);process.exitCode=2;process.stdin.pause();process.stdin.destroy()}
function processLine(raw){
 if(done)return;
 if(!token){
  const a=raw.split('\t');
  if(a.length!==3||a[0]!=='START'||!/^[a-f0-9]{32}$/.test(a[1])||worker.installed||!/^\d{1,5}$/.test(a[2])||!capture.grant(a[1],now(),true,Math.max(0,Number(a[2])-850))){terminate('DENY');return;}
  token=a[1];
  // Independent monotonic lease monitor: idle input cannot prolong selection or capture.
  watchdog=setInterval(()=>{capture.clock(now());if(capture.view.state==='expired'||capture.view.state==='faulted')terminate('DENY')},50);
  response(token,'READY',0);return;
 }
 // Capture channel ONLY. No worker, approval or action grammar exists.
 if(!raw.startsWith('OBS\t')){terminate('DENY');return;}
 const payload=raw.slice(4);const words=payload.split('\t');const n=Number(words[2]);
 if(!Number.isSafeInteger(n)||n!==seq+1||!capture.ingress(token,payload,now())){terminate('DENY',token,seq);return;}
 seq=n;response(token,'OK',seq);
 if(capture.view.actionAuthorized||capture.view.actionWrites!==0||capture.view.modelCalls!==0){terminate('DENY');return;}
 // A terminal native event cannot be followed by a new session in the same coordinator.
 if(['stopped','faulted','expired'].includes(capture.view.state)){done=true;stopWatchdog();}
}
process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{for(const c of chunk){if(done)break;if(c==='\n'){const l=pending.endsWith('\r')?pending.slice(0,-1):pending;pending='';processLine(l);}else{pending+=c;if(pending.length>240){terminate('DENY');break;}}}});
process.stdin.on('end',()=>{stopWatchdog();capture.stop();done=true});
process.stdin.on('error',()=>{if(!done)terminate('DENY')});

