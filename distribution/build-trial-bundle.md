# 构建 Windows x64 试用包

从仓库根目录运行：

```powershell
powershell.exe -NoProfile -File distribution/build-trial-bundle.ps1 -Version trial-2026.12.08.1
powershell.exe -NoProfile -File distribution/build-trial-bundle.ps1 -VerifyPath outputs/Orca-SuperAgent-Windows-x64-trial-2026.12.08.1.zip
```

构建直接读取当前运行源文件、安装器和 `distribution/packages.json` 声明的四个上游安装包。构建前先把四个二进制安装包放在 `work/offline-vendor`。所有文件按显式清单打包，不包含本机绑定、项目配置、任务数据、测试材料或凭据。新增运行模块时更新脚本的文件清单。

脚本先校验上游安装包哈希，用本机 Node.js 检查队列模块语法，创建 ZIP 并校验内部文件大小和 SHA-256，然后输出文件路径、版本、文件数与整包 SHA-256。同一构建环境及输入使用相同顺序和时间戳。已有同名文件时会报错，下一版请使用新版本号。

归档内的 `bundle-manifest.json` 用于校验内容一致性。对外分发应提供独立发布的整包哈希、发布者签名及第三方许可材料，试用构建未生成这些签名或许可材料。已有安装目录与 Orca 的生产配置均不会被此构建脚本更新。

## 复核来源

使用独立取得的可信源码运行以下命令，填入经过认证渠道取得的整包摘要。

```powershell
powershell.exe -NoProfile -File distribution/build-trial-bundle.ps1 -VerifyPath $zip -CompareSource -ExpectedSHA256 $trustedDigest
```

`-VerifyPath` 单独使用时检查归档内部一致性。`-CompareSource` 还比对本地文件清单、全部输入字节和四个离线依赖，脚本采用与打包时相同的 UTF-8 BOM 规则。构建 EXE 时自动执行源码比对。运行下载的 EXE 或脚本前，先用可信工具和独立渠道的摘要核对整个文件。源码比对的信任起点是本地检出的版本。

解压到空目录后，从独立取得的可信源码运行 `Verify-Release.ps1 -Root $dir -Bundle -TrustedManifestSHA256 $manifestDigest`。此处传入经可信渠道确认的清单文件摘要。脚本核对读取的同一份清单字节，拒绝清单以外的文件和链接。返回的 `ManifestPinned` 表示是否已比对指定摘要。未提供独立摘要时只能检查内部一致性。安装后仅复查共享运行文件，本地配置与任务数据可留在安装目录。

## 从签名提交构建并在安装前验签

在可信 Windows 构建机上使用带 SSH 签名的完整 40 位提交 ID。审核人从独立渠道取得该 ID、发布者的 Ed25519 公钥和公钥指纹。只对已审查的提交执行构建。这里的信任根是预先核对过的发布密钥，项目名固定为 `shiqianshengya/orca-super-agent`。正式发布需要由仓库所有者确认密钥归属。隔离验证用的临时密钥只能用于核对该次实验。

```powershell
ssh-keygen -lf $trustedPublicKey
node distribution/release-proof.mjs build $newOutputDir $approvedCommit $trustedPublicKey $signingKey
node distribution/release-proof.mjs verify $newOutputDir $approvedCommit $trustedPublicKey
```

构建要求支持 SSH 签名的 Git、Windows OpenSSH、Node.js、已缓存的手机依赖和四个离线安装器。可用 `ORCA_OFFLINE_VENDOR` 指定已缓存安装器的目录。构建器先用指定密钥验证源码提交，再从独立索引检出该提交，执行桌面 ZIP、EXE 和手机控制中心 ZIP 的构建。签名清单 `release.json` 绑定仓库、提交、手机版本以及三个文件的精确名称、字节数和 SHA-256。构建后用同一公钥复验，成功才生成目标目录。

复核人应在独立可信的检出中执行 `verify`，传入仅含三个产物、清单及其 `.sig` 的目录，公钥单独存放。退出码 0 表示该密钥已为指定提交的这组文件签名。验签失败时停止安装。此流程依赖受信的构建环境与签名人，GitHub 分支归属和 Windows Authenticode 发布者身份需要另行核验。单独执行旧打包命令仍可用于本地试用。
