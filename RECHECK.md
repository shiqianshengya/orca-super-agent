## Orca Super-Agent 2.0.1-audit.1 · 公开预发布版

两个 ZIP 来自同一批验证，均在 Windows 电脑上使用。已有用户升级前请备份项目配置及队列，并在队列空闲时关闭旧的手机配对服务，避免打开原来的进程。

1. [下载 Windows x64 桌面版](https://github.com/shiqianshengya/orca-super-agent/releases/download/v2.0.1-audit.1/Orca-SuperAgent-Windows-x64-trial-2.0.1-audit.1.zip)。完整解压后运行 `Install.cmd`，包含桌面扩展和配套依赖。
2. [下载移动控制中心配套包](https://github.com/shiqianshengya/orca-super-agent/releases/download/v2.0.1-audit.1/Orca-Mobile-2.0.1-audit.1-Windows.zip)。完整解压到独立目录。已有 `OrcaSuperAgent-PLC` 项目可运行 `Open.cmd`。若使用桌面默认安装位置，在移动包目录用 PowerShell 运行 `node .\start.mjs "$env:LOCALAPPDATA\OrcaSuperAgent"`，保持进程运行，在电脑浏览器打开 `http://127.0.0.1:47631/`。
3. 在电脑核对项目和角色后，用 iPhone 或鸿蒙手机扫描二维码，在浏览器中输入一次性配对码。手机端为网页，可添加到桌面，无需安装 IPA 或 HAP。临时中继可解密通信，仅在信任中继时使用，不要传输密钥和机密内容。

### 本次变化

- 移动工作台和任务列表复用未变化的数据，按队列变更增量更新通知。前台读取与后台推送分别确认，失败可重试。
- 配对页可选负责人或成员，增加操作审计和用量统计。防止跨设备接管推送订阅。短暂断线后，同域保留登录，换域名重新配对。
- 中继使用轻量探测，已连接时连续三次探测失败才重连。补齐桌面自修复模块，修正 UTC 日预算统计，支持可选的策略回放回滚。

### 已验证范围

Node.js 22 和 26 各通过 144 项测试，验收卡插件 5 项、Edge 与 WebKit 浏览器 2 项通过。解压两份发布包后核对 52 个源码文件，直接用包内模块通过 25 项隔离测试。尚未完成 iPhone、鸿蒙真机和长时间公网稳定性验收，官方客户端单独配对也未验证。

[下载 SHA-256 校验清单](https://github.com/shiqianshengya/orca-super-agent/releases/download/v2.0.1-audit.1/SHA256SUMS.txt)
