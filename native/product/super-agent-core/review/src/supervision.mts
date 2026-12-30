// Generated runtime. Edit review/src/supervision.mts, then run npm --prefix review run build.
import type {ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import type {StatementSync} from 'node:sqlite';

interface Db {
  statement(sql:string):StatementSync;
}
interface SupervisorStore extends Db {
  transaction<T>(commit:()=>T):T;
  renewWatchdog(owner:string):boolean;
  controller():{pid:number}|undefined;
  event(task:null,kind:string,data:object):number|bigint;
}

export class SupervisorChild {
  #current:ChildProcess|undefined;
  get current(){return this.#current;}

  // The second check, fork, ticket and audit share one BEGIN IMMEDIATE.
  // The child cannot claim anything until this transaction commits.
  restart(store:SupervisorStore,owner:string,alive:(row:{pid:number}|undefined)=>boolean,
          launch:(ticket:string)=>ChildProcess,report:(error:Error)=>void):boolean {
    if(this.#current)return false;
    return store.transaction(()=>{
      if(!store.renewWatchdog(owner))return false;
      const current=store.controller();
      if(alive(current))return false;
      const ticket=randomUUID();
      const child=launch(ticket);
      this.#current=child;
      const retire=()=>{if(this.#current===child)this.#current=undefined;};
      child.once('exit',retire);
      child.on('error',error=>{
        if(!child.pid)retire();
        report(error);
      });
      if(!child.pid)return false;
      store.statement('INSERT OR REPLACE INTO watchdog_ticket(singleton,owner,parent,child,nonce) VALUES(1,?,?,?,?)')
        .run(owner,process.pid,child.pid,ticket);
      store.event(null,'controller_restart_requested',{previousPid:current?.pid??null,pid:child.pid});
      return true;
    });
  }
}

// The transaction that acquires the controller also consumes this one-use ticket.
export function consumeTicket(db:Db,nonce:string):void {
  const result=db.statement(`DELETE FROM watchdog_ticket WHERE singleton=1 AND nonce=? AND child=? AND parent=?
    AND EXISTS(SELECT 1 FROM watchdog_owner w WHERE w.owner=watchdog_ticket.owner AND w.pid=watchdog_ticket.parent)`)
    .run(nonce,process.pid,process.ppid);
  if(result.changes!==1)throw Error('Stale or invalid supervisor launch ticket');
}
