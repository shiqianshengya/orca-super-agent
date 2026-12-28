import {execFileSync,spawnSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {join,sep} from 'node:path'
import {tmpdir} from 'node:os'
import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
const cwd=join(import.meta.dirname,'../..')
const ev=process.env.S3_HISTORY_EVIDENCE
if(!ev || !ev.startsWith(join(cwd,'work')+sep))throw Error('evidence must be under work')
const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trimEnd()
const core='outputs/orca-super-agent'
const trace=[]
for(const [fix,suite,patterns] of [
 ['f2250de','invariants',['A-009.5','verify cannot','no failed','handoff selects','submission retries','review identity','invalid plan keys','answer retries','only a current','legacy Codex']],
 ['0dfea41','worker-failure',['status and escalation','quota mail cannot','quota stop and delayed','quota withdrawal','exhausted fallback pools','provider rejection survives','provider rejection yields']],
 ['7ba40be','worker-failure',['provider rejections bind']],
 ['3b8e2cb','worker-failure',['cancel recovery after process death','cancel recovery cannot target','supervised cancellation retries','concurrent cancellation observers','two Node processes with the same cancel','a direct chat with a pending','a session limit is a quota']],
 ['f5e96b6','worker-failure',['legacy quota replay requires']],
 ['5033d66','worker-failure',['invalid legacy envelopes','cross-process quota observers']],
 ['5bd4b2e','worker-failure',['typed Orca receipts']],
 ['5615afe','worker-failure',['a quota flag cannot replay']],
 ['83e1d53','worker-failure',['a bare legacy report','a supervised bare message']],
 ['7ffe037','worker-failure',['provider vetoes','Orca must retain','a stopped quota withdrawal','a report that arrives during worker-stop','late quota does not']]
]){
 const original=git('show','0630495:'+core+'/'+suite+'.test.mjs')
 const rows=patterns.map(pattern=>({pattern,suite,fix:git('rev-parse',fix),before:git('rev-parse',fix+'^')}))
 for(const ref of ['before','fix','baseline','TS']){
   const dir=mkdtempSync(join(tmpdir(),'orca-reg-'))
   const sha=({before:rows[0].before,fix:rows[0].fix,baseline:'0630495'})[ref]
   try{
    if(sha){
      const file=join(dir,'historical.tar')
      git('archive','-o',file,sha,core)
      execFileSync('tar.exe',['-xf',file,'-C',dir])
    }
    const source=join(sha?dir:cwd,core,suite+'.test.mjs')
    const body0=ref==='before'&&suite==='invariants'?original.replace('applyDependency, dependents','applyDependency'):original
    // Add explicit existence assertions to the temporary copies on ALL FOUR lanes.
    // The old fixture dereferenced an absent result before reaching its assertion.
    let body=body0.replace('assert.ok(pending.stopRequest.retryAt > Date.now());',
      "assert.ok(pending.stopRequest, 'missing stopRequest');assert.ok(pending.stopRequest.retryAt > Date.now());")
      .replace('assert.equal(reopened.get(id).evidence.summary, report.summary);',
        "assert.ok(reopened.get(id).evidence, 'missing evidence');assert.equal(reopened.get(id).evidence.summary, report.summary);")
    // R23: the historical code can stop before inspect(). Gate both processes directly
    // after reading the snapshot, identically on all four lanes. No assertion is changed.
    if(process.argv.includes('--s2')&&fix==='3b8e2cb'){
      const needle='    await controller.observe(task);'
      assert.equal(body.split(needle).length,2)
      body=body.replace(needle,`    writeFileSync(dir + '/snapshot-' + lane, '1');
    const limit = Date.now() + 10000;
    while (!existsSync(dir + '/snapshot-' + (1 - lane))) {
      if (Date.now() > limit) throw Error('missing peer snapshot');
      await delay(10);
    }
`+needle)
    }
    if(!sha){
      assert.equal(readFileSync(source,'utf8').replaceAll('\r\n','\n').trimEnd(),body0)
      const fs=await import('node:fs')
      fs.cpSync(join(cwd,core),join(dir,core),{recursive:true,filter:f=>!f.endsWith('.test.mjs')})
    }
    const runner=join(dir,core,suite+'.test.mjs')
    writeFileSync(runner,body+'\n')
    const result=spawnSync(process.execPath,['--no-warnings','--test','--test-reporter=tap',
      '--test-name-pattern=^('+patterns.join('|')+')',runner],{cwd,timeout:90000})
    assert(!result.error,result.error?.message)
    writeFileSync(join(ev,'history-'+fix+'-'+ref+'.stdout.raw'),result.stdout);writeFileSync(join(ev,'history-'+fix+'-'+ref+'.stderr.raw'),result.stderr);
    const tap=new TextDecoder('utf-8',{fatal:true}).decode(result.stdout).replaceAll('\\','/').replaceAll(dir.replaceAll('\\','/'),'<temp>').replaceAll(cwd.replaceAll('\\','/'),'<source>')
    if(process.argv.includes('--s2'))writeFileSync(join(ev,'history-'+fix+'-'+ref+'.tap'),tap)
    const pieces=tap.split(/(?=^# Subtest: )/m)
    const hash=createHash('sha256').update(body).digest('hex')
    for(const row of rows){
      const record=pieces.find(piece=>piece.startsWith('# Subtest: '+row.pattern))??''
      const name=record.split('\n')[0]?.slice(11)
      if(name)row.name=name
      const outcome=/^ok \d+ - /m.test(record)&&!record.includes('# SKIP')?'pass':
        /^not ok \d+ - /m.test(record)&&record.includes('ERR_ASSERTION')?'assertion':'unverified'
      row[ref+'Evidence']={outcome,hash,exit:result.status,...(outcome==='assertion'&&{line:record.match(/location: .+?\.mjs:(\d+)/)?.[1],
        operator:record.match(/operator: '([^']+)'/)?.[1],excerpt:record.slice(record.indexOf('error: '),record.indexOf('error: ')+220)})}
    }
    console.log(fix,suite,ref,result.status,rows.map(r=>r[ref+'Evidence'].outcome).join(','))
   }finally{rmSync(dir,{recursive:true,force:true,maxRetries:8})}
 }
 trace.push(...rows)
}
writeFileSync(join(ev,'history.json'),JSON.stringify({node:process.version,seed:'fixed test tables',trace},null,2)+'\n')
for(const row of trace){
  for(const k of ['fix','baseline','TS'])assert.equal(row[k+'Evidence'].exit,0,row.name+' '+k+' process exit');
  assert.deepEqual(['fix','baseline','TS'].map(k=>row[k+'Evidence'].outcome),['pass','pass','pass'],row.name)
  if(row.pattern==='concurrent cancellation observers')assert.equal(row.beforeEvidence.outcome,'pass')
  else assert.equal(row.beforeEvidence.outcome,'assertion',row.name)
}
