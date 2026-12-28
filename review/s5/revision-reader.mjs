// One bounded, read-only simulated receiver lookup in a distinct process.
import {Store} from '../../outputs/orca-super-agent/controller.mjs';import{operate}from '../../outputs/orca-super-agent/operation-journal.mjs';import{policy}from './peer.mjs';
const [dir,serialized]=process.argv.slice(2),i=JSON.parse(serialized);const db=new Store(dir),principal={queueScope:i.queueScope,receiverId:i.receiverId,runtimeId:i.runtimeId};let reads=0;
const limit=setTimeout(()=>process.exit(80),15000);
try{const result=await operate(db,i,{principal,capability(){throw Error('read-only observer')},mutate(){throw Error('read-only observer')},status(){reads++;process.send({ready:true,pid:process.pid});return new Promise(r=>process.once('message',r));}},policy(),true);
 process.send({result,pid:process.pid,reads});}finally{clearTimeout(limit);db.close();process.disconnect();}
