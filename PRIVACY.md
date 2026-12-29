# Privacy policy / 隐私政策（公开审查草案）

**Status and scope.** This proposed notice applies to the Orca Super-agent extension and mobile control center in this repository. It describes the existing, publicly documented functionality. It is not a policy for the separate upstream Orca application or any future modified native desktop distribution or capture product. Earlier versions and optional configurations may differ. The project has not completed review of all installation controls, independent service operators, retention arrangements and uninstall behavior; this notice is not a claim of completed compliance or certification.

本草案说明本仓库现有扩展与移动控制中心的数据处理，不能代替未来整机及其他独立产品的隐私政策。正式生效前需维护者审核。

## Service operation / 服务运营范围

As confirmed by the project maintainer, the project does not operate its own server-side user-data collection, hosting or service-account backend for this extension. User data are processed in the user's own local installation or by separately operated third-party services when those integrations are used. Publishing source code on GitHub does not mean the project operates GitHub's services. This statement does not mean that no information leaves the local computer or that every optional third-party service has been audited.

维护者确认本项目不自营收集或存储用户数据的服务器。实际信息可由用户本机处理，或在启用相应功能时由独立第三方服务处理。此说明不等于保证零网络传输。

## Local data / 本机数据

The extension stores the selected project configuration, task contents, worker state/results, review and approval records, operation and recovery records, notification records and logs in local installation/project storage. The desktop installation configures a local state directory. These files may contain project information supplied by the operator; protect your local account, files, credentials and backups. The structured mobile operation audit records operation metadata, not pairing codes or task bodies. This is not a claim that every runtime log is free of sensitive content. Local records, including queue and audit records, may remain on the user's computer until the operator removes them. There is no confirmed universal automatic expiration interval for local records. The project does not have a central user database that it can erase on an operator's behalf.

## Mobile access / 移动配对与中继

Mobile access uses a running desktop service and an explicitly paired browser. The documented pairing method uses one-time 12-digit codes with five-minute validity (or six failed attempts); device sessions can last up to seven days. The device role determines permitted access to task data, notifications and actions. The administrator may revoke a device and users may sign out. Closing mobile access invalidates mobile sessions and does not by itself stop desktop tasks.

Optional temporary public access uses [localhost.run](https://localhost.run/), which terminates HTTPS at its relay. It is **not end-to-end encryption between phone and desktop**; the relay may process application traffic and connection metadata. Do not use the relay for sensitive information unless you understand and trust the service. Its independent retention terms are not verified here; consult the provider before enabling it.

An operator may configure a dedicated, trusted HTTPS reverse proxy or Cloudflare tunnel. Such services can process connection metadata and application traffic according to their configuration. Consult the applicable operator's policy, including [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/) where applicable. Do not expose the local administrator interface or share tunnel credentials.

An optional administrator-managed relay enrollment method is present in the published source. It is not a project-operated service. If an independent operator offers and authorizes that service, enrollment sends the invitation and device/connection information, receives device credentials and may create registration/revocation records at the service. The device credentials are kept locally for that service. The relay may process mobile application traffic. The actual independent service operator, processing location, retention, logs, privacy terms and remote deletion method have not been confirmed here. Do not register or use that mode without identifying the operator, obtaining its policy and understanding the data transfer. If already enrolled, ask the operator to revoke your device registration before clearing its local credential; deleting local credentials does not establish deletion of remote information. No availability or endorsement of that service is implied.

## Web Push / 浏览器推送

Optional browser Web Push requires a compatible HTTPS browser, notification permission, a subscription and a running connected desktop service. It may send encrypted notification payloads for task completion, pending approval, environment blocks and quota issues. Subscription endpoints/keys and VAPID credentials are used locally for sending. The configured push provider receives encrypted payload and delivery metadata. The default provider hosts are operated by Apple, Google and Mozilla; additional trusted providers may be configured by the operator. Consult [Apple](https://www.apple.com/legal/privacy/), [Google](https://policies.google.com/privacy), and [Mozilla](https://www.mozilla.org/privacy/) privacy information. Review the policy of any additional provider before use.

A successful service response is not proof that a phone displayed a notification or that a person read it. In the documented mobile interface, the push-off control requests removal of the desktop-side subscription and calls the browser's unsubscribe operation. Users may also revoke browser notification permission and stop mobile access. Check that the unsubscribe operation actually succeeds; a connection failure does not establish removal. Local notification and audit records may remain after unsubscribe. External providers control their own records.

## External tools and accounts / 外部工具及账号

The extension may invoke developer, model, agent or repository tools configured by the operator. The necessary user-selected tasks, repository data, files and tool responses may be processed by those external services. Review their privacy policies and controls before authorizing them. Optional GitHub integration and repository services are subject to [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Upstream software, separately installed tools and external services have their own policies. It would be inaccurate to claim that nothing leaves the computer.

## Startup, settings and user control / 启动、设置与用户控制

The existing installer normally creates instance-specific startup and watchdog entries unless the startup option is disabled. That option prevents this startup registration; the installer can still start the initial desktop process. Do not mistake it for a complete background-service or network-disable control. Review the installation options and warnings for your version. Optional relay functionality has separate controls. The project must verify accurate installation-time disclosure, disable options for external functionality and a tested uninstall procedure before any full production distribution.

### Access and removal / 查看及清除

- To review your records, use the desktop task/approval interfaces and the mobile device/audit pages as permitted by your role. Local configuration, queues, notification state, logs and credentials are stored within the installation/project storage. The operator can inspect or export appropriate local files separately from the project worktree.
- To end mobile access, sign out using the mobile device page, revoke the affected paired device in the desktop management page, unsubscribe Web Push and revoke browser notification permission, and close the mobile service if no longer needed. The paired device's browser site data can be cleared and its shortcut removed through the browser/device controls. This does not remove all desktop or provider records.
- To clear local data permanently, first stop new work, resolve any in-flight/unknown operation safely, close the affected services and identify the exact installation and its configured data directory. Back up records you wish to retain (and protect any sensitive backup). After verifying the target, the operator can use the operating system's file-management tools to remove only the intended local data or credentials. There is no verified single-click full uninstall/data-erasure feature; do not remove unrelated project worktrees, other installations, shared tools or unknown-operation recovery evidence. The startup/watchdog may require separate instance-specific removal or disabling; the complete uninstall procedure is not yet verified.
- For independently operated relays, push services, model providers, repositories or other configured services, use each provider's account/privacy controls or contact the operator for access, retention and deletion requests. The project does not hold those providers' records and cannot delete or certify their deletion. Clearing local copies is not evidence of third-party erasure.

本机数据由使用者管理。关闭移动端或移除浏览器权限不代表远端服务或桌面记录已删除。清理前应先核实并安全结束正在运行的原任务、备份必要资料，只处理指定实例。

## Contact / 联系与后续核实

For non-sensitive questions or corrections concerning this notice, the repository's [public issue tracker](https://github.com/shiqianshengya/orca-super-agent/issues) is available. Do not include credentials, personal data, private project contents, device identifiers or confidential security evidence in a public issue. The maintainer has designated **1784903160@qq.com** as the project's privacy-request contact. Send only the minimum information needed to describe your request; do not attach tokens, passwords, sensitive task contents, private project files or screenshots. The maintainer may request limited additional information if necessary to understand the request. This contact does not create a central user-data service, promise a particular response time or establish deletion of third-party-held data. For data held by an independent provider, use its verified privacy channels. The handling procedure, accurate installation notice, external-function disable controls and verified uninstall instructions still require confirmation before the complete production release.

隐私请求联系人：1784903160@qq.com。请只发送处理请求所必需的信息，不要附带令牌、密码、敏感任务内容、私有项目文件或截图。第三方持有的数据应通过其各自的隐私渠道处理。

See [mobile control center documentation](mobile/README.md) and the [project README](README.md) for the actual feature controls for this source version.
