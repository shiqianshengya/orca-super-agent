export function discover(text,titles){
 const lines=text.split(/\r?\n/),headers=lines.filter(s=>s.startsWith('# Subtest: ')).map(s=>s.slice(11));
 const results=lines.map(s=>s.match(/^(not ok|ok) (\d+) - (.+)$/)).filter(Boolean);
 const counts={};for(const key of ['tests','suites','pass','fail','skipped','cancelled','todo']){const rs=lines.map(s=>s.match(new RegExp('^# '+key+' (\\d+)$'))).filter(Boolean);
   counts[key]=rs.length===1&&lines.filter(l=>l.startsWith('# '+key+' ')).length===1?Number(rs[0][1]):-1;}
 const exactly=(a,b)=>a.length===b.length&&a.every((x,n)=>x===b[n]);
 const plans=lines.filter(l=>/^1\.\.\d+$/.test(l));
 const clean=lines[0]==='TAP version 13'&&lines.filter(l=>/^TAP version(?: |$)/.test(l)).length===1&&results.length===lines.filter(l=>/^(?:not ok|ok)(?: |$)/.test(l)).length&&lines.filter(l=>/^1\.\./.test(l)).length===1&&plans.length===1&&plans[0]==='1..'+titles.length&&counts.suites===0&&exactly(headers,titles)&&exactly(results.map(r=>r[3]),titles)&&results.every((r,n)=>Number(r[2])===n+1)&&
   counts.tests===titles.length&&counts.pass===results.filter(r=>r[1]==='ok').length&&counts.fail===results.filter(r=>r[1]==='not ok').length&&
   counts.skipped===0&&counts.cancelled===0&&counts.todo===0;
 return {headers,titles:results.map(r=>r[3]),counts,exact:clean};
}
