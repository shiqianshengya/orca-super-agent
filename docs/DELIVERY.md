# 自主交付分阶段验证

从 6f54d2e 开始，每次以独立的临时目录与数据库运行。测试中的合成任务、进程故障和模型替身各自只证明其覆盖的路径。每阶段测试日志留在隔离工作树 work/<阶段>.log。形式化检查使用 NODE_PATH 指向含 z3-solver 的 node_modules 后执行 node distribution/check-invariants.cjs。模型只验证给定假设。

## P0 Bind supervisor ownership to the durable queue

Windows 实际启动多个监督进程，先终止隔离总控，再终止隔离 Watchdog。两次恢复均通过，维护暂停有效，任务与派工回执均为零。另做三轮双进程争抢、心跳过期和死亡接管，223 项通过。P66 验证写事务串行时的互斥，并给出仅看心跳会误判的反例。此试验不含真实模型或挂死且仍持有进程的强杀。

运行 `node --no-warnings --test --test-concurrency=4 outputs/orca-super-agent/*.test.mjs mobile/test/*.test.mjs distribution/*.test.mjs` 和 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File distribution/check-guard.ps1`。
