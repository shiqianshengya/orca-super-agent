import {readFileSync} from 'node:fs';
const json=f=>JSON.parse(readFileSync(new URL(f,import.meta.url),'utf8'));
export const catalog=json('./acceptance-inventory.json');
export const expectedHistory=json('./historical-oracles.json');
export function coverage(results,tapSummary,inventory=catalog){
  const errors=[], names=new Set(inventory.titles), seen=new Set;
  if(names.size!==inventory.titles.length||!names.size)errors.push('invalid expected names');
  for(const r of results){
    if(!names.has(r.test)||seen.has(r.test)||!r.ok)errors.push('unexpected, duplicate, negative or missing assertion: '+r.test);
    seen.add(r.test);
  }
  for(const n of names)if(!seen.has(n))errors.push('missing S5 '+n);
  for(const [k,n] of Object.entries({tests:names.size,pass:names.size,fail:0,skipped:0,cancelled:0,todo:0}))
    if(tapSummary.filter(s=>s==='# '+k+' '+n).length!==1)errors.push('S5 summary '+k);
  return errors;
}
export function rebound(id,source,before,fix,reference,current){
  const x=expectedHistory.cases[id];if(!x||before?.outcome!=='assertion'||[fix,reference,current].some(v=>v?.outcome!=='pass'))return false;
  return source[x.line-1]?.trim()===x.assertion && before.failure?.operator===x.operator &&
    before.failure?.frame===before.expectedFrame+':'+x.line+':'+x.column+')';
}

export function historicalSampleMatches(oracle,actual){
  return Boolean(oracle&&actual&&oracle.actual===actual.actual&&oracle.expected===actual.expected&&oracle.detailSHA256===actual.detailSHA256);
}
