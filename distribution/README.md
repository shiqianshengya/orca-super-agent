# Orca Super-agent Windows x64 离线安装包

1. 解压整个 ZIP，双击 `Install.cmd`。安装包会补齐 Orca 1.4.291、Git for Windows 2.56.1.windows.2、Node.js 22.13.1 和 GitHub CLI 2.106.1，并启动 Orca。按 Windows 提示完成必要的 MSI 安装。
2. 安装包创建本地试用项目、启用随包验收卡，并启动 Watchdog。已有同一安装的调度者会直接接通。首次使用时，在 Orca 左侧新建名为「调度者」的本地 Bot，在创建页选好自己的代理并确认。队列会在后台绑定，验收卡会提示待完成的步骤。
3. 在调度者里新开聊天，试发「只读检查项目 README，汇报用途，并给出文件路径」。右侧打开「验收卡」。

Worker 留下具体问题时，可在验收卡点「回答问题」，或在调度者中指定子任务并直接答复。CLI 可运行 `node agent.mjs status A-002.3` 查当前版本和问题编号，再运行 `node agent.mjs answer A-002.3 1 v1-r2 "答复内容"`。答复保留任务版本、工作区和验收条件。改变交付要求时使用任务更新，进入新版本。

脚本默认安装到 `%LOCALAPPDATA%\OrcaSuperAgent`，并注册 Windows 登录后启动的 Watchdog。队列配置是该目录的 `project.json`，数据库位于 `state`，日志为 `queue.log`。重新安装会沿用已绑定项目并保留其队列。

模型示例使用 GPT-6.2-Sol 低档、DeepSeek 和 Gemini，按已安装并可用的 Agent 工作。可在 `project.json` 的 workers 项中把未配置的 Worker 标为 `"enabled": false`，至少保留一个可用 Worker。

安装会为项目建立 Orca 监督 Run，并接好原派工回执恢复。模糊任务可由 Gemini 辅助路由，模型不可用或额度耗尽时采用本地规则并从配置池选择 Worker。升级会保留项目、任务、已有 Run 与自定义路由。空闲队列由原 Watchdog 加载新版，在途队列会继续当前回合。

新安装默认以观察模式运行自适应调度和本地交接审批规则。观察模式记录建议，实际派工及审批仍按原流程执行。重新安装会保留项目原有的路由与审批策略配置。

GitHub 是可选项。需要时运行 `Install.cmd -ConfigureGitHub`，或使用自己的账号运行 `gh auth login`。可用 `-GitHubRepository` 指定默认仓库名。已有 GitHub remote 时沿用已登记的远端。只有任务明确要求建仓时，队列才尝试创建私有空仓库。安装包只带程序、默认规则和安装程序，试用项目在安装时生成。

想绑定自己的 Git 项目时，可运行 `Install.cmd -ChooseProject` 或指定 `-ProjectPath`。用 `-BotName` 选择已有专用 Bot 的名称或 ID。`-OrcaPath` 可指定 Orca CLI，`-NoStartup` 跳过登录启动项，`-VerifyBundle` 验证四个随包安装文件。

同一台电脑要安装第二个项目时，为它指定独立的 `-InstallRoot` 和专用 Bot 名称。自定义安装目录会生成独立的验收卡和登录启动项，卡名包含项目目录名。已有自定义目录从旧版本升级时，Orca 可能同时显示旧卡与带项目名的新卡。请使用带项目名的卡。

各官方安装文件保持原样。版本、SHA-256、发布页和上游源码地址记录在 `vendor/packages.json`。

所有人使用同一版安装包。安装会逐个校验共享运行文件。已安装目录的 `Verify-Release.ps1` 会显示本机版本、运行文件数量及发布清单指纹，方便两台电脑对照。项目配置、账号授权和任务数据由每台电脑分别维护。

安装目录包含可选的 `configure-continuity.mjs`。在使用同一个 DSH 配置的所有队列都空闲后，核对模型和代理支持的请求参数，再执行下述命令，列全该配置关联的项目路径。该工具备份并更新指定 ACP 配置中的 Flash 输出请求值 393216、上下文窗口 1048576 和续作插件路径。实际可用上限取决于服务端。

```powershell
node .\configure-continuity.mjs $acpProfile .\orca-super-agent\dsh-continuity.mjs $projectJson
```
## Watchdog 独立保活

启用登录自启的安装会注册当前用户的隐藏登录保活，每 30 秒核对一次。已配置的手机健康任务也会拉起缺失的保活进程。旧安装可在安装目录运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\run-queue.ps1 -RegisterGuard`。本地结果写入 `guard-health.log`，仅记录时间、心跳、活动数量和处理方式。计划维护前可在安装目录建立空文件 `watchdog.pause` 阻止拉起，移除后下次检查恢复。文件不会停止正在运行的进程。只有 Orca 打开且守护进程缺失才会拉起。总控仍以 SQLite 原租约和派工回执为准，心跳过期或 PID 存疑不强杀、不重派。

聊天巡检使用 `agent.mjs patrol --precheck --json --config <配置文件>` 作为 Orca 定时预检。退出码 3 表示健康且无待查项，历史显示 skipped_precheck。存在活动任务、可回收终端、心跳异常或读取异常时继续原巡检。推荐每次新建巡检会话并将结果发回原聊天，不要把旧交接正文带入下一轮。
