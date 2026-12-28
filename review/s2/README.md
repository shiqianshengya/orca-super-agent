# OpenSky 第二阶段专项交接

本次冻结的引擎代码为 98c352a5a05a0a2d8760e5e23859385f5e301182，父提交 73d22c766e98ad14f4bed888e2846d1b70027865。分支 audit/s2-ownership，无远端。本地证据提交只增加文档、复审脚本和实测记录。未上传、合并、安装、部署或操作生产队列。未向真实模型、GitHub、设备或远程工具发起请求。

## 结论

旧授权在领票之后仍可穿过异步等待。原版在只有监督请求编号的情况下能重放已生效的操作，建仓路径也能在创建成功、回执丢失和查询过期后重发。数据库唯一记录不保证接收端唯一写入。候选将监督来源绑定到控制器授权，在派工、异步准备后的请求发起、回执、部分取消和建仓写入边界核对原身份。未确认结果保留原轮次，进入对账或人工确认。详见 [约束和反例](BOUNDARIES.md)。

**本阶段的范围**为本地队列路径和下述有限故障注入。不是线上问题发生率、完整 TypeScript 迁移、真实工具/模型验收、手机验收或全部端到端恰好一次证明。

## 实验设计与复跑结果

|运行时|SQLite|旧版与候选比较|现有回归加专项|原始记录|
|---|---|---|---|---|
|Node 22.13.1|3.47.2|各 21 个进程场景、4 个模拟建仓场景|250 通过，0 失败，0 跳过|[旧版](evidence/22-before-lab.txt) · [候选](evidence/22-after-lab.txt) · [旧建仓](evidence/22-before-repository.txt) · [新建仓](evidence/22-after-repository.txt) · [回归](evidence/22-regression.txt)|
|Node 26.14.0|3.54.1|各 21 个进程场景、4 个模拟建仓场景|250 通过，0 失败，0 跳过|[旧版](evidence/26-before-lab.txt) · [候选](evidence/26-after-lab.txt) · [旧建仓](evidence/26-before-repository.txt) · [新建仓](evidence/26-after-repository.txt) · [回归](evidence/26-regression.txt)|

总套件原有 244 项，增加 [6 项检查](fence.test.mjs)。其中 128 个身份组合为一项检查。独立故障脚本、历史回放与符号验证均未叠加至 250。旧版本的 passed 表示如期复现原有行为，含预期不安全的反例。

- 固定时序标签 barrier-02。真实 Node 子进程、SQLite 文件与 IPC 屏障。父进程用 SupervisorChild.restart 发票，在子进程等待 IPC 时交接，恢复后再比对。总控交接调用 release 和 acquire，显式模拟撤销，不冒充操作系统抢占活进程。decision 还让继任者把任务改回 routing，以覆盖状态相同、所有者不同的情况。crash-before 和 crash-after 直接终止隔离进程，重启使用新进程和新 SQLite 连接，父进程只持有现场检查连接。
- Orca 类和 Controller 使用被测代码，CLI 执行函数和 Worker 为合成输入。外部接收端位于独立于派工进程的本机回环 HTTP 服务，默认每个 POST 均追加一行并 flush 到独立文件。GET 只查原键。仅 supervised-safe 正对照由接收端合并重复请求。脚本日志逐阶段记录 PID、事件、意图数、回执数、未知标志、Post、查询、写入。逐一比对了[84 份接收端原账本](evidence/external-ledgers.zip)的行数和操作键。文件为空表示零写入。服务本身未做掉电恢复测试。
- 普通丢回执场景通过合成 recover 对原键发 GET。supervised-unknown 走实际 Orca.recover 的 task-list、worker-list、worker-show 身份匹配，三次查询的 CLI 响应来自本地夹具。建仓为另一个子进程替换 execFile，拦截全部 Git/gh 调用，每次创建都追加独立文件。计数代表模拟接收端效果，不代表 GitHub 可创建两个同名仓库。
- 使用的编译器为 TypeScript 5.9.3，严格选项见 [tsconfig](../tsconfig.json)。本次增加 [execution-fence.mts](../src/execution-fence.mts) 及生成的运行文件，控制器、执行适配器仍含 JavaScript。Z3 版本 4.15.4。见 [命令和时间](evidence/commands.jsonl)、[受测提交](evidence/tested.txt)、[形式化检查输出](evidence/proof.txt)。

## 逐项结果

以下写入数是接收端记录。除明确标注外，每个候选场景与旧版比较均在两个运行时产生相同结论。

|场景|旧版外部行为|候选数据库和实际效果|
|---|---|---|
|ticket|换 Watchdog 后旧票已被拒绝|无意图、无回执，0 写入。原有保护的对照|
|claim、decision|每种交接后旧进程仍写 1 次|分别停留 queued、继任者的 routing，0 意图、0 回执、0 写入|
|dispatch、watchdog、adapter、retry|每种均可在失权后写 1 次|1 意图、0 回执、0 写入。原轮次待核对。retry 在初次命令返回明确可重试信息前撤权，拦截第二次命令|
|late、watchdog-late|已写 1 次；仅换 Watchdog 时旧进程还能写回回执|外部 1 次，旧进程退出时 0 回执，新进程查回同一轮后 1 回执|
|in-flight|已发出未提交的请求即使交接仍能落盘|交接点 0 次，之后 1 次，重新查询后 1 回执。仍是接收端未校验代号的反例|
|normal、lost|1 次|正常或断开应答后恢复，1 意图、1 回执、1 写入|
|crash-before|意图提交后进程被杀，0 次|1 意图、0 回执、0 写入。因无法区分发出与否，保持 attention|
|crash-after|写入后未应答时终止，1 次|恢复后 1 意图、1 回执、1 写入|
|offline|写入后丢应答，恢复查询也断连|两次只读查询失败时 0 回执、结果未知。重连后第 3 次查询认领，仍只写 1 次|
|db-before|意图 INSERT 用 SQLite 触发器 RAISE(ABORT)|首次 0 意图、0 写入。回滚后恢复，正常提交 1 意图、1 回执、1 写入|
|db-after|回执 UPDATE 用 SQLite 触发器 RAISE(ABORT)|先有 1 次写入而 0 回执，转待核对。恢复后查回 1 份回执，无第二次写入|
|unknown、mismatch|原键无可读结果或身份不一致|4 次只读查询后仍为 1 意图、0 回执、1 写入，保持 attention|
|supervised-unknown|1 意图、1 回执、2 次 POST、2 次写入|1 次 POST，3 次只读查询，1 意图、1 回执、1 写入|
|supervised-safe|接收端承诺安全重放并去重|2 次 POST、1 次写入。仅在这个接收端合约下成立|
|建仓 transfer|旧进程在同状态的新授权下写 1 次|0 创建，继任者持有状态|
|建仓 crash、timeout、visible|首个场景重启后写 2 次，第二个在补充要求后写 2 次，第三个看见同名私库即认成功|三个场景各 1 次创建。无结果、同名、换目标均不重发，原目标与请求键经模拟人工确认后才采纳|

## 历史审查

[归因清单](MATRIX.md) 分开 36 条有效回归、R22 对照、42 个未逐项归因的非合并提交和 11 个合并提交。首轮 [原样运行](evidence/first-replay/history-run.txt) 因 R23 时序差异退出 1，保留失败，不计通过。统一屏障后 [四通道回放](evidence/history-run.txt) 退出 0。R23 在 [Node 22](evidence/repeat-22.jsonl) 和 [Node 26](evidence/repeat-26.jsonl) 各独立复跑 3 次，每次分别导出 7cbec4b、3b8e2cb、0630495 和 98c352a 的运行代码。父版本每次 2 次 stop，后三者每次 1 次。归一化 TAP 路径、补充缺字段断言和 R23 屏障见 [history.mjs](../history.mjs)。40 份 TAP 已归档，最初复跑的 R23 另存 [原记录](evidence/first-replay/history-3b8e2cb-before.zip)。

## 复现

在专用 Windows 隔离副本、PowerShell 7 下复跑。必须有完整 Git 历史，包括 73d22c7 及其先祖和 98c352a。使用已有离线依赖 review/node_modules 与 mobile/node_modules，按锁文件核对。不要运行安装、联网下载或发布脚本。只读查看已有日志无需依赖。以下命令从仓库根目录执行，后几步会写本次复审副本的证据目录，宜另建副本。

```powershell
git rev-parse HEAD
git remote -v
$Node22 = $env:ORCA_NODE22
$Node26 = 'C:\Program Files\nodejs\node.exe'
& ./review/s2/run.ps1 -Node22 $Node22 -Node26 $Node26
& $Node26 review/history.mjs --s2
& $Node26 review/s2/matrix.mjs
& $Node22 review/s2/repeat-r23.mjs
& $Node26 review/s2/repeat-r23.mjs
```

run.ps1 将临时目录、用户目录和配置重定向到副本，移除凭证类环境变量，导出历史代码，写入独立的 work/verification-* 目录。它在当前 PowerShell 进程修改环境变量，建议使用专用 PowerShell 子进程。node:test 运行的是本地夹具，手机测试在 Node 层。实验中的断网仅切断回环连接，数据库错误为事务中止，未模拟真实磁盘损坏、全机断电、跨主机脑裂、网络分区时钟漂移和任意第三方执行器。未对每个审批、模型路由、协调者重建、独立 CLI、已发出的 helper、真实手机推送及系统级权限撤销做全路径证明。首阶段之外的实体故障仍需单独验证。

[后续隔离方案](NEXT.md) 尚未执行。
