# 独立原生 owned Job 物理事实签证（不是正式 Worker 停止回执）

基于已独立复核的 `3d6259ee37419f25e31153bf6f805219c408b277`，全量旧源码、旧授权/去重与未知边界不变。无额外直接依赖，Cargo.lock 与父候选完全相同。

## 实际路径和用途

真正成功的原 Windows Job OS作用只能由 native Rust owning Session 生成内部 typed `OwnedJobEmptyProof`。原已独立签名 SEND、永久原记录、实际 root HANDLE (PID + 64-bit FILETIME)、同一Job归属、真实根进程wait及两次原Job accounting空必须全部满足；丢响应/不确定/冲突仍 unknown。任何原V2 retry、owner移交、全worker/helper state不由本签证域授权。

独立第三角色（不是现有 SEND、READ signer；不是GitHub提交钥/Authenticode证书）经项目真实登记，具有 exact original target/send digest、账本连续性及当前 signer SPKI DER SHA256 + epoch/time/role 授权时，才在真实 typed observation 写入的同一SQLite事务授权签署：
- 域：UTF-8 `orca.native-original-stop/owned-job-observation/v1\0`；
- canonical exact payload：`{jobObservation,ledgerId,observedAtMs,originalSendSha256,scope,signerEpoch,signerPin,target}`。完整原target（nativeID, operationId, dispatchKey, request/target/grant hash, main/daemon fence/entry, ledger/peer/provider, daemon/session/runtime/host generation及原pty/root身份）与真实前后accounting和根exit code不可替换。
- 签前/签后/提交前重验独立当前受信signer并采真实时钟。raw事实始终可以在实际物理阶段后持久留下；第三签名缺失、过期、撤权或签名失败只能不发签证并保留unknown/raw。在同一事务中可选签证表独立永久不可改/删/替换，旧ledger无新表不得自行在open/read迁移；已存raw不可经补签或历史读取产生新签证。签名本身可能已消耗，不能推断任何新的执行许可。
- 新只读RPC `originalWorkerStopSignedObservationReadV1` 使用原独立 READ域和独立当前观察者；按原签名、实际immutable ledger及原raw事实完整匹配，核历史已批准 receipt signer SPKI/epoch/原登记和实时读授权，再返回原signed bytes。缺登记、签名或facts、错误、修改、过期均unknown。原 `originalWorkerStopReadV1` 诊断行为保留，普通发送不消费通用ACK。
- 跨语言：Rust Native bridge 只在真实 Job owned scoped proof 发可选签证；TS `verifySignedOwnedJobObservation` 依据独立注册获得（不从wire取） receipt signer公钥/epoch及不同角色；核 canonical原READ目标、originalSendSha、ledger、原root物理proof、签证域和signature，当前授权仍有效才返回 **state:'unknown', physicalOutcome:'owned-job-empty-signed-observation'**。没有正式业务应用成功标记。正常退出原句柄的独立历史查询可以观察；hostLost/替换/没有已确认新历史注册不能借原handle重连。

真实root+helper全树将需要完全独立责任：既有 worker/helper 动态查询、terminal bound unbind、context-only/remote/structured/late startup 不给原操作级完整物理证明。增加最小保护：root 私有单Job stop在真实DB CAS与最终当前main anchor都拒额外 bound setup/configured/created terminals及晚到资源；原负例真实SQLite证明旧缺口；不改变legacy stop行为，不把数据库当前无记录误解为历史全树完整。

## 独立正式登记依赖（仍缺）

Stock product `main` 无签名注册，`load_pre_enrolled_original_stop(None)`；启动/HTTP/private socket/wire不存在注册钥或路径自动注入。Runtime signer不能用GitHub SSH或旧上游SignPath证书。须有授权发行构建/产品X.509可验证身份，独立native registry实际入口、独立sender/observer/receipt身份与受保护私钥（不得存仓）、原主/daemon/Rust实际持久scope、外部抗回滚、真实所有provider/资源的历史证明。源码中的test signer只在 cfg(test)，隔离toy真实OS事实及跨语言验签证明了实际代码机制而不是production身份/验收。

发布仍 NO-GO，用户原工作树、已签发行品和GitHub保持不动。任何新证明只在指定原Job范围，不能为原C12/C13/C15/C16等失败伪造通过。正式Worker结果/OrcaLive及项目最终发布需真实独立审批。
