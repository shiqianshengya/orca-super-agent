# 构建 Windows x64 试用包

从仓库根目录运行：

```powershell
powershell.exe -NoProfile -File distribution/build-trial-bundle.ps1 -Version trial-2026.12.08.1
powershell.exe -NoProfile -File distribution/build-trial-bundle.ps1 -VerifyPath outputs/Orca-SuperAgent-Windows-x64-trial-2026.12.08.1.zip
```

构建直接读取当前运行源文件、安装器和 `distribution/packages.json` 声明的四个上游安装包。构建前先把四个二进制安装包放在 `work/offline-vendor`。所有文件按显式清单打包，不包含本机绑定、项目配置、任务数据、测试材料或凭据。新增运行模块时更新脚本的文件清单。

脚本先校验上游安装包哈希，用本机 Node.js 检查队列模块语法，创建 ZIP 并校验内部文件大小和 SHA-256，然后输出文件路径、版本、文件数与整包 SHA-256。同一构建环境及输入使用相同顺序和时间戳。已有同名文件时会报错，下一版请使用新版本号。

归档内的 `bundle-manifest.json` 用于校验内容一致性。对外分发应提供独立发布的整包哈希、发布者签名及第三方许可材料，试用构建未生成这些签名或许可材料。已有安装目录与 Orca 的生产配置均不会被此构建脚本更新。
