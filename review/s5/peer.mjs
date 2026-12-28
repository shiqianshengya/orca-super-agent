// Self-contained test receiver. Its SQLite file and effect history are independent
// of the controller. It never invokes a real CLI, provider or outbound transport.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {canonicalHash,canonical,bytesHash,validIntent,CONTRACT,intent} from '../../outputs/orca-super-agent/contract-v2.mjs';

export const principal=Object.freeze({receiverId:'local-peer',runtimeId:'generation-A',queueScope:'synthetic-queue-A'});
export const subject=Object.freeze({taskId:'A-001',runVersion:1,attempt:1,launchToken:'token-A',operationId:'operation-A',dispatchKey:'dispatch-A',grantSHA256:canonicalHash('grant-A'),budgetSHA256:canonicalHash('budget-A')});
export const target={repo:'repo-A',worktree:'tree-A',run:'run-A',worker:'worker-A'};
export const resource=['repo-A','tree-A'];
export const fingerprint={argumentsSHA256:canonicalHash(['worker','start']),contentSHA256:bytesHash('synthetic input'),contextSHA256:canonicalHash(['context'])};
export const sample=(patch={},kind='worker.start',pin=principal,scope=target,res=resource)=>intent(pin,{...subject,...patch},kind,scope,res,fingerprint);
export const allow=i=>({protocol:CONTRACT,receiverId:i.receiverId,runtimeId:i.runtimeId,queueScope:i.queueScope,kind:i.kind,targetSHA256:i.targetSHA256,conditional:true,durableKey:true,operationStatus:true});
export const policy=(patch={})=>({current:()=>true,observer:()=>true,validate:r=>r?.marker==='one',...patch});
export class Peer {
  constructor(dir,pin=principal){
    this.principal={...pin};
    this.runtime=pin.runtimeId;this.scope=pin.queueScope;this.receiver=pin.receiverId;
    this.db=new DatabaseSync(join(dir,'synthetic-receiver.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS calls(seq INTEGER PRIMARY KEY,op TEXT,key TEXT);
      CREATE TABLE IF NOT EXISTS history(op TEXT PRIMARY KEY,body TEXT,receipt TEXT);
      CREATE TABLE IF NOT EXISTS effects(op TEXT PRIMARY KEY,result TEXT);`);
    this.makeResult=()=>({marker:'one'});
    this.readCount=0;
  }
  close(){this.db.close()}
  count(){return this.db.prepare('SELECT count(*) n FROM effects').get().n}
  calls(){return this.db.prepare('SELECT op,key FROM calls ORDER BY seq').all().map(x=>({...x}))}
  async capability(i){return allow(i)}
  matches(i){
    return validIntent(i)&&i.runtimeId===this.runtime&&i.queueScope===this.scope&&i.receiverId===this.receiver;
  }
  async status(i){
    this.readCount++;
    if(!this.matches(i))return null;
    const stored=this.db.prepare('SELECT * FROM history WHERE op=?').get(i.dispatchKey);
    if(!stored||stored.body!==canonical(i))return null;
    return JSON.parse(stored.receipt);
  }
  async mutate(i,retryId,transport){
    const op=i.dispatchKey;
    this.db.prepare('INSERT INTO calls(op,key) VALUES(?,?)').run(op,retryId??null);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.before?.(i,transport);
      if(!this.matches(i)||this.revoked||this.rejectTarget&&i.targetSHA256!==this.rejectTarget)throw Error('condition');
      const stored=this.db.prepare('SELECT * FROM history WHERE op=?').get(op);
      const prior=stored&&JSON.parse(stored.receipt);
      if(stored&&stored.body!==canonical(i))throw Error('digest conflict');
      if(prior?.proof.state==='applied'){
        this.db.exec('COMMIT');return prior;
      }
      if((prior&&retryId!==prior.proof.requestId)||(!prior&&retryId!==undefined))throw Error('wrong retry key');
      const requestId='receipt-'+op;
      const base={intent:i,requestId,revision:prior?2:1};
      let reply;
      if(this.rejectFirst&&!prior)reply={proof:{...base,state:'not-started',executionStarted:false,retrySafe:true,objectExists:false,effects:0}};
      else{
        const result=this.makeResult(i,requestId,transport);
        this.db.prepare('INSERT INTO effects VALUES(?,?)').run(op,canonical(result));
        reply={proof:{...base,state:'applied',receiptId:'proof-'+op,effects:1,resultSHA256:canonicalHash(result)},result};
      }
      this.db.prepare('INSERT OR REPLACE INTO history VALUES(?,?,?)').run(op,canonical(i),JSON.stringify(reply));
      this.beforeCommit?.(reply);
      this.db.exec('COMMIT');
      this.afterCommit?.(reply);
      return reply;
    }catch(e){try{this.db.exec('ROLLBACK')}catch{}throw e}
  }
}
