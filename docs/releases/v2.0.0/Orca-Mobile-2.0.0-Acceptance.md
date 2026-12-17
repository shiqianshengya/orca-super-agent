# Orca Super-Agent 2.0 移动控制中心验收记录

2026-12-18 · Windows · [v2.0.0 发布页](https://github.com/shiqianshengya/orca-super-agent/releases/tag/v2.0.0)

## 版本核对

- [桌面队列优化及修复](https://github.com/shiqianshengya/orca-super-agent/commit/f2250de6916b0bfa7e4b1cef430d472cdc8d5a22)与[移动控制中心](https://github.com/shiqianshengya/orca-super-agent/commit/ddb15bb6851e79bca1908bc418f0b5f898db2b9c)按原提交顺序收录。后续发布提交仅更新说明和验收材料。
- [移动控制中心 Windows 配套包](https://github.com/shiqianshengya/orca-super-agent/releases/download/v2.0.0/Orca-Mobile-2.0.0-Windows.zip)沿用实测原文件，共 639,217 字节。解压后 326 个文件与测试机器上安装的移动服务一致，其中 22 个应用文件与 Git 源码逐字节一致。其余为运行依赖。压缩包不包含本机队列、账号、私钥或已配对会话。
- 包的 SHA-256 为 `d1611a88c318727ab5d01a52f4dda713dd5028ecc5d28a0e9e4aa3eaa3192dd3`。
- 桌面扩展由同一源码独立构建，发布清单核对通过 27 个运行文件。移动包依赖桌面队列，会加载电脑实际安装的引擎，升级移动服务不会替换桌面引擎。完整修复需要配合同版桌面源码。公网实测采用隔离队列，本机已有项目只做只读核对。

## 验收情况

| 环节 | 方法与结果 |
| --- | --- |
| 回归 | Node.js 22.13.1 原有套件与移动接口测试 112 项通过，跳过 0 项。桌面验收卡另有 5 项测试通过。 |
| 派工去重 | 手机、调度者 MCP 和控制器分别连接同一临时数据库。相同请求号并发提交 8 次，再由调度者重放，只登记一项。模拟 Worker 每轮只启动一次。 |
| 断网与重试 | 在响应已到达浏览器、提交结果尚未交给页面时主动丢弃响应。刷新同一标签页并提交同样的计划，仍只有原任务和两个子任务。 |
| 补充与返工 | 版本和问题编号均需匹配。回答保留工作区、版本与原验收条件。指定返工重开所选项及依赖它的后续项，全部返工重开整组。另一设备通过验收后，旧表单的返工请求被拒绝。 |
| 审批 | 隔离 Git 仓库中，批准后由总控执行一次。目标分支移动会使旧批准失效。错误版本、错误对象、已拒绝或已处理的审批不能再次执行。 |
| 设备和权限 | 一次性配对码过期、错误次数达到上限、重复使用和已撤销的设备均不能取得授权。电脑管理页仅监听回环地址。重复启动复用原服务。 |
| 浏览器 | Edge 与 Playwright WebKit 触控模拟均通过。测试覆盖 320、360、390、768、844 像素。走查了电脑生成配对码、登录与刷新、派工、回答、补充、审批、全部返工、暂停、继续和退出。 |
| 公网 | 使用临时 HTTPS 地址配对隔离项目，提交后调度者从原接口读到运行中，模拟 Worker 启动 1 次。正式入口匿名访问任务接口返回 HTTP 401，只返回错误字段。 |

## 实测边界

| 浏览器模拟 | 公网配对页可见 | 配对按钮可用 |
| --- | ---: | ---: |
| Edge | 11.3 秒 | 24.5 秒 |
| WebKit | 13.4 秒 | 26.1 秒 |

上述为本次正式入口全新会话的单轮观测。免费中继可能限速或更换地址。电脑需保持联网，HTTPS 在 localhost.run 终止，仅在信任该服务时配对。未在实际项目上派工、合并或替用户审批。鸿蒙与 iPhone 真机、官方 App 独立配对未验证。手机使用可添加至桌面的网页，发布物不含原生 IPA 或 HAP。

## 复核材料

截图均来自隔离项目，采用测试任务和示例提交。

[配对页](https://github.com/shiqianshengya/orca-super-agent/blob/v2.0.0/docs/releases/v2.0.0/pair.png) · [工作台](https://github.com/shiqianshengya/orca-super-agent/blob/v2.0.0/docs/releases/v2.0.0/dashboard.png) · [审批页](https://github.com/shiqianshengya/orca-super-agent/blob/v2.0.0/docs/releases/v2.0.0/approve.png) · [全部返工](https://github.com/shiqianshengya/orca-super-agent/blob/v2.0.0/docs/releases/v2.0.0/rework.png)

[使用与测试说明](https://github.com/shiqianshengya/orca-super-agent/blob/v2.0.0/mobile/README.md) · [队列审计与反例](https://github.com/shiqianshengya/orca-super-agent/blob/v2.0.0/AUDIT.md) · [测试代码](https://github.com/shiqianshengya/orca-super-agent/tree/v2.0.0/mobile/test)
