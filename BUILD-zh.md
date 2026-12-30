# Orca Super-Agent Windows x64 集成预览源码（2026-12-30 修复版）

维护者：**浅笙**。上游 [stablyai/orca](https://github.com/stablyai/orca) 及所有第三方组件保留原有版权、许可与归属（见仓库根目录 `LICENSE-SCOPE.md` 与 `native/LICENSE`）。本源码快照不含签名材料、私密历史、密钥、用户配置、真实账户或任务队列。

## 目录结构

- `native/`：桌面端完整源码（基于 `stablyai/orca@98bb6c116ee9f2844960515b787a1bfa1e281056` 及 `c13274b32ca33b6b980f5c2fa710ac1d5cf11a20`），已合入 `worker-test.patch`、`catalog.patch` 及本次 9 大模块正式运行时接线、审批插件打包与 E2E 修复：
  - **Owner Main**：`src/main/runtime/super-agent/super-agent-owner-main-enrollment.ts` 接入 `src/main/startup/main-process-ready-runtime.ts`，提供进程级 Ed25519 签发器并在退出/退休时 fail-closed。
  - **Super-Agent 审批插件**：将 `stablyai.superagent-approvals` 纳入 `resources/plugins/launch/` 与 `bundled-plugins.json`，并完善 `src/renderer/src/components/plugins/integration/super-agent-approval-target.ts` 与 `open-super-agent-approvals.ts` 首次安装与显式授权入口。
  - **Super-Agent 核心包 / Controller / Worker / Watchdog**：`src/main/runtime/super-agent/super-agent-core-runtime-host.ts` 接入 `verifyProductSuperAgentCore` 完整性校验、原生任务队列调度、Worker 执行/选档回传、Watchdog 心跳/有界恢复与退出清理。
  - **自我进化**：`src/main/runtime/super-agent/super-agent-evolution-manager.ts` 保持默认关闭，补齐按项目显式授权、启用开关、验证门禁与版本回滚。
  - **模型自动调度**：`src/main/runtime/super-agent/super-agent-model-router-host.ts` 与 `super-agent-model-gateway.ts` 提供运行时凭据注入、预算上限（`maxCalls`/`maxCostMicros`/过期/并发锁）、自动选档与达限降档/拦截。
  - **Playwright 崩溃存活 E2E 修复**：`tests/tools/win-update-e2e/app-driver.mjs` 与 `tests/tools/win-crash-survival-e2e/run.mjs` 补齐 `focusActiveTerminal` 的异步弹窗关闭重试及重连探测瞬态重试。
- `live/`：OrcaLive 源码与测试（基于 `21ed5fe98a7c954a70878f29f5e2eef9bf5ab4f8`），已更新 `src/InstallVerification.cs`（`ConfigureApprovedSigners`、`TrustedHostRegistration`、`TrustedHostRegistry`）、`src/OwnedProcess.cs`（强制校验可信注册主机）及 `src/AgentChannel.cs`（`StartFormal` 与视频传输/控制授权 fail-closed 校验）。
- `client/`：核心兼容客户端 7 个模块。
- `external.json`：其余 8 个远程目标（66 个文件）来自上游 `v1.4.291` 的校验清单。
- `live-source.json`：编译生成的 `native/resources/super-agent-core/live-data` 来源清单。
- `ci-fix.patch`：针对 `out/relay` 环境变量处理的补丁。

## 构建环境与说明

- 工具链：Node `v24.24.0`（SHA-256 `48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e`）、`pnpm 12.18.0`、Electron `45.4.1`、Rust `1.101.0` (`stable-x86_64-pc-windows-msvc`)、VS 2022 C++ Build Tools `17.14.47`、Python `3.12.10`、.NET Framework 4。
- Windows x64 预览打包配置：`native/config/super-agent-windows-preview.cjs`；OrcaLive 清单校验脚本：`native/config/orcalive-stage.cjs`。
- 注意构建顺序：需在 `pnpm run build:electron-vite` 之前执行 `pnpm run build:cli`（并在构建 electron-vite 前清理 `out/main`），以确保打包主进程依赖校验通过。

## 安全与签名边界说明

- 本版本为 **未签名预览版（NotSigned）**，未获 SignPath / Authenticode 代码签名证书，不包含自动更新元数据。
- OrcaLive 受保护目录（`C:\Program Files\OrcaLive`）与签名校验默认 fail-closed，待配置正式签名证书指纹并签名部署后方可放行观察/自主主机校验。
- 源码与安装包不含任何内置 API 密钥；真实外部付费模型联调需由使用者在运行时自行注入凭据并配置预算上限。
- 请在独立目录测试，勿直接覆盖现有正式 Orca 安装及任务队列。
