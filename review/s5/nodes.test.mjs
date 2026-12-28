import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {computeNode,coordinate} from '../../outputs/orca-super-agent/nodes.mjs';
import {NODE_LEASE} from '../../outputs/orca-super-agent/contract-v2.mjs';
function cluster(t) {
 const root=mkdtempSync(join(tmpdir(),'node-v2-')),a=new Store(join(root,'a')),b=new Store(join(root,'b'));
 t.after(()=>{a.close();b.close();rmSync(root,{recursive:true,maxRetries:6,force:true})});
 const trusted={},keys={},profiles={},peers={},at=Date.now();
 const save=(file,value)=>{const dest=join(root,file);writeFileSync(dest,JSON.stringify(value));return dest};
 for(const id of ['desk','worker']){
  const pair=generateKeyPairSync('ed25519');keys[id]=pair;
  const keyFile=join(root,id+'.pem');writeFileSync(keyFile,pair.privateKey.export({type:'pkcs8',format:'pem'}));
  trusted[id]=pair.publicKey.export({type:'spki',format:'pem'});
  const dir=join(root,id);mkdirSync(dir);writeFileSync(join(dir,'fixture.csv'),'a,b\n1,2\n');
  profiles[id]={check:{directory:dir,baseline:'a'.repeat(40),files:['fixture.csv'],nodes:['worker']}};
  peers[id]={id,coordinator:'desk',keyFile,trusted,profiles:profiles[id],queueScope:a.queueIdentity(),contract:NODE_LEASE,authorityEpoch:1};
 }
 const {desk,worker}=peers;
 const beat=save('beat.json',computeNode(worker,['heartbeat'],at));
 const c=(...args)=>coordinate(a,desk,args,at);
 return {a,b,desk,worker,save,c,keys,at,beat};
}
for(const fault of ['valid','wrong-queue','epoch','removed-node','new-key','manifest','nonce','lease-deleted','legacy','reused-key'])
test('C07 signed read-only node history / '+fault,t=>{
 const {a,b,desk,worker,save,c,keys,at,beat}=cluster(t);
 assert.throws(()=>coordinate(b,desk,['heartbeat',beat],at),/scope/);
 assert.equal(b.history(null,2,'node_beat').length,0);
 c('heartbeat',beat);
 const id=a.insertTask('read only',true).id;
 const lease=c('lease',id,'check');assert.equal(lease.body.contract,NODE_LEASE);
 assert.equal(lease.body.authorityEpoch,1);
 const job=save('job.json',lease),result=computeNode(worker,['run',job],at);
 if(fault==='wrong-queue')desk.queueScope=b.queueIdentity();
 if(fault==='epoch')desk.authorityEpoch++;
 if(fault==='removed-node')desk.profiles.check.nodes=[];
 if(fault==='new-key')desk.trusted.worker=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
 if(fault==='manifest'||fault==='nonce'){
   const body={...result.body,[fault]:'foreign'};
   Object.assign(result,{body,signature:sign(null,Buffer.from(JSON.stringify([NODE_LEASE,body])),keys.worker.privateKey).toString('base64')});
 }
 if(fault==='lease-deleted')a.statement("DELETE FROM events WHERE kind='node_lease' AND task_id=?").run(id);
 if(fault==='legacy')delete desk.contract;
 if(fault==='reused-key')desk.trusted.alsoWorker=desk.trusted.worker;
 const receive=()=>c('receive',save('result.json',result));
 if(fault==='valid'){assert.equal(receive().node,'worker');assert.equal(receive().duplicate,true)}
 else{assert.throws(receive);assert(a.get(id).nodeLease);assert(!a.get(id).nodeProof)}
 assert.equal(a.history(id,10,'node_evidence').length,Number(fault==='valid'));
});
