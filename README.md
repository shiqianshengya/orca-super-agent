# Orca Super-agent

> **S8 源码预览，禁止用于生产队列。** 默认 Orca 启动路径尚未接入 V2 接收端，派工会被拦截。此版本用于审查回执归属和停止后对账，未提供安装包。请先阅读 [复测结果与已知阻塞](review/s8/PREVIEW.md)。下方稳定版下载不包含本预览。

[2.1.0-pilot.1 主线源码与七阶段试点说明](docs/PILOT-2.md) · 加入派工对账、有限组队、故障复现与审批、总预算、双确认、只读节点、签名策略试点。下方旧版下载不包含这些新功能。

Orca 的本地多 Agent 协作扩展。主聊天把工作登记到项目队列，Worker 按依赖执行，验收卡管理证据、返工和审批，Watchdog 负责恢复总控。

[下载 2.0.1-audit.1 桌面与手机配套预发布版](https://github.com/shiqianshengya/orca-super-agent/releases/tag/v2.0.1-audit.1) · [安装方法与验证范围](RECHECK.md)。下方 v2.0.0 链接保留供旧版本使用。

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

## 自我修复证据包

在可信本地项目配置中添加以下对象。开关默认关闭。

```json
{
  "selfHeal": {
    "enabled": true,
    "adapter": "./local-heal-adapter.mjs",
    "repair": { "family": "repair-family" },
    "review": { "family": "review-family" },
    "testCriteria": { "C1": "unit" },
    "profiles": {
      "unit": {
        "test": "tests/known.test.mjs",
        "regression": ["tests/known.test.mjs", "tests/rest.test.mjs"],
        "sourcePaths": ["src/implementation.mjs"],
        "risk": "high"
      }
    }
  }
}
```

将回归清单配置为项目完整套件，并仅把确实对应测试运行的失败验收项映射到 `testCriteria`。任务失败需要当前轮次的报告及独立任务工作区的干净提交。本地 CI 使用既有 `event <json>` 入口，事件需要 `source: "local-ci"`、`status: "failed"`、完整 `commit`、唯一 `id`、`thread`（配置中的 profile 名）与 `text`。同一个已接收事件不会重复发起修复。

适配器路径相对配置文件。项目负责人提供两个不同模型家族的适配逻辑。模块导出 `repair({ workspace, failure, baseline, model })` 并返回统一格式 Git 补丁，导出 `review({ failure, baseline, patch, patchHash, model })` 并返回 `{ approved, details }`。适配器是与控制器同权限运行的可信代码，Git worktree 只隔离文件状态。模型家族由适配器配置声明。夹具使用两个本地替身验证协议。

每轮在仓库的 `work/self-heal-*` 保存失败现场、可执行参数数组、补丁、复核、回归、审批和经验记录。测试补丁限制在显式许可的现有源文件内。审批卡绑定原始提交与补丁 SHA-256。低风险由维护者复核，高风险由负责人复核。文件审批卡需负责人手动处理，现有合并和部署流程继续使用各自的审批链路。运行前确认可信提交、回归测试和适配器，测试输出会保存在本地证据包中。

回滚时将 `selfHeal.enabled` 设为 `false` 并重启控制器。按需保留已有证据。若结果记录包含 `cleanupRequired`，核对路径后使用 `git worktree remove` 清理对应隔离目录。已人工应用的修复应走项目正常回滚流程。
