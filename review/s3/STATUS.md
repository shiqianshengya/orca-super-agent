# S3 进度（独立候选）

**上一冻结源：`6b83731505a4ad35f7372ec2901605c121da506f`；本地验收 NO-GO。** 两版各 299/307，历史各 34/37，未删改断言。六个编译产物字节一致，SQLite 每版80组、进程死亡每版15组均通过。见 [最终逐门禁结果、原始证据与发布阻塞](RESULT-6b837315.md)。没有推送、合并或替换运行版本。


- 基线 008fe3cb1cd739433907f5710c0b9662d39d0c79，分支 audit/s3-dot。原 S2 工作树未动。
- 双 Node S2 基线已完成（Node 22.13.1 / 26.14.0，构建、模型、回归、专项场景），原始记录 work/verification-5bf0464c。
- 第一批：回执、取消目标、额度来源及重放纯判定抽取至 review/src/policy-decisions.mts，保留行为差分参照。已编译；两版各 257/257 回归，7 项新增行为差分与清单专项各 8/8。候选 ffeafc26abda92c5c35d0405a6eb117f8baca163，原始记录 work/verification-4aac6086。历史归因与剩余批次未验收。
- Skydive：在基线受跟踪的 Markdown、JS、TS、JSON 未找到名称，不启动未知服务。
- 未运行真实模型、远端、真机或生产队列；未替换运行版本。

## 6.2-Astra Ultra 接力
- 第一批双 Node 四通道既有历史断言、候选 R23 重复、两版独立类型检查和两份形式化检查均 exit 0。原始参数/版本/SHA/退出码：work/history-batch1-ffeafc26-bcfa72/commands.jsonl。
- 42 条提交核查：[GAPS.md](GAPS.md)。16 个提交复跑，5 个提交的 7 项行为差异有双版本逐提交红绿证据；并非 42 个生产缺陷，保留未归因项和 1 个 Windows 清理失败。
- 第二批 SQLite 领取、意图、回执、对账与取消已抽取严格 TS，离线构建通过。尚待历史队列升级和双版本进程验证。原 S2 分支不动。

- 第二批 aa14fafeb8005364dd4189a5082a7a74632bc85e：真实 Store/Controller 差分双 Node 全绿，每版 67 次历史修订、35 个控制器 blob、10 种库结构、70 组情形 / 245 次参与者执行。只生成合成库。work/queue-parity-22.13.1-h6DhzI、work/queue-parity-26.14.0-vAmebQ。S2 归档补证 work/s2-22-check-c8748819（22 的 tsc 与两套模型均 exit 0）。
- 首轮 Node 22 回归 256/257，P7 after-hook 临时目录 rmdir EBUSY；原始失败 work/verification-1eb00b33/22-regression.txt。原断言未改，单独原样重跑 work/b2-p7-d7f553a5/p7.txt 通过；完整门禁记录另列。

- 第二批原样重跑固定 SHA：work/verification-50bb05a7 两版各 257/257，work/history-batch2-aa14fafe-bdf92e/commands.jsonl 两版各 5 项均 exit 0。新增真实无清理退出门禁：work/borders-22.13.1-lUKH4I、work/borders-26.14.0-Oizn6V 各 10 组双进程，实测 SAVEPOINT/COMMIT 前后、监督票据/授权原子回滚和零发送。初次夹具错把 decision 命名为 dispatch_intent，保留 work/borders-22.13.1-MN2M26。
- 第三批新旧 12 个边界断言：工作树修改前每版 9 红，原始 work/s3-control-pre-aa14fafe；修复后 12 项及原协调者 15 项两版全部通过，work/s3-control-green-07736edf。尚未通过全局审查，禁止部署。

- 35ac02678c829e683209929cf7d19c835b10e588：work/verification-7c06f85d 两版各 269/269，work/history-batch3a-35ac0267-d6c6a8/commands.jsonl 各 5 项通过。历史库 80 组/版（含 rich 快照），work/queue-parity-22.13.1-drLVkR、work/queue-parity-26.14.0-dhDUfK。真实 SQLite 退出分别 15 组，work/borders-22.13.1-0GIZee、work/borders-26.14.0-UXZCTQ。
- 旧 PowerShell 日志编码不用于逐字判定。四个冻结提交双运行时全量 lab+repository before/after 后补原生字节，严格 UTF-8 和逐行 JSON 检查全部通过；work/raw-lab-22.13.1-Rujajp、work/raw-lab-26.14.0-1vW4zQ。
- 扩展修复模型路由、手机推送、Git 工作树/对象/引用、helper 与节点：旧 5 项模型/手机失败 + Git 的 4/5（22）和 5/5（26）新测试先红；分别 work/effects-before-35ac026、work/git-before-35ac026。初版模型交接夹具在发起事务内切换导致嵌套，改为发送后 await 再切换，保留 work/effects-fix-89db2b64。Git 初版漏了提交后新检出的只读预检，既有断言报 applying 非 blocked：work/paths-fix-899c0db9，现已补预检。
- 逐路径闸门、工具/模型/手机与逐套升级回滚提案：[BOUNDARIES.md](BOUNDARIES.md)。外部验收未准入。

- feb1d1c 双版均 284/285，唯一失败为旧 503 重试断言。work/candidate-22.13.1-FnTljd、work/candidate-26.14.0-IZKVaR 独立检查原生日志；work/history-safety-feb1d1c2-28e53d 两版历史/类型/模型全通过。
- 复审红：run-show 延迟 ABA、stop 未知后重发、同实例旧 tick 借新 grant、创建丢失错误采纳非原 Run。work/epoch-before-feb1d1c、work/stop-tick-before-feb1d1c。修复后模型原始拒绝/路径别名等两版各 36/36：work/last-fences-66a606f4。

- 32873b1 两版各 294 项，286 通过、8 项旧契约冲突失败（测试原件保留）；见 work/candidate-22.13.1-zVUc8u、work/candidate-26.14.0-SPhvlN。另验出未被旧断言捕获的真实回归：原生 worker-show 身份经核验但普通 exited 返回漏顶层 dispatchId，使冻结中的原取消无法只读闭合；work/native-before-32873b1 两版红。加跨 run 首次 stop 在途回执测试，不将真回归归为契约冲突。

- 原生只读停止身份、旧回执与在途中途更换 run 的专项，以及 fresh/cached/coordinator tag 与生效 Git 属性修补；work/native-before-32873b1、work/global-before-32873b1 保留红。work/last-native-398f5220 双版专项日志。新 .gitattributes 统一严格源及6份产物 LF，避免 Windows SQL 模板换行漂移。

### 原始 423d952 复核 / 新候选冻结前

原始全量 Node 22 为 303/294/9（含 Git 检查临时目录清理 EBUSY），Node 26 为 303/295/8。八个既有断言仍红，未删改。原始记录：work/candidate-22.13.1-YagXmX、work/candidate-26.14.0-E7JRnF、work/history-native-final-423d9524-360f94。两版原回归之外的类型、两套形式模型、原始 UTF-8 进程证据、提交前后真实崩溃及 SQLite 对照均退出 0；历史冲突保留。

补充修复：只读 Git 并发检查返回失败前等待所有已发出的读取，避免目录仍被占用；结构化提供方拒绝即使没有可安全呈现的字符串，也必须压过可用的路由内容，冻结原调用，禁止启动工作器；可安全呈现的拒绝在凭据脱敏后保留。423d952 四个坏输入两版均红，见 work/provider-before-423d952。以下核验始终只用合成接收端；此文件不授予发布许可。

### 终审追加修复（6b837315 后）

原生 Orca 的投影 exited 不再作为取消闭合证据。worker-show 需核对原派工与 worker、明确 process_stopped 阶段及确认附属进程；或者已结束的同一派工具有可靠原报告/原 worker_done。显式未确认 helper、错误、丢失清单或阶段、伪造完成都保持原 stopRequest 冻结，不重发。原八条 S2 契约断言保留；新增 S3 测试加强裸 exited 先不闭合的断言。两版重现 11 个真正红、4 个对照绿（错误夹具初次清理日志另存），修复后控制/Git 专项两版各 47/47。

具体 Git base/source/target/merge-result 树按 Git 2.56 --source 逐路径核验 filter/diff/merge 属性，结果回执逐项校验，任何无法完整读取/版本不支持均停止。真实对象写入前重新 scratch 预检固定批准树，实际 tree/ref 再核。非检出目标或仅合并才出现的过滤属性旧版两个负例均红，work/git-tree-before；新专项证据 work/cancel-and-tree-green。真实平台未核准，不放行。

### 接收端停止证据统一终审追加

中间源 c01218343f3b2b9f13b1eb11393c6d0a9300060e 两版全量均314/322、same 8原件红，历史34/37、整组1；其余双版 tsc/两模型/原始lab/15崩溃与80库全部退出0。work/candidate-22.13.1-36zZuL、work/candidate-26.14.0-SRO0X7、work/history-final-receiver-proof-c0121834-06d525。GAPS需在新的冻结源重跑，不把中间源视为最终验收。

同一 receiverHelpersStopped 硬门禁用于 native worker-stop ACK 和监督额度停止读取；即便强 ACK 返回，弱回读也不得重新派工。未知额度 stop 持久保留 run，允许只读收原报告并去重，不释放任务/预算重派。多共同祖先（criss-cross）预检保守拒绝、只读。原 c012183 两版新增9项专项有5真实红/4对照；新修复双11/11含旧停止期间报告保存、拒绝/无效回执优先原断言。强 ACK 与弱读回的正负两版2/2；lost quota stop + 新控制者/SQLite连接 + 并发只读确认正例两版1/1。旧的 quota stop and delayed evidence recover exactly once across concurrent observers and restart 夹具缺 helper 清单却要求重新派工，现有第九个旧契约冲突；原件和失败不改，新增真实入口严格证据正对照。原始证据 work/ack-quota-bases-red-c012183、work/ack-quota-bases-green、work/ack-roundtrip-fixture-corrected、work/quota-handoff-proof、work/ack-quota-original。受影响原样专项两版各88/94（6红含5个已有取消冲突与1个额度冲突），全量新冻结源另验。

### 并发陈旧观察终审补证

中间源 5e585c93b10660a42d81e4c8956e79d13b086745 两版各325/334、9旧红；历史33/37、整组退出1，其余全部退出0。work/candidate-22.13.1-5fgdh4、work/candidate-26.14.0-0lIg67、work/history-final-peer-stop-proof-5e585c93-db3686。

同族最终事务不再借旧 snapshot 绕过当前原 quotaStop：当前原 task/version/attempt/worker/session/token/worktree/op 与当前已提交 stop 意图（新意图有独立 requestId）相匹配，且观察必须取自该已提交意图并提供同一 native proof 才可最终结算。不满足只保留原派工及可核对报告，无重派。裸 strong proof 也不得借未来 stop。规范化原报告内容与固定 task/dispatch/version/attempt 生成 canonical digest，排除 verifiedCommit、派生分类/模型等，同一原报告弱/强/迟到回收只记录一个事件。旧 parked quotaStop 在过期/修订或取消时保持原 run，不能直接清掉；普通无 stop 的原入口不变。

旧5e585专项双7红，修复双7绿 work/stale-stop-report-red-5e585c9 / work/stale-stop-report-green。额外旧 snapshot strong proof 先红双1，再加当前stop意图匹配；最终强/弱/陈旧/取消/派生去重/parked/交接专项双13/13：work/stale-strong-proof-before、work/stale-strong-proof-green，旧parked过期/修订双2/2：work/parked-quota-green。以上未用真实外部服务。
