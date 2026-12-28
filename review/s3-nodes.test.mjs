import test from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync} from 'node:crypto';import {join} from 'node:path';import {tmpdir} from 'node:os';import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {computeNode,coordinate} from '../outputs/orca-super-agent/nodes.mjs';import {Store} from '../outputs/orca-super-agent/controller.mjs';
test('S3 node heartbeat is bound to configured queue even if keys, machine IDs and profiles match',t=>{
 const dir=mkdtempSync(join(tmpdir(),'s3-node-')),a=new Store(join(dir,'queue-a')),b=new Store(join(dir,'queue-b'));t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})});
 const pair=generateKeyPairSync('ed25519'),keyFile=join(dir,'test.pem');writeFileSync(keyFile,pair.privateKey.export({type:'pkcs8',format:'pem'}));
 const cfg={id:'peer',coordinator:'desk',keyFile,profiles:{},trusted:{peer:pair.publicKey.export({type:'spki',format:'pem'})},queueScope:'red'},file=join(dir,'beat.json'),now=1780000000000;writeFileSync(file,JSON.stringify(computeNode(cfg,['heartbeat'],now)));
 assert.deepEqual(coordinate(a,{...cfg,id:'desk'},['heartbeat',file],now),{node:'peer',at:now});
 for(const queueScope of ['blue',undefined])assert.throws(()=>coordinate(b,{...cfg,id:'desk',queueScope},['heartbeat',file],now),/scope/);
 assert.equal(b.history(null,10,'node_beat').length,0);
});
