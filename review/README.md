# Orca Super-Agent 首阶段独立复审

记录日期 2026-12-27，本机 Windows，UTC+8。复审代码提交 `06e8ade81fe8ec60be15f188edd45fe3c48ce33b`，本地分支 `audit/ts-queue`。本阶段从 Git 对象独立克隆，未导入原工作树的未提交差异。没有重新派工、升级已运行的既有服务，未发布到远端。报告和证据单独提交。

## 审查结论

- [基线清单](evidence/baseline.json) 记录了当时 GitHub main 和原本机分支 delivery/controlled-v1 的 HEAD，均为 `06304951b36450c385fc3e887e5cfa614225ce62`。可见 63 个提交，其中 52 个非合并提交。163 份跟踪文件附对象 ID。原工作树有四个已修改文件和一个新测试，均未带入。原工作树后续试验中的 Node 22 失败为 P5 清理临时目录 EBUSY，未算作本阶段通过。
- 两套 Windows 安装的部署标签均为 `trial.local.06304951b364`，各自 33 个运行文件与清单一致，清单摘要相同。手机监督程序指向 `3.1.0-pilot.1`，核对了 5 个主要文件。检查限定在安装文件和原有健康日志，不证明每个进程已热加载相同代码，也不证明设备端缓存、账号或公网使用效果。
- [历史回归矩阵](MATRIX.md) 覆盖 10 个实际修复提交的 37 个测试场景。36 行有旧断言失败、修复提交通过、已部署源码通过、TS 候选通过的四向证据。1 行旧版也通过，仅为对照。没有据此推算缺陷总数。旧回执的扩展输入和主矩阵可能重叠。
- [不变量说明](INVARIANTS.md) 对应 10 个新 SMT 查询，7 个 UNSAT、3 个 SAT。原 25 个查询为 16 个 UNSAT、9 个 SAT。均符合预先声明的结果。证明仅覆盖所列模型，不以有限枚举替代一般性证明。
- [所有权交接复现](evidence/transfer.json) 在已续租、尚未 fork 之间用两个 SQLite 连接和正常释放、领取方法改变主。原版本实际发起一次 fork，新版为零。两个队列都没有工作，不能推断用户线上发生过该交接或重复派工。原实现的迟到回调已有对象相等检查，未证实旧版会误清引用，迁移时保留并增加了测试。

## 首条历史闭环

旧版 `d0dbe5e` 将任务号 A-009.5、版本 3、轮次 3、合法摘要、结果 succeeded 的回执当作缺失。修复提交 `f2250de` 仅在解析入口把这个别名标准化为 success。版本、轮次、任务号、结果和换行方式作笛卡尔积，共 320 个输入。旧版错误 2 个，修复提交、0630495、TS 各 0 个。见 [逐版散列和最小反例](evidence/A-009.5.json)。生成器还复测了 legacy 协议的 600 组输入，旧版本 `7cbec4b` 出错 105 组，`3b8e2cb` 起本次对照均为零。见 [legacy-envelope](evidence/legacy-envelope.json)。

## 代码和模块范围

基线核心运行目录中有 25 个 mjs。现迁移原报告模块，并抽出监督机制为第二个严格类型模块。TypeScript 5.9.3 启用 strict、noUncheckedIndexedAccess、exactOptionalPropertyTypes、noEmitOnError。产物仍在原 ESM 接口运行，打包清单已增加 supervision.mjs。不能将新增模块折算为改完两个原有模块。

| 领域 | 模块 | 结果 |
|---|---|---|
| 协议 | worker-report | [严格 TS 源码](src/worker-report.mts)，测试解析入口、身份、任务问题和旧协议 |
| 生命周期 | agent、controller、新增 supervision | [监督器源码](src/supervision.mts)，仅接入启动和领取，agent、controller 其余逻辑仍为 JS |
| 任务、策略和审批 | task-commands、task-plan、approval-panel-api、approvals、action-policy、delivery、collaboration、handoff | 现有 JS 回归，新增交付并发检查，未迁移 |
| 路由、模型、工具 | router、quota、orca、codex、dsh-continuity、gemini-router、queue-mcp、github-repo、preview | 部分历史复现和 JS 回归，外部接口主要用夹具 |
| 节点与实验 | nodes、self-heal、site-observations、site-handoff、study | 仅现有 JS 回归，未对接外部设备 |
| 桌面与手机 | orca-approval-card、mobile、distribution | 原有 TSX、TS 测试和 JS 模块。实测并发通知落库、程序打包清单，不含本轮发布包签名和真机交付 |

## 复现和证据

在 Windows 完整 Git 副本中，从仓库根运行以下 PowerShell 命令。测试使用临时数据库和任务，模型输入及角色为固定夹具。所有有限枚举顺序固定，无随机输入种子。进程 PID、临时路径、UUID 和操作系统调度由运行时产生，不作可重现种子。故障点由屏障或显式回调顺序控制。日志保留在 work 目录，附 [原日志摘要](evidence/log-hashes.json) 和去本机路径的文本副本。

```powershell
npm.cmd --prefix review ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix mobile ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix review run audit
git diff --exit-code -- outputs/orca-super-agent/worker-report.mjs outputs/orca-super-agent/supervision.mjs
node review/history.mjs
node review/index.mjs
node --no-warnings review/race.mjs
node review/verify.cjs
$env:ORCA_BACKGROUND_LAUNCH='1'
node --no-warnings --test --test-concurrency=4 outputs/orca-super-agent/*.test.mjs mobile/test/*.test.mjs distribution/*.test.mjs review/*.test.mjs
```

| 命令或路径 | 版本和结果 | 日志 |
|---|---|---|
| review 构建与输入矩阵 | Node 26.14.0，编译及重生成差异检查通过 | [构建](evidence/build.txt) |
| 历史源码回放 | 26.14.0，10 组修复提交 | [四向结果](evidence/hist.txt)、[完整记录](evidence/history.json) |
| 完整 Node 测试命令 | Node 22.13.1 和 26.14.0 各 244 通过，0 失败，0 跳过 | [22](evidence/ts-all22.txt)、[26](evidence/ts-all26.txt) |
| 检查后交接 | 两次执行同一对照，基线实际 fork 1，修复后 0 | [修复前](evidence/race-before.txt)、[修复后](evidence/race-after.txt) |
| review/supervision.test.mjs 和 supervisor.test.mjs | 真实子进程、事务故障、进程死亡恢复，迟到事件为夹具 | [监督](evidence/supervision.txt) |
| review/unique.test.mjs | 独立进程争抢和数据库重开 | [并发](evidence/unique-rerun.txt) |
| node distribution/compare-queue.mjs 及 0630495 归档 controller 路径 | 8 个快照、5 次合成派工、48 条事件相同 | [兼容](evidence/parity.txt) |
| Z3 4.15.4 | 原模型与新增模型共 35 个查询 | [证明和反例](evidence/proof.txt) |

失败记录也保留。第一次并发测试夹具将 Node IPC 的第二个句柄参数误作消息内容，提前清理目录造成其他进程报缺模块。[首次失败](evidence/unique.txt) 和重跑分开。初版历史矩阵有缺字段导致的异常及归因不正确的行，见 [初版](evidence/hist-initial.txt)。复核后将中文内容拒绝归到 `7ba40be`，跨进程额度保护回溯到 `5033d66`，两条缺字段用例四组都增加存在性断言。历史记录有具体断言和参数化测试之分。

## 未达项

真实模型端到端单列为 **未运行**。本次未对原队列、账号或模型发请求。真实 CLI 子进程使用空队列与 peer 模式，只验证监督和恢复。未验证模型工具副作用、手机设备推送到达、权限边界的完整性和长期运行可用性。归档只覆盖本仓库可见 Git 历史。没有完整外部缺陷工单、被压缩前分支、匿名对话或全量现场故障资料与提交的一对一关联。未做归因的 42 个非合并提交中包含初始版本、文档、功能和仍需补测的修复，不能据此断言剩下 42 个缺陷。后续应优先补历史通知投影、监督失活、移动重连、审批和打包来源的逐项回放，再迁移队列事务、路由和执行适配层。
