# Orca Super-agent

Orca 的本地多 Agent 协作扩展。主聊天把工作登记到项目队列，Worker 按依赖执行，验收卡管理证据、返工和审批，Watchdog 负责恢复总控。

当前基线来自 `trial-2026.12.09.3`。定制运行文件与已安装发布版的 23 项清单逐一核对。模型代理、GitHub 授权和项目队列在各自电脑上配置。

- [安装与配置](distribution/README.md)
- [构建 Windows 安装包](distribution/build-trial-bundle.md)
- [调度、模型与恢复](outputs/orca-super-agent/README.md)
- [验收卡](outputs/orca-approval-card/README.md)
- [七阶段实施与验收](ROADMAP.md)
- [更新记录](CHANGELOG.md)

本地回归需要 Node.js 22.13 或更新版本。在 PowerShell 中运行：

```powershell
$tests = Get-ChildItem outputs/orca-super-agent/*.test.mjs
node --no-warnings --test $tests.FullName
```

性能回归使用一次性 SQLite 队列：

```powershell
node --no-warnings distribution/bench-queue.mjs
```
