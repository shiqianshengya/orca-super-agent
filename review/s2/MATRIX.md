# 第二阶段历史缺陷与回归索引

范围为 0630495 的 52 个非合并提交及 11 个合并提交。对应的 10 个修复提交有红绿证据，42 个仅有审查线索。提交数、回归用例数、独立根因数不可互换。

## 有效回归 36 行

|编号|回归断言及源码|父提交 → 修复|原样父版 / 本轮父版|修复 / 0630495 / S2|
|---|---|---|---|---|
|R01|[A-009.5: outcome spelling may vary, receipt identity never does](../../outputs/orca-super-agent/invariants.test.mjs#L32)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R02|[verify cannot finish with a pending question or quota evidence](../../outputs/orca-super-agent/invariants.test.mjs#L43)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R03|[no failed or skipped check disappears at the storage boundary](../../outputs/orca-super-agent/invariants.test.mjs#L52)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R04|[handoff selects valid reports before truncation, even after repeated quota failures](../../outputs/orca-super-agent/invariants.test.mjs#L69)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R05|[submission retries preserve exact input and never allow a caller to overwrite another task](../../outputs/orca-super-agent/invariants.test.mjs#L80)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R06|[review identity is canonical across command casing and repeated clicks](../../outputs/orca-super-agent/invariants.test.mjs#L97)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R07|[invalid plan keys cannot be coerced from JSON numbers, booleans or arrays](../../outputs/orca-super-agent/invariants.test.mjs#L112)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R08|[answer retries are idempotent and preserve evidence, worktree and phase](../../outputs/orca-super-agent/invariants.test.mjs#L230)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R09|[only a current launch receipt can be attached across repeated controller restarts](../../outputs/orca-super-agent/invariants.test.mjs#L270)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R10|[legacy Codex round numbers are normalized once, never coerced from nested values](../../outputs/orca-super-agent/invariants.test.mjs#L290)|d0dbe5e → f2250de|assertion / assertion|pass / pass / pass|
|R11|[status and escalation bind the quota to the failed turn and reset time](../../outputs/orca-super-agent/worker-failure.test.mjs#L89)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R12|[quota mail cannot cross identities or revive a historical error in ordinary conversation](../../outputs/orca-super-agent/worker-failure.test.mjs#L106)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R13|[quota stop and delayed evidence recover exactly once across concurrent observers and restart](../../outputs/orca-super-agent/worker-failure.test.mjs#L128)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R14|[quota withdrawal rechecks the current chat before stopping a native continuation](../../outputs/orca-super-agent/worker-failure.test.mjs#L187)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R15|[exhausted fallback pools wake at the first eligible reset without spending attempts while waiting](../../outputs/orca-super-agent/worker-failure.test.mjs#L202)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R16|[provider rejection survives restart without quota pause, duplicate work or lost evidence](../../outputs/orca-super-agent/worker-failure.test.mjs#L281)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R17|[provider rejection yields to a verified late report and ignores mismatched sessions](../../outputs/orca-super-agent/worker-failure.test.mjs#L314)|b03063a → 0dfea41|assertion / assertion|pass / pass / pass|
|R18|[provider rejections bind only to the current failed chat even when state is missing](../../outputs/orca-super-agent/worker-failure.test.mjs#L253)|9a23cab → 7ba40be|assertion / assertion|pass / pass / pass|
|R19|[cancel recovery after process death between durable intent and stop](../../outputs/orca-super-agent/worker-failure.test.mjs#L599)|7cbec4b → 3b8e2cb|assertion / assertion|pass / pass / pass|
|R20|[cancel recovery cannot target a changed receipt or settle it from an old stop response](../../outputs/orca-super-agent/worker-failure.test.mjs#L653)|7cbec4b → 3b8e2cb|assertion / assertion|pass / pass / pass|
|R21|[supervised cancellation retries only the same dispatch and accepts an already-stopped receipt](../../outputs/orca-super-agent/worker-failure.test.mjs#L683)|7cbec4b → 3b8e2cb|assertion / assertion|pass / pass / pass|
|R23|[two Node processes with the same cancel snapshot issue one stop against the original receipt](../../outputs/orca-super-agent/worker-failure.test.mjs#L754)|7cbec4b → 3b8e2cb|pass / assertion|pass / pass / pass|
|R24|[a direct chat with a pending or admitted continuation cannot reassign a missing report](../../outputs/orca-super-agent/worker-failure.test.mjs#L772)|7cbec4b → 3b8e2cb|assertion / assertion|pass / pass / pass|
|R25|[a session limit is a quota signal on a bound provider status only](../../outputs/orca-super-agent/worker-failure.test.mjs#L540)|7cbec4b → 3b8e2cb|assertion / assertion|pass / pass / pass|
|R26|[legacy quota replay requires a positive flag and no veto, even after reopen](../../outputs/orca-super-agent/worker-failure.test.mjs#L447)|3b8e2cb → f5e96b6|assertion / assertion|pass / pass / pass|
|R27|[invalid legacy envelopes block both quota and missing-report replays](../../outputs/orca-super-agent/worker-failure.test.mjs#L501)|f5e96b6 → 5033d66|assertion / assertion|pass / pass / pass|
|R28|[cross-process quota observers retain one implementation write through a real database reopen](../../outputs/orca-super-agent/worker-failure.test.mjs#L1052)|f5e96b6 → 5033d66|assertion / assertion|pass / pass / pass|
|R29|[typed Orca receipts cannot turn malformed output or assistant prose into a provider retry](../../outputs/orca-super-agent/worker-failure.test.mjs#L794)|5033d66 → 5bd4b2e|assertion / assertion|pass / pass / pass|
|R30|[a quota flag cannot replay success or a report with work or a question after restart](../../outputs/orca-super-agent/worker-failure.test.mjs#L828)|f92cfec → 5615afe|assertion / assertion|pass / pass / pass|
|R31|[a bare legacy report needs a matching retry-safe control-plane failure across restarts](../../outputs/orca-super-agent/worker-failure.test.mjs#L858)|5615afe → 83e1d53|assertion / assertion|pass / pass / pass|
|R32|[a supervised bare message can only use a matching terminal failure, never an in-flight dispatch](../../outputs/orca-super-agent/worker-failure.test.mjs#L903)|5615afe → 83e1d53|assertion / assertion|pass / pass / pass|
|R33|[provider vetoes and malformed progress cannot authorize a second write after reopen](../../outputs/orca-super-agent/worker-failure.test.mjs#L922)|45d009f → 7ffe037|assertion / assertion|pass / pass / pass|
|R34|[Orca must retain explicit no-replay evidence even when a second provider field signals quota](../../outputs/orca-super-agent/worker-failure.test.mjs#L951)|45d009f → 7ffe037|assertion / assertion|pass / pass / pass|
|R35|[a stopped quota withdrawal cannot outrank a malformed receipt or current refusal](../../outputs/orca-super-agent/worker-failure.test.mjs#L986)|45d009f → 7ffe037|assertion / assertion|pass / pass / pass|
|R36|[a report that arrives during worker-stop is read before quota reassignment](../../outputs/orca-super-agent/worker-failure.test.mjs#L998)|45d009f → 7ffe037|assertion / assertion|pass / pass / pass|
|R37|[late quota does not revive a rejected attempt and a clean late report still recovers once](../../outputs/orca-super-agent/worker-failure.test.mjs#L1020)|45d009f → 7ffe037|assertion / assertion|pass / pass / pass|

## 对照 1 行，未计入有效回归

|编号|回归断言及源码|父提交 → 修复|原样父版 / 本轮父版|修复 / 0630495 / S2|
|---|---|---|---|---|
|R22|[concurrent cancellation observers claim one stop even when the first reply is pending](../../outputs/orca-super-agent/worker-failure.test.mjs#L707)|7cbec4b → 3b8e2cb|pass / pass|pass / pass / pass|

原样父版列为本阶段首次复跑，35 行红灯。R23 首阶段旧版出现 2 次 stop，本轮首次只出现 1 次。旧版在 inspect 之前即可 stop，因此仅在 inspect 处同步并不能保证读取同一快照。为 3b8e2cb 四条通道的临时副本统一加入读取后屏障，R23 复现 2 次，修复、0630495 与 S2 均为 1 次。R22 仍是对照。测试文件原件和业务断言未改。沿用首阶段的缺字段断言和一次旧导入兼容处理，具体见 [脚本](../history.mjs)。

[首次结果](evidence/first-replay/history.json) · [四通道及输入哈希](evidence/history.json) · [TAP 记录](evidence/history-tap.zip)。固定用例和故障时序不是普遍证明。仅第一阶段已独立参数化的 A-009.5 与 legacy-envelope 保留原扩展证据，不额外计行。其余条目没有逐项完成通用属性化。

## 全部非合并提交和缺口

模块为 distribution/trace-repairs.mjs 索引加 P7。路径省略核心目录和 .test.mjs。未归因表示缺逐提交红绿验证，不能据提交标题认定都是 Bug。

|提交与标题|涉及模块和性质|有效编号或缺口|
|---|---|---|
|0630495 P7 Validate feedback against both dispatches and roll back on consecutive failures|P7 反馈证据配对、失败去重与回滚 delivery routing-policy review/unique|未归因|
|40465ae P6 Share delivery receipts across cards and consolidate mobile alerts|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|cc94d58 P5 Learn scoped preferences from accepted operator feedback|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|2d84b43 P4 Bind automatic acceptance and bounded repairs to independent receipts|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|353604f P3 Wait for eligible providers and fence diagnostic retries|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|684c41d P2 Resolve routine worker questions against the current receipt|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|481fa55 P1 Scope delegated decisions to new work and recheck local handoffs|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|c2ed7fb P0 Bind supervisor ownership to the durable queue|P0 至 P6 所有权、授权、证据与交付 delivery supervisor mobile/test/delivery|未归因|
|6f54d2e Add fixed-domain isolated mobile relay enrollment|跨设备隔离、固定地址、断网重试、监督进程互斥 mobile/test/shared-relay mobile/test/relay-health supervisor|未归因|
|19a2351 Recover the mobile control center on a pinned HTTPS host and guard each queue independently|跨设备隔离、固定地址、断网重试、监督进程互斥 mobile/test/shared-relay mobile/test/relay-health supervisor|未归因|
|7ffe037 Guard quota recovery and delayed receipts against replay, enforce push storage and pinned bundle policy|迟到回执、推送信任边界与源清单 worker-failure mobile/test/push-egress distribution/release-proof distribution/packaging|R33、R34、R35、R36、R37|
|af23b09 Document the Watchdog patrol and optional same-model fallback without local settings|只读巡检与每轮告警去重 patrol dsh-continuity|未归因|
|5fb313e Use a read-only patrol snapshot and verify prior status deliveries when the inbox is formatted|只读巡检与每轮告警去重 patrol dsh-continuity|未归因|
|7ba40be Reconcile late Orca handoff receipts and verified journal dumps across turns; stop on localized provider denials|历史通知不跨会话，拒绝与已开始请求不得重放 dsh-continuity orca-recovery worker-failure|R18|
|9a23cab Support explicit same-model quota failover before streaming without relaunching agents|历史通知不跨会话，拒绝与已开始请求不得重放 dsh-continuity orca-recovery worker-failure|未归因|
|dbf0a51 Keep settled cross-chat diagnostic failures in the audit trail and out of subsequent DSH tool transcripts|历史通知不跨会话，拒绝与已开始请求不得重放 dsh-continuity orca-recovery worker-failure|未归因|
|61379c6 Archive acknowledged historical Orca failure notices only after matching the ACP session and completed turn|历史通知不跨会话，拒绝与已开始请求不得重放 dsh-continuity orca-recovery worker-failure|未归因|
|52375bf Bind quota acceptance fixtures to pre-execution evidence and make duplicate writes a permanent property test|显式否决、来源、缺项、迟到报告及单次写入 worker-failure acceptance|未归因|
|83e1d53 Fence legacy quota failover with bound pre-execution evidence and verify signed source and release inventory|迟到回执、推送信任边界与源清单 worker-failure mobile/test/push-egress distribution/release-proof distribution/packaging|R31、R32|
|5615afe Preserve reports with progress under conflicting quota signals and withhold them from routing evidence|显式否决、来源、缺项、迟到报告及单次写入 worker-failure acceptance|R30|
|f92cfec Load the Windows hash cmdlet explicitly in standalone build and verification paths|构建输入完整性、安装清单与签名人 distribution/packaging distribution/release-proof|未归因|
|73e62db Check installer inputs before loading, compare packaged sources and include the ACP setup tool|构建输入完整性、安装清单与签名人 distribution/packaging distribution/release-proof|未归因|
|ec428ef Restrict Web Push to computer-approved HTTPS hosts and validated socket addresses|订阅和发送时均限制出口 mobile/test/push-egress|未归因|
|5bd4b2e Hold malformed typed receipts and distinguish empty output from assistant quota prose|显式否决、来源、缺项、迟到报告及单次写入 worker-failure acceptance|R29|
|5033d66 Keep invalid legacy receipts out of both quota and missing-report retries|显式否决、来源、缺项、迟到报告及单次写入 worker-failure acceptance|R27、R28|
|f5e96b6 Review candidate: hold ambiguous legacy quota receipts before implementation replay|显式否决、来源、缺项、迟到报告及单次写入 worker-failure acceptance|R26|
|3b8e2cb P2: recover cancellations and continuations by receipt, validate reports and isolate provider signals|续作窗口、预算、取消与身份 dsh-continuity worker-failure|R19、R20、R21、R23、R24、R25|
|7cbec4b P1: scale verified worker output, replan once and stop at the dispatch budget or human takeover|续作窗口、预算、取消与身份 dsh-continuity worker-failure|未归因|
|edfaaf0 P0: preserve ACP audit history and admit one durable same-dispatch continuation on output limits|续作窗口、预算、取消与身份 dsh-continuity worker-failure|未归因|
|0dfea41 Fix quota handoff and preserve Worker receipts on provider rejection|显式否决、来源、缺项、迟到报告及单次写入 worker-failure acceptance|R11、R12、R13、R14、R15、R16、R17|
|929b95c Stage 7 · Signed pilot routing, frozen feedback, rollback and legacy queue parity|实验数据与策略绑定、回滚 routing-policy study distribution/replay-routing|未归因|
|9671c8a Stage 6 · 只读计算节点、签名心跳、租约及接管核验|节点租约、签名与接管 nodes site-observations invariants|未归因|
|9ed2719 Stage 5 · 手机与桌面双确认、审批范围校验和执行对账|审批版本及操作目标不可替换 mobile/test/approval-guard approvals merge-approval|未归因|
|55caf98 Stage 4 · 共用总任务预算、复核预留与供应商冷却|共享预算、修复隔离、依赖与回执登记 pilot self-heal collaboration invariants|未归因|
|b1609f9 Stage 3 · 生成修复属性、检索历史反例并接入审批|共享预算、修复隔离、依赖与回执登记 pilot self-heal collaboration invariants|未归因|
|fe5296e Stage 2 · 按独立目标组队并限制重规划范围|共享预算、修复隔离、依赖与回执登记 pilot self-heal collaboration invariants|未归因|
|093fa3a Stage 1 · 派工前持久登记、回执对账与验收条件保护|共享预算、修复隔离、依赖与回执登记 pilot self-heal collaboration invariants|未归因|
|e415475 Release Orca Super-Agent 2.0.1-audit.1 desktop and mobile preview together|配对、移动操作与增量通知 mobile/test/mobile mobile/test/poll-properties mobile/test/notify-audit|未归因|
|c02d292 Document v2.0.0 queue fixes and publish sanitized mobile acceptance evidence|配对、移动操作与增量通知 mobile/test/mobile mobile/test/poll-properties mobile/test/notify-audit|未归因|
|ddb15bb Add paired mobile control center for the existing Orca dispatcher and approval queue|配对、移动操作与增量通知 mobile/test/mobile mobile/test/poll-properties mobile/test/notify-audit|未归因|
|f2250de Guard Worker receipts and acceptance, batch durable writes and bound queue scans|事务、闭包、分页、冻结条件与跨入口幂等 invariants acceptance answer-recovery rework group-progress|R01、R02、R03、R04、R05、R06、R07、R08、R09、R10|
|32d1827 Consolidate receipt handling and verify queue rollback parity|事务、闭包、分页、冻结条件与跨入口幂等 invariants acceptance answer-recovery rework group-progress|未归因|
|d664289 Paginate approval cards and retest isolated worker throughput|事务、闭包、分页、冻结条件与跨入口幂等 invariants acceptance answer-recovery rework group-progress|未归因|
|243137d Consolidate task operations and index Orca polling candidates|事务、闭包、分页、冻结条件与跨入口幂等 invariants acceptance answer-recovery rework group-progress|未归因|
|698a3d9 阶段 7 · 跨领域策略迁移预登记和对照实验 (#7)|实验数据与策略绑定、回滚 routing-policy study distribution/replay-routing|未归因|
|ea28a6f Transfer verified task criteria between isolated sites (#6)|节点租约、签名与接管 nodes site-observations invariants|未归因|
|4870f96 Ingest signed site observations with operator takeover (#5)|节点租约、签名与接管 nodes site-observations invariants|未归因|
|c844a37 Benchmark 10 to 100 simulated workers and narrow the dispatch scan (#4)|事务、闭包、分页、冻结条件与跨入口幂等 invariants acceptance answer-recovery rework group-progress|未归因|
|de88a45 阶段 3 · 只读策略回放与对照评测 (#3)|实验数据与策略绑定、回滚 routing-policy study distribution/replay-routing|未归因|
|51fb359 阶段 2 · Worker 协作与依赖检查 (#2)|初版交接与工作区身份 handoff collaboration orca-recovery|未归因|
|487c910 Add versioned evidence handoffs across Orca task entry points (#1)|初版交接与工作区身份 handoff collaboration orca-recovery|未归因|
|cef7eda Publish Orca Super-agent trial source baseline|初版交接与工作区身份 handoff collaboration orca-recovery|未归因|

## 未逐项验证合并冲突的提交

- d833881 Merge #19: prevent Worker replays and verify push and installation inputs
- 45d009f Merge #18: Watchdog read-only patrol and reliable dispatcher recovery
- ee3bc5f Merge pull request #17: 修复 Worker 额度改派与服务拒绝后的回执恢复
- b03063a Merge pull request #16 from shiqianshengya/pilot/07-evolution
- 9abd9a9 Merge pull request #15 from shiqianshengya/pilot/06-nodes
- 953a0e0 Merge pull request #14 from shiqianshengya/pilot/05-approvals
- dffab06 Merge pull request #13 from shiqianshengya/pilot/04-budget
- c19d7fc Merge pull request #12 from shiqianshengya/pilot/03-repair
- e4fe744 Merge pull request #11 from shiqianshengya/pilot/02-teams
- cc79db7 Merge pull request #10 from shiqianshengya/pilot/01-recovery
- d0dbe5e Merge pull request #8 from shiqianshengya/optimize/runtime-consolidation

## 后续审计分支，单列

- 06e8ade 的领票交接和迟到事件见首阶段 transfer.json 与 supervision.test.mjs。73d22c7 仅归档证据。
- S2 的失权、应答丢失及建仓双写另见本阶段专项结果。未计入上述历史 36 行。没有获取外部工单、私有会话或线上数据。
