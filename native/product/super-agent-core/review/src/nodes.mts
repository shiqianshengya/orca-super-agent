type Profile={directory:string;files:string[];baseline:string;nodes?:string[];minCpu?:number;minMemoryMiB?:number};
type Config={id:string;coordinator:string;queueScope:string;contract?:typeof NODE_LEASE;authorityEpoch?:number;trusted:Record<string,string>;keyFile:string;profiles:Record<string,Profile>;backlog?:number;ttlMs?:number};
type Base={from:string;queueScope:string;contract?:typeof NODE_LEASE;authorityEpoch?:number|undefined};
type Heartbeat=Base&{type:'heartbeat';to:string;at:number;profiles:string[];cpu:number;memory:number;backlog:number;key?:string};
type Lease=Base&{type:'lease';to:string;at:number;until:number;epoch:number;taskId:string;version:number;criteria:string;nonce:string;profile:string;manifest:string;nodeKey?:string};
type Data={manifest:string;files:number;bytes:number;lines:number};
type Result=Base&{type:'result';to:string;taskId:string;epoch:number;lease:string;data:Data;nonce?:string;manifest?:string;version?:number;profile?:string};
type PacketBody=Heartbeat|Lease|Result;
type Packet={body:PacketBody;signature:unknown};
import type {Task as DesktopTask} from './controller-types.mjs';
type Task=DesktopTask;
type NodeProof=Data&{version:number;queueScope:string;receipt:string;node:string;contract?:typeof NODE_LEASE;authorityEpoch?:number|undefined;lease?:string;nonce?:string};
type SiteStore<T extends Task>={queueIdentity():string;statement(sql:string):{get(...args:(string|number)[]):unknown;all(...args:(string|number)[]):unknown[]};transaction<R>(fn:()=>R):R;event(id:string|null,kind:string,payload:unknown):unknown;get(id:string):T;pausedBy(task:T):unknown;put(task:T,kind:string,payload:unknown):unknown;change(id:string,fn:(task:T)=>void,kind:string,payload:unknown):T|null};
import { NODE_LEASE,isHash } from './contract-v2.mjs';
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { freemem, availableParallelism } from 'node:os';
import { readSiteFile, validSiteSignature } from './site-observations.mjs';

const hash = (input:string|Uint8Array) => createHash('sha256').update(input).digest('hex');
const digest = (input:unknown) => hash(JSON.stringify(input));
const bytes = (body:{contract?:typeof NODE_LEASE}) => Buffer.from(JSON.stringify([body.contract??'orca-readonly-1',body]));
const v2=(cfg:Config)=>cfg.contract===NODE_LEASE;
function authority(cfg:Config,store?:{queueIdentity():string}) {
  if(cfg.contract===undefined){check(id(cfg.queueScope),'Explicit node queue scope required');return}
  check(v2(cfg)&&isHash(cfg.queueScope)&&(!store||store.queueIdentity()===cfg.queueScope),'Node queue scope mismatch');
  check(Number.isSafeInteger(cfg.authorityEpoch)&&cfg.authorityEpoch!>0,'Unknown node authority epoch');
  const keys=new Set();
  for(const [node,text] of Object.entries(cfg.trusted)){
    const key=createPublicKey(text),identity=key.export({type:'spki',format:'der'}).toString('hex');
    check(id(node)&&key.asymmetricKeyType==='ed25519'&&!keys.has(identity),'Ambiguous node key');
    keys.add(identity);
  }
}
const check: (ok:unknown,message:string)=>asserts ok = (ok,message) => { if(!ok) throw Error(message); };
const id = (name:unknown):name is string => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(name);
const load = (path:string):Packet => JSON.parse(readSiteFile(path,65536,'Invalid node packet'));
function seal<F extends {type:string;to:string}>(cfg:Config, fields:F) {
  authority(cfg);
  const body={from:cfg.id,...fields,queueScope:cfg.queueScope,...(v2(cfg)&&{contract:NODE_LEASE,authorityEpoch:cfg.authorityEpoch})};
  const key = createPrivateKey(readSiteFile(cfg.keyFile,8192,'Invalid signing key'));
  check(key.asymmetricKeyType==='ed25519','Ed25519 required');
  return {body,signature:sign(null,bytes(body),key).toString('base64')};
}
function open<K extends PacketBody["type"]>(cfg:Config,packet:Packet,type:K):Extract<PacketBody,{type:K}> {
  const {body,signature} = packet;
  const from = body?.from;
  authority(cfg);
  check(body?.queueScope===cfg.queueScope&&body.contract===cfg.contract&&
    (!v2(cfg)||body.authorityEpoch===cfg.authorityEpoch),'Node queue scope mismatch');
  check(id(from) && body.to===cfg.id && body.type===type && Object.hasOwn(cfg.trusted,from) &&
    validSiteSignature(bytes(body),createPublicKey(cfg.trusted[from]!),signature),'Untrusted node packet');
  return body as Extract<PacketBody,{type:K}>;
}

// Files never come from a task, a peer, or an LLM. Each site authorizes its own replica.
function snapshot(cfg:Config,profile:string) {
  check(id(profile) && Object.hasOwn(cfg.profiles,profile),'Unknown read-only profile');
  const {directory,files,baseline} = cfg.profiles[profile]!;
  check(Array.isArray(files) && files.length>0 && files.length<=64 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(baseline),'Invalid manifest');
  const root=realpathSync(directory);
  let total=0;
  const entries=files.map(name=>{
    check(typeof name==='string' && /^(?:[\w-]+\/)*[\w.-]+\.(txt|csv|json|md|js|css|html|mjs)$/i.test(name) &&
      !/(^|\/)\.|secret|credential|token|password|private|config|\.env/i.test(name),'Disallowed input');
    const path=realpathSync(resolve(root,name));
    const rel=relative(root,path);
    const stat=statSync(path);
    total+=stat.size;
    check(!isAbsolute(rel) && !rel.startsWith('..'+sep) && rel.split(sep).join('/')===name &&
      stat.isFile() && total<=8388608,'Invalid replica or size');
    const data=readFileSync(path);
    return {name,sha:hash(data),size:data.length,lines:data.toString('utf8').split(/\r?\n/).length};
  });
  return {manifest:digest([baseline,entries]),files:entries.length,bytes:total,lines:entries.reduce((n,e)=>n+e.lines,0)};
}

export function computeNode(cfg:Config,[op,file]:[string,string?],now=Date.now()) {
  check(id(cfg.id)&&id(cfg.coordinator),'Invalid node identity');
  authority(cfg);
  if (op==='heartbeat') return seal(cfg,{type:op,to:cfg.coordinator,at:now,
    profiles:Object.keys(cfg.profiles),cpu:availableParallelism(),memory:Math.floor(freemem()/1048576),
    backlog:cfg.backlog ?? 0});
  check(op==='run','Expected heartbeat or run');
  const job=open(cfg,load(file!),'lease');
  check(job.from===cfg.coordinator && job.until>now && job.at<=now+5000,'Expired lease');
  if(v2(cfg))check(Number.isSafeInteger(job.at)&&Number.isSafeInteger(job.until)&&job.until>job.at&&job.until-job.at<=300000&&
    Number.isSafeInteger(job.epoch)&&job.epoch>0&&Number.isSafeInteger(job.version)&&job.version>0&&isHash(job.criteria)&&
    typeof job.nonce==='string'&&/^[a-f0-9-]{36}$/.test(job.nonce)&&job.nodeKey===digest(cfg.trusted[cfg.id]),'Unverified node lease');
  const data=snapshot(cfg,job.profile);
  check(job.manifest===data.manifest,'Replica mismatch');
  // Pure function: even a repeated packet cannot start a command or write to a project.
  return seal(cfg,{type:'result',to:job.from,taskId:job.taskId,epoch:job.epoch,lease:digest(job),data,
    ...(v2(cfg)&&{nonce:job.nonce,manifest:job.manifest,version:job.version,profile:job.profile})});
}

export function coordinate<T extends Task>(store:SiteStore<T>,cfg:Config,[op,arg,profile]:[string,string?,string?],now=Date.now()) {
  check(id(cfg?.id),'Compute nodes disabled');
  authority(cfg,store);
  if (op==='heartbeat') {
    const packet=load(arg!),beat=open(cfg,packet,'heartbeat');
    check(Number.isSafeInteger(beat.at) && Math.abs(now-beat.at)<=30000 && beat.at<=now+5000 &&
      [beat.cpu,beat.memory,beat.backlog].every(n=>Number.isSafeInteger(n)&&n>=0) &&
      Array.isArray(beat.profiles) && beat.profiles.every(id),'Invalid heartbeat');
    return store.transaction(()=>{
      if(v2(cfg)){authority(cfg,store);open(cfg,packet,'heartbeat')}
      const previous=store.statement("SELECT payload FROM events WHERE kind='node_beat' AND json_extract(payload,'$.from')=? ORDER BY seq DESC LIMIT 1").get(beat.from) as {payload:string}|undefined;
      check(!previous || (JSON.parse(previous.payload) as Heartbeat).at<beat.at,'Replayed heartbeat');
      store.event(null,'node_beat',{...beat,key:digest(cfg.trusted[beat.from])});
      return {node:beat.from,at:beat.at};
    });
  }
  if (op==='lease') {
    const data=snapshot(cfg,profile!);
    const rules=cfg.profiles[profile!]!;
    const ttl=cfg.ttlMs??60000;
    check(Number.isSafeInteger(ttl)&&ttl>=1000&&ttl<=300000,'Invalid TTL');
    return store.transaction(()=>{
      if(v2(cfg))authority(cfg,store);
      const task=store.get(arg!);
      check(task.readOnly && !task.childIds && task.state==='queued' && !task.run && !task.launchUncertain &&
        !store.pausedBy(task) && !task.dependencies?.some(dep=>store.get(dep).state!=='completed') &&
        (!task.nodeLease||(task.nodeLease as Lease).queueScope===cfg.queueScope&&(task.nodeLease as Lease).contract===cfg.contract&&
          (!v2(cfg)||Number.isSafeInteger(task.nodeLease.until)&&task.nodeLease.until>0&&
            (task.nodeLease as Lease).authorityEpoch===cfg.authorityEpoch)) &&
        !(task.nodeLease?.until!>now) && task.nodeProof?.version!==task.version,'Ineligible, foreign scope or leased task');
      if(v2(cfg)&&task.nodeLease){
        const issued=store.statement("SELECT payload FROM events WHERE task_id=? AND kind='node_lease' ORDER BY seq DESC LIMIT 1").get(task.id) as {payload:string}|undefined;
        check(issued&&digest(JSON.parse(issued.payload))===digest(task.nodeLease)&&task.nodeLease.until<=Date.now(),
          'Foreign scope or unconfirmed leased task');
      }
      const busy=new Set(store.statement("SELECT json_extract(data,'$.nodeLease.to') node FROM tasks WHERE json_extract(data,'$.nodeLease.until')>?").all(now).map(r=>(r as {node:string}).node));
      const peers=Object.entries(cfg.trusted).flatMap(([peer,key])=>{
        const row=store.statement("SELECT payload FROM events WHERE kind='node_beat' AND json_extract(payload,'$.from')=? ORDER BY seq DESC LIMIT 1").get(peer) as {payload:string}|undefined;
        if(!row || busy.has(peer) || (rules.nodes && !rules.nodes.includes(peer))) return [];
        const b=JSON.parse(row.payload) as Heartbeat;
        return b.queueScope===cfg.queueScope&&b.contract===cfg.contract&&(!v2(cfg)||b.authorityEpoch===cfg.authorityEpoch)&&b.key===digest(key) && b.profiles.includes(profile!) && now-b.at<=30000 && b.at<=now+5000 &&
          b.cpu>=(rules.minCpu??1) && b.memory>=(rules.minMemoryMiB??0) ? [b] : [];
      });
      const node=peers.sort((a,b)=>a.backlog-b.backlog || b.cpu-a.cpu || a.from.localeCompare(b.from))[0];
      check(node,'No fresh capable node');
      const packet=seal(cfg,{type:'lease',to:node.from,at:now,until:now+ttl,epoch:((task.nodeEpoch as number|undefined)??0)+1,
        taskId:task.id,version:task.version,criteria:digest([task.goal,task.acceptance,task.instructions]),
        nonce:randomUUID(),profile:profile!,manifest:data.manifest,...(v2(cfg)&&{nodeKey:digest(cfg.trusted[node.from])})});
      task.nodeLease=packet.body as Lease;
      (task as Task&{nodeEpoch?:number|undefined}).nodeEpoch=packet.body.epoch;
      store.put(task,'node_lease',packet.body);
      return packet;
    });
  }
  if (op==='receive') {
    const packet=load(arg!),receipt=open(cfg,packet,'result');
    const task=store.get(receipt.taskId);
    if(task.nodeProof?.queueScope===cfg.queueScope&&(task.nodeProof as NodeProof).receipt===digest(receipt)&&task.nodeProof.version===task.version)
      return {duplicate:true,id:task.id};
    const lease=task.nodeLease as Lease|undefined;
    check(lease&&lease.queueScope===cfg.queueScope&&lease.to===receipt.from&&lease.epoch===receipt.epoch&&digest(lease)===receipt.lease&&
      lease.until>now && task.version===lease.version,'Stale result');
    check(lease.contract===cfg.contract&&(!v2(cfg)||lease.authorityEpoch===cfg.authorityEpoch&&
      lease.nodeKey===digest(cfg.trusted[receipt.from])&&lease.from===cfg.id&&lease.nonce===receipt.nonce&&
      lease.version===receipt.version&&lease.manifest===receipt.manifest&&lease.profile===receipt.profile),'Stale result');
    const allowed=cfg.profiles[lease.profile]?.nodes;
    check(!allowed || allowed.includes(receipt.from),'Node revoked');
    const data=snapshot(cfg,lease.profile);
    check(digest(data)===digest(receipt.data) && data.manifest===lease.manifest,'Artifact mismatch');
    return store.change(task.id,current=>{
      if(v2(cfg)){
        authority(cfg,store);
        const final=open(cfg,packet,'result'),rules=cfg.profiles[lease.profile]!;
        const latest=store.statement("SELECT payload FROM events WHERE task_id=? AND kind='node_lease' ORDER BY seq DESC LIMIT 1").get(task.id) as {payload:string}|undefined;
        check(latest&&digest(JSON.parse(latest.payload))===receipt.lease&&final.lease===receipt.lease&&
          (!rules.nodes||rules.nodes.includes(receipt.from))&&current.readOnly&&!current.run&&!current.launchUncertain&&
          current.nodeEpoch===lease.epoch&&(current.nodeLease as Lease|undefined)?.nodeKey===digest(cfg.trusted[receipt.from])&&
          digest(snapshot(cfg,lease.profile))===digest(data),'Stale or revoked original node lease');
      }
      check(current.state==='queued' && !store.pausedBy(current) && current.version===lease.version &&
        digest([current.goal,current.acceptance,current.instructions])===lease.criteria &&
        (current.nodeLease as Lease|undefined)?.queueScope===cfg.queueScope&&(current.nodeLease as Lease).nonce===lease.nonce&&
        digest(current.nodeLease)===receipt.lease&&current.nodeLease!.until>Date.now(),'Stale task or foreign queue');
      current.nodeProof=({version:current.version,queueScope:cfg.queueScope,receipt:digest(receipt),node:receipt.from,...data,
        ...(v2(cfg)&&{contract:NODE_LEASE,authorityEpoch:cfg.authorityEpoch,lease:receipt.lease,nonce:lease.nonce})} as NodeProof);
      delete current.nodeLease;
    },'node_evidence',{node:receipt.from,epoch:lease.epoch,receipt:digest(receipt),...data})!.nodeProof;
  }
  throw Error('Expected heartbeat, lease or receive');
}
