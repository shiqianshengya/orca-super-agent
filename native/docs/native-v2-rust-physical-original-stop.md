# 原操作 Rust Windows Job 执行及事实读取（隔离版本，尚非正式发布）

## 范围

本地已存在、原所有者唯一、无 worker helper 的一个已拥有 Windows Job。主端/daemon 双账本和 scope 的约束不变。新层不能把 503、host lost、socket ack、普通退出、缺记录/PID 列表、不同代次或取消当作确认已执行或确认未执行。没有增加重发预算，也没有把此单 Job 观察解释为 worker 全部资源/Helpers 完成。

源路径：已持久化原 daemon effect entry → `createRegisteredRustOriginalStopProvider` → `TerminalHost.resolveOwnedRustOriginalStop` → 原 Session/SubprocessHandle 的实际 RustPtyHandle → 私有 Rust bridge `originalWorkerStopEffectV1` → `OriginalStopAuthority` 精确原许可/持久不可重复准入 → `PtySession.consume_original_job_stop` → 实际已拥有 Job HANDLE 一次 Windows TerminateJobObject。在实际调用前复核原 root 自有进程 HANDLE、PID/FILETIME、Job 归属、原Session Arc、当前许可和持久一次占号；普通旧停止/释放不能并入或伪装此事实。实际 Job API 成功之后使用 retained exact handles，真实 root wait/exit code 与两次实际空 Job accounting 才形成 typed `OwnedJobEmptyProof`。该事实没有把外部操作因果或 worker/helper 结果推断为成功。实际结果未能证实时保持 unknown，原号不重用。

SEND 和 READ 有独立批准的 Ed25519 signer 及签名域：
- `orca.native-original-stop/send/v1\0`：严格 canonical JSON 包含原主/daemon immutable send/effect 摘要、exact dispatch/request/operation/target、nohelpers scope、实际 provider、daemon+native host+runtime generation、原 session incarnation、native root PID/FILETIME、ledger、signer pin/epoch/expiration。TS 也核这份**完整**映射，不从 envelope 推断可信登记。
- `orca.native-original-stop/read/v1\0`：独立观察者与 exact original send digest。只读已存在账本；当前真实时钟每个检查点包括最终桥回复均重新比较。持久记录如存在但 JSON/原身份/Windows退出码/完整前后 accounting 不合法，仍 unknown。读路径不创建 ledger/slot、不会调用 provider、更不会重发。
- 新宿主/daemon/runtime代次不得发送旧 grant。历史跨代次读取需当前独立 observer 登记明确授予该 exact original target+send hash，并核同 protected ledger/mode。缺历史审批立即拒绝。真实独立测试进程检验账本重开，新代次无许可时拒绝、明确测试历史许可后准确读回；不是正式生产登记。

## 正式登记的空缺

Stock `main` 传 `load_pre_enrolled_original_stop(None)`。未取得项目批准的 release build/provider identity、独立执行与历史观察签名者和通信/registry 权威源。没有环境变量、CLI、普通 socket、wire 读写 key/path 或允许测试身份变成真实登记；stock 对新 SEND/READ 返回 unknown。Rust 的 `open_enrolled` 只能打开独立预先登记账本，不能凭缺文件/pending授权创建；`provision_enrolled` 仅 test fixture 编译。真正登记组件必须另经批准，实现只允许新发行品和独立当前身份、稳定可信的原 main/daemon 状态、受保护路径和外部防数据库回滚/身份连续性。SQLite alone 不证明防回滚、物理结果不是自动签名的项目验收回执。

## 固定依赖及实测边界

Rustup 1.29.4，Rust/Cargo 1.101.0 x86_64-pc-windows-msvc，隔离进程环境；使用已存在 MSVC 14.44.35207 与 WinSDK10.0.26100.0。3项直接 Windows 锁定新增（用户已明确批准）：ed25519-dalek=2.2.0、sha2=0.10.9、rusqlite=0.40.2 bundled；保留原 35个 registry 行版本/checksum，新增 53 传递锁项，所有归档官方 static.crates.io exact SHA256 按锁核对。原工具链 baseline test7/7、strict Clippy、release build通过，baseline fmt failure单独日志；实际源码已格式化。留存每次独审新增失败与复测日志，包括真实代次历史读取失效、过期/破损历史原事实、完整TS原签名映射错配和不完整Job结构。

开发验证必须区分：合成授权/记录型 TS 测试、实际隔离Windows toy root+child 真实Job停止/原回执跨Rust进程重开的测试、stock真实native bridge已认证前端未登记拒绝、不存在的正式provider/OrcaLive真实联合验收。现有原客户端四失败（C12,C13,C15,C16）、其它 worker.start/handoff/真实所有 helpers 持久因果与正式发布门槛没有被本阶段替代。禁止推送、合并、发布、启用未经独立真实登记的产品模式。
