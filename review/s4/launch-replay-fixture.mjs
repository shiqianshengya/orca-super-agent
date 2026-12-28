// Only synthetic databases and injected CLI transports.
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Controller,Store} from '../../outputs/orca-super-agent/controller.mjs';
import {issueForLaunch} from '../../outputs/orca-super-agent/execution-fence.mjs';

export function replayAdmission(t,worktreeId){
  const dir=mkdtempSync(join(tmpdir(),'s4-launch-replay-')),store=new Store(dir),peer=new Store(dir);
  const c=new Controller({},store,{});c.start();
  const task=store.create('Synthetic replay proof');
  const intent={operationId:'local-operation',dispatchKey:'local-dispatch',version:1,attempt:1,workerId:'w',worktreeId};
  store.change(task.id,s=>Object.assign(s,{state:'launching',runVersion:1,attempt:1,launchToken:'local-token',workerId:'w',worktreeId}));
  store.statement('INSERT INTO dispatch_audit(task_id,version,attempt,intent) VALUES(?,?,?,?)').run(task.id,1,1,JSON.stringify(intent));
  const current=store.get(task.id),issue=issueForLaunch(store,c.grant,current);
  t.after(()=>{c.close();peer.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:6})});
  return {task:{...current,intent},intent,issue,store,peer,c};
}
