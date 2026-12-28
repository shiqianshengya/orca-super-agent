import fs from 'node:fs';import {join} from 'node:path';import {Store} from '../../outputs/orca-super-agent/controller.mjs';import {operate} from '../../outputs/orca-super-agent/operation-journal.mjs';import {Peer,sample,policy} from './peer.mjs';
const [dir,phase]=process.argv.slice(2);if(!['before-commit','after-commit'].includes(phase))throw Error('unknown barrier');
const db=new Store(dir),peer=new Peer(dir),realEvent=db.event.bind(db),mutate=peer.mutate.bind(peer);
const stop=()=>{fs.writeFileSync(join(dir,'barrier.json'),JSON.stringify({phase,pid:process.pid}),{flag:'wx',flush:true});process.exit(83)};
db.event=(id,k,v,key)=>{const n=realEvent(id,k,v,key);if(k==='receiver_watermark_v2'&&phase==='before-commit')stop();return n;};
peer.mutate=async(...args)=>{const raw=await mutate(...args);return {...raw,proof:{...raw.proof,revision:9}}};
peer.status=async()=>{if(phase==='after-commit')stop();throw Error('missing before-commit barrier')};
await operate(db,sample(),peer,policy());process.exitCode=2;peer.close();db.close();
