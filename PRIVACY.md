# Privacy policy / 隐私政策（公开审查草案）

**Status and scope.** This proposed notice applies to the Orca Super-agent extension and mobile control center in this repository. It describes the existing, publicly documented functionality. It is not a policy for the separate upstream Orca application or any future modified native desktop distribution or capture product. Earlier versions and optional configurations may differ. The project has not completed review of all installation controls, independent service operators, retention arrangements and uninstall behavior; this notice is not a claim of completed compliance or certification.

本草案说明本仓库现有扩展与移动控制中心的数据处理，不能代替未来整机及其他独立产品的隐私政策。正式生效前需维护者审核。

## Local data / 本机数据

The extension stores the selected project configuration, task contents, worker state/results, review and approval records, operation and recovery records, notification records and logs in local installation/project storage. The desktop installation configures a local state directory. These files may contain project information supplied by the operator; protect your local account, files, credentials and backups. The structured mobile operation audit records operation metadata, not pairing codes or task bodies. This is not a claim that every runtime log is free of sensitive content. No universal automatic retention or deletion interval has been established in this notice.

## Mobile access / 移动配对与中继

Mobile access uses a running desktop service and an explicitly paired browser. The documented pairing method uses one-time 12-digit codes with five-minute validity (or six failed attempts); device sessions can last up to seven days. The device role determines permitted access to task data, notifications and actions. The administrator may revoke a device and users may sign out. Closing mobile access invalidates mobile sessions and does not by itself stop desktop tasks.

Optional temporary public access uses [localhost.run](https://localhost.run/), which terminates HTTPS at its relay. It is **not end-to-end encryption between phone and desktop**; the relay may process application traffic and connection metadata. Do not use the relay for sensitive information unless you understand and trust the service. Its independent retention terms are not verified here; consult the provider before enabling it.

An operator may configure a dedicated, trusted HTTPS reverse proxy or Cloudflare tunnel. Such services can process connection metadata and application traffic according to their configuration. Consult the applicable operator's policy, including [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/) where applicable. Do not expose the local administrator interface or share tunnel credentials.

An optional administrator-managed relay enrollment method also exists. The service receives enrollment and device information, issues device credentials, and stores registration and revocation information. Credentials are retained locally for that service. A relay may process mobile application traffic. The precise service operator, retention periods, processing location, logs and remote deletion procedure must be confirmed before use. This draft does not state that any managed relay is currently operated by the project. Deleting local credentials does not establish deletion of remote information.

## Web Push / 浏览器推送

Optional browser Web Push requires a compatible HTTPS browser, notification permission, a subscription and a running connected desktop service. It may send encrypted notification payloads for task completion, pending approval, environment blocks and quota issues. Subscription endpoints/keys and VAPID credentials are used locally for sending. The configured push provider receives encrypted payload and delivery metadata. The default provider hosts are operated by Apple, Google and Mozilla; additional trusted providers may be configured by the operator. Consult [Apple](https://www.apple.com/legal/privacy/), [Google](https://policies.google.com/privacy), and [Mozilla](https://www.mozilla.org/privacy/) privacy information. Review the policy of any additional provider before use.

A successful service response is not proof that a phone displayed a notification or that a person read it. Users can withdraw browser notification permission, unsubscribe where supported by their installed version, and stop mobile access. Local notification and audit records may remain after unsubscribe. External providers control their own records.

## External tools and accounts / 外部工具及账号

The extension may invoke developer, model, agent or repository tools configured by the operator. The necessary user-selected tasks, repository data, files and tool responses may be processed by those external services. Review their privacy policies and controls before authorizing them. Optional GitHub integration and repository services are subject to [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Upstream software, separately installed tools and external services have their own policies. It would be inaccurate to claim that nothing leaves the computer.

## Startup, settings and user control / 启动、设置与用户控制

The existing installer can create instance-specific startup and watchdog entries unless the startup option is disabled. This does not establish that the initial installation starts no process. Review the installation options and warnings for your version. Optional relay functionality has separate controls. The project must verify accurate installation-time disclosure, disable options for external functionality and a tested uninstall procedure before any full production distribution.

You may revoke devices, stop mobile access, disable browser notification permission and choose which external tools to use. Local data, remote service records and project worktrees are distinct. Do not delete pending operation records to represent an operation as safely completed. Seek assistance from the applicable external operator for remote data access/deletion. The extension cannot assure deletion of another service's records.

## Contact / 联系与后续核实

Use the public project repository's maintainer communication route for non-sensitive policy enquiries. Do not post credentials, private project content, personal data or confidential security evidence to a public issue. A dedicated private contact route, service operator details, personal-data request/retention procedures, installation notice and complete uninstall behavior still require maintainer confirmation before this draft is approved for use.

See [mobile control center documentation](mobile/README.md) and the [project README](README.md) for the actual feature controls for this source version.
