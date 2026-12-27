# Worker 失败后的恢复与复测

## Watchdog 定时巡检

后台总控管理派工。Orca 的 Watchdog Bot 定时查看同一队列。已有定时巡检时，更新原自动化的提示词，沿用原会话、触发计划和权限。拉取源码不会自动改写本机已保存的自动化。

在项目安装目录中，可以用 PowerShell 单独检查巡检结果。项目配置需要绑定 Orca Run。

```powershell
& (Get-Content .\node-path.txt -Raw).Trim() --no-warnings .\orca-super-agent\agent.mjs patrol --config .\project.json --json
```

命令以只读方式打开队列，查询当前 Run 的终端清单。它不会领取任务、发起派工或释放终端。正常空闲时返回 `{"healthy":true,"active":[],"candidates":[]}`。其中 `healthy` 检查总控进程和心跳，模型连通性要另行核对。

下面是可复用的巡检提示词。先把三处尖括号占位符换成本机绝对路径，避免依赖 Bot 的工作目录。

```text
只做本轮 Watchdog 定时巡检。先在 PowerShell 执行
& "<Node 可执行文件>" --no-warnings "<安装目录>\orca-super-agent\agent.mjs" patrol --config "<项目配置文件>" --json
以本轮结果为准。healthy 为 true 且 active 和 candidates 均为空时，立即只回 NO_REPLY。读取失败、心跳异常或身份不明时报告异常并保留现场。
只对 active 中有准确派工号的任务用 orca orchestration worker-show --dispatch <id> 核查心跳和进度。必要时只查当前任务状态和交接。按原巡检规则处理卡死、纠偏和空转。先核对原回执，改派由唯一总控办理。人工停止、权限审批和当前模型拒绝留给人工，不重试或绕过。
末尾只核对 candidates。重新巡检并查 worker-show，确认仍在名单内、已结束、未复用、未要求保留且任务不在进行中，方按原规则回收。不要翻历史收件箱、旧会话日志或已终结任务。没有异常时只回 NO_REPLY。
```

验收时，用 `orca automations runs --id <自动化 ID> --json` 核对计划时间、触发来源和结果。定时执行的 `trigger` 应为 `scheduled`，完成后 `status` 应为 `completed`。再检查两个会话有无新增错误。按任务、版本和轮次核对启动事件和恢复回执，并与该 Run 的实际 Worker 编号比对。同一轮恢复已有回执不应触发新派工。

## 会话历史与可选备用线路

DSH 续作插件会核对 Orca 收件箱与会话记录。对已核实的历史失败通知，后续上下文使用审计引用，原记录保留。回执尚未写入时保留原文，后续轮次再次核对。当前的中英文服务拒绝会结束请求，不能触发备用线路或自动续作。

如需同型号备用线路，先确认本地已配置并信任该服务商，且它能接收相同的会话内容和工具参数。在 [ACP 配置](../distribution/README.md) 的 `orca-continuity` 插件中，可紧接 `projects` 行、以相同缩进添加单行设置。将 `backup` 换成本机已配置的服务商标识，模型名使用该线路实际支持的 Flash 型号。

```yaml
quotaRoute: {"provider":"backup","model":"deepseek/deepseek-v4.1-flash"}
```

未配置时不会切换。只有主线路在输出前明确返回可识别的账号池不可用或模型限流错误时，插件才会在同一轮使用备用线路，沿用请求参数。实际可用上下文和输出上限由服务商决定。

## 额度耗尽

Orca 可能只在最后一条状态中写入 `hit its usage limit`，并通过 `usageLimitReached` 通知安排自动续跑。旧调度者有时一直等待报告，用户手动换模型后任务才继续。

调度者现在核对会话、任务、派工和 Worker 身份。停止原 Worker 前再查一次会话。若会话已恢复，继续跟踪原派工。若停止回执丢失，重启后按原派工核对停止状态。只有确认停止且项目策略允许时，才为该子任务选择下一位 Worker。若重试阶段的合格模型都在冷却，队列保存最早恢复时间，届时重新走正常派工检查。

## 模型服务拒绝请求

会话可能只留下 `user sensitive words detected` 错误，缺少结束状态。错误正文还可能引用看起来像额度告警的文字。调度者核对当前会话的活动状态、最后一条完整错误和原始回执，优先接收符合任务编号、版本和轮次的报告。45 秒后仍缺报告，任务转为需要补充。受管任务随后保留 10 分钟的迟到报告核对窗口。

如果在普通聊天中反复出现同一拒绝提示，先核对最近的输入和工具返回内容。可以保留原记录，使用客户端的会话压缩功能整理必要上下文，再补充要求。服务商仍会按自身规则审核请求。

如需限制 DSH 附加诊断日志的上传，可在本机 ACP 配置的插件列表中检查 `session-log-deepseek`，按需将该条目的 `config.enabled` 设为 `false`。这项本机设置会影响后续诊断信息的可用性，调度者不会自动改写个人配置。

## 隔离验证 · 2026-12-25

使用临时 SQLite 队列和模拟 Orca CLI 回执，覆盖直接聊天与受管 Worker。浏览器使用本地测试服务和模拟派工。以下结果衡量调度逻辑和界面兼容性，真实服务商的额度恢复时间由服务商决定。

| 检查 | 结果 |
| --- | --- |
| 新增回归测试 | 在 `b03063a` 上 8 项断言失败，修复后 8 项通过。覆盖并发观察、丢失停止回执、重启、错配会话、冷却唤醒和迟到报告 |
| 仓库内全部 `*.test.mjs` | Node 22.13.1 与 26.14.0 各 164 项通过，跳过 0 项 |
| 历史回放 | `d0dbe5e` 上的 10 项和 `b03063a` 上的 8 项均复现，修复版 18 项通过 |
| 旧队列兼容 | 8 份状态快照、5 次模拟派工、48 条事件一致，旧队列可重新打开 |
| 浏览器 | Chromium 和 WebKit 各通过 1 项手机与桌面操作测试 |
| Z3 | 8 个 UNSAT 和 5 个 SAT 均符合预期。P65 展示了引用额度词导致误判的反例，并在布尔模型内验证了拒绝与额度改派互斥 |

在完整 Git 克隆的仓库根目录执行 `node --test outputs/orca-super-agent/worker-failure.test.mjs` 复测本次场景，执行 `node distribution/repair-history.mjs` 对照历史版本。安装 `z3-solver` 并使 Node 能加载它后，执行 `node distribution/check-invariants.cjs` 检查模型。
