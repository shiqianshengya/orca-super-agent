import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openSync,closeSync,fstatSync,realpathSync,mkdtempSync,rmSync,copyFileSync,renameSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {digest} from '../../outputs/orca-super-agent/policy-decisions.mjs';
import {Peer,sample,policy} from './peer.mjs';
import {operate} from '../../outputs/orca-super-agent/operation-journal.mjs';

const coordinates=file=>{
  const real=realpathSync(file),fd=openSync(real,'r');
  try{const st=fstatSync(fd,{bigint:true});
    return [process.platform==='win32'?real.toLowerCase():real,String(st.dev),String(st.ino),String(st.birthtimeNs)];
  }finally{closeSync(fd)}
};
const rig=t=>{
  const tmp=realpathSync(tmpdir()),dir=mkdtempSync(join(tmp,'s5-file-bind-'));
  assert(!relative(tmp,dir).startsWith('..') && realpathSync(dir)===resolve(dir));
  const config={projectPath:dir,mode:'orca',dataDir:join(dir,'queue')};
  const store=new Store(config.dataDir);store.verifyScope(dir,'orca');
  const file=join(config.dataDir,'tasks.sqlite');
  let closed=false;const close=()=>{if(!closed){closed=true;store.close()}};
  t.after(()=>{close();assert.equal(realpathSync(dir),dir);rmSync(dir,{recursive:true,force:true,maxRetries:6})});
  return {dir,config,store,file,close};
};
test('the V2 queue scope uses the opened database file volume, inode and birth time on both engines',t=>{
  const {store,file}=rig(t);
  assert.equal(store.queueIdentity(),digest(['desktop-queue/v2',...coordinates(file)]));
});
for(const fault of ['copied database at original path','unverified legacy volume'])test('pending-effects refuses '+fault+' without a write or replay',async t=>{
  const {dir,config,store,file,close}=rig(t);
  const parts=coordinates(file);
  if(fault==='unverified legacy volume')parts[1]=parts[1]==='0'?'unverified':'0';
  const pin={receiverId:'disk-fixture',runtimeId:'original',queueScope:digest(['desktop-queue/v2',...parts])};
  const peer=new Peer(dir,pin);try{
  const row=store.create('synthetic lost receipt');
  const request=sample({taskId:row.id},'message.send',pin);
  peer.afterCommit=()=>{throw Error('fixture receipt lost')};
  assert.equal((await operate(store,request,peer,policy())).state,'unknown');
  if(fault==='copied database at original path'){
    assert.equal(Store.readPendingEffects(config).length,1);
    close();renameSync(file,file+'.original');copyFileSync(file+'.original',file);
    assert.notDeepEqual(coordinates(file),parts);
  }
  assert.throws(()=>Store.readPendingEffects(config),/原队列身份不一致/);
  assert.equal(peer.count(),1);assert.equal(peer.calls().length,1);
  }finally{peer.close()}
});
