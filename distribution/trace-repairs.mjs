// Full-clone audit. Suite associations are a review index, never a code-coverage claim.
import {execFileSync} from 'node:child_process'
import {readFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const groups=[
  ['6f54d2e 19a2351','mobile/test/shared-relay mobile/test/relay-health supervisor','跨设备隔离、固定地址、断网重试、监督进程互斥'],
  ['7ffe037 83e1d53','worker-failure mobile/test/push-egress distribution/release-proof distribution/packaging','迟到回执、推送信任边界与源清单'],
  ['af23b09 5fb313e','patrol dsh-continuity','只读巡检与每轮告警去重'],
  ['7ba40be 9a23cab dbf0a51 61379c6','dsh-continuity orca-recovery worker-failure','历史通知不跨会话，拒绝与已开始请求不得重放'],
  ['52375bf 5615afe 5bd4b2e 5033d66 f5e96b6 0dfea41','worker-failure acceptance','显式否决、来源、缺项、迟到报告及单次写入'],
  ['f92cfec 73e62db','distribution/packaging distribution/release-proof','构建输入完整性、安装清单与签名人'],
  ['ec428ef','mobile/test/push-egress','订阅和发送时均限制出口'],
  ['3b8e2cb 7cbec4b edfaaf0','dsh-continuity worker-failure','续作窗口、预算、取消与身份'],
  ['929b95c 698a3d9 de88a45','routing-policy study distribution/replay-routing','实验数据与策略绑定、回滚'],
  ['9671c8a ea28a6f 4870f96','nodes site-observations invariants','节点租约、签名与接管'],
  ['9ed2719','mobile/test/approval-guard approvals merge-approval','审批版本及操作目标不可替换'],
  ['55caf98 b1609f9 fe5296e 093fa3a','pilot self-heal collaboration invariants','共享预算、修复隔离、依赖与回执登记'],
  ['e415475 c02d292 ddb15bb','mobile/test/mobile mobile/test/poll-properties mobile/test/notify-audit','配对、移动操作与增量通知'],
  ['f2250de 32d1827 d664289 243137d c844a37','invariants acceptance answer-recovery rework group-progress','事务、闭包、分页、冻结条件与跨入口幂等'],
  ['51fb359 487c910 cef7eda','handoff collaboration orca-recovery','初版交接与工作区身份'],
  ['c2ed7fb 481fa55 684c41d 353604f 2d84b43 cc94d58 40465ae','delivery supervisor mobile/test/delivery','P0 至 P6 所有权、授权、证据与交付'],
]
const log=execFileSync('git',['log','--no-merges','--format=%H','40465ae'],{encoding:'utf8'}).trim().split('\n')
const refs=new Set(),suites=new Set()
for(const [ids,paths,scope] of groups){
  for(const id of ids.split(' ')){
    assert.equal(log.filter(x=>x.startsWith(id)).length,1,id)
    assert(!refs.has(id));refs.add(id)
  }
  const files=paths.split(' ').map(p=>(p.includes('/')?'':'outputs/orca-super-agent/')+p+'.test.mjs')
  for(const file of files){
    assert(existsSync(file) && /\btest\(/.test(readFileSync(file,'utf8')),file)
    suites.add(file)
  }
  console.log(ids,scope,files.join(' '))
}
assert.equal(refs.size,log.length)
console.log(JSON.stringify({nonMergeCommits:log.length,suites:suites.size,through:'40465ae',scope:'index-only'}))
