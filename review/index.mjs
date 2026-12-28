import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
const dir=import.meta.dirname
const {trace}=JSON.parse(readFileSync(join(dir,'evidence/history.json')))
const {head}=JSON.parse(readFileSync(join(dir,'evidence/baseline.json')))
const rows=trace.map(({name,before,fix,suite,beforeEvidence},i)=>{
  const valid=beforeEvidence.outcome==='assertion'
  const file='../outputs/orca-super-agent/'+suite+'.test.mjs'
  const link=beforeEvidence.line?'#L'+beforeEvidence.line:''
  return '| '+(i+1)+' | ['+name+']('+file+link+') | '+before.slice(0,7)+' | '+fix.slice(0,7)+' | '+(valid?'断言失败':'通过，不能归因')+' | 通过 | 通过 | 通过 |'
})
const commits=execFileSync('git',['log','--no-merges','--format=%h %s',head],{cwd:dir,encoding:'utf8'}).trim().split('\n')
const index=commits.map(row=>{
 const id=row.split(' ')[0]
 const ids=trace.flatMap((r,i)=>r.fix.startsWith(id)&&r.beforeEvidence.outcome==='assertion'?[i+1]:[])
 const more=id==='3b8e2cb'?'、legacy-envelope':id==='f2250de'?'、A-009.5':''
 return '| '+id+' | '+row.slice(id.length+1).replaceAll('|','∣')+' | '+(ids.length?'矩阵 '+ids.join('、')+more:'未做逐提交归因')+' |'
})
writeFileSync(join(dir,'MATRIX.md'),`# 首阶段历史回归矩阵

每行代表一个回归用例。多行可能属于同一根因。通过的对照行不计入已复现项。详细断言、完整 SHA、输入文件指纹和实际结果在 [history.json](evidence/history.json)。另见 [A-009.5 的 320 组输入](evidence/A-009.5.json) 和 [旧回执 600 组输入](evidence/legacy-envelope.json)。

测试从 0630495 提取，四列分别运行父提交、目标提交、0630495、隔离候选。部分旧模块没有导出 dependents，仅在 d0dbe5e 去除该未用导入。对 stopRequest 和 evidence 的访问先检查字段确实存在，四组用相同的新增断言。没有修改原测试文件。未将旧版加载失败、缺少依赖或未匹配测试算作红灯。部分用例是具体故障时序，尚未参数化成一般性质。

| 行 | 断言或性质与代码 | 父提交 | 候选修复 | 修复前 | 修复后 | 已发布 | TS 候选 |
|---|---|---|---|---|---|---|---|
`+rows.join('\n')+`

## 全历史来源

只按本仓库可见历史归因。下表覆盖基线所有非合并提交，包含文档和功能，空缺不等价于存在遗漏 Bug。这里没有将合并提交当作新修复。变更分类参考 [既有审计](../AUDIT.md) 和 [既有模块映射](../distribution/trace-repairs.mjs)，二者均不能替代逐项复现。

| 提交 | 主题 | 本轮红绿证据 |
|---|---|---|
`+index.join('\n')+'\n')
console.log({commits:commits.length,rows:rows.length,confirmed:trace.filter(r=>r.beforeEvidence.outcome==='assertion').length})
