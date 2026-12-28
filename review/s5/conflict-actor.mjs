import fs from'node:fs';import{join}from'node:path';import{Controller,Store}from'../../outputs/orca-super-agent/controller.mjs';import{operate}from'../../outputs/orca-super-agent/operation-journal.mjs';import{authorized}from'../../outputs/orca-super-agent/execution-fence.mjs';import{Peer,policy}from'./peer.mjs';
const [dir,mode,json,config]=process.argv.slice(2),i=JSON.parse(json),db=new Store(dir),pin={receiverId:i.receiverId,runtimeId:i.runtimeId,queueScope:i.queueScope},peer=new Peer(dir,pin);
const marker=details=>fs.writeFileSync(join(dir,'conflict-marker.json'),JSON.stringify({pid:process.pid,mode,...details}),{flag:'wx',flush:true});if(!['successor','refusal-before-commit','refusal-after-commit'].includes(mode))throw Error('bad phase');
if(mode==='successor'){const c=new Controller(JSON.parse(config),db,{contract:'local-only'});c.start();try{
 if(!authorized(db,c.grant))throw Error('successor has no genuine current controller grant');
 const r=await operate(db,i,peer,policy({current:()=>false,observer:()=>authorized(db,c.grant)}),true);if(r.state!=='refused')throw Error('not a current refusal');marker({owner:c.grant,result:r,writes:peer.count(),calls:peer.calls()});}finally{c.close();}}
else{
 let captured=false,depth=0;const realEvent=db.event.bind(db),tx=db.transaction.bind(db);
 db.event=(id,k,v,key)=>{const out=realEvent(id,k,v,key);if(k==='receiver_operation_v2'&&v.step==='refused'){captured=true;if(mode==='refusal-before-commit'){marker({boundary:'after refusal INSERT, before outer COMMIT',requestId:v.origin.requestId,revision:v.origin.revision});process.exit(84);}}return out;};
 db.transaction=fn=>{let res;depth++;try{res=tx(fn);}finally{depth--;}if(captured&&depth===0&&mode==='refusal-after-commit'){marker({boundary:'outer COMMIT returned'});process.exit(84);}return res;};
 await operate(db,i,peer,policy(),true);throw Error('refusal barrier not reached');
}
peer.close();db.close();
