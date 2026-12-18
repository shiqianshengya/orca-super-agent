# Orca 本地 Super-agent

用一个入口管理本地 Git 项目的多个任务。总控按调查、实现、复核分派工作，Orca 提供独立的 Worker 和 worktree，SQLite 保存任务版本、报告、派工回执和事件。当前实现使用本机 Node.js 22.13 或更新版本与 Git，无需安装 npm 依赖。

## 使用本机三个模型

1. 打开 Orca，把需要操作的本地 Git 仓库导入 Orca。建议一个仓库配一份配置和一个独立的 `dataDir`。
2. 将任务所需内容提交到 Orca 使用的基线。工作目录里的未提交改动需要另外纳入基线。可以用下面的 `init` 命令生成配置，或复制 `models.example.json` 为 `config.json` 并填写项目根目录。
3. 在本目录打开 PowerShell，运行以下命令。

```powershell
node .\agent.mjs init 'C:\你的仓库' --gemini
node .\agent.mjs doctor
node .\agent.mjs run
```

直接输入任务，在同一窗口里跟进。

```text
实现一项功能并补测试，保留旧格式的兼容性
查看
查看 A-001
更新 A-001 兼容范围包括版本 2，补一项回归测试
记住 该仓库所有导出改动都需要旧格式回归验证
取消 A-001
暂停 A-002
继续 A-002
退出
```

也可以用 `node .\agent.mjs init 'C:\你的仓库'` 生成采用 Orca 默认 Codex 设置的配置。要在后台窗口单独跑总控，可用 `serve`，另一窗口用 `console` 或单条命令。关闭总控后，Orca 已启动的 Worker 可能继续工作；重新运行总控会读取原来的状态库。

## 调度和模型档位

示例配置使用实际 Orca 模型目录中的三个模型。可用 `node agent.mjs plan "任务目标" --local` 查看本地派工候选、得分项和原因，不启动 Worker。去掉 `--local` 使用配置的调度模型策略。

| Worker | Orca Agent | 模型 | 推理档位 | 主要工作 |
| --- | --- | --- | --- | --- |
| deepseek-investigate | dsh | DeepSeek V4.1 Flash | low / high / max | 调查、疑难实现、独立复核 |
| sol-implement | codex | GPT‑6.2‑Sol | low | 编码与常规调查 |
| gemini-frontend | antigravity | Gemini 4 Hydrogen | low / medium / high | 界面、前端、文档与跨模型复核 |

调度先检查当前阶段、能力和只读范围，再结合最新指令、Worker 报告、文件类型、以往失败和推理档位排序。存在可用替代时，复核避开实现所用的同一模型。环境阻塞或缺少用户信息时，把具体问题反馈到任务入口。只读约束传进 Worker 指令；需要严格的文件系统隔离时，需在执行环境另行配置访问权限。

明确收到模型额度不足时，队列会暂停同一提供商一段时间，保留已有 worktree，在当前阶段改派其他合适的 Worker。暂停会跨进程重启保留。Gemini 暂停时，配置为 Gemini 的 Router 会切换到本地调度。暂停时长用 `quotaCooldownMs` 配置。

## 子任务、依赖与验收

Orca 主聊天可在 `submit_task` 的 `goal` 中提交一份计划。第一行是 `SUPER_AGENT_PLAN`，其后是 JSON 对象，包含总目标 `goal`、通用约束 `constraints` 和 2 至 6 个 `tasks`。每个子任务包含 `key`、`goal`、`readOnly`、`intensity`、`acceptance` 和 `dependsOn`。兼容入口也可识别部分带编号、约束和一对一验收条件的描述。

重试同一次提交时，在主聊天工具里沿用 `requestId`，在 CLI 里沿用 `new --request-id <标识>`。相同标识和内容返回原任务，重启后同样有效。

- 总任务编号如 `A-001`，子任务编号如 `A-001.1`。总控并行派发就绪项；前置项通过验收后才放行依赖项。
- 子任务默认拥有自己的 worktree。需要顺着一项前置改动继续写时，可用 `workspaceFrom` 复用该检出。共享检出串行执行。多项改动确实需要合成一个交付时，请把集成列为依赖这些结果的子任务。
- Worker 缺少同一任务组的已有成果时，可在当前轮的报告里使用 `outcome: "blocked"` 和 `collaboration: { "taskId": "A-001.2", "reason": "需要该任务的数据清单" }`。总控核对任务组、依赖和版本。通过后等待前置任务完成，沿用已有工作区和验收条件。重复、取消或形成循环的依赖会在验收卡说明原因。
- 验收项被编号并保存在子任务内。复核报告必须逐项提供对应编号和实际证据。额度改派和升档沿用原 worktree 与验收项。Sol 始终低档，DeepSeek 高难度先用高档，有明确失败证据时才升到 Max。
- 主聊天查总任务时可见各子任务。要改要求，请指定具体子任务；取消父任务会请求停止它的全部在办子任务。

每次更新要求都会增加版本。当前 Worker 结束后，下一轮才接收新版本，旧版报告仍可检查，但不能用来完成新版任务。项目级决定在之后的派工中随任务提示一起提供；要让已有任务按新要求重新验收，请同时更新那项任务。复核报告必须匹配任务、版本和轮次，并且所有记录的验收项通过。报告里的命令及结果来自 Worker，可在 Orca 中核对原始回合和实际文件。

使用 `node agent.mjs handoff A-001` 或在验收卡选择「看交接记录」，查看当前版本的报告、验收条件和成果位置。主聊天也可以查询同一记录。每个成果引用附有报告轮次和事件编号，供接手 Worker 核对。用 `node agent.mjs memory` 查看已保存的项目决定及时间。

示例配置另外用本机已登录的 Antigravity CLI，以 Gemini 低档判断含糊或复杂的调度。候选和阶段仍由总控约束，CLI 在独立临时目录中运行，任务资料只传入裁剪后的文字。可按需换成接受 OpenAI 兼容请求的模型 Router。下面的地址与模型应换成你的服务，密钥由环境变量提供。

```json
{
  "router": {
    "endpoint": "http://127.0.0.1:8000/v1/chat/completions",
    "model": "你的调度模型",
    "apiKeyEnv": "SUPER_AGENT_ROUTER_KEY",
    "timeoutMs": 10000
  }
}
```

未配置此字段时使用本地规则调度。配置外部模型后，总控会向该模型发送任务目标、最近指令及裁剪后的证据，不发送整个仓库。模型调用失败或返回无效决定时自动使用本地规则。

## 主动事件与恢复

- `node agent.mjs bind A-001 test/export` 将一个讨论串绑定到任务。通过 `node agent.mjs event .\event.json` 导入本地测试或其他接入器产生的事件，重复事件只保存一次。普通事件进入任务历史，用户需求版本由显式更新决定。
- 可在配置中增加 `"watchGit": { "thread": "git:head", "autoReview": true }`。第一次读取记为基线，之后观察到的新提交可以创建只读审查任务，同一监控线程同时只保留一项在办审查。关闭 `autoReview` 时仅记录事件。
- `node agent.mjs log A-001` 查看调度理由、回执和报告。空任务编号时查看系统事件。
- `node agent.mjs watchdog --follow` 可独立监测总控和 Worker，记录超时迹象。再次启动总控时会核对已有会话。遇到派工结果不明且没有唯一回执，保留现场等待核对。
- `node agent.mjs watchdog --follow --recover` 会在总控进程退出后启动替代进程。只观察到心跳异常时保留告警，避免重复派工。电脑关机或休眠时，本机执行随之暂停。
- 受监督模式启动和派工前会核对原 Run 的协调者绑定。旧终端失效时，系统尝试在本项目创建专用终端并接回同一个 Run。绑定未确认前停发新任务，继续收取已有回执。明确拒绝的派工释放名额，回执不明的派工保留请求和轮次标识供恢复。Orca 已确认完成但缺少结构化验收结果时，保留原回执待核对。
- `pause A-001` 暂停后续派工，当前回合仍允许完成并留存报告。暂停总任务会覆盖其子任务，重启后仍有效。`resume A-001` 或验收卡上的「继续任务」解除暂停。独立暂停的子任务由用户单独恢复。
- 已确认完成的 Orca 派工在报告等待超时后显示「需处理」。总控随后最多十分钟只读检查原派工，匹配任务版本和轮次的报告到达后自动继续。
- `insights --json` 查看本项目按阶段统计的有效反馈。调查与实现由不同模型家族的复核员按证据评估，复核由人工验收提供确认。每个样本记录任务版本、轮次和出处。试用时设 `"adaptiveRouting": "shadow"` 记录建议。设为 `"enabled"` 后，每阶段至少五条样本才参与调权，幅度最多两分。能力、额度、已失败轮次和独立复核条件仍优先。
- 静态网页可用 `node agent.mjs preview A-001 three-demo --config <配置路径>` 开预览。目录相对于任务工作区且应有 `index.html`。命令返回本机地址和独立 Orca 预览终端。默认分配空闲端口，可用 `--port` 指定。Worker 结束时保留此终端。Orca 确认原派工完结后，总控最多等 45 秒收取同一轮报告。等待期间保留原派工和工作区占用，释放 Worker 并发名额。报告缺失时转「需处理」。
- 如需主动停止 Worker，在启动总控前运行 `node agent.mjs supervise`。它在配置的项目里建立专用 Orca 终端和 Run，之后使用 Orca 的受监督派工和停止回执。应保留该终端，Worker 的聊天或终端形态跟随 Orca 设置。使用 DeepSeek Harness 的自定义档位时，请在 Orca 中选 Chat。
- 直接聊天模式的取消会阻止追加派工，并在原回合结束后确认。已经以直接模式启动的任务，可以在 Orca 对应的 Agent 窗口手动停止。
- 可选 `"mode": "codex"` 使用 Codex CLI 和任务私有的 Git 检出，只允许配置 Codex Worker。Windows 上应配置原生 `codexPath`（.exe）。当前 Codex 沙箱测试中，直接模式能准备工作区和恢复回执，真实回合在 Windows 应用服务器初始化时被拒绝。Windows 上优先使用已验证的 Orca 模式。
- 可选 `"mode": "peer"` 接入受信任的本机外部执行程序。配置 `peerPath`、可选 `peerArgs` 和单独的 `dataDir`，沿用独立 Git 检出、原派工回执与取消机制。程序在任务检出中启动，从 stdin 读取一份 `orca-worker-v1` JSON，stdout 最后输出标准 `SUPER_AGENT_REPORT`。该 JSON 提供任务编号、版本、轮次、只读要求、验收条件与本轮提示。只读要求由外部程序和它的执行环境落实。

## Orca 主聊天与 GitHub 仓库

`queue-mcp.mjs` 提供提交、查询、补充、取消、暂停和继续的任务工具，可在 Orca 里作为某个 Bot 的专用 MCP。启动参数是一个文本文件的绝对路径，文件内容是目标项目配置文件的绝对路径。Bot 的主聊天调用这些工具登记任务，控制器负责选 Worker 并执行，原有 Git 工作区由 Orca 管理。

### 只读现场

在项目配置的 `siteObservations` 中登记 `id`、Ed25519 的 SPKI PEM `collectorPublicKey`、时效窗口 `staleAfterMs` 和 `devices`。设备项有 `id` 与 `metrics` 数组。私钥由独立采集进程管理。观测的 `capturedAt` 使用带毫秒的 UTC ISO 字符串，采集端与接收端需校时。

- `node agent.mjs site import <观测.json>` 导入签名观测。
- `node agent.mjs site status` 查看读数及其时效。
- `node agent.mjs site takeover` 暂停观测导入。
- `node agent.mjs site resume` 恢复并等待新读数。

帧字段为 `site`、`device`、`metric`、`sequence`、`capturedAt`、`state`、`value` 和 `signature`。采集端使用 `site-observations.mjs` 的 `observationBytes` 生成签名内容。状态为 `reading` 时 `value` 是有限数值，为 `disconnected` 时留空。

每个现场使用单独的项目与状态目录。用 `node agent.mjs site capabilities` 查看启用的 Worker 和能力分工。交接签名使用独立的 Ed25519 密钥，目标仅在 `siteObservations.trustedHandoffKeys` 中信任指定来源的 SPKI PEM 公钥。

- 来源执行 `node agent.mjs site export <任务> <目标现场> <私钥文件>`，保存输出的 JSON。发送前核对其中的验收文字是否适合交给对方。
- 目标执行 `node agent.mjs site receive <交接文件>`。同一来源版本重复导入返回原任务。交接保留验收项和来源指纹，目标仍用自己的工作区、证据及复核流程验收。
- 迁移路由策略时，目标现场用自己的验收数据独立回放，并按第 3 阶段的策略版本流程启用。导入任务无需复制另一现场的策略设置、数据库或批准记录。

配置 `"github": { "repository": "本地项目对应的仓库名" }` 后，只有主聊天把当前任务标记为需要 GitHub 仓库，才进入建仓流程。总控优先复用项目已配置的 GitHub remote，否则核对当前 GitHub CLI 账号和同名仓库，必要时创建私有空仓库。这个流程不连接本地 remote，也不推送代码。账号未登录、同名公开仓库或多个 GitHub remote 会在任务里显示为待处理。登录后可以通过主聊天更新该任务以继续。

试用版的动作策略已接入本地交接分支。启用审批后可设置 `"actionPolicy": {"version":"pilot-1","mode":"shadow","rules":{"local_handoff":"allow"}}`。影子模式记录规则判断，仍走手工卡。改成 `enforce` 后，只有当前干净提交等于已复核 SHA，才可自动创建系统交接分支。执行前再次校验提交和规则指纹。其他动作沿用原流程。

`node --test acceptance.test.mjs routing.test.mjs github-repo.test.mjs` 可重跑本地调度测试。测试使用真实 SQLite、模拟 Worker 和模拟 GitHub 命令。

## 实际验收

- 隔离 Git 仓库里，DeepSeek V4.1 Flash 调查和 GPT‑6.2‑Sol 实现同时启动。调查任务在执行期间更新要求，最终按第三版要求复核，编码任务仍按第一版完成。
- GPT‑6.2‑Astra 独立检查了调查和实现结果。另一条测试提交触发了自动只读审查，完成后核实了提交内容与工作区状态。
- 直接聊天取消等待既有回合结束。受监督模式另做了主动取消，Orca 返回停止确认。独立 Watchdog 实测在总控退出后拉起替代进程。
- 补充验证了本机 Gemini 4 Hydrogen 以 Medium 作为 Orca Worker 运行，并返回隔离仓库的实际文件内容。调度和 Worker 使用各自独立的档位。
- 调度实测把普通 Python 改动分给 Sol，把偶发导出问题分给 DeepSeek 先调查。Gemini 低档作为决策模型实际返回了调查方案。隔离页面的 CSS 任务由总控自动交给 Gemini Medium 修改，再由 Astra High 核对 diff、保留的 padding 和页面计算样式。

### Model budget rollout

Stop the controller and back up its project JSON and queue state. Restart the updated
controller with the same projectPath and dataDir to keep tasks, worktrees, criteria and
approval cards. Add this optional property to the existing project JSON:

```json
"modelBudget": { "dailyUnits": 120, "taskUnits": 30, "defaultUnits": 2,
                 "workerUnits": { "sol-implement": 1 } }
```

The rates are estimated units per minute. The forecast uses the mean duration of up to
20 matching worker reports with recorded launch times, rounded up to whole minutes, with
a one-minute cold start. Quota and late reports are excluded. Historical durations seed the
forecast. Reservations begin at activation and are retained even after failed launches.
Daily usage rolls over at 00:00 UTC. Task usage includes revisions of the same task. Budget
mode uses the local router. If no eligible worker fits, the task requests input. Resume
budget-blocked tasks after adjusting limits or after UTC rollover. Provider quota errors
continue to use the persisted cooldown controlled by quotaCooldownMs.

Start actionPolicy in shadow and inspect action_policy_evaluated events. Switch to enforce
for verified handoff, local preview and quota reassignment policy decisions. The explicit local preview command
supplies user authorization, and enforce-mode deny blocks it. Merge still requires an owner
decision. Sensitive actions reject allow rules. Existing explicit deny rules remain supported.
Authorized file reads, ordinary edits, isolated tests, and fixes to failing tests use the existing task dispatch and assigned workspace. The policy applies to engine actions.

For production deployment, important data deletion, credential or permission changes,
external publication, and GitHub repository creation, an operator can register a
version-bound request with the approvals API while the task is completed or awaiting input.

```powershell
node approval-panel-api.mjs project.json prepareManual '{"id":"A-001","version":1,"type":"deploy","target":"production service"}'
```

Use `deploy`, `destructive_write`, `credential_change`, `network_publish`, or
`github_repo_create`. Enter a target label without credentials. Review the card on
desktop or a paired phone. Approval records the decision and returns the task to
awaiting input for the owner to execute and record the result.
Update both desktop and mobile code while preserving the existing queue database.
Before downgrading binaries, resolve outstanding manual-action cards using the current version.

To roll back, restore actionPolicy.mode to shadow and restart. Pending automatic handoffs
recheck the policy fingerprint. Remove modelBudget to disable enforcement. Keep the current
queue database and worktrees so newer events and active bindings survive the rollback.

### Adaptive routing rollback

Set `"routingAutoRollback": {"enabled": true, "threshold": 3}` in the project config to opt in. The default is off with a threshold of three. Read the active revision with `node agent.mjs policy`, run a trusted local comparison against that revision, then submit the report with `node agent.mjs policy replay <revision> <report.json>`. Use the promotion report's `comparisons` format. An improved report resets the consecutive count. Repeated byte-identical reports count once per revision. Disabled routing does not consume reports.

Consecutive non-improved results, including insufficient evidence from incomplete comparisons, can restore the preceding policy under a new revision. Use independently generated reports and record which revision was tested. The CLI relies on the submitter to identify that revision and does not generate or schedule replays. A missing eligible predecessor prevents automatic rollback. After a rollback, a further regression can only move further back through the restored policy's history. Guarded action approvals and active dispatches retain their existing decisions.

Inspect `node agent.mjs log` for the original and restored revisions, sample SHA-256 hashes and ingestion timestamps. Set `routingAutoRollback.enabled` to `false` to stop automatic rollback. Run `node agent.mjs policy disabled <current-revision>` to turn off adaptive routing, or use `policy enabled <current-revision> <improved-report.json>` to re-enable it after review.
