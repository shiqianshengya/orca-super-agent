// Synthetic queue generator. This file deliberately creates no adapter/receiver or remote endpoint.
import assert from 'node:assert/strict';import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {sample} from './peer.mjs';
import {CONTRACT,canonicalHash,validIntent} from '../../outputs/orca-super-agent/contract-v2.mjs';import {mkdirSync} from 'node:fs';
export const result={marker:'one'},digest=canonicalHash;
export function fixture(dir,closed,pins){
 mkdirSync(dir);const db=new Store(dir),scope=db.queueIdentity(),config={dataDir:dir,projectPath:dir,mode:'orca'};
 db.verifyScope(config.projectPath,config.mode);assert(Number.isSafeInteger(closed)&&closed>=0&&Number.isSafeInteger(pins)&&pins>=1);
 const pending=[],known=[];function record(i,step,previous,decision=null){assert(validIntent(i));const id=digest([i.kind,i.dispatchKey]),payload={intent:i,step,prior:previous?digest(previous.payload):null,reason:step==='unknown'?'synthetic-unknown':'',decision};const n=previous?previous.count+1:0;assert.equal(Number(db.event(i.taskId,'receiver_operation_v2',payload,'receiver-operation-v2:'+id+':'+n)),1);return {payload,count:n};}
 function intentOf(id,kind,binding,scope,patch={}){return sample({taskId:id,operationId:'op-'+id,dispatchKey:'op-'+id,launchToken:'token-'+id,...patch},kind,{queueScope:scope,receiverId:'local-peer',runtimeId:'generation-A'},binding,['resource',id]);}
 function completed(i){const p=record(i,'prepared'),a=record(i,'admitted',p),d={state:'applied',requestId:'req-'+i.taskId,receiptId:'receipt-'+i.taskId,revision:1,resultSHA256:digest(result)};record(i,'applied',a,d);return d;}
 db.transaction(()=>{
  for(let x=0;x<closed;x++){const id='closed-'+x;db.put({id,state:'completed'});const i=intentOf(id,'agent.launch',{workspace:id},scope),d=completed(i);if(x===0)known.push({i,d});}
  for(let x=0;x<pins;x++){const id='pending-'+String(x).padStart(4,'0'),kind=x%2===0?'model.route':'repository.create',binding={operationId:'op-'+id,taskId:id,queueScope:scope,runtimeId:'generation-A',receiverId:'local-peer'},i=intentOf(id,kind,binding,scope);
   const pin={contract:CONTRACT,key:i.operationId,[kind==='model.route'?'target':'binding']:binding,contentSHA256:i.contentSHA256,budgetSHA256:i.budgetSHA256};
   db.put({id,state:'needs_input',[kind==='model.route'?'routerIntent':'repositoryIntent']:pin});
   if(x%3===0){record(i,'unknown',record(i,'admitted',record(i,'prepared')));pending.push({state:'unknown',id});}
   else if(x%3===1){completed(i);pending.push({state:'unsettled',id});}
   else pending.push({state:'reserved',id});
  }
 });
 const counts={events:db.statement('SELECT count(*) n FROM events').get().n,tasks:db.statement('SELECT count(*) n FROM tasks').get().n};db.close();return {scope,config,counts,pending,known};
}
