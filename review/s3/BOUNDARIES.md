# 外部边界、验收与回滚（计划，不是执行记录）

**发布闸门当前关闭。** 合成适配器中的计数只证明本地策略；它不能证明外部服务幂等、推送到屏、模型用量或子进程树终止。测试框架使用独立目录、空配置、合成任务与回执；不复制或读取用户队列，不覆盖 S2 原件。此批不创建账户、令牌、网络隧道、常驻服务或定时任务。

|路径 / 本地入口|最后还能撤销的位置|接收端可核对的证据与不确定处理|
|---|---|---|
|调度 / 工作回执：`controller.tick/route/recover`，`Store.commitChange`|`dispatch_audit` 唯一原意图提交后，在原 owner/grant、任务版本、attempt 和 launchToken 仍匹配时才可同步送入传输。接管后未发出的请求停止；已进入传输的不保证能撤回。|原 operation/dispatch/session、worker、轮次与工作区；遗失回执只读原身份。旧适配器缺字段的兼容结果不等于独立身份鉴定。|
|协调者绑定：`agent.mjs supervise [--ensure]`、`Orca.ensureCoordinator/setupCoordinator`|确认同一 runtime / 原 Run 和专用 workspace；terminal 与 bind 前分别提交唯一 op 的阶段，最后一次核对原阶段及发起权后，才送出 IPC。|`run-show/run-current`、同 runtime 和原 handle；成功重绑要能指向原 Run。只有 requestId、仅新 runtime、空/冲突回执不能证明未执行；冻结，不能另建终端。初始绑定基于同一专用终端及 runtime，不能独立证明外部管理员未手工改绑。|
|Git 审批：`Approvals.prepareMerge/execute`|批准对象与源/目标/预计 HEAD/树/授权须在各 Git 文件或对象写入前独立核准。最终分支更新前再核对，Git 本身使用 expected-old-OID 的 CAS。|只读原 ref、对象、worktree 清单、已批准树和 parents，不能用“目标分支当前没变”证明 commit-tree 或其他副作用未执行；达到部分步骤时不得重建。worktree cleanup 属于独立写。|
|模型路由、Worker：`router.decide`，Gemini CLI/HTTP，`executor.launch`|先持久写明任务、版本、配置身份、预算与操作键，提交后再在发出网络请求/启动进程的同步边界查原授权。无可验证的 provider 协议时宁可冻结。|提供方请求/用量与本地账本是两种证据。安全拒绝原样停，不改写提示绕过；超时及普通 429/503 不是“未计费、未执行”回执。不可静默改派本地/其他模型。|
|已分离 helper：`Codex.launch/recover`、`codex.mjs --run`|受控 runDir 下持久 request 后、实际 spawn 前；helper 侧须独占 started claim。同一 runDir 再进入只读原结果，不启动第二次。|request 文件是意图而非启动证明。进程句柄不是持久身份。取消 marker 不是已终止证明；无子树证明的 terminated-unconfirmed 保留 unknown。|
|手机：`gateway.dispatchPush` / `queue` / `sendWebPush`|绑定 queue+origin+device+endpoint+notice；发送前持久去重并再次检查会话/撤销。进入传输之后撤销只影响后续发送。|2xx 只代表服务受理，不是送达、显示或被读。无 ACK/503 等不重发、不换端点绕过。站内通知与真实审批回执独立。旧“503 自动重投”测试与此安全契约冲突，必须显式记录。|
|多机：`agent node/compute`、`nodes.coordinate/computeNode`|节点按预先指定的只读清单计算；结果落库前在同一事务复核 node、lease、epoch、任务版本、nonce、有效期及原 manifest。|已有签名只证明确认的发送者，不能单独证明队列隔离。不同队列必须独立 scope/密钥；旧无 scope 配置不得当成跨队列证明。本批没有试任何真机、远程执行或真实凭证。|

## OpenSky 的试验准入（逐项确认，当前全部“未执行”）

1. **工具：** 新 VM、空 HOME、无生产令牌、离线本地 Git + 合成任务先跑。要连远端前，先确认临时仓库、账号、白名单目标、唯一允许对象/操作、操作键、撤销责任人。注入回执丢失或进程死亡后，另外读取接收端对象历史；未能确定不得再创建。
2. **模型：** 确认具体提供方/模型/版本、出站主机、留存、次数、硬费用上限、配额键和授权时段。先只读合成回合，再以同一个操作键写入隔离标记；分开保留提供方原请求/账单、原轮次报告和接收端标记。当前安全拒绝停在原回复。来源或预算未明确即不发。
3. **手机：** 独立 iOS/HarmonyOS 测试设备、队列、中继、会话与配对码；禁止生产推送。验证双击、并发、重启、断网、过期审批、撤销、队列隔离；核对两端 UI、原始接口、审批对象原身份、服务受理与真实接收计数。若不能证明真到屏，则保持未验证。
4. **停止：** 费用异常、身份/目标漂移、跨队列读取、未确认写入或数据留存异常：立刻停止，不做“重试确认”；用只读审计保存脱敏证据，撤销临时权限，复核后重新请示。无外部请求时不虚构账单、设备或账号证据。

## 分发、升级与回滚计划

- release candidate 是 **Super-agent 脚本包**，不是替换 Orca Desktop 二进制。固定 Git SHA、编译器/Node 版本、离线 vendor 锁定值、生成 runtime 和 bundle manifest；检查包内所有启动文件及生成 .mjs 可离线加载，过 SHA-256 后再签发。实际命令行入口、桌面入口、两套配置分别定向，不能共用队列。
- Desktop Orca/CLI 与监督脚本需分别识别。主机已有两套 Super-agent。两套均须升级，但逐一维护：先非生产合成实例演练；确认冻结、无待决写入，保留旧版本代码/配置原件及 manifest（**不复制/读取用户数据库**）。若无法在不接触生产数据库的前提保证回滚或预检，则停止，不能进行试安装。
- **不要对真实安装调用 `PrepareOnly` 或 `NoStartup` 试跑**：现有 installer 可能在返回前覆写代码、配置绑定或初始化队列；它们不是 dry-run。
- 按批准流程独立审查、修正、离线包验收、确认目标 SHA/分支、合并后才谈部署。保留每套原始入口/配置指向，只换已审查程序文件，未升级的另一套不动。用同一用户入口核对版本/打包清单；恢复程序文件不自动撤回已发送外部效果。
- 回滚：停止新动作，保存脱敏痕迹；核对旧 manifest 后逐套恢复**代码及原配置指向**，数据原地保留；不以删除 WAL、覆盖队列或回退账号密钥“还原状态”。若数据格式不向后兼容或者有在途操作，保持冻结并人工确认，不启动旧执行器。没有实际做过此主机升级或回滚。

## 安装前必须人工核准的兼容边界

如有多机节点，升级前必须核准每队列自己的持久 queueScope 和独立密钥。旧无 scope 的文件协议不能证明跨队列隔离；未能核准须停用节点，不允许以兼容协议上线。模型 router_receipt 是本地决定指纹而非提供方请求/账单回执。旧 stop 的 retryAt/所有者变化不是未执行证明；未决原 stop 操作只读核对，不换 id 重发。旧绑定缺少可核鲜明身份的客体不能自动采用。

Git 目标 ref 相符记为 observed/reconciled，不证明历史执行者。缺清理 ACK 独立保留；不换卡重试。合成仓为本地完整克隆。Git 禁 lazy fetch/协议并预检 promisor、外部 merge driver/filter/textconv。真实试验仍需 OS 禁出网，不能将 scratch 或环境变量当成沙箱。

审批 Git 子进程单独隔离 system/global 配置，不改动任何真实 Git 配置；保留 repo-local 和工作树/index 生效属性的只读检查。无生效属性的系统 LFS/textconv 不执行，不误禁正常仓库；生效 filter/自定义 diff/merge 属性仍拒绝。大于只读扫描上限的仓库保持未验，不缩减检查。初始 Run 即使 create 返回成功也须两路读回原 handle/runtime/tagged objective；普通实际 Orca 版本能否提供此字段仍需授权后核验。

### 终审加严：取消与具体 Git 树

监督模式 dispatch-v1 的冻结取消只能由完整 receiver stop proof 或同一终结派工的明确原报告/worker_done 只读闭合。仅 projection exited、缺 worker/阶段/helper 清单、helper 错误或不明，不证明任何附属进程已停止。合成 helper 终结值白名单并非真实 Orca 协议认证；实际版本若未提供明确清单，保留冻结，不兼容猜测。旧直接调用兼容路径仍不能宣称此接收端证明。

审批额外扫描固定 Git base/source/target 与 scratch merge-result 各自的生效属性，不仅当前 worktree/index。旧批准执行前重验具体树，真实 merge-tree 返回与批准树匹配且属性安全才构建提交，ref CAS 前也核具体结果树。Git --source 支持、路径/回执完整性均为前置条件；不能读取、过上限、不同版本、未核准的项目/驱动一律禁用。合成不等于真实全仓、所有驱动或 OS 隔离验收。

原生 worker-stop ACK 与 quotaStopped 必须使用相同明示 helper 终态证明。强 ACK 后弱 readback 不允许合成 quotaStopped；未知仅核对，原报告可以持久记录但不释放派工或再次 stop；旧缺清单的 receiver 先冻结兼容。Git 多个 merge-base 涉及虚拟合并树，当前不自动执行。

当前已提交 quotaStop 意图最终事务闸门强制原接收端证明与该意图相符；陈旧 async 观察即便强 proof，也需对当前意图再次只读核对。原同一报告的 canonical identity 不因本地派生 Git 验证改变；旧 parked stop 不能因过期/修订/取消丢弃。
