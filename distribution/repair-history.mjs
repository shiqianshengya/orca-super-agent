// Run from a full clone. The acceptance assertions are taken from the working tree.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const source = 'outputs/orca-super-agent';
const originalCases = ['A-009.5','verify cannot','no failed','handoff selects','submission retries','review identity',
  'invalid plan keys','answer retries','only a current','legacy Codex'];
const workerCases = ['status and escalation', 'quota mail cannot', 'quota stop and delayed',
  'quota withdrawal', 'exhausted fallback pools', 'provider rejections bind',
  'provider rejection survives', 'provider rejection yields'];

function replay(revision, testFile, cases) {
  const old = mkdtempSync(join(tmpdir(),'orca-red-'));
  const pattern = '^(' + cases.join('|') + ')';
  try {
    for (const file of execFileSync('git',['ls-tree','-r','--name-only',revision,source],{encoding:'utf8'}).trim().split('\n')) {
      if ((file.endsWith('.mjs') && !file.endsWith('.test.mjs')) || file === source+'/models.example.json')
        writeFileSync(join(old,file.split('/').at(-1)),execFileSync('git',['show',revision+':'+file]));
    }
    // The original historical module has no exported dependents helper.
    let suite = readFileSync(join(source,testFile),'utf8');
    if (revision === 'd0dbe5e') suite = suite.replace('applyDependency, dependents','applyDependency');
    writeFileSync(join(old,testFile),suite);
    for (const [dir, red] of [[old,true],[source,false]]) {
      const result = spawnSync(process.execPath,['--no-warnings','--test','--test-reporter=tap',
        '--test-name-pattern='+pattern,join(dir,testFile)],{encoding:'utf8'});
      const lines = result.stdout.split('\n').filter(s=>/^(not )?ok \d+ - /.test(s) && !s.includes('# SKIP'));
      console.log(red?revision:'candidate',lines);
      assert.equal(lines.length,cases.length);
      for (const name of cases) assert.ok(lines.some(s=>s.startsWith(red?'not ok ':'ok ') && s.includes(' - '+name)));
      if(red) assert.equal(result.stdout.match(/ERR_ASSERTION/g)?.length,cases.length);
      assert.equal(result.status,red?1:0);
    }
  } finally { rmSync(old,{recursive:true,force:true}); }
}

replay('d0dbe5e', 'invariants.test.mjs', originalCases);
replay('b03063a', 'worker-failure.test.mjs', workerCases);
