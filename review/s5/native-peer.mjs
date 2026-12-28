// Normative local peer for the actual Orca and controller APIs. These
// capabilities are never configured in an installation or read from a task.
import {Peer,allow} from './peer.mjs';
import {Store,Controller} from '../../outputs/orca-super-agent/controller.mjs';
import {Orca} from '../../outputs/orca-super-agent/orca.mjs';
import {CONTRACT,ENVELOPE,bytesHash,canonicalHash} from '../../outputs/orca-super-agent/contract-v2.mjs';
import {issueForLaunch} from '../../outputs/orca-super-agent/execution-fence.mjs';
import {mkdtempSync,rmSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const route={id:'w',agent:'synthetic',model:'local-model',modelVersion:'m1',family:'synthetic',
  endpointSHA256:canonicalHash('local-test-receiver'),roles:['any']};
export const worker={...route};
export class NativePeer extends Peer {
  constructor(dir,scope){
    super(dir,{receiverId:'native',runtimeId:'A',queueScope:scope});
    this.dir=dir;this.queries=[];this.actions=[];this.before=(i,p)=>{
      if(bytesHash(p.content)!==i.contentSHA256||canonicalHash(p.argv)!==i.argumentsSHA256||
          canonicalHash(p.target)!==i.targetSHA256)throw Error('changed bytes at receiver');
      const spec=p.argv.indexOf('--spec-file');
      if(spec!==-1&&!readFileSync(p.argv[spec+1]).equals(Buffer.from(p.content)))throw Error('changed actual spec');
      if(p.target.quotaEvidence&&p.target.quotaEvidence.evidenceSHA256!==canonicalHash(this.provider))throw Error('provider history changed');
      this.actions.push({kind:i.kind,id:i.operationId,dispatchKey:i.dispatchKey,target:p.target});
    };
    this.makeResult=(i,key,{target})=>{
      switch(i.kind){
        case 'terminal.create':this.terminal='term_original';return {workspace:target.workspace,handle:this.terminal,operationId:target.operationId};
        case 'run.create':this.runId='run_original';this.objective=target.objective;this.bound=target.handle;
          return {handle:target.handle,runId:this.runId,objective:this.objective,operationId:target.operationId};
        case 'run.bind':this.runId=target.runId;this.bound=target.handle;
          return {handle:target.handle,runId:this.runId,operationId:target.operationId};
        case 'worker.stop':case 'terminal.close':
          this.termination={runtimeId:i.runtimeId,runId:target.runId,workerId:target.workerId,sessionId:target.sessionId,
            dispatchId:target.dispatchId,stopRequestId:i.operationId,stage:'process_stopped',helpers:[],helpersComplete:true,lastError:null};
          return this.termination;
        case 'message.send':return {accepted:true,requestId:key,sessionId:target.sessionId,dispatchId:target.dispatchId};
        case 'preview.open':return {...target,terminal:'term_preview',token:i.operationId,port:target.port||8400,url:'http://127.0.0.1:'+(target.port||8400)+'/'};
        case 'preview.close':return {terminal:target.terminal,token:target.token,closed:true};
        default:
          const out={kind:i.kind==='worker.start'?'supervised':'chat',taskId:i.taskId,version:i.runVersion,attempt:i.attempt,
            workerId:target.workerId,launchToken:i.launchToken,runtimeId:i.runtimeId,sessionId:'orca_session_id:original',dispatchId:'disp-original',
            handle:'structworker_original',worktreeId:target.worktreeId??'fixture::'+this.dir,worktreePath:this.dir,orcaRunId:target.runId??'direct',
            operationId:key,provider:target.provider,model:target.model,modelVersion:target.modelVersion,endpointSHA256:target.endpointSHA256,turnId:'turn-1'};
          this.launch=out;this.i=i;return out;
      }
    };
  }
  async capability(i){this.onCapability?.(i);return this.unsupported?{...allow(i),conditional:false}:allow(i)}
  async read(q){
    this.queries.push(q);
    const cmd=q.argv?.[1];let result;
    if(q.type==='native-read'){
      if(q.argv[0]==='repo')result={repo:{id:'fixture',path:this.dir}};
      else if(q.argv[0]==='worktree')result={worktree:{id:'fixture::'+this.dir}};
      else if(cmd==='run-show')result={run:{id:this.runId??'run_original',coordinator_handle:this.bound??null,objective:this.objective??null}};
      else if(cmd==='run-current')result={runId:this.bound===q.argv[3]?this.runId:null};
      else throw Error('unexpected read '+cmd);
    }else if(q.type==='worker-observation'){
      result={identity:q,state:this.termination?'stopped':'running',provider:this.provider??null,
        termination:this.termination??null,report:this.report??null,usage:this.provider?.usage??0,effectBoundary:'no-work'};
    }else throw Error('unknown query');
    this.adjustRead?.(q,result);
    return {protocol:ENVELOPE,principal:{...this.principal,runtimeId:this.runtime},querySHA256:canonicalHash(q),
      revision:100,result,resultSHA256:canonicalHash(result)};
  }
  quota(){
    const {provider,model,modelVersion,endpointSHA256,turnId,sessionId,runtimeId}=this.launch;
    this.provider={provider,model,modelVersion,endpointSHA256,turnId,sessionId,runtimeId,queueScope:this.scope,operationId:this.i.operationId,
      protocol:ENVELOPE,providerRequestId:'provider-one',usage:8,at:Date.now(),resetAt:Date.now()+180000,kind:'quota',
      source:'provider-operation-history',turnClosed:true};
  }
}

export function rig(t,{supervised=true,started=true}={}){
  const dir=mkdtempSync(join(tmpdir(),'native-peer-')),store=new Store(dir);
  const config={mode:'orca',repoId:'fixture',projectPath:dir,dataDir:dir,staleMs:60000,maxAttempts:8,maxParallel:2,contract:CONTRACT,
    workers:[{...worker},{...worker,id:'other',family:'alternate',agent:'other',model:'other-model'}],
    ...(supervised&&{orcaRunId:'run_original',orcaCoordinatorHandle:'term_original'})};
  const peer=new NativePeer(dir,store.queueIdentity()),adapter=new Orca(config,{receiver:peer});
  if(supervised){peer.runId=config.orcaRunId;peer.bound=config.orcaCoordinatorHandle}
  let controller=new Controller(config,store,adapter);if(started)controller.start();
  const task=store.create('Synthetic local task'),worktreeId='fixture::'+dir;
  const prepare=()=>{
    const intent={operationId:'local-operation',dispatchKey:'local-dispatch',version:1,attempt:1,workerId:'w',worktreeId};
    store.change(task.id,r=>Object.assign(r,{state:'launching',version:1,runVersion:1,attempt:1,workerId:'w',launchToken:'original-token',phase:'implement',worktreeId}));
    store.statement('INSERT INTO dispatch_audit(task_id,version,attempt,intent) VALUES(?,?,?,?)').run(task.id,1,1,JSON.stringify(intent));
    const current=store.get(task.id);
    return {task:{...current,intent},worker,attempt:1,prompt:'Synthetic 原始内容',issue:issueForLaunch(store,controller.grant,current)};
  };
  const activate=async()=>{
    const run=await adapter.launch(prepare());
    store.change(task.id,current=>{current.state='running';current.run=run;store.linkReceipt(current,run)});
    return run;
  };
  const handoff=()=>{
    controller.close();
    controller=new Controller(config,store,new Orca(config,{receiver:peer}));controller.start();
    return controller;
  };
  t.after(()=>{if(controller.started)controller.close();peer.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:8})});
  return {dir,config,store,peer,adapter,task,prepare,activate,handoff,controller};
}
