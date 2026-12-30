# Orca Super-Agent

**从一个需求到多 Worker 协作、任务恢复、验收和审批，让 AI 的执行过程有据可查。**

Local multi-agent orchestration and auditable execution on top of Orca.

维护者：**浅笙** · [Windows x64 下载](https://github.com/shiqianshengya/orca-super-agent/releases/download/v1.4.291-superagent.20261230.2/Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe) · [发布说明](https://github.com/shiqianshengya/orca-super-agent/releases/tag/v1.4.291-superagent.20261230.2) · [完整源码快照](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b)

[为什么做这个项目](#about) · [功能](#features) · [架构与执行流程](#architecture) · [下载和试用](#download) · [源码与构建](#source) · [项目路线图](#roadmap) · [许可与贡献](#license)

> **当前提供 Windows x64 未签名预览（`v1.4.291-superagent.20261230.2`）。** 已完成 9 大模块正式运行时接入与实机 UI 实时连接修复（在打包中文界面实测确认 `Owner Main`、`Super-Agent 审批`、`核心包`、`调度者`、`原生 Worker`、`Watchdog`、`自我进化`、`模型自动调度` 全部接通）、本机 C++/Rust 编译、解包校验、隔离首次启动/重启/卸载实测及 Playwright 黄金路径（3/3）与崩溃存活（6/6）E2E 验证；外部 SignPath / Authenticode 代码签名（OrcaLive 签发态受保护部署）及云端付费模型凭据仍受外部条件限制。与上游官方 Orca 发行、历史扩展版本分开理解。

<a id="about"></a>
## 为什么做 Orca Super-Agent

在单个 AI 会话中处理一个复杂项目，经常需要反复分派工作、等待结果、找回上下文、检查模型是否偏离目标。更难处理的是一次操作超时之后：不知道刚才是否已经执行，贸然重试可能重复发送、启动或停止同一任务。

Orca Super-Agent 将上游 Orca 桌面宿主能力与项目自身的多 Agent 协作、审批和执行安全设计结合。我们的目标是让主控负责目标、任务计划和验收条件，Worker 在各自受约束的工作上下文中并行处理能够并行的工作，必要时由人工完成明确审批。任务和原操作证据应是可持久化、可对账、可以恢复的，而不是只依赖聊天内容。

本项目由浅笙独立维护，基于 [stablyai/orca](https://github.com/stablyai/orca) 的开源项目开展开发。源码中包含上游和第三方组件，保留各自版权与许可；不是上游团队的官方发行。

<a id="features"></a>
## 核心功能

下列功能分别注明**既有扩展、当前固定源码中的实现及尚未验收的生产接线**。看到源码、通过隔离测试和完成终端用户整机验收是不同的证据层次，不能互相替代。

### 1. Super-Agent 主控与多 Worker 协作

- 将用户目标拆分为可追踪的任务，支持任务之间的依赖、阶段条件及处理顺序。
- 多 Worker 可分别执行不同工作，主控汇总报告、待处理问题、返工与验收情况。
- 保留真实 Worker、Run、原操作与执行上下文关系；主控不会仅凭一个消息就推断所有子操作已经完成。

**实现资料：** [既有调度、模型与恢复扩展](outputs/orca-super-agent/README.md) · [桌面主进程 Owner Main 注册](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/super-agent/super-agent-owner-main-enrollment.ts) · [Super-Agent 核心运行时宿主](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/super-agent/super-agent-core-runtime-host.ts) · [owner-main 组合接线源码](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/rpc/super-agent-native-owner-main-composition.ts)。已完成主进程启动接入与隔离联调；真实云端付费模型与签发态生产环境仍需外部凭据和代码签名。

### 2. 持久化任务、队列与恢复

项目不以一个进程或一轮聊天的结束作为任务已经完成的证明。Run、Worker、派工记录、请求、原状态和执行结果需要能够在重启后由已有记录追踪；异常恢复时应读取原任务/原操作，而不是新建一个可能重复执行的操作。

当前原生源码包括 [Run 持久化与绑定](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration/db/runs)、[Worker dispatch 生命周期](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration/db/worker-dispatch) 与 Watchdog 心跳/异常恢复接线。已完成隔离首次启动、重启、卸载实测以及 Windows 主进程崩溃后守护进程与存活终端重连验证（`win-crash-survival-e2e` 连续两轮 6/6 通过）。

### 3. 权威回执、重复执行防护

这是 Super-Agent 的执行安全重点：一个发出去的操作应当有明确且不可混用的身份，响应应对应原请求、正确授权和真实接收端，而不仅仅是 HTTP 状态或本机日志。

- **确认已执行：** 依据可信原操作证据继续处理，不重新发送相同动作。
- **确认未执行：** 只有得到有权证明的原操作结果，且符合当前授权与重试限制，才考虑重试。
- **结果未知：** 保持去重约束、停在未确认状态，直到获得能核验的证据。503 和超时本身不证明未执行。
- **迟到回执与跨进程恢复：** 必须绑定原操作、身份和作用范围，不能用另外一个请求的证据推进原任务。

当前实现可查 [mutation receipt 持久化源码](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration/db/mutation-receipts)、[原生 stop fence](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration/db/worker-dispatch/native-worker-stop-fence.ts) 和 [原操作只读查询](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration/db/runs/super-agent-original-native-read.ts)。这些原生安全组件已通过单元测试与本地隔离联调；正式签名接收端仍需外部代码签名证书登记，不能将本地测试替代生产签名证据。

### 4. 审批、验收卡与监督

- 验收卡记录任务目标、证据、检查条件及返工结果。
- 审批需要绑定实际目标、版本和权限范围；拒绝、过期或不确定的授权都不能用来扩大执行权限。
- 主控与已有 Worker 审批流负责组织需要人工处理的信息。涉及正式部署、权限提升或发布等项目规定的人工作用边界，自动化不能绕过。

[既有验收卡](outputs/orca-approval-card/README.md) · [内置启动审批插件 `stablyai.superagent-approvals`](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/resources/plugins/launch/stablyai.superagent-approvals) · [原生 Worker 审批实现](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration/workers/approvals) · [桌面审批入口实现](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/renderer/src/components/plugins/integration/open-super-agent-approvals.ts)。审批插件已纳入安装包并在隔离首次启动中自动引导至 `plugins.lock.json`，首次使用需用户显式授权。

### 5. 自动化、异常恢复与自我进化

既有扩展示范将本地 CI 失败转成项目工作项，在可信隔离工作区复现、修复、独立复核和回归，最后回到相应审批链路。它不是一个自动替用户合并或上传代码的许可。

当前原生宿主包含 [自动化 RPC 实现](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/rpc/methods/automations)、[自我进化管理器](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/super-agent/super-agent-evolution-manager.ts)（默认关闭，支持按项目显式授权、验证门禁与版本回滚）以及 [模型自动调度与预算网关](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/super-agent/super-agent-model-router-host.ts)（支持运行时凭据注入、预算上限与自动降档/拦截；真实云端计费模型需用户自行注入凭据）。

### 6. 移动配套控制中心

历史配套包提供手机与桌面队列配对的工作流，可用于远程查看任务、补充要求、参与审批和验收。使用前先核实版本、队列及临时中继服务的信任范围；不要经不可信中继传输秘密。

[历史移动端说明](mobile/README.md) · [旧版移动验收](docs/releases/v2.0.0/Orca-Mobile-2.0.0-Acceptance.md)。历史包不是本次 EXE 已验收的一体化新版移动端。

### 7. 基础桌面、终端及远端资源

本项目以 Orca 上游的基础桌面宿主、会话、原生终端组件等源码作为载体，保留上游来源及相应原生资源。此次真实 Windows x64 构建在本机重新编译了 C++/Rust 原生模块并核验了完整远端目标模板结构和哈希；其余平台的目标专用原始制品来自可核验的上游官方发行来源。Windows 以外没有完成实际运行验收，本次不发布其他平台安装包。

[原基础 Orca 源码与完整说明](https://github.com/stablyai/orca) · [此次公开完整源码快照（6b40ccc3…）](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b)。

### 8. OrcaLive、ThesisFlow 与可信更新

这些应和此次基础预览明确区分：

| 模块 | 开发方向 | 本次状态 |
| --- | --- | --- |
| OrcaLive | 独立辅助与监督、观察屏幕、经授权的输入和真实 Worker 连接 | 主机注册与视频/控制通道授权源码已合入本次快照 [`live/`](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/live) 并通过 C++/C# 及 183 项 agent-tests；因缺少外部 SignPath / Authenticode 证书，受保护目录 `C:\Program Files\OrcaLive` 签发态主机验证保持 fail-closed |
| ThesisFlow | 论文与文档相关的实验扩展 | 独立实验；不在当前固定 EXE 源码树中作为已交付正式模块 |
| 可信自动升级 | 同一产品更新源、版本和制品签名验证 | 安全边界已有源码；未完成正式签名、受信安装和更新联合验收，此预览不提供自动更新元数据 |
| 正式 V2 宿主与模型 | 可信身份登记、原操作承诺与独立证据、预算和真实模型侧接口 | 桌面主进程 Owner Main、核心包、Controller/Worker/Watchdog 与回环 HTTP 预算选档网关已完成接入与隔离验收；真实外部云端付费模型需运行时注入用户凭据 |

<a id="architecture"></a>
## 架构与执行流程

下面示意的是**项目设计及现有源码模块的关系**。它汇总了历史扩展和新原生宿主的职责，其中虚线表示尚待正式接线与真实联合验证的边界，不代表此次 EXE 已完整跑通图中所有模块。

```mermaid
flowchart TD
    U["用户目标 / 人工审批"] --> C["Super-Agent 主控与验收条件<br/>既有扩展"]
    C --> Q["任务队列 / 依赖 / 持久化任务"]
    Q --> W1["Worker A"]
    Q --> W2["Worker B"]
    Q --> W3["Worker C"]
    W1 --> R["原请求与执行记录"]
    W2 --> R
    W3 --> R
    C -. "受保护 owner-main 正式接线待验收" .-> N["原生 Run / Worker dispatch"]
    N --> L["持久 mutation receipts / stop fence<br/>原操作状态"]
    R --> J["核对证据与原操作状态"]
    L -. "独立接收端权威待登记" .-> J
    J -->|有可信执行证据| V["继续任务 / 通过验收"]
    J -->|受权且证明确未执行| Q
    J -->|未知 / 证据不足| H["保持去重 / 等待原回执"]
    J -->|需人工判断| U
    V --> C
```

一个典型任务流程的设计逻辑是：

1. 主控接受目标，确定可交付结果，将任务及依赖收录于队列。
2. Worker 按权限、依赖及工作上下文领取任务。在历史扩展与新原生模块中，都需要将原身份和当前执行范围对应起来。
3. 每项外部操作有自己的原始请求身份与执行记录；结果返回时，核对原身份、授权和证据，不根据一个模糊状态宣布成功。
4. 遇到超时、503、服务中断、进程退出或迟到回执，先保留未知与去重边界。只有具有独立权威的结果才推进原操作。
5. 主控收集回归、复核、验收及返工信息。需要人工审批的边界留给有权人；正式部署沿适用项目审批链执行。

新底层架构以 TypeScript 源码为主；JavaScript 可以是其构建产物。项目仍包含 Electron 宿主、SQLite 持久状态以及实际所需的 Rust/C/C++ 等原生组件，不声称 Windows 专用功能全部由单一编程语言实现。

<a id="download"></a>
## 下载 Windows x64

[**下载 Orca Super-Agent 1.4.291-superagent.20261230.2 Windows x64 未签名预览安装器（EXE）**](https://github.com/shiqianshengya/orca-super-agent/releases/download/v1.4.291-superagent.20261230.2/Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe)

[发布说明与资产](https://github.com/shiqianshengya/orca-super-agent/releases/tag/v1.4.291-superagent.20261230.2) · [源码归档 ZIP](https://github.com/shiqianshengya/orca-super-agent/releases/download/v1.4.291-superagent.20261230.2/Orca-Super-Agent-source-20261230.2.zip) · [SHA256SUMS.txt](https://github.com/shiqianshengya/orca-super-agent/releases/download/v1.4.291-superagent.20261230.2/SHA256SUMS.txt) · [上一版基线预览](https://github.com/shiqianshengya/orca-super-agent/releases/tag/v1.4.291-super-agent-win64-baseline-b42c86ff) · [全部历史发布](https://github.com/shiqianshengya/orca-super-agent/releases)

| 项目 | 信息 |
| --- | --- |
| 发布版本 | `1.4.291-superagent.20261230.2`（Windows x64 Unsigned Preview） |
| 安装器 | `Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe` |
| 大小 | 240,114,768 字节（约 228.99 MiB） |
| SHA-256（安装器） | `5da2126c67877699378f86c27995e4e30570d506ec3fa8233d99d7e3f240f272` |
| SHA-256（源码包） | `6b44b0352b4a466bc68c4abc7585aeb2665596b2472797b14233028f399024d0`（`Orca-Super-Agent-source-20261230.2.zip`，136,582,783 字节） |
| 代码签名 | **NotSigned**，未进行 Authenticode / SignPath 签名 |
| 验证 | 真实打包 `Orca.exe` 中文界面实测确认 8 项运行时状态全部连通、内置审批插件授权激活无错、NSIS 打包与 5,181 文件解包校验、`smoke:windows-pty-native-capability`、Vitest 63/63、Rust 42/42、OrcaLive `agent-tests` 183/183、Playwright 黄金路径 3/3 与崩溃存活 6/6 全部通过，发布后已重新下载核对 SHA-256 |
| 重要边界 | 缺少外部代码签名证书（OrcaLive 受保护目录签发态主机验证保持 fail-closed）、不含硬编码外部付费模型凭据、不提供自动更新元数据 |
| 发布标签 | `v1.4.291-superagent.20261230.2`（prerelease、非 latest；不替换旧正式版本） |

### Windows 快速试用与完整性验证

1. 使用本页的**本项目 GitHub** 下载链接，仅试用 Windows x64 版本。
2. 检查 SHA-256 与上表完全一致：

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe
Get-AuthenticodeSignature -LiteralPath .\Orca-Super-Agent-1.4.291-Windows-x64-unsigned.exe
```

3. 这是未签名预览。Windows 可能提示未知发布者；请勿为了试用关闭安全防护。如果系统政策不允许未签名文件，停止试用，不降低信任设置。
4. 优先在独立目录与隔离 `userData` 中试用安装、启动和卸载，不要直接覆盖已有正式 Orca 安装或真实任务队列。
5. 在尚未配置正式代码签名或云端凭据的受保护入口遇到拒绝时，它属于预期安全边界而非可放宽的限制。提交问题可附可复现步骤、版本和不含密钥的相关日志。

当前安装程序保留上游版本元数据 `1.4.291` 和原作者信息。它由本项目固定源码隔离构建，不是 stablyai/orca 官方签名安装程序。

<a id="source"></a>
## 完整源码与本地开发

- [此次 Windows 预览完整源码分支 `source/windows-x64-superagent-20261230`](https://github.com/shiqianshengya/orca-super-agent/tree/source/windows-x64-superagent-20261230)。
- [不可变公开源码快照 `711b4d016571859f3cd2be917de1c17c7b63e60b`](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b)（Git Tree `7da5782795ab8610551db96ca1992034487622ee`，与 `Orca-Super-Agent-source-20261230.2.zip` 一致）。
- 上一版基线源码分支 [`source/windows-x64-baseline-b42c86ff`](https://github.com/shiqianshengya/orca-super-agent/tree/source/windows-x64-baseline-b42c86ff)（`e6d773d25a4aeeb2473d216e435d532cfb0c41bb`）保留不变。
- 当前默认分支 `main` 保持轻量扩展仓库与发布索引结构（符合 [LICENSE-SCOPE.md](LICENSE-SCOPE.md)）；完整桌面与 OrcaLive 源码位于上述独立源码快照分支。

### 源码结构

| 路径 | 职责 |
| --- | --- |
| [native/src/main/runtime/super-agent](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/super-agent) | Owner Main 注册、核心包运行宿主、Controller/Worker/Watchdog、自我进化与模型自动调度网关 |
| [native/src/main/runtime/orchestration](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/orchestration) | 原生运行期协调、Run、Worker 派工与持久化 |
| [native/src/main/runtime/rpc](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/main/runtime/rpc) | 受保护的运行期 RPC、主控接线和原操作入口 |
| [native/src/renderer](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/src/renderer) | Electron 前端与审批等交互入口 |
| [native/resources/plugins/launch](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/resources/plugins/launch) | 内置启动插件清单（含 `stablyai.superagent-approvals`） |
| [native/native](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/native) | 平台专用 Rust/C++ 原生组件与真实系统资源边界 |
| [live](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/live) | OrcaLive 主机验证、视频捕获与控制授权源码及测试 |
| [native/config](https://github.com/shiqianshengya/orca-super-agent/tree/711b4d016571859f3cd2be917de1c17c7b63e60b/native/config) | 构建、验证、类型检查和软件打包配置 |
| `outputs/orca-super-agent`、`outputs/orca-approval-card`（main） | 原有扩展调度/审批及历史开发资料 |

### 构建与开发入口

固定快照实际 [native/package.json](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/package.json) 要求 Node.js **24**（验证版本 `24.24.0`）、锁定 pnpm **12.18.0**。开发还涉及固定原生工具链、Electron 45.4.1、Windows SDK/MSVC（VS 2022 C++ Build Tools）、Rust（`1.101.0`）、Python 3.12、项目定义的共享构建产物及完整远端目标模板（详见快照内 [BUILD-zh.md](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/BUILD-zh.md)）。遵循项目锁文件和安全策略，不要为完成构建而跳过完整性验证。

取得上述固定源码和批准的锁定依赖后，实际 package scripts 包括：

```powershell
node --version
pnpm --version

pnpm install --frozen-lockfile
pnpm run build:packages
pnpm run typecheck:ci
pnpm run test:node
pnpm run test:rust
```

原生开发与构建另有这些真实项目脚本：

```powershell
pnpm run dev
pnpm run build:cli
pnpm run build:electron-vite
pnpm run build:native
pnpm run build:orcad-template
pnpm run build:win
```

上面是项目实际脚本名称，不是承诺任意新签出或者单台 Windows 主机可以独立生成完整发行包。完整目标模板可能需要多个目标系统的如实构建或可验证来源制品。本次 Windows 预览使用已验证、隔离的锁定依赖与原打包前置检查，并由原 Windows 打包器生成 NSIS 安装器；原材料、编译器、原生资源和构建配置未获正式信任资格的，不可伪造签名或替代生产验收。不同环境可能有具体前置阻塞，低内存时应控制编译并发，不减少检查范围。

历史扩展需要 Node.js 22.13 或更新版本，与此次完整桌面源码的 Node 24 工具链不同；旧版具体命令和文档保留在下方。

<a id="roadmap"></a>
## 项目路线图与验收进度

| 方向 | 当前进度 |
| --- | --- |
| Windows x64 集成预览（`1.4.291-superagent.20261230`） | 已完成 9 模块修复、本机 C++/Rust 编译、NSIS 打包、解包核验与未签名 prerelease 发布（已回下载复核 SHA-256） |
| 隔离安装与桌面端 E2E | 已通过隔离首次启动/重启/卸载实测、Playwright 黄金路径 3/3、崩溃存活 6/6（连续 2 轮）与回环 HTTP 预算/进化回滚验证 |
| 真实云端模型账户联调 | 待用户在运行时注入真实 API 凭据并设定小额预算实测（包内不含硬编码密钥） |
| OrcaLive 签发态受保护部署 | 主机注册与通道授权源码与测试已通过；待获取外部 SignPath / Authenticode 代码签名证书后部署至 `C:\Program Files\OrcaLive` 实测 |
| 正式可信自动升级 | 待受信签名、更新制品和实际原生安装协议联合验收 |
| 其他平台 | 本次不提供 Linux/macOS 安装包，保留跨平台原有源码与目标模板来源 |

[工程路线图](ROADMAP.md) · [审计与已知限制](AUDIT.md) · [安装与验证范围](RECHECK.md) · [更新记录](CHANGELOG.md)。

<a id="license"></a>
## 许可、隐私与贡献

维护者：**浅笙**。欢迎提交可复现的问题及经测试的改进，尤其是跨进程恢复、原操作状态、权限边界、审批、真实回执和 Windows 实际安装的问题。

- [GitHub Issues](https://github.com/shiqianshengya/orca-super-agent/issues)：说明所用版本、平台、复现步骤、预期结果与实际结果，移除凭据、Cookie、私钥和项目秘密。
- 不提交未经独立复核的正式接收端身份、签名密钥或能绕过权限边界的修改。超时或未知状态必须保留原失败/去重语义。
- [固定原生源码快照的 LICENSE](https://github.com/shiqianshengya/orca-super-agent/blob/711b4d016571859f3cd2be917de1c17c7b63e60b/native/LICENSE) 保留上游 MIT License 与 Lovecast Inc. 版权。用户新增原创的 MIT 许可范围以 [LICENSE-SCOPE.md](LICENSE-SCOPE.md)（见 [PR #22](https://github.com/shiqianshengya/orca-super-agent/pull/22)）为准，不替上游或其他第三方重新授权。
- 上游来源：[stablyai/orca](https://github.com/stablyai/orca)；保留其及第三方组件实际版权、许可和归属，不使用上游身份冒充本项目正式签名。
- [隐私说明](PRIVACY.md)：实际数据范围、配对和外部适配器以相应文档与授权设置为准。

---

## 既有扩展与历史版本资料

以下保留用户项目原有扩展介绍、历史下载、安装、移动配套及自修复文档，不是顶部 Windows x64 新预览的联合验收结论。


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
