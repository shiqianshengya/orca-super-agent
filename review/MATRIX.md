# 首阶段历史回归矩阵

每行代表一个回归用例。多行可能属于同一根因。通过的对照行不计入已复现项。详细断言、完整 SHA、输入文件指纹和实际结果在 [history.json](evidence/history.json)。另见 [A-009.5 的 320 组输入](evidence/A-009.5.json) 和 [旧回执 600 组输入](evidence/legacy-envelope.json)。

测试从 0630495 提取，四列分别运行父提交、目标提交、0630495、隔离候选。部分旧模块没有导出 dependents，仅在 d0dbe5e 去除该未用导入。对 stopRequest 和 evidence 的访问先检查字段确实存在，四组用相同的新增断言。没有修改原测试文件。未将旧版加载失败、缺少依赖或未匹配测试算作红灯。部分用例是具体故障时序，尚未参数化成一般性质。

| 行 | 断言或性质与代码 | 父提交 | 候选修复 | 修复前 | 修复后 | 已发布 | TS 候选 |
|---|---|---|---|---|---|---|---|
| 1 | [A-009.5: outcome spelling may vary, receipt identity never does](../outputs/orca-super-agent/invariants.test.mjs#L32) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 2 | [verify cannot finish with a pending question or quota evidence](../outputs/orca-super-agent/invariants.test.mjs#L43) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 3 | [no failed or skipped check disappears at the storage boundary](../outputs/orca-super-agent/invariants.test.mjs#L52) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 4 | [handoff selects valid reports before truncation, even after repeated quota failures](../outputs/orca-super-agent/invariants.test.mjs#L69) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 5 | [submission retries preserve exact input and never allow a caller to overwrite another task](../outputs/orca-super-agent/invariants.test.mjs#L80) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 6 | [review identity is canonical across command casing and repeated clicks](../outputs/orca-super-agent/invariants.test.mjs#L97) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 7 | [invalid plan keys cannot be coerced from JSON numbers, booleans or arrays](../outputs/orca-super-agent/invariants.test.mjs#L112) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 8 | [answer retries are idempotent and preserve evidence, worktree and phase](../outputs/orca-super-agent/invariants.test.mjs#L230) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 9 | [only a current launch receipt can be attached across repeated controller restarts](../outputs/orca-super-agent/invariants.test.mjs#L270) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 10 | [legacy Codex round numbers are normalized once, never coerced from nested values](../outputs/orca-super-agent/invariants.test.mjs#L290) | d0dbe5e | f2250de | 断言失败 | 通过 | 通过 | 通过 |
| 11 | [status and escalation bind the quota to the failed turn and reset time](../outputs/orca-super-agent/worker-failure.test.mjs#L89) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 12 | [quota mail cannot cross identities or revive a historical error in ordinary conversation](../outputs/orca-super-agent/worker-failure.test.mjs#L106) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 13 | [quota stop and delayed evidence recover exactly once across concurrent observers and restart](../outputs/orca-super-agent/worker-failure.test.mjs#L128) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 14 | [quota withdrawal rechecks the current chat before stopping a native continuation](../outputs/orca-super-agent/worker-failure.test.mjs#L187) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 15 | [exhausted fallback pools wake at the first eligible reset without spending attempts while waiting](../outputs/orca-super-agent/worker-failure.test.mjs#L202) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 16 | [provider rejection survives restart without quota pause, duplicate work or lost evidence](../outputs/orca-super-agent/worker-failure.test.mjs#L281) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 17 | [provider rejection yields to a verified late report and ignores mismatched sessions](../outputs/orca-super-agent/worker-failure.test.mjs#L314) | b03063a | 0dfea41 | 断言失败 | 通过 | 通过 | 通过 |
| 18 | [provider rejections bind only to the current failed chat even when state is missing](../outputs/orca-super-agent/worker-failure.test.mjs#L253) | 9a23cab | 7ba40be | 断言失败 | 通过 | 通过 | 通过 |
| 19 | [cancel recovery after process death between durable intent and stop](../outputs/orca-super-agent/worker-failure.test.mjs#L599) | 7cbec4b | 3b8e2cb | 断言失败 | 通过 | 通过 | 通过 |
| 20 | [cancel recovery cannot target a changed receipt or settle it from an old stop response](../outputs/orca-super-agent/worker-failure.test.mjs#L653) | 7cbec4b | 3b8e2cb | 断言失败 | 通过 | 通过 | 通过 |
| 21 | [supervised cancellation retries only the same dispatch and accepts an already-stopped receipt](../outputs/orca-super-agent/worker-failure.test.mjs#L683) | 7cbec4b | 3b8e2cb | 断言失败 | 通过 | 通过 | 通过 |
| 22 | [concurrent cancellation observers claim one stop even when the first reply is pending](../outputs/orca-super-agent/worker-failure.test.mjs) | 7cbec4b | 3b8e2cb | 通过，不能归因 | 通过 | 通过 | 通过 |
| 23 | [two Node processes with the same cancel snapshot issue one stop against the original receipt](../outputs/orca-super-agent/worker-failure.test.mjs#L754) | 7cbec4b | 3b8e2cb | 断言失败 | 通过 | 通过 | 通过 |
| 24 | [a direct chat with a pending or admitted continuation cannot reassign a missing report](../outputs/orca-super-agent/worker-failure.test.mjs#L772) | 7cbec4b | 3b8e2cb | 断言失败 | 通过 | 通过 | 通过 |
| 25 | [a session limit is a quota signal on a bound provider status only](../outputs/orca-super-agent/worker-failure.test.mjs#L540) | 7cbec4b | 3b8e2cb | 断言失败 | 通过 | 通过 | 通过 |
| 26 | [legacy quota replay requires a positive flag and no veto, even after reopen](../outputs/orca-super-agent/worker-failure.test.mjs#L447) | 3b8e2cb | f5e96b6 | 断言失败 | 通过 | 通过 | 通过 |
| 27 | [invalid legacy envelopes block both quota and missing-report replays](../outputs/orca-super-agent/worker-failure.test.mjs#L501) | f5e96b6 | 5033d66 | 断言失败 | 通过 | 通过 | 通过 |
| 28 | [cross-process quota observers retain one implementation write through a real database reopen](../outputs/orca-super-agent/worker-failure.test.mjs#L1052) | f5e96b6 | 5033d66 | 断言失败 | 通过 | 通过 | 通过 |
| 29 | [typed Orca receipts cannot turn malformed output or assistant prose into a provider retry](../outputs/orca-super-agent/worker-failure.test.mjs#L794) | 5033d66 | 5bd4b2e | 断言失败 | 通过 | 通过 | 通过 |
| 30 | [a quota flag cannot replay success or a report with work or a question after restart](../outputs/orca-super-agent/worker-failure.test.mjs#L828) | f92cfec | 5615afe | 断言失败 | 通过 | 通过 | 通过 |
| 31 | [a bare legacy report needs a matching retry-safe control-plane failure across restarts](../outputs/orca-super-agent/worker-failure.test.mjs#L858) | 5615afe | 83e1d53 | 断言失败 | 通过 | 通过 | 通过 |
| 32 | [a supervised bare message can only use a matching terminal failure, never an in-flight dispatch](../outputs/orca-super-agent/worker-failure.test.mjs#L903) | 5615afe | 83e1d53 | 断言失败 | 通过 | 通过 | 通过 |
| 33 | [provider vetoes and malformed progress cannot authorize a second write after reopen](../outputs/orca-super-agent/worker-failure.test.mjs#L922) | 45d009f | 7ffe037 | 断言失败 | 通过 | 通过 | 通过 |
| 34 | [Orca must retain explicit no-replay evidence even when a second provider field signals quota](../outputs/orca-super-agent/worker-failure.test.mjs#L951) | 45d009f | 7ffe037 | 断言失败 | 通过 | 通过 | 通过 |
| 35 | [a stopped quota withdrawal cannot outrank a malformed receipt or current refusal](../outputs/orca-super-agent/worker-failure.test.mjs#L986) | 45d009f | 7ffe037 | 断言失败 | 通过 | 通过 | 通过 |
| 36 | [a report that arrives during worker-stop is read before quota reassignment](../outputs/orca-super-agent/worker-failure.test.mjs#L998) | 45d009f | 7ffe037 | 断言失败 | 通过 | 通过 | 通过 |
| 37 | [late quota does not revive a rejected attempt and a clean late report still recovers once](../outputs/orca-super-agent/worker-failure.test.mjs#L1020) | 45d009f | 7ffe037 | 断言失败 | 通过 | 通过 | 通过 |

## 全历史来源

只按本仓库可见历史归因。下表覆盖基线所有非合并提交，包含文档和功能，空缺不等价于存在遗漏 Bug。这里没有将合并提交当作新修复。变更分类参考 [既有审计](../AUDIT.md) 和 [既有模块映射](../distribution/trace-repairs.mjs)，二者均不能替代逐项复现。

| 提交 | 主题 | 本轮红绿证据 |
|---|---|---|
| 0630495 | P7 Validate feedback against both dispatches and roll back on consecutive failures | 未做逐提交归因 |
| 40465ae | P6 Share delivery receipts across cards and consolidate mobile alerts | 未做逐提交归因 |
| cc94d58 | P5 Learn scoped preferences from accepted operator feedback | 未做逐提交归因 |
| 2d84b43 | P4 Bind automatic acceptance and bounded repairs to independent receipts | 未做逐提交归因 |
| 353604f | P3 Wait for eligible providers and fence diagnostic retries | 未做逐提交归因 |
| 684c41d | P2 Resolve routine worker questions against the current receipt | 未做逐提交归因 |
| 481fa55 | P1 Scope delegated decisions to new work and recheck local handoffs | 未做逐提交归因 |
| c2ed7fb | P0 Bind supervisor ownership to the durable queue | 未做逐提交归因 |
| 6f54d2e | Add fixed-domain isolated mobile relay enrollment | 未做逐提交归因 |
| 19a2351 | Recover the mobile control center on a pinned HTTPS host and guard each queue independently | 未做逐提交归因 |
| 7ffe037 | Guard quota recovery and delayed receipts against replay, enforce push storage and pinned bundle policy | 矩阵 33、34、35、36、37 |
| af23b09 | Document the Watchdog patrol and optional same-model fallback without local settings | 未做逐提交归因 |
| 5fb313e | Use a read-only patrol snapshot and verify prior status deliveries when the inbox is formatted | 未做逐提交归因 |
| 7ba40be | Reconcile late Orca handoff receipts and verified journal dumps across turns; stop on localized provider denials | 矩阵 18 |
| 9a23cab | Support explicit same-model quota failover before streaming without relaunching agents | 未做逐提交归因 |
| dbf0a51 | Keep settled cross-chat diagnostic failures in the audit trail and out of subsequent DSH tool transcripts | 未做逐提交归因 |
| 61379c6 | Archive acknowledged historical Orca failure notices only after matching the ACP session and completed turn | 未做逐提交归因 |
| 52375bf | Bind quota acceptance fixtures to pre-execution evidence and make duplicate writes a permanent property test | 未做逐提交归因 |
| 83e1d53 | Fence legacy quota failover with bound pre-execution evidence and verify signed source and release inventory | 矩阵 31、32 |
| 5615afe | Preserve reports with progress under conflicting quota signals and withhold them from routing evidence | 矩阵 30 |
| f92cfec | Load the Windows hash cmdlet explicitly in standalone build and verification paths | 未做逐提交归因 |
| 73e62db | Check installer inputs before loading, compare packaged sources and include the ACP setup tool | 未做逐提交归因 |
| ec428ef | Restrict Web Push to computer-approved HTTPS hosts and validated socket addresses | 未做逐提交归因 |
| 5bd4b2e | Hold malformed typed receipts and distinguish empty output from assistant quota prose | 矩阵 29 |
| 5033d66 | Keep invalid legacy receipts out of both quota and missing-report retries | 矩阵 27、28 |
| f5e96b6 | Review candidate: hold ambiguous legacy quota receipts before implementation replay | 矩阵 26 |
| 3b8e2cb | P2: recover cancellations and continuations by receipt, validate reports and isolate provider signals | 矩阵 19、20、21、23、24、25、legacy-envelope |
| 7cbec4b | P1: scale verified worker output, replan once and stop at the dispatch budget or human takeover | 未做逐提交归因 |
| edfaaf0 | P0: preserve ACP audit history and admit one durable same-dispatch continuation on output limits | 未做逐提交归因 |
| 0dfea41 | Fix quota handoff and preserve Worker receipts on provider rejection | 矩阵 11、12、13、14、15、16、17 |
| 929b95c | Stage 7 · Signed pilot routing, frozen feedback, rollback and legacy queue parity | 未做逐提交归因 |
| 9671c8a | Stage 6 · 只读计算节点、签名心跳、租约及接管核验 | 未做逐提交归因 |
| 9ed2719 | Stage 5 · 手机与桌面双确认、审批范围校验和执行对账 | 未做逐提交归因 |
| 55caf98 | Stage 4 · 共用总任务预算、复核预留与供应商冷却 | 未做逐提交归因 |
| b1609f9 | Stage 3 · 生成修复属性、检索历史反例并接入审批 | 未做逐提交归因 |
| fe5296e | Stage 2 · 按独立目标组队并限制重规划范围 | 未做逐提交归因 |
| 093fa3a | Stage 1 · 派工前持久登记、回执对账与验收条件保护 | 未做逐提交归因 |
| e415475 | Release Orca Super-Agent 2.0.1-audit.1 desktop and mobile preview together | 未做逐提交归因 |
| c02d292 | Document v2.0.0 queue fixes and publish sanitized mobile acceptance evidence | 未做逐提交归因 |
| ddb15bb | Add paired mobile control center for the existing Orca dispatcher and approval queue | 未做逐提交归因 |
| f2250de | Guard Worker receipts and acceptance, batch durable writes and bound queue scans | 矩阵 1、2、3、4、5、6、7、8、9、10、A-009.5 |
| 32d1827 | Consolidate receipt handling and verify queue rollback parity | 未做逐提交归因 |
| d664289 | Paginate approval cards and retest isolated worker throughput | 未做逐提交归因 |
| 243137d | Consolidate task operations and index Orca polling candidates | 未做逐提交归因 |
| 698a3d9 | 阶段 7 · 跨领域策略迁移预登记和对照实验 (#7) | 未做逐提交归因 |
| ea28a6f | Transfer verified task criteria between isolated sites (#6) | 未做逐提交归因 |
| 4870f96 | Ingest signed site observations with operator takeover (#5) | 未做逐提交归因 |
| c844a37 | Benchmark 10 to 100 simulated workers and narrow the dispatch scan (#4) | 未做逐提交归因 |
| de88a45 | 阶段 3 · 只读策略回放与对照评测 (#3) | 未做逐提交归因 |
| 51fb359 | 阶段 2 · Worker 协作与依赖检查 (#2) | 未做逐提交归因 |
| 487c910 | Add versioned evidence handoffs across Orca task entry points (#1) | 未做逐提交归因 |
| cef7eda | Publish Orca Super-agent trial source baseline | 未做逐提交归因 |
