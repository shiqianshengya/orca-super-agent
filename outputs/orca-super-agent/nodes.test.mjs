import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Store } from './controller.mjs';
import { coordinate } from './nodes.mjs';

test('two independent node processes, restart, stale lease, missing replica and tamper recovery',async t=>{
  const root=mkdtempSync(join(tmpdir(),'nodes-'));
  let store=new Store(join(root,'state'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const save=(name,obj)=>{
    const path=join(root,name);
    writeFileSync(path,JSON.stringify(obj));
    return path;
  };
  const trusted={}, sites={};
  for (const id of ['desk','cpu','spare']){
    const pair=generateKeyPairSync('ed25519');
    const keyFile=join(root,id+'.pem');
    writeFileSync(keyFile,pair.privateKey.export({type:'pkcs8',format:'pem'}));
    trusted[id]=pair.publicKey.export({type:'spki',format:'pem'});
    const directory=join(root,id);
    mkdirSync(directory);
    writeFileSync(join(directory,'values.csv'),'ms,value\n1,2\n2,7\n');
    sites[id]={id,coordinator:'desk',keyFile,trusted,backlog:id==='cpu'?0:1,
      profiles:{audit:{directory,files:['values.csv'],baseline:'f'.repeat(40),nodes:['cpu','spare']}}};
  }
  const run=(id,...args)=>JSON.parse(execFileSync(process.execPath,['--no-warnings',join(import.meta.dirname,'agent.mjs'),
    'compute',...args,'--config',save(id+'.json',sites[id]),'--json'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
  const cfg=sites.desk;
  const coord=(...args)=>coordinate(store,cfg,args);
  for(const id of ['cpu','spare']){
    const file=save(id+'.beat',run(id,'heartbeat'));
    coord('heartbeat',file);
    assert.throws(()=>coord('heartbeat',file),/Replayed/);
  }
  const task=store.insertTask('check file',true,{group:{acceptance:[{id:'C1',text:'verify'}]}});
  const issue=()=>coord('lease',task.id,'audit');
  const packet=issue();
  assert.equal(packet.body.to,'cpu');
  assert.throws(issue,/leased/);
  const c=new Controller({maxParallel:2,staleMs:60000},store,{launch(){assert.fail('lease bypass')}});
  c.start(); await c.tick(); c.close();
  assert.equal(store.get(task.id).state,'queued');
  assert.equal(store.get(task.id).attempt,0);
  const old=run('cpu','run',save('old.job',packet));
  store.close();
  store=new Store(join(root,'state'));
  assert.throws(issue,/leased/);
  // Force lease expiry and remove the disconnected node from the trust list.
  store.change(task.id,current=>{current.nodeLease.until=0;});
  cfg.trusted={spare:trusted.spare};
  const next=issue();
  assert.equal(next.body.epoch,2);
  assert.equal(next.body.to,'spare');
  cfg.trusted=trusted;
  assert.throws(()=>coord('receive',save('late.result',old)),/Stale/);
  const job=save('next.job',next);
  const result=run('spare','run',job);
  assert.deepEqual(run('spare','run',job),result);
  const wrong=structuredClone(result);
  wrong.body.data.lines=0;
  assert.throws(()=>coord('receive',save('bad.result',wrong)),/Untrusted/);
  writeFileSync(join(root,'spare','values.csv'),'altered');
  assert.throws(()=>run('spare','run',job),/Replica mismatch/);
  const file=save('new.result',result);
  assert.equal(coord('receive',file).node,'spare');
  assert.equal(coord('receive',file).duplicate,true);
  assert.equal(store.history(task.id,8,'node_evidence').length,1);
  assert.equal(store.get(task.id).state,'queued');
  assert.deepEqual(store.get(task.id).acceptance,task.acceptance);
  assert.equal(store.get(task.id).evidence,null);
  const later=store.insertTask('read',true);
  assert.throws(()=>coordinate(store,cfg,['lease',later.id,'audit'],Date.now()+40000),/fresh/);
});
