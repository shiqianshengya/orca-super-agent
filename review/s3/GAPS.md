# S3 第一批历史缺口台账

范围：S2 的 42 个未归因提交。逐条核对 Git 改动；16 个选取可离线运行的既有合成测试，使用同一修复提交测试文件，在父、修复、S2、候选四条通道重跑。没有证据的一律保留待核。

- 只当双 Node 均出现父版有效 ERR_ASSERTION、另外三版同一断言通过，才算已归因的**行为差异**。新增能力的对照不等同于已发生过的生产缺陷。
- 5 个提交共 7 个这样的断言。缺导出、初始化错误、未触达断言、父版也绿均不算。
- Node 22 的 cc94d58 / S2 旧夹具退出时发生 Windows EBUSY（after hook），不计通过；Node 26 同通道通过。原始失败保留。
- 日志：work/gaps-22.13.1-hMPN0L 与 work/gaps-26.14.0-2bqJ9i（每通道原始 TAP、测试 SHA-256、真实候选 SHA、42 条文件清单、运行时已记录）。

|提交|核对结果 / 未通过原因|独立红绿断言|
|---|---|---|
|0630495 P7 Validate feedback against both dispatches and roll back on consecutive failures|未获得可归因的父版断言失败（详见原始 TAP）|—|
|40465ae P6 Share delivery receipts across cards and consolidate mobile alerts|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|cc94d58 P5 Learn scoped preferences from accepted operator feedback|未获得可归因的父版断言失败（详见原始 TAP）；22 版另有未验证通道|—|
|2d84b43 P4 Bind automatic acceptance and bounded repairs to independent receipts|双版本逐提交行为差异已验证|P4 independent review drives；P4 same family|
|353604f P3 Wait for eligible providers and fence diagnostic retries|双版本逐提交行为差异已验证|P3 all eligible models cooling；P3 only one environment probe|
|684c41d P2 Resolve routine worker questions against the current receipt|双版本逐提交行为差异已验证|P2 technical answers|
|481fa55 P1 Scope delegated decisions to new work and recheck local handoffs|未获得可归因的父版断言失败（详见原始 TAP）|—|
|c2ed7fb P0 Bind supervisor ownership to the durable queue|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|6f54d2e Add fixed-domain isolated mobile relay enrollment|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|19a2351 Recover the mobile control center on a pinned HTTPS host and guard each queue independently|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|af23b09 Document the Watchdog patrol and optional same-model fallback without local settings|仅文档/测试，不认定运行修复|—|
|5fb313e Use a read-only patrol snapshot and verify prior status deliveries when the inbox is formatted|未获得可归因的父版断言失败（详见原始 TAP）|—|
|9a23cab Support explicit same-model quota failover before streaming without relaunching agents|双版本逐提交行为差异已验证|an explicit pool failure|
|dbf0a51 Keep settled cross-chat diagnostic failures in the audit trail and out of subsequent DSH tool transcripts|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|61379c6 Archive acknowledged historical Orca failure notices only after matching the ACP session and completed turn|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|52375bf Bind quota acceptance fixtures to pre-execution evidence and make duplicate writes a permanent property test|仅文档/测试，不认定运行修复|—|
|f92cfec Load the Windows hash cmdlet explicitly in standalone build and verification paths|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|73e62db Check installer inputs before loading, compare packaged sources and include the ACP setup tool|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|ec428ef Restrict Web Push to computer-approved HTTPS hosts and validated socket addresses|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|7cbec4b P1: scale verified worker output, replan once and stop at the dispatch budget or human takeover|未获得可归因的父版断言失败（详见原始 TAP）|—|
|edfaaf0 P0: preserve ACP audit history and admit one durable same-dispatch continuation on output limits|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|929b95c Stage 7 · Signed pilot routing, frozen feedback, rollback and legacy queue parity|未获得可归因的父版断言失败（详见原始 TAP）|—|
|9671c8a Stage 6 · 只读计算节点、签名心跳、租约及接管核验|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|9ed2719 Stage 5 · 手机与桌面双确认、审批范围校验和执行对账|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|55caf98 Stage 4 · 共用总任务预算、复核预留与供应商冷却|未获得可归因的父版断言失败（详见原始 TAP）|—|
|b1609f9 Stage 3 · 生成修复属性、检索历史反例并接入审批|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|fe5296e Stage 2 · 按独立目标组队并限制重规划范围|未获得可归因的父版断言失败（详见原始 TAP）|—|
|093fa3a Stage 1 · 派工前持久登记、回执对账与验收条件保护|双版本逐提交行为差异已验证|dispatch intent is durable|
|e415475 Release Orca Super-Agent 2.0.1-audit.1 desktop and mobile preview together|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|c02d292 Document v2.0.0 queue fixes and publish sanitized mobile acceptance evidence|仅文档/测试，不认定运行修复|—|
|ddb15bb Add paired mobile control center for the existing Orca dispatcher and approval queue|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|32d1827 Consolidate receipt handling and verify queue rollback parity|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|d664289 Paginate approval cards and retest isolated worker throughput|未获得可归因的父版断言失败（详见原始 TAP）|—|
|243137d Consolidate task operations and index Orca polling candidates|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|698a3d9 阶段 7 · 跨领域策略迁移预登记和对照实验 (#7)|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|ea28a6f Transfer verified task criteria between isolated sites (#6)|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|4870f96 Ingest signed site observations with operator takeover (#5)|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|c844a37 Benchmark 10 to 100 simulated workers and narrow the dispatch scan (#4)|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|de88a45 阶段 3 · 只读策略回放与对照评测 (#3)|未获得可归因的父版断言失败（详见原始 TAP）|—|
|51fb359 阶段 2 · Worker 协作与依赖检查 (#2)|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|487c910 Add versioned evidence handoffs across Orca task entry points (#1)|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|
|cef7eda Publish Orca Super-agent trial source baseline|有运行或工具变更，缺合适的独立因果夹具，仍待核|—|

补验 feb1d1c：扩大到 22 个历史提交（原 16 + 6），强制三条绿通道进程 exit 0；仍只有 5 个提交的 7 个固定红绿断言。余项多为父版本没有模块/接口，不能认定已定位缺陷。保存 work/gaps-22.13.1-K125hX、work/gaps-26.14.0-p52D6u。
