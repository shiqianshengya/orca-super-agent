import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from './controller.mjs';

test('P0 competing supervisors: stale beats and stale releases never transfer ownership, process exit does', async t => {
  const root = mkdtempSync(join(tmpdir(),'owner-'));
  const db = new Store(root);
  const children = new Set();
  t.after(()=>{for(const p of children)p.kill();db.close();rmSync(root,{recursive:true,force:true,maxRetries:4});});
  const run = (n) => new Promise((resolve,reject)=>{
    const p = spawn(process.execPath,['--no-warnings','--input-type=module','-e',
      `import {Store} from '${new URL('./controller.mjs',import.meta.url)}';
       const db=new Store(process.argv[1]);const won=db.claimWatchdog(process.argv[2]);
       console.log(won?'won':'lost');if(won)setInterval(()=>{},1000);else db.close();`,root,String(n)],
      {windowsHide:true,stdio:['ignore','pipe','pipe']});
    children.add(p);
    p.once('exit',code=>{children.delete(p); if(code)reject(Error('child '+code));});
    p.once('error',reject);
    p.stdout.once('data',b=>resolve(b.toString().trim()==='won'?p:null));
  });
  for(let i=0;i<3;i++){
    const winners=(await Promise.all([run(i*2),run(i*2+1)])).filter(Boolean);
    assert.equal(winners.length,1);
    db.db.exec("UPDATE watchdog_owner SET heartbeat='2000-01-01'");
    db.releaseWatchdog('obsolete');
    assert.equal(db.claimWatchdog('stale'),false);
    assert.equal(db.renewWatchdog('wrong'),false);
    await new Promise(resolve=>{winners[0].once('exit',resolve);winners[0].kill();});
  }
  assert.ok(db.claimWatchdog('last'));
  assert.equal(db.list().length,0);
  assert.equal(db.statement('SELECT count(*) n FROM dispatch_audit').get().n,0);
});
