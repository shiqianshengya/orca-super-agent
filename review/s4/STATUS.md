# S4 兼容与离线发布预检

**NO-GO**。S4 为独立本地审核仓，分支 `audit/s4-compat`。基线为 S3 冻结提交 `42b8f260b4ce598af52d8c0accd9aed31b62148c`。只导入该提交可达的本地 Git 对象。S3 的 GAPS、STATUS 和 RESULT 属于工作树补充记录，单独只读核对。S3 的 work/final-42b8f260-evidence-index.json 实测 SHA-256 为 `70db9050ab2c7e36bf9c41f3ea03387c74c91f43c7e716d7a12e2b7975fd5d29`，19/19 引用哈希相符。

- 依赖按 lock 的已装版本与副本 SHA-256 核对，未重新取得 npm tarball。S3 与 S4 锁文件首次逐字节比较因 CRLF/LF 失败，见 work/preflight-aigsh0/failure.json。仅规范化换行后两份锁文件各自完全一致。Windows 跳过仅适用于 macOS 的可选 fsevents。四份离线安装介质的原始文件及副本均符合 distribution/packages.json，见 work/preflight-Re3FfT/input-hashes.json。
- 源码修改前，9 个原用例在两版 Node 各 0/9，37 项历史各 33 通过、4 断言失败，整组 exit 1。见 work/s4-baseline-22.13.1-TfJYEi 与 work/s4-baseline-26.14.0-zRchdL。历史失败属于 0dfea41 的额度恢复、3b8e2cb 的 3 项取消。S3 原全量 335/344。既有测试及原始失败保留。
- S4 新增强契约在同一源上两版各 20/46，见 work/s4-target-22.13.1-VVTvTI 与 work/s4-target-26.14.0-HPpZok。失败包含新阶段尚不存在的屏障、形状或身份冲突的回执、异常重试键、二次调用同一发送闭包，不能用失败数推算独立缺陷数。
- 构建前只读检查了 install.ps1、bootstrap-deps.ps1、build-trial-bundle.ps1 与 Verify-Release.ps1。PrepareOnly 前已经检查/安装依赖、访问 Orca、可能登记项目、覆盖绑定及初始化 SQLite，NoStartup 后仍可能启动进程。演练限于独立合成目录。

## 6.2 接力与最终收紧

6.3 额度结束时 HEAD 86a46258e88f7c408a02e36ff88ffc430d7698d9，原26版有界合成SQLite/GAPS runner尚自然运行，等完结后才改代码。S4无remote；S3冻结未改。86版两个full work/s4-full-22.13.1-cdVPeV、work/s4-full-26.14.0-qcID0o 各335/344（8旧契约红 + 1签名环境失败），严格新增46/46。原cancel recovery after process death between durable intent and stop 由 prepared 与 admitted 两独立持久事务恢复，只有 prepared且未尝试原同一ID可首次发；admitted/旧marker未知只读冻住。

发布证明测试 Windows ssh-keygen 在空进程环境缺 ProgramData 时退出255，旧失败保留；同一原测试使用独立合成 ProgramData 双版exit0，work/s4-signature-env-Z35hIw。runner仅设定当前合成子进程的ProgramData，不改系统或原断言，不签发真正发行包。

86版合成本地包与S2 reference 008fe3c 编译、清单和字节核对见 work/offline-db81cc25/packages.json；前两次演练止于合成MCP成功不带 isError（drill-576765c1）和Windows子进程脚本策略（drill-07bbade7），原始保留。修正MCP成功形状仍核具体业务结果；仅已固定哈希验证脚本使用进程局部执行策略，不修改主机。第三次 drill-e09fadf1/result.json 全163命令通过：两套合成目录CLI/MCP/审批板/本地巡检逐套升级与逆序回滚、中断混合包旧/新摘要各拒绝后恢复、另一个空合成队列未决停止拒绝回滚，DB原文件标识/行/事件/各自配置核对保持。仅8个预期fake CLI只读，EXE未执行，mobile ZIP 334文件29 prod deps。正式固定源 harness 进入 review/s4/offline，最终源另造包和新模拟实例，不安装生产。

依OpenSky最新安全裁决，旧 retrySafe:true + correlation 无明确原执行未开始证据不能重发。新增明确 native executionStarted:false 与 retrySafe:true、原 receiver id/原参数SHA、原task/version/attempt dispatch_audit以及capture grant。先独立事务将只允许同一原派工PK一次的 launch_replay_admitted 写入events，再同一receiver key的重试发送；回显必须同原key。无持久admission、无明确not-started、回显缺失/冲突、原授权消失或回执不明一律拒；即便换launchToken也不能绕过固定PK。原source两版8/8新增约束先红，work/launch-proof-before-86a4625；修复后双8/8 work/launch-proof-green；强化先前S4新增断言fixture使用真实合成Store/grant/dispatch行并给显式未执行证据，双57/57 work/s4-strict-proof-v2；同原派工换token二次发送原双1红 work/s4-replay-token-before，修复双1绿 work/s4-replay-token-green。

兼容冲突不人为改绿：普通503并非未接收；旧initial-Run夹具无原目标标签/终端/代际完整回执；旧直启仅retrySafe无未执行及持久登记、监督启动仅关联ID（旧组合测试原样）；旧quota停止缺helper清单与真正停止证据；throw/unconfirmed停止、旧已尝试marker以及错误身份ACK均不可重发。仍需真实接收端协议/权限明确审核。形式模型和合成断言不替代实际服务保证。

## 6f086af 固定证据与追加全局审查

6f086af6c01c733956dd11e4d428990a03e7d26e 双整门禁 work/s4-full-22.13.1-zkvSDP 与 work/s4-full-26.14.0-HuLHU1：原344项336绿8旧红，S4严格57/57，历史34/37整组1；类型/6生成件/两模型/R23/80组SQLite/15真实提交崩溃均 exit0；GAPS两版5提交7归因。S2 原process最后 supervised-safe 在旧夹具首发已写、仅retrySafe:true却要求2 POST，严格合同只1 POST/1对象/3只读已回收原回执，原1!=2失败保留。独立运行原 after repository 4/4 和新补充两真实进程对照通过，work/s4-process-proof-22.13.1-8bCD6W / work/s4-process-proof-26.14.0-20fvG4。6f新包/两套合成163命令逐套升级、中断、逆序回滚和未决阻止，work/offline-95ef674f/drill-5af0f8bb/result.json；528项 SHA索引 work/final-6f086af6-evidence-index.json = 0dbf922bae66f8e1191bbc64358257d007e4867b181573262bd1a05e0bfa964c。新一轮没有遗留写入者后才改。旧PATH多Node首次构建启动失败目录 offline-1aead336 保留，显式Node26/Git PATH解决。

独立追加五类原 native 安全缺口：旧 code/文本不能推定原派工未执行（包括自动重绑、额度重派）；结构化安全旗标与 router统一,原文安全脱敏后不重放；原CLI实参/实际spec内容/上下文与运行时代际在首发前持久摘要，不可用新参数或新代替原；旧重放 ACK 同key仍需原Run、任务标识、唯一派工、原工作树及读回一致；自发额度失败若无明确原未执行或终结/副作用边界，仅当持久可靠证明才结算，原run冻结，同族当前事务须以已登记原态为准。6f新增专项双25项中22红3对照，修复后25/25；实际原启动scope核对又双1红1对照→2/2（work/s4-native-binding-durable-red/green）。原合法dispatchId内部空格修复保留（控制字符、空白ID、option ID拒）；显式 no-replay veto 持久且不可被后续矛盾 quota 证明清掉。无stop原 provider-native 明确未开始且无已知helper冲突的强proof仍可正常结算。

代际追加：缺原runtimeId或重放前代际变更双2红、2对照；已知原运行时的监督stop观察/发前/ACK、旧无scope Git卡、已连接移动队列dataDir变更、无scope节点共双6红。修复双S4严格97/97（work/s4-final-strict-runtime-compat），另实际新scope桌面卡经手机member拒绝、owner批准、合成Git只应用一次两版通过 work/s4-scoped-mobile-proof；旧scope缺失卡明确本地待人工核对 marker/event 去重，无gitClaim/无外部动作，状态未释放；work/s4-old-card-manual-proof 两版通过。旧scope card 不能新建替代task/target。所有新分支卡锁定scope，旧无scope禁用。移动队列固定project.json指纹及真实SQLite路径/文件ID，所有网关入口发现变更即拒绝且不转向另一库。节点scope强制显式；旧无scope不能发包/领取，真实部署前独立密钥和每队列唯一scope需另外核准，未声称实际互信链验证。

原样受影响专项双190/204，原断言保留：8旧红；另旧coordinatorRefusal只凭code/correlation期待绑定恢复，三项手机旧fixture直接cards.put无scope却期望批准，旧两个节点fixture无scope，旧显式veto期待无终止proof即进入report_pending/needs_input等，共14红。新的原合法dispatch空格回归已修。原6f与后续原失败均不转称绿；S2 before/after 原 process若冲突必留红，补充 process-proof 另文件构造强弱情形，不修改原 lab/actor。最终固定源重跑全部本地门禁与新包演练。

真实接收端可消费摘要和拒绝/代际/幂等协议、真实Git远端、真实手机及设备配对、生产两安装均未验证；spec路径校验的实际外部读取时点不能冒称OS级证明。当前禁止发布。


## 固定 12d 与全局代际/既有队列核对

12d408c765ffbb4132c7eb051fb72984ad989040 双 full work/s4-full-22.13.1-Ac2CnZ 和 work/s4-full-26.14.0-0AsOL1：原344项328绿16红，新增98/98；历史原断言33/37，原process仍失败；独立补充process-proof、类型/生成件/两形式模型/R23、原80组旧合成SQLite与15真实进程提交崩溃门槛均exit0。22个历史探针Node22有P4环境失败，Node26另两个因果断言已证；跨版本同时确定4提交5断言，旧unscoped node原历史断言冲突。work/intermediate-12d408c7-evidence-index.json 532项SHA256索引 f9df37f3e83226bd494239a1f192c1f3b92e89d7dc207e421970a4a09ccc860c；12d原新两套合成包163命令升级/中断/回滚/未决阻回滚在 work/offline-6a679e87/drill-1237f209/result.json 完整保留。

独立9个动态反例双Node9/9红。S4新补22项原测试前在12d双16红、6对照绿（work/s4-generation-red-12d408c），包括错scope旧入口泄漏SQLite连接导致Windows清理EBUSY；修复双22/22（work/s4-generation-green1）。进一步构造legacy无admission、原audit dispatchKey变化、观察期间持久记录变化三次只读恢复边界、持久旧scope租约过期不得续签、同scope收件幂等及手机只读预检后文件身份变化的零可写打开。完整S4双124/124 work/s4-generation-strict3，前两轮的失败或断线输出保留：work/s4-generation-prior-strict1（13项S4以前的合成原生夹具没有原代际）、work/s4-generation-strict2（构造器观察器注入不生效，测试夹具错误）。只补新S4自身的fixture明确原runtimeId和读取预检；原业务断言全部保持。具体13项：自发额度 weak-then-completion、explicit-not-started、complete-ended-report，原显式quota veto；8项native stop（完整、旧receipt、wrong dispatch、wrong Run、wrong session、unconfirmed、array、helper failure）；quota stop recovery完整。native stop额外断言预检只读一次与原发送次数仍1；早于S4的各原始测试、历史断言、S2 lab/actor一律不改。

最后同族协调者3负2正先双3红2绿（work/s4-coordinator-generation-red），修后双5/5（work/s4-coordinator-generation-green）。空绑定或stale响应必须同一原runtime即使结果为负；新setup repo/worktree的代际必须相等。这里冻结范围仅对应独立审查发现和同族最小边界，不扩展功能。固定SHA后重新跑全量双运行时、全部历史与进程门禁，以及新造包、两个全新合成实例升级/回滚/中断及未决第三实例，记录另存work。

关键限制：
- 原派工有可信runtimeId才可采纳原生观察，每一次 worker-show/read、agent show/list/read、terminal show/wait/fallback、inbox、原派工和项目/工作树回读都与同一持久代际核对；缺或变即unknown，不以B代际证据结A。旧原生run缺runtime不自动停止/派工/采纳，人工核对。停止/发消息前只读核原runtime和目标，ACK也核代际。CLI实发与receiver换代若同时发生，当前没有已验证真实receiver原子期望runtime前置条件，不能宣称外部发绝不会落入另一代。真实协议仍验收前置。
- 进程重开必须从原未结算dispatch_audit及launch_request_admitted精确task/version/attempt/launchToken/operationId/dispatchKey/请求字节摘要构造runtime pin，所有只读结果核同代，提交前在原事务再核同一持久pin。缺/变不attach；非原生本地执行器保留自己的既有回执协议。
- Git创建/批准/领取/每步发送/回执及最终事务检查同task/target其他未决approved/applying原记录，不依赖旧卡scopeBlocked marker先被tick写入；旧scope门禁仍在，状态未知保留。正常已明确拒绝旧卡的独立新卡正对照成功一次。
- 节点收件验证持久lease.queueScope且在SQLite实际变更事务核原scope、nonce、整个原lease摘要和到期值；旧租约不续签、不结，老无scope证明不传给新worker；新scope proof可幂等。同scope配置不能替代独立真实密钥与实际拓扑验收。
- 手机仅单次readFileSync bytes既做SHA再由桌面loadConfig从相同bytes解析，之后只核对配置指纹与真文件身份、持久scope；必须由桌面预先初始化，手机不创建/迁移桌面核心表、保护trigger、scope，不对缺/错scope及老schema打开写入。SQLite持续只读快照跨可写句柄打开，核两侧schema/scope与文件身份；仅已确认原库可初始化手机特定表。测试注入身份变化时仅一次readOnly构造、零可写打开、原库字节不变。Node26 SQLite URI mode=rw实测不会创建缺文件；22.13.1该URI能力不支持，使用既有路径、持有只读SQLite句柄、前后身份检查，没有桌面DDL与缺scope写入。不能把这些路径检查视为抵抗恶意OS并发交换的原子能力；真实安装须可信目录ACL、独立队列、OS隔离、升级维护窗口再验，旧桌面不提供openExistingMobile协议时手机明确拒绝。
- 所有结构化拒绝相关字段含kind/嵌套代码统一本地veto，不因另一字段说not-started而重派；可安全展示原文，并记录未知。原用户授权外的账户、权限、远端、付费模型、真机、实际两套安装及生产数据库均未调用/读取/复制，EXE仍不运行。**NO-GO**：原失败和真实接收端能力前置全部保持。


## ab09 固定证据后原生恢复三态补强

ab09d979f8cd385bbcfb0a66b587454f47abffaa 全部门禁最终封存 work/intermediate-ab09d979-evidence-index.json，593项 SHA256，索引哈希 a049ac081dac4bd0ce52684ca3a737dcf4b2f7900d9a0247887c9904136153ef。Node22.13.1 原344测试285 pass、50 fail、9 cancelled；Node26.14.0 原全量在未核代际的旧S3-control barrier挂住，原600秒总上限 ETIMEDOUT、此前38条 not-ok，不能报总通过数，两个候选子进程已随限时结束，没有残留。两版新增129/129、历史21/37，类型/6生成文件/两形式模型/R23/80组SQLite/15真实崩溃/独立补进程各exit0，原after-lab首先在late旧repo缺可信代际而无发送、不触发旧barrier处失败。GAPS双版同时5提交7条因果断言，其余未归因；Node22 P5另有环境失败、旧无scope node本合同冲突。新包 work/offline-3202d498/packages.json、drill-7cbb15aa/result.json 两套新独立合成实例163命令完全通过；首次未限定PATH Node选择失败 work/offline-6ed88516 保留，实际安装和EXE仍不运行。

独立诊断不替代原门禁：work/s4-s3-pinned-diagnostic-qcIswX 仅从候选归档副本补原S3 fixture已有generation-2和一处同代worker-show预检，原断言逐行及原blob不变，双57/57、0 canceled，先前9取消均实际触达。work/s4-native-pinned-diagnostic-kE7dvb 原native31项选中：只补与原模拟接收端相同runtime，22项恢复正向（DSH首次归档缺少模块另双1/1，原失败留存），9项仍旧安全合同冲突，包括旧未执行proof/重放、原Run标签、未确认停止及旧投影。独立 work/s4-12d-timeout-baseline-ZDvhzO 在原12d未修改S3-control文件以相同60s测试上限双57/57。新runner统一Node22/26每测试60000ms，超时明确失败且不计通过，旧总超时完整保留。不通过的原验收不能由诊断替代。

全局独立审查最后确认默认native recover无受信pin可安全不读取，但包装入口不能将直接operationId或损坏原requestId admission误当无原生意图。work/s4-direct-recovery-counterexamples 双3红/1对照；扩展三态 work/s4-recovery-state-red-ab09 双6红3正常。修正后按存储同一快照区分：确实无native admission（现有独立本地执行器协议保持）；有原生记录而不可信（不调handler、不得attach）；可信原未结算audit及原operationId/requestId envelope（必须同runtime）。最终SQLite事务重核当前全三态，含absent→present、原记录变化、授权换代，不能提交迟到结果。默认direct native无Run仍仅人工对账，不猜会话。原记录的存在、损坏、重复、原任务/轮次/令牌及摘要都可识别；仅本地数据库可信目录，完整删除所有原admission的外部篡改并非可证明检测。新专项 work/s4-recovery-state-green 双19/19（9三态及既有10代际）；独立原封不动harness work/s4-independent-wrapper-green 双exit0/0反例，非原生正向保持；新的S4整138/138 work/s4-recovery-state-strict。

扩展独立process-proof 引入原S2 transfer/fault及supervised-unknown 共20场景，原选中断言不改，只在归档副本给模拟CLI可信runtime并让独立HTTP接收端持久记录真实fixture runtime，原lab/actor保持原样和原失败；既有监督旧retrySafe-only冻结与显式未执行强proof另两个对照依然独立存在。新固定提交将再次执行完整双运行时、原/附加进程、历史、GAPS及最新包/两套新合成演练后记录原始证据。未授予账户、权限、连接远端、付费模型、真机及生产两套安装，**NO-GO** 仍不动。
