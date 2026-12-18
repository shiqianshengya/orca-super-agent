# Orca 小团队试点

主线源码保持已有队列、验收卡和模型配置。试点选项均在项目配置，先在独立 dataDir 和测试仓库启用。新源码合入不会替换已下载的安装包。

## 1　恢复

派工意图和任务轮次在同一 SQLite 事务提交。dispatch_intent、launched、dispatch_usage 可用 dispatchKey 对账。operationId 代表同一目标版本与阶段，同阶段多次尝试必须用 dispatchKey 区分。审批绑定独立操作编号。受管会话结束未见有效报告时等待原派工，超时保留核对状态。历史表原地兼容，已经登记的验收列表、范围和只读属性禁止改写。

## 2　组队

调度者、手机和 CLI 可提交“分别检查 a.js 的错误处理；核对 b.css 的窄屏布局”。独立只读子句逐字作为验收项，含先后关系、外部操作或重复文件时留给原流程。复杂目标仍可使用 SUPER_AGENT_PLAN。

可选 teamPlanning 设置 {"enabled":true,"estimateMs":{"low":60000,"medium":120000,"high":240000},"overheadMs":10000}。同组最多两席，按待执行工作量与开销调整；无独立写入范围的多写任务串行。blocked 回执可提出 collaboration 的 criterionId 和 reason，控制器只从既有条件派生只读取证任务。最多两次改图、六个子任务，旧证据不删除。不会中断已在执行的 Worker。
