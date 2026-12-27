# 自主交付分阶段验证

从 6f54d2e 开始，每次以独立的临时目录与数据库运行。测试中的合成任务、进程故障和模型替身各自只证明其覆盖的路径。每阶段测试日志留在隔离工作树 work/<阶段>.log。形式化检查使用 NODE_PATH 指向含 z3-solver 的 node_modules 后执行 node distribution/check-invariants.cjs。模型只验证给定假设。

## P0 Bind supervisor ownership to the durable queue

Windows 实际启动多个监督进程，先终止隔离总控，再终止隔离 Watchdog。两次恢复均通过，维护暂停有效，任务与派工回执均为零。另做三轮双进程争抢、心跳过期和死亡接管，223 项通过。P66 验证写事务串行时的互斥，并给出仅看心跳会误判的反例。此试验不含真实模型或挂死且仍持有进程的强杀。

运行 `node --no-warnings --test --test-concurrency=4 outputs/orca-super-agent/*.test.mjs mobile/test/*.test.mjs distribution/*.test.mjs` 和 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File distribution/check-guard.ps1`。

## P1 Scope delegated decisions to new work and recheck local handoffs

14 项通过，含 128 个边界组合和真实隔离 Git worktree。外部项目、旧任务和不明回执不进入委托。交接要求本地策略文件、明确允许的项目规则、有效审批保护和原有提交核验。执行前撤销授权不会创建分支。生产部署、建仓、凭证和合并等已有审批约束保持。

运行 `node --no-warnings --test outputs/orca-super-agent/delivery.test.mjs outputs/orca-super-agent/approvals.test.mjs outputs/orca-super-agent/action-policy.test.mjs distribution/packaging.test.mjs`。

## P2 Resolve routine worker questions against the current receipt

15 项通过。隔离控制器接收合成阻塞报告，重开 SQLite 后按同一工作区恢复，重复问题只答一次。10 类越权组合没有自动答复。仅对界面、布局、测试和实现选择下达固定指导，避免把 Worker 原文变成授权。真实模型能否按指导完成仍需另验。

运行 `node --no-warnings --test outputs/orca-super-agent/delivery.test.mjs outputs/orca-super-agent/approvals.test.mjs outputs/orca-super-agent/action-policy.test.mjs distribution/packaging.test.mjs`。

## P3 Wait for eligible providers and fence diagnostic retries

53 项通过。初次派工遇到全部合资格模型冷却时保存恢复时间，重开数据库不抢跑。原工作区缺依赖只允许一次只读核对，凭据缺失和无报告实现均未重派。包括跨进程回执、额度及取消回归。执行器使用本地夹具，未改变上游模型限制。

运行 `node --no-warnings --test outputs/orca-super-agent/delivery.test.mjs outputs/orca-super-agent/approvals.test.mjs outputs/orca-super-agent/action-policy.test.mjs distribution/packaging.test.mjs outputs/orca-super-agent/worker-failure.test.mjs`。

## P4 Bind automatic acceptance and bounded repairs to independent receipts

57 项通过。控制器配合合成报告复现失败、修正、重开数据库、跨家族复核通过。工作区与 C1 保持不变。同家族、运行时切换、缺项、反复失败均未放行。验收依据仍是 Worker 提供的证据与原有校验器，未证明其每一条描述在现实中为真。

运行 `node --no-warnings --test outputs/orca-super-agent/delivery.test.mjs outputs/orca-super-agent/approvals.test.mjs outputs/orca-super-agent/action-policy.test.mjs distribution/packaging.test.mjs outputs/orca-super-agent/routing.test.mjs outputs/orca-super-agent/rework.test.mjs outputs/orca-super-agent/acceptance.test.mjs`。

## P5 Learn scoped preferences from accepted operator feedback

23 项通过。补充或返工可单独写一行「项目偏好：抽屉导航」「项目偏好：紧凑导航」「项目偏好：清除导航偏好」，另有主题和测试顺序选项。仅在独立复核和用户最终验收均通过后记录。跨库重开、撤销偏好、重复点击、未授权文本和不同项目均已覆盖。策略 memory=false 可停用。不会执行历史文本中的命令。

运行 `node --no-warnings --test outputs/orca-super-agent/delivery.test.mjs outputs/orca-super-agent/approvals.test.mjs outputs/orca-super-agent/action-policy.test.mjs distribution/packaging.test.mjs outputs/orca-super-agent/handoff.test.mjs outputs/orca-super-agent/answer-recovery.test.mjs`。

## P6 Share delivery receipts across cards and consolidate mobile alerts

56 项通过。手机通过配对后的本地 HTTP 读取同一份根任务交付清单。工作进行中合并消息，收尾时区分已通过和部分交付，系统故障通告仍可见。Chromium 与 WebKit 浏览器 4 项通过，含 320 像素宽。Orca 验收卡原有 5 项通过。未在鸿蒙或 iOS 真机上运行。

运行 `node --no-warnings --test outputs/orca-super-agent/delivery.test.mjs outputs/orca-super-agent/approvals.test.mjs outputs/orca-super-agent/action-policy.test.mjs distribution/packaging.test.mjs mobile/test/*.test.mjs`、`node --test mobile/test/browser.mjs` 和 `orca plugin test outputs/orca-approval-card --json`。

## P7 Validate feedback against both dispatches and roll back on consecutive failures

Node 26.14.0 与 22.13.1 各 235 项通过，零跳过。16 种四轮结果序列与两组各 64 种回执扰动验证失败计数、重复回放、隔离策略和恢复。沿用已有策略，影子模式只观察，不自动升级到启用状态。策略已启用时仅接受同一策略版本和验收指纹的复核反馈，通过一次会打断连续失败计数。真实 DSH 子进程和本地模型、Orca 接口夹具共 32 条 PASS 日志，包含进程崩溃、恢复和当前拒绝直传到 ACP。在已准入和请求发送中的不确定窗口，保留证据并停止，未重发。未测真实在线模型和服务商拒绝的最终聊天画面。

已用 `node distribution/repair-history.mjs` 在对应旧版本重现 18 项失败并在候选版验证通过。用 `node distribution/compare-queue.mjs <6f54d2e 的 controller.mjs>` 比对 8 个快照、5 次派工、48 条事件，结果相同。再跑 Windows 双进程故障注入，恢复总控和监督进程，无合成派工。执行 `node distribution/trace-repairs.mjs` 从初版到 P6 索引 51 个非合并提交和 32 个测试文件。索引包括功能和文档提交，不能用提交数代替故障数。已知故障性质、条件和来源见 AUDIT.md、trace-repairs.mjs 与分阶段用例。未穷尽未记录的历史缺陷。

形式化范围详见 distribution/invariants.smt2，含连续失败、通知游标、预算、拓扑、交付状态、身份、回滚等局部模型以及反例。未证明整个实现与模型等价，未证明外部系统在无幂等回执时恰好执行一次。用户环境里的账号、原有任务、模型额度、远程设备不作为隔离测试材料。

运行 `node --no-warnings --test --test-concurrency=4 outputs/orca-super-agent/*.test.mjs mobile/test/*.test.mjs distribution/*.test.mjs`、`powershell.exe -NoProfile -ExecutionPolicy Bypass -File distribution/check-guard.ps1`、`node distribution/check-acp.mjs <DSH lib/bin.js>`。
