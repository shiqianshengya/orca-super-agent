# License scope / 许可证适用范围

The MIT License in [LICENSE](LICENSE) applies to the original Orca Super-agent
extension source code and documentation for which the project's copyright
holder, 浅笙, controls the rights to grant this license. This grant does not
change any copyright ownership or license of another person, project,
dependency, imported material, or third-party executable. A file or portion
with separate copyright or license terms remains under those terms.
Unverified provenance is not treated as authorization to redistribute or
relicense material. The grant applies to the project-owned material covered
by this source notice; it does not rewrite historical releases or certify
their third-party content inventories.

本仓库中由浅笙拥有授权权利的 Orca Super-agent 扩展原创源码及文档，采用
MIT 许可证。对第三方、依赖、引入资料、其他权利人的代码或二进制文件，
仍须保留其原版权和许可，来源未核实的材料不得据此重新授权或分发。本说明
不追溯变更历史发布包，也不代表已完成全部第三方材料的许可核验。

## Upstream and dependencies / 上游及依赖

- [stablyai/orca](https://github.com/stablyai/orca) is an independent upstream
  project. Its [MIT License at v1.4.291](https://github.com/stablyai/orca/blob/v1.4.291/LICENSE)
  identifies its copyright holder as Lovecast Inc. Any covered upstream material
  must retain its original copyright and license notices. This project's
  copyright notice is not a replacement for the upstream notice.
- The repository is an extension repository, not a fork of the upstream
  native desktop application. Its existing Windows trial packaging describes
  separately sourced vendor installers in [distribution/packages.json](distribution/packages.json).
  Orca, Git for Windows, Node.js, and GitHub CLI retain their own licensing
  terms and attribution; their executables are not project-owned binaries.
- Dependencies such as those declared in [mobile/package.json](mobile/package.json)
  and [mobile/package-lock.json](mobile/package-lock.json) retain their own
  licenses. A distribution must preserve the required notices, source
  references, and other applicable conditions. The project has not completed
  a comprehensive third-party license inventory or redistribution audit.
- Product names, trademarks, and upstream or third-party signing identities
  are not granted by this project's MIT license.

A separate modified native build would need its own reviewed, publicly
traceable upstream source and full license inventory. This notice does not
claim formal signing approval, CI provenance, product acceptance, or
permission to sign any third-party binary as a project-owned executable.
