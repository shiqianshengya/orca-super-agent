// Run from a full clone. The acceptance assertions are taken from the working tree.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const old = mkdtempSync(join(tmpdir(),'orca-red-'));
const source = 'outputs/orca-super-agent';
const cases = ['A-009.5','verify cannot','no failed','handoff selects','submission retries','review identity',
  'invalid plan keys','answer retries','only a current','legacy Codex'];
const pattern = '^(' + cases.join('|') + ')';
try {
  for (const file of execFileSync('git',['ls-tree','-r','--name-only','d0dbe5e',source],{encoding:'utf8'}).trim().split('\n')) {
    if (file.endsWith('.mjs') && !file.endsWith('.test.mjs'))
      writeFileSync(join(old,file.split('/').at(-1)),execFileSync('git',['show','d0dbe5e:'+file]));
  }
  // The older module has no exported dependents helper. None of these cases uses it.
  const suite = readFileSync(join(source,'invariants.test.mjs'),'utf8').replace('applyDependency, dependents','applyDependency');
  writeFileSync(join(old,'invariants.test.mjs'),suite);
  for (const [dir, red] of [[old,true],[source,false]]) {
    const result = spawnSync(process.execPath,['--no-warnings','--test','--test-reporter=tap',
      '--test-name-pattern='+pattern,join(dir,'invariants.test.mjs')],{encoding:'utf8'});
    const lines = result.stdout.split('\n').filter(s=>/^(not )?ok \d+ - /.test(s) && !s.includes('# SKIP'));
    console.log(red?'d0dbe5e':'candidate',lines);
    assert.equal(lines.length,cases.length);
    for (const name of cases) assert.ok(lines.some(s=>s.startsWith(red?'not ok ':'ok ') && s.includes(' - '+name)));
    if(red) assert.equal(result.stdout.match(/ERR_ASSERTION/g)?.length,cases.length);
    assert.equal(result.status,red?1:0);
  }
} finally { rmSync(old,{recursive:true,force:true}); }
