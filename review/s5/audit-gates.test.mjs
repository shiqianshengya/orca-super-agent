import assert from 'node:assert/strict';import test from 'node:test';import {coverage,rebound,expectedHistory} from './audit-gates.mjs';
test('S5 exact inventory rejects deleted, surplus, duplicate, skipped and cancelled controls',()=>{
 const v={titles:['a','b']},s=['# tests 2','# pass 2','# fail 0','# skipped 0','# cancelled 0','# todo 0'],good=v.titles.map(test=>({test,ok:true}));
 assert.deepEqual(coverage(good,s,v),[]);for(const trials of [good.slice(0,1),[...good,good[0]],[...good,{test:'x',ok:true}],[good[0],{test:'b',ok:false}]])assert(coverage(trials,s,v).length);
 assert(coverage(good,s.map(x=>x==='# cancelled 0'?'# cancelled 1':x),v).length);
});
test('S5 historical credit requires the expected first assertion and all three green control lanes',()=>{
 const x=expectedHistory.cases.F11,a=[];a[x.line-1]=x.assertion;const p={outcome:'pass'},b={outcome:'assertion',expectedFrame:'TestContext.first (file:///unit',failure:{operator:x.operator,frame:'TestContext.first (file:///unit:'+x.line+':'+x.column+')'}};
 assert(rebound('F11',a,b,p,p,p));for(const f of [p,{...b,failure:{...b.failure,frame:'other'}},{...b,failure:{...b.failure,operator:'unexpected'}}])assert(!rebound('F11',a,f,p,p,p));
 assert(!rebound('F11',a,b,p,b,p));assert(!rebound('F11',[],b,p,p,p));
});
