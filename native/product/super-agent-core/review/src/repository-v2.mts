// Conditional, single-object private-repository creation. This has no CLI,
// credential or network implementation. The gateway must be supplied by an
// authenticated host. Its preflight, effect log and object log are distinct.
import {randomUUID} from 'node:crypto';
import {CONTRACT,ENVELOPE,bytesHash,canonical,canonicalHash,identifier,type Decision} from './contract-v2.mjs';
import {conditional,readPeer,statusOnly,type Gateway} from './native-v2.mjs';
import {authorized,versionedFailure} from './execution-fence.mjs';
import {originalOperation,pendingOperations,provenOperation,type Journal} from './operation-journal.mjs';
import {digest} from './policy-decisions.mjs';
type Wire=Record<string,unknown>;
type Verified=Extract<Decision,{state:'applied'}>;
import type {Task} from './controller-types.mjs';
type DB=Journal&{
  queueIdentity():string;controller():{owner:string}|undefined;
  change(id:string,fn:(row:Task)=>boolean|void):Task|null;
  get(id:string):Task;pausedBy(task:Task):unknown;
};
interface Target extends Wire{
  host:'github.com';actor:string;name:string;owner:string;authorizationId:string;
  sourceRevision:number;expiresAt:number;private:true;empty:true;operationId:string;
  taskId:string;version:number;receiverId:string;runtimeId:string;queueScope:string;
  requestContext:string;projectSHA256:string;
}
interface Reservation extends Wire{
  contract:typeof CONTRACT;key:string;version:number;target:string;only:boolean;
  binding:Target;contentSHA256:string;budgetSHA256:string;
}
interface Context{
  db:DB;owner:string;gateway?:Gateway|undefined;task:Task;only:boolean;
  configuration():{projectPath:string;github?:Wire|undefined};
}
interface Receipt extends Wire{
  requestId:string;objectId:string;auditId:string;url:string;
}
const criteria=(t:Task)=>digest([t.id,t.version,t.attempt,t.goal,t.constraints,t.acceptance,t.instructions,t.requiresGitHub,t.worktreeId,t.worktreePath]);
const validUntil=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>Date.now()&&n<=8640000000000000;
const isLive=(db:DB,owner:string,g:Gateway)=>authorized(db,owner)&&g.pin.queueScope===db.queueIdentity()&&
  canonical(g.peer.principal)===canonical(g.pin);
function registered(db:DB,p:Reservation){
  const rows=db.statement("SELECT payload FROM events WHERE kind='repository_intent' AND task_id=? AND json_extract(payload,'$.key')=?").all(p.binding.taskId,p.key);
  return rows.length===1&&rows[0]!==undefined&&canonical(JSON.parse(String(rows[0].payload)))===canonical(p);
}
function valid(p:Reservation,r:Wire,d:Verified):r is Receipt{
  return identifier(r.requestId)&&r.requestId===d.requestId&&identifier(r.objectId)&&identifier(r.auditId)&&
    new Set([r.requestId,r.objectId,r.auditId,p.key]).size===4&&canonical(r)===canonical({
      protocol:ENVELOPE,source:'repository-operation-history',target:p.binding,requestId:d.requestId,
      objectId:r.objectId,auditId:r.auditId,actor:p.binding.actor,action:'repository.create',
      url:'https://github.com/'+p.target,private:true,empty:true,refs:0
    });
}
async function verifyObject(db:DB,owner:string,g:Gateway,p:Reservation,r:Wire){
  const i=originalOperation(db,'repository.create',p.key);
  if(!i||!isLive(db,owner,g)||i.taskId!==p.binding.taskId||i.runVersion!==p.version||!registered(db,p)||
     i.queueScope!==g.pin.queueScope||i.receiverId!==g.pin.receiverId||i.runtimeId!==g.pin.runtimeId||
     i.targetSHA256!==canonicalHash(p.binding)||i.contentSHA256!==p.contentSHA256||i.budgetSHA256!==p.budgetSHA256||
     !provenOperation(db,i,r))return versionedFailure('unbound-repository-audit');
  const query={type:'repository-object-history',requestSHA256:i.requestSHA256,operationId:p.key,
    account:p.binding.actor,fullName:p.target,objectId:r.objectId,auditId:r.auditId,requestId:r.requestId};
  const {result,revision}=await readPeer(g.peer,query,g.pin);
  const expected={...query,source:'repository-object-history',url:r.url,action:'repository.create',createdBy:p.binding.actor,
    private:true,empty:true,refs:0,effects:1};
  if(!isLive(db,owner,g)||revision<p.binding.sourceRevision||canonical(result)!==canonical(expected))
    return versionedFailure('missing-private-empty-object-history');
  return {url:r.url as string,source:'created',contract:CONTRACT,key:p.key,objectId:r.objectId,auditId:r.auditId,
    requestId:r.requestId,requestSHA256:i.requestSHA256,receiptSHA256:canonicalHash(r),historySHA256:canonicalHash(result)};
}
function finish(db:DB,owner:string,g:Gateway,p:Reservation,r:Wire,record:Awaited<ReturnType<typeof verifyObject>>,recovered:boolean){
  const id=p.binding.taskId;
  const done=db.change(id,row=>{
    const original=originalOperation(db,'repository.create',p.key);
    if(!isLive(db,owner,g)||!original||!provenOperation(db,original,r)||!registered(db,p)||
       canonical(row.repositoryIntent)!==canonical(p)||row.run||row.githubRepo||
       row.state!==(recovered?'needs_input':'routing'))return false;
    if(criteria(row)!==p.binding.requestContext||db.pausedBy(row)){
      row.state='needs_input';row.detail='原建仓请求已有接收端证据，任务或授权已变，保留待核记录。';return;
    }
    if(Number(db.event(id,recovered?'github_repository_reconciled':'github_repository_ready',record,
      'repository-verified-v2:'+canonicalHash([p.binding.host,p.binding.actor,record.objectId])))!==1)
      return versionedFailure('repository-object-reused');
    row.githubRepo=record;delete row.repositoryIntent;
    if(p.only){row.state='completed';row.detail='已核对原请求的私有空仓库和对象历史。'+record.url}
    else if(recovered)row.detail='已核对原仓库操作，未启动后续派工。请确认后续操作。';
  });
  if(!done)return versionedFailure('repository-task-changed');
  return done;
}
export async function createRepository(c:Context){
  const {db,owner,gateway:g,task,only}=c;
  const config=c.configuration(),{github,projectPath}=config;
  const actor=github?.accountId,name=github?.repository,account=github?.owner;
  if(!g||!isLive(db,owner,g)||task.repositoryIntent||task.githubRepo||github?.contract!==CONTRACT||
    !identifier(actor)||!identifier(account)||!identifier(name)||!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(account)||
    !/^[a-z\d_][a-z\d_.-]{0,99}$/i.test(name)||/\.git$/i.test(name)||!projectPath)
    return versionedFailure('verified-repository-capability-required');
  const key=randomUUID(),wanted=account+'/'+name,context=criteria(task),policy=digest(config);
  const target={host:'github.com',actor,owner:account,name,private:true,empty:true,operationId:key,
    taskId:task.id,version:task.version,...g.pin,requestContext:context,projectSHA256:bytesHash(projectPath)} as const;
  const resource=['repository.create',target.host,wanted.toLowerCase()];
  const blocked=()=>pendingOperations(db).some(x=>x.taskId===task.id)||
    !!db.statement("SELECT 1 FROM tasks WHERE id<>? AND (lower(json_extract(data,'$.repositoryIntent.target'))=lower(?) OR lower(json_extract(data,'$.githubRepo.url'))=lower(?)) LIMIT 1")
      .get(task.id,wanted,'https://github.com/'+wanted);
  const live=(t:Task)=>isLive(db,owner,g)&&t.state==='routing'&&!db.pausedBy(t)&&!t.githubRepo&&!t.run&&
    criteria(t)===context&&policy===digest(c.configuration());
  if(!live(task)||blocked())return versionedFailure('pending-repository-target');
  const query={type:'repository-preflight',target,action:'repository.create'};
  const {result,revision}=await readPeer(g.peer,query,g.pin);
  const {authorizationId,expiresAt}=result;
  if(!identifier(authorizationId)||!validUntil(expiresAt)||canonical(result)!==canonical({
    ...query,authorizationId,expiresAt,allowed:true,remoteCount:0,objectState:'absent',maxCreates:1
  }))return versionedFailure('unapproved-repository-target');
  const binding:Target={...target,authorizationId,expiresAt,sourceRevision:revision};
  const content=Buffer.from(canonical({name,private:true,auto_init:false}),'utf8');
  const p:Reservation={contract:CONTRACT,key,version:task.version,target:wanted,only,binding,contentSHA256:bytesHash(content),
    budgetSHA256:canonicalHash(null)};
  if(!db.change(task.id,row=>{
    if(!live(row)||blocked()||row.repositoryIntent||!validUntil(expiresAt))return false;
    if(Number(db.event(task.id,'repository_intent',p,'repository-intent-v2:'+key))!==1)return versionedFailure('duplicate-repository-key');
    row.repositoryIntent=p;
  }))return versionedFailure('repository-reservation-lost');
  const eligible=()=>{
    const row=db.get(task.id);
    return live(row)&&validUntil(expiresAt)&&canonical(row.repositoryIntent)===canonical(p)&&registered(db,p);
  };
  const r=await conditional({db,owner,peer:g.peer,pin:g.pin,kind:'repository.create',key,target:binding,resource,
    argv:['repository','create','--private','--empty',wanted],content,eligible,
    subject:{taskId:task.id,runVersion:task.version,attempt:task.attempt+1,launchToken:key},validate:(value,d)=>valid(p,value,d)});
  const record=await verifyObject(db,owner,g,p,r);
  if(!eligible())return versionedFailure('repository-grant-changed');
  return finish(db,owner,g,p,r,record,false);
}
export async function reconcileRepository(db:DB,owner:string,g:Gateway|undefined,task:Task){
  const p=task.repositoryIntent as Reservation|undefined,b=p?.binding;
  if(!g||!p||!b||p.contract!==CONTRACT||task.state!=='needs_input'||task.run||task.githubRepo||!isLive(db,owner,g)||
    b.taskId!==task.id||b.operationId!==p.key||b.runtimeId!==g.pin.runtimeId||b.queueScope!==g.pin.queueScope||
    b.receiverId!==g.pin.receiverId||!registered(db,p))return false;
  const r=await statusOnly(db,owner,g.peer,'repository.create',p.key,(value,d)=>valid(p,value,d));
  if(!r)return false;
  const record=await verifyObject(db,owner,g,p,r);
  return finish(db,owner,g,p,r,record,true);
}
