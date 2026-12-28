import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
const here=import.meta.dirname
const git=(...args)=>execFileSync('git',args,{cwd:here,encoding:'utf8'}).trim()
const {trace}=JSON.parse(readFileSync(join(here,'evidence/history.json')))
const first=JSON.parse(readFileSync(join(here,'evidence/first-replay/history.json'))).trace
const origin=JSON.parse(readFileSync(join(here,'../evidence/history.json'))).trace
const map=new Map()
const catalog=readFileSync(join(here,'../../distribution/trace-repairs.mjs'),'utf8')
for(const [,ids,paths,scope] of catalog.matchAll(/\['([a-f0-9 ]+)','([^']+)','([^']+)'\]/g)){
  for(const id of ids.split(' '))map.set(id,{paths,scope})
}
map.set('0630495',{paths:'delivery routing-policy review/unique',scope:'P7 反馈证据配对、失败去重与回滚'})
const rows=trace.map((r,i)=>{
  const valid=r.beforeEvidence.outcome==='assertion'
  assert.equal(r.name,origin[i].name)
  assert.equal(r.fix,origin[i].fix)
  assert.equal(r.before,git('rev-parse',r.fix+'^'))
  for(const k of ['fix','baseline','TS'])assert.equal(r[k+'Evidence'].outcome,'pass')
  assert.equal(r.beforeEvidence.outcome,origin[i].beforeEvidence.outcome)
  const path='../../outputs/orca-super-agent/'+r.suite+'.test.mjs'
  const line=readFileSync(join(here,path),'utf8').split('\n').findIndex(t=>t.includes(r.name))+1
  assert(line,r.name)
  const label='R'+String(i+1).padStart(2,'0')
  return {...r,label,path,line,valid,firstParent:first[i].beforeEvidence.outcome}
})
const positive=rows.filter(r=>r.valid),control=rows.filter(r=>!r.valid)
assert.equal(positive.length,36)
assert.deepEqual(control.map(r=>r.label),['R22'])
assert.equal(rows[22].firstParent,'pass')
const list=selector=>git('log',selector,'--format=%H %s','0630495').split('\n').map(entry=>{
  const hash=entry.slice(0,40),title=entry.slice(41)
  const matches=positive.filter(r=>r.fix===hash).map(r=>r.label)
  const modules=map.get(hash.slice(0,7))
  if(selector==='--no-merges')assert(modules,entry)
  return {hash,title,matches,...modules}
})
const commits=list('--no-merges'),merges=list('--merges')
const missing=commits.filter(c=>!c.matches.length)
assert.equal(commits.length,52);assert.equal(missing.length,42)
const tables=group=>['|编号|回归断言及源码|父提交 → 修复|原样父版 / 本轮父版|修复 / 0630495 / S2|',
  '|---|---|---|---|---|',...group.map(r=>'|'+r.label+'|['+r.name.replaceAll('|','∣')+']('+r.path+'#L'+r.line+')|'+r.before.slice(0,7)+' → '+r.fix.slice(0,7)+'|'+r.firstParent+' / '+r.beforeEvidence.outcome+'|pass / pass / pass|')].join('\n')
const lines=['# 第二阶段历史缺陷与回归索引','',
  '范围为 0630495 的 52 个非合并提交及 11 个合并提交。对应的 10 个修复提交有红绿证据，42 个仅有审查线索。提交数、回归用例数、独立根因数不可互换。',
  '','## 有效回归 36 行','',tables(positive),'','## 对照 1 行，未计入有效回归','',tables(control),'',
  '原样父版列为本阶段首次复跑，35 行红灯。R23 首阶段旧版出现 2 次 stop，本轮首次只出现 1 次。旧版在 inspect 之前即可 stop，因此仅在 inspect 处同步并不能保证读取同一快照。为 3b8e2cb 四条通道的临时副本统一加入读取后屏障，R23 复现 2 次，修复、0630495 与 S2 均为 1 次。R22 仍是对照。测试文件原件和业务断言未改。沿用首阶段的缺字段断言和一次旧导入兼容处理，具体见 [脚本](../history.mjs)。',
  '','[首次结果](evidence/first-replay/history.json) · [四通道及输入哈希](evidence/history.json) · [TAP 记录](evidence/history-tap.zip)。固定用例和故障时序不是普遍证明。仅第一阶段已独立参数化的 A-009.5 与 legacy-envelope 保留原扩展证据，不额外计行。其余条目没有逐项完成通用属性化。','',
  '## 全部非合并提交和缺口','',
  '模块为 distribution/trace-repairs.mjs 索引加 P7。路径省略核心目录和 .test.mjs。未归因表示缺逐提交红绿验证，不能据提交标题认定都是 Bug。','',
  '|提交与标题|涉及模块和性质|有效编号或缺口|','|---|---|---|',
  ...commits.map(c=>'|'+c.hash.slice(0,7)+' '+c.title.replaceAll('|','∣')+'|'+c.scope+' '+c.paths+'|'+(c.matches.join('、')||'未归因')+'|'),
  '','## 未逐项验证合并冲突的提交','',...merges.map(c=>'- '+c.hash.slice(0,7)+' '+c.title),'',
  '## 后续审计分支，单列','',
  '- 06e8ade 的领票交接和迟到事件见首阶段 transfer.json 与 supervision.test.mjs。73d22c7 仅归档证据。',
  '- S2 的失权、应答丢失及建仓双写另见本阶段专项结果。未计入上述历史 36 行。没有获取外部工单、私有会话或线上数据。']
writeFileSync(join(here,'MATRIX.md'),lines.join('\n')+'\n')
writeFileSync(join(here,'evidence/index.json'),JSON.stringify({rows,commits,merges},null,2)+'\n')
console.log({red:positive.length,control:control.length,unattributed:missing.length,merges:merges.length})
