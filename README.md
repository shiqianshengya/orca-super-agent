# Orca Super-agent

Orca 的本地多 Agent 协作扩展。主聊天把工作登记到项目队列，Worker 按依赖执行，验收卡管理证据、返工和审批，Watchdog 负责恢复总控。

## v2.0.0 · 移动控制中心

[下载 Windows 手机配套包](https://github.com/shiqianshengya/orca-super-agent/releases/download/v2.0.0/Orca-Mobile-2.0.0-Windows.zip) · [验收记录](docs/releases/v2.0.0/Orca-Mobile-2.0.0-Acceptance.md) · [发布文件和校验值](https://github.com/shiqianshengya/orca-super-agent/releases/tag/v2.0.0)

手机和电脑共用桌面项目的任务队列。支持远程派工、补充要求、回答问题、审批、通过验收、指定返工和全部返工。原工作区、依赖、验收条件和审批校验继续由桌面引擎管理。

1. 先准备同版桌面扩展，参考[桌面构建说明](distribution/build-trial-bundle.md)。移动配套包依赖已有桌面队列，不会安装或升级桌面引擎。
2. 在 Windows 上解压配套包。已有项目安装在 `%LOCALAPPDATA%\OrcaSuperAgent-PLC` 时，双击 `Open.cmd`。如果使用桌面安装器默认目录，在配套包目录用 PowerShell 运行 `node .\start.mjs "$env:LOCALAPPDATA\OrcaSuperAgent"`，再在电脑打开 [配对页](http://127.0.0.1:47631/)。自定义安装目录可将最后一个参数改为实际路径。请先核对目标队列。
3. 在自己的手机上扫码，使用 Safari 或华为浏览器添加到桌面，再从图标打开并输入电脑生成的一次性配对码。详见[移动端说明](mobile/README.md)。

临时公网入口经 localhost.run 中继并在中继处终止 HTTPS。配对设备可读写队列，仅在信任该服务时使用，勿传输秘密。临时域名可能变动。每台电脑使用自己的账号、模型代理、队列和配对码。

## 文档

- [安装与配置](distribution/README.md)
- [构建 Windows 安装包](distribution/build-trial-bundle.md)
- [调度、模型与恢复](outputs/orca-super-agent/README.md)
- [验收卡](outputs/orca-approval-card/README.md)
- [七阶段实施与验收](ROADMAP.md)
- [更新记录](CHANGELOG.md)
- [队列性能、属性测试与已知限制](AUDIT.md)

本地回归需要 Node.js 22.13 或更新版本。在 PowerShell 中运行：

```powershell
$tests = Get-ChildItem outputs/orca-super-agent/*.test.mjs
node --no-warnings --test $tests.FullName
```

性能回归使用一次性 SQLite 队列：

```powershell
node --no-warnings distribution/bench-queue.mjs
```
