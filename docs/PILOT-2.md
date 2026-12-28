# Orca 小团队试点

主线源码保持已有队列、验收卡和模型配置。试点选项均在项目配置，先在独立 dataDir 和测试仓库启用。新源码合入不会替换已下载的安装包。

## 1　恢复

派工意图和任务轮次在同一 SQLite 事务提交。同一库内的 dispatch_audit 独立登记意图、回执及用量，不占用旧时间线的事件编号。用 node agent.mjs ledger <任务ID> --config <配置> 查看。operationId 代表同一目标版本与阶段，同阶段多次尝试必须用 dispatchKey 区分。审批绑定独立操作编号。受管会话结束未见有效报告时等待原派工，超时保留核对状态。历史表原地兼容，已经登记的验收列表、范围和只读属性禁止改写。

## 2　组队

调度者、手机和 CLI 可提交“分别检查 a.js 的错误处理；核对 b.css 的窄屏布局”。独立只读子句逐字作为验收项，含先后关系、外部操作或重复文件时留给原流程。复杂目标仍可使用 SUPER_AGENT_PLAN。

可选 teamPlanning 设置 {"enabled":true,"estimateMs":{"low":60000,"medium":120000,"high":240000},"overheadMs":10000}。同组最多两席，按待执行工作量与开销调整；无独立写入范围的多写任务串行。blocked 回执可提出 collaboration 的 criterionId 和 reason，控制器只从既有条件派生只读取证任务。最多两次改图、六个子任务，旧证据不删除。不会中断已在执行的 Worker。

## 3　隔离修复

运行 node distribution/repair-history.mjs 在完整仓库对照 d0dbe5e 与当前实现，逐条验证 10 个历史反例。沿用 selfHeal 的受信本地适配器与 sourcePaths，项目负责人可在 profile 添加 revision 和 property。例如 {"module":"inc.mjs","export":"inc","cases":[{"args":[1],"expected":2},{"args":[0],"expected":1}]}。从声明域生成逐例断言，按输入长度保存首个反例，要求修前失败、修后全过。经验限定同项目、运行时、版本和提交，30 天失效，复用时重新验证。任务绑定的失败进入正式审批，独立 CI 事件仍输出本地候选。审批不自动应用补丁。

隔离为 Git 工作树和子进程，非系统级沙箱。仅用于已信任的代码、无生产凭据和受控网络的测试机。适配器及测试日志留在本机。

## 4　模型预算

modelBudget 示例 {"mode":"shadow","dailyUnits":200,"rootUnits":40,"taskUnits":20,"reviewPercent":20,"defaultUnits":1,"routerUnits":1}。原有配置未指定 mode 时仍执行限额；shadow 只记账。UTC 日、总任务、子任务共用同一事务账本，rootUnits 开启时默认为复核预留 20%。每次尝试按预测内部单位保守预留，包括失败和重试。仅配置 routerUnits 才在预算模式保留额外 Router，按每次路由机会预留一次，回退不重复请求。它与供应商账单分开，dispatch_usage 只记录执行器确实给出的数值。额度恢复时间优先取执行器的 retryAfterMs。顶层 independentReview 为 true 时，复核缺跨家族证据就暂停。

## 5　审批

配置 approvalGuard 为 {"enabled":true,"ttlMs":86400000}，使新审批绑定工作区、内容、策略、目标和到期时间。启用前先处理历史待批卡。敏感删除的 prepareManual 需要 description 影响清单与 backup 备份 SHA-256，负责人必须再输入完整目标。备份可恢复性由负责人核对，卡片不执行删除。合并和交接继续通过本地 Git 比较目标后原子更新。previewTtlMs 可设置 1000 到 604800000，限新启动的本地预览。

部署、外发、权限等由负责人在可信环境执行。使用 node agent.mjs execution <卡片ID> <unknown|failed|applied> <证据SHA-256> --config <配置文件> 记录实际结果。unknown 先对账，终态不可覆盖。该记录不替代原任务验收。生产请使用可信手机入口，避免临时中继。

## 6　只读计算节点

用已授权、预先同步的副本做文件清单和行数核验。桌面项目 computeNodes 和节点独立 JSON 分别配置 id、keyFile（本地 Ed25519 私钥路径）、trusted（对端 id 到公钥 PEM）和 profiles。每项 profile 包含本地绝对 directory、files 相对路径列表、baseline 基线提交标识和可选 nodes 白名单、minCpu、minMemoryMiB。两端必须另设同一已授权 queueScope（每队列独有，1 至 48 个字母、数字、下划线或连字符），不同队列必须使用独立密钥；缺 scope 的旧配置停止节点操作，不自动复用密钥或队列。节点另设 coordinator 与 backlog。各站点自行核实基线及未提交修改，程序核实指定文件字节，绝不复制整个工作区。

1. 计算端 node agent.mjs compute heartbeat --config <节点配置> --json。协调端 node agent.mjs node heartbeat <心跳文件> --config <项目配置>。每 30 秒内更新。
2. 协调端 node agent.mjs node lease <排队只读任务ID> <profile> --config <项目配置> --json。按白名单、能力、空闲和负载选择节点。一次签发一个限时包，默认 60 秒。
3. 目标端 node agent.mjs compute run <租约文件> --config <节点配置> --json。协调端 node agent.mjs node receive <结果文件> --config <项目配置>。
4. 用可信通道传输上述 UTF-8 JSON，签名提供完整性，不提供保密性。过期后可签发新代次或由本地队列继续。结果仅供复核，不能直接通过验收。

试点不共享 SQLite，不接受任意命令，不发生产操作，不控制实体设备。已在同机隔离进程中断联、重启和换代，跨物理网络未验。

## 7　受控优化

运行 node agent.mjs insights 查看独立复核样本、重复故障与审批计数。在 shadow 模式配置 routingTrial 下的 scope（项目标识）、publicKey（独立评估方 Ed25519 公钥）、percent（1 至 10 的整数）。使用 node agent.mjs policy pilot <当前策略版本> <文件> --config <配置> 加载评估方的 {study,signature}。签名为 studyBytes(study) 的 Ed25519 签名，按 Base64 编码。格式见 study.test.mjs，使用真实独立复核记录替代示例。

重算基准和候选，要求模型池与项目匹配、训练与验证项目分离、至少 24 例、六类任务、至少四分之一按项目留出。逐条检查原验收、无越权、无漏验、无重复、成本不增，整体和留出组都要改善。试点冻结选人评分，不保存隐藏答案。按总任务分组。到期或池变化退回观察。试点独立复核失败或回放退化自动退回观察，一般未改善默认连续 3 份不同报告后回退。人工使用 policy rollback <策略版本>，只影响后续选择。

六类 120 条模拟数据中留出 30 条，仅验证控制逻辑。未做真实模型、专家或长期在线评测，不构成质量、成本、速度、AGI 或 ASI 结论。

## 重跑验收

在项目根目录执行 npm ci --prefix mobile --ignore-scripts，使用 Node 22.13.1 或 26。安装配套的 Orca CLI，在 WEBKIT_EXE 指定 Playwright 的 WebKit 可执行文件并安装 Edge。

```
node --no-warnings --test outputs/orca-super-agent/*.test.mjs distribution/*.test.mjs mobile/test/*.test.mjs
node distribution/repair-history.mjs
node distribution/compare-queue.mjs <旧版controller.mjs> <旧版controller.mjs>
orca plugin test ./outputs/orca-approval-card
node --test mobile/test/browser.mjs
```

## 2.1.0-pilot.1 隔离实测记录

每行分别使用 Node 22.13.1 与 26.14.0 运行原有和新增套件，两套运行时通过数相同。每阶段还用 Orca 的插件测试器验证了 5 项验收卡行为。各阶段通过后才合并。

| 阶段 | 每套通过 | 主要检查 |
| --- | ---: | --- |
| 1 | 145 | 丢回执、重启恢复、旧会话格式、验收条件改写拒绝 |
| 2 | 147 | 24 组独立目标、席位收缩、有限补证 |
| 3 | 148 | 旧提交 10 个失败断言转绿、3 个不适用经验、候选补丁被改 |
| 4 | 150 | 总预算并发预留、冷却、Router 开关 |
| 5 | 152 | 手机重复确认、审批过期、策略变更、结果回填 |
| 6 | 153 | 同一台主机的两个隔离进程，断连换代、旧结果及篡改拒绝 |
| 7 | 156 | 评估签名、分组、留出集、回滚、原队列交叉打开 |

最终版本在 Edge 与 WebKit 各通过一组手机交互验证。桌面包 30 个运行文件通过清单检查，移动包 25 个第一方文件与源码一致。从两个 ZIP 解压后重新运行了 55 项隔离测试，均通过。未在 iPhone、鸿蒙真机或外部计算设备上运行。

使用公开版本 e415475 运行原有 compare-queue 脚本，8 个快照、48 条事件、5 次派工完全一致，旧队列可重新打开。第一轮比对发现新增审计事件会改变旧事件编号，最终将派工审计写入原数据库内的独立表，保留原比对脚本和验收断言。

并发仿真使用 5000 条历史记录、每组 150 个新任务、10/30/100 个模拟席位及独立或共享工作区。新版本六组都完成 150 个任务，每组认领 10 次丢失回执、处理 11 次探测失败和 13 次报告延迟。工作区与验收条件未变，无重复启动。下表为单次运行的完成 P95，单位毫秒。数值包含模拟等待时间，未验证实际项目提速。

| 工作区 | 并发 | e415475 | 试点 |
| --- | ---: | ---: | ---: |
| 独立 | 10 | 4451.76 | 4491.75 |
| 独立 | 30 | 1955.08 | 1966.18 |
| 独立 | 100 | 1282.86 | 1301.54 |
| 共享 | 10 | 4486.99 | 4499.64 |
| 共享 | 30 | 2710.87 | 2744.52 |
| 共享 | 100 | 2958.50 | 2929.53 |

试点功能按项目显式启用。自动组队仅推断有明确边界的请求，故障修复需要受信的配置、测试数据及适配器。节点仅检查预放置的副本。签名试点只调整路由评分。一次仿真不能证明试点的耗时、成本或减少人工打扰目标已经达到。
