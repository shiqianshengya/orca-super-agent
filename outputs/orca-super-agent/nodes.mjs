import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { freemem, availableParallelism } from 'node:os';
import { readSiteFile, validSiteSignature } from './site-observations.mjs';

const hash = input => createHash('sha256').update(input).digest('hex');
const digest = input => hash(JSON.stringify(input));
const bytes = body => Buffer.from(JSON.stringify(['orca-readonly-1',body]));
const check = (ok,message) => { if(!ok) throw Error(message); };
const id = name => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(name);
const load = path => JSON.parse(readSiteFile(path,65536,'Invalid node packet'));
function seal(cfg, fields) {
  const body = {from:cfg.id,...fields};
  const key = createPrivateKey(readSiteFile(cfg.keyFile,8192,'Invalid signing key'));
  check(key.asymmetricKeyType==='ed25519','Ed25519 required');
  return {body,signature:sign(null,bytes(body),key).toString('base64')};
}
function open(cfg,packet,type) {
  const {body,signature} = packet;
  const from = body?.from;
  check(id(from) && body.to===cfg.id && body.type===type && Object.hasOwn(cfg.trusted,from) &&
    validSiteSignature(bytes(body),createPublicKey(cfg.trusted[from]),signature),'Untrusted node packet');
  return body;
}

// Files never come from a task, a peer, or an LLM. Each site authorizes its own replica.
function snapshot(cfg,profile) {
  check(id(profile) && Object.hasOwn(cfg.profiles,profile),'Unknown read-only profile');
  const {directory,files,baseline} = cfg.profiles[profile];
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

export function computeNode(cfg,[op,file],now=Date.now()) {
  check(id(cfg.id) && id(cfg.coordinator),'Invalid node identity');
  if (op==='heartbeat') return seal(cfg,{type:op,to:cfg.coordinator,at:now,
    profiles:Object.keys(cfg.profiles),cpu:availableParallelism(),memory:Math.floor(freemem()/1048576),
    backlog:cfg.backlog ?? 0});
  check(op==='run','Expected heartbeat or run');
  const job=open(cfg,load(file),'lease');
  check(job.from===cfg.coordinator && job.until>now && job.at<=now+5000,'Expired lease');
  const data=snapshot(cfg,job.profile);
  check(job.manifest===data.manifest,'Replica mismatch');
  // Pure function: even a repeated packet cannot start a command or write to a project.
  return seal(cfg,{type:'result',to:job.from,taskId:job.taskId,epoch:job.epoch,lease:digest(job),data});
}

export function coordinate(store,cfg,[op,arg,profile],now=Date.now()) {
  check(id(cfg?.id),'Compute nodes disabled');
  if (op==='heartbeat') {
    const beat=open(cfg,load(arg),'heartbeat');
    check(Number.isSafeInteger(beat.at) && Math.abs(now-beat.at)<=30000 && beat.at<=now+5000 &&
      [beat.cpu,beat.memory,beat.backlog].every(n=>Number.isSafeInteger(n)&&n>=0) &&
      Array.isArray(beat.profiles) && beat.profiles.every(id),'Invalid heartbeat');
    return store.transaction(()=>{
      const previous=store.statement("SELECT payload FROM events WHERE kind='node_beat' AND json_extract(payload,'$.from')=? ORDER BY seq DESC LIMIT 1").get(beat.from);
      check(!previous || JSON.parse(previous.payload).at<beat.at,'Replayed heartbeat');
      store.event(null,'node_beat',{...beat,key:digest(cfg.trusted[beat.from])});
      return {node:beat.from,at:beat.at};
    });
  }
  if (op==='lease') {
    const data=snapshot(cfg,profile);
    const rules=cfg.profiles[profile];
    const ttl=cfg.ttlMs??60000;
    check(Number.isSafeInteger(ttl)&&ttl>=1000&&ttl<=300000,'Invalid TTL');
    return store.transaction(()=>{
      const task=store.get(arg);
      check(task.readOnly && !task.childIds && task.state==='queued' && !task.run && !task.launchUncertain &&
        !store.pausedBy(task) && !task.dependencies?.some(dep=>store.get(dep).state!=='completed') &&
        !(task.nodeLease?.until>now) && task.nodeProof?.version!==task.version,'Ineligible or leased task');
      const busy=new Set(store.statement("SELECT json_extract(data,'$.nodeLease.to') node FROM tasks WHERE json_extract(data,'$.nodeLease.until')>?").all(now).map(r=>r.node));
      const peers=Object.entries(cfg.trusted).flatMap(([peer,key])=>{
        const row=store.statement("SELECT payload FROM events WHERE kind='node_beat' AND json_extract(payload,'$.from')=? ORDER BY seq DESC LIMIT 1").get(peer);
        if(!row || busy.has(peer) || (rules.nodes && !rules.nodes.includes(peer))) return [];
        const b=JSON.parse(row.payload);
        return b.key===digest(key) && b.profiles.includes(profile) && now-b.at<=30000 && b.at<=now+5000 &&
          b.cpu>=(rules.minCpu??1) && b.memory>=(rules.minMemoryMiB??0) ? [b] : [];
      });
      const node=peers.sort((a,b)=>a.backlog-b.backlog || b.cpu-a.cpu || a.from.localeCompare(b.from))[0];
      check(node,'No fresh capable node');
      const packet=seal(cfg,{type:'lease',to:node.from,at:now,until:now+ttl,epoch:(task.nodeEpoch??0)+1,
        taskId:task.id,version:task.version,criteria:digest([task.goal,task.acceptance,task.instructions]),
        nonce:randomUUID(),profile,manifest:data.manifest});
      task.nodeLease=packet.body;
      task.nodeEpoch=packet.body.epoch;
      store.put(task,'node_lease',packet.body);
      return packet;
    });
  }
  if (op==='receive') {
    const receipt=open(cfg,load(arg),'result');
    const task=store.get(receipt.taskId);
    if (task.nodeProof?.receipt===digest(receipt) && task.nodeProof.version===task.version)
      return {duplicate:true,id:task.id};
    const lease=task.nodeLease;
    check(lease && lease.to===receipt.from && lease.epoch===receipt.epoch && digest(lease)===receipt.lease &&
      lease.until>now && task.version===lease.version,'Stale result');
    const allowed=cfg.profiles[lease.profile]?.nodes;
    check(!allowed || allowed.includes(receipt.from),'Node revoked');
    const data=snapshot(cfg,lease.profile);
    check(digest(data)===digest(receipt.data) && data.manifest===lease.manifest,'Artifact mismatch');
    return store.change(task.id,current=>{
      check(current.state==='queued' && !store.pausedBy(current) && current.version===lease.version &&
        digest([current.goal,current.acceptance,current.instructions])===lease.criteria &&
        current.nodeLease?.nonce===lease.nonce && lease.until>Date.now(),'Stale task');
      current.nodeProof={version:current.version,receipt:digest(receipt),node:receipt.from,...data};
      delete current.nodeLease;
    },'node_evidence',{node:receipt.from,epoch:lease.epoch,receipt:digest(receipt),...data}).nodeProof;
  }
  throw Error('Expected heartbeat, lease or receive');
}
