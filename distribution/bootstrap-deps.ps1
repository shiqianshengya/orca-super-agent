function Read-BundledDependencies {
    $vendor = Join-Path $PSScriptRoot 'vendor'
    $index = Join-Path $vendor 'packages.json'
    if (!(Test-Path -LiteralPath $index -PathType Leaf)) {
        throw '找不到 vendor/packages.json。请完整解压安装包。'
    }
    return Get-Content -LiteralPath $index -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-InstallFileHash([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $sha.Dispose() }
}

function Get-VerifiedInstaller($Package) {
    if (!$Package -or $Package.file -notmatch '^[A-Za-z0-9_.-]+\.(exe|msi)$' -or $Package.sha256 -notmatch '^[0-9a-f]{64}$') {
        throw '离线依赖清单格式有误。'
    }
    $file = Join-Path (Join-Path $PSScriptRoot 'vendor') $Package.file
    if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-InstallFileHash $file) -ne $Package.sha256) {
        throw "安装文件缺失或校验失败：$($Package.file)。请重新解压安装包。"
    }
    return $file
}

function Find-InstalledExecutable([string]$Name, [string[]]$Candidates) {
    foreach ($file in $Candidates) {
        if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) {
            return (Get-Item -LiteralPath $file).FullName
        }
    }
    return (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}

function Install-BundledDependency([string]$Key, [string[]]$InstallerArguments = @()) {
    $package = (Read-BundledDependencies).$Key
    $installer = Get-VerifiedInstaller $package
    Write-Host "正在安装 $($package.name) $($package.version)…"
    if ($installer.EndsWith('.msi', [StringComparison]::OrdinalIgnoreCase)) {
        $result = Start-Process -FilePath (Join-Path $env:WINDIR 'System32\msiexec.exe') -ArgumentList "/i `"$installer`" /passive /norestart" -Wait -PassThru
    } else {
        $result = Start-Process -FilePath $installer -ArgumentList $InstallerArguments -Wait -PassThru
    }
    if ($result.ExitCode -in 1641, 3010) { throw "$($package.name) 已安装。请重启 Windows，再双击 Install.cmd 继续。" }
    if ($result.ExitCode -ne 0) { throw "$($package.name) 安装失败，退出码 $($result.ExitCode)。" }
}

function Test-NodeVersion([string]$Node) {
    if (!$Node) { return $false }
    $ErrorActionPreference = 'Continue'
    & $Node --no-warnings -e "const [major,minor]=process.versions.node.split('.').map(Number); if(major<22 || (major===22 && minor<13)) process.exit(1); require('node:sqlite').DatabaseSync" 2>$null
    return $LASTEXITCODE -eq 0
}

function Require-InstalledDependency([string]$Key, [string]$Executable, [string[]]$Candidates,
    [string[]]$InstallerArguments = @(), [scriptblock]$Accept = {param($Path) [bool]$Path}) {
    $path = Find-InstalledExecutable $Executable $Candidates
    if (& $Accept $path) { return $path }
    Install-BundledDependency $Key $InstallerArguments
    $path = Find-InstalledExecutable $Executable $Candidates
    if (!(& $Accept $path)) { throw "安装后未找到可用的 $Executable。" }
    return $path
}

function Get-GitHubIdentity([string]$Executable) {
    $ErrorActionPreference = 'Continue'
    $login = & $Executable api --hostname github.com user --jq .login 2>$null
    if ($LASTEXITCODE -eq 0 -and $login -match '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$') { return $login }
}

function Initialize-Dependencies([string]$SelectedOrca) {
    $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($cpu -ne 'AMD64') { throw '这个离线安装包适用于 Windows x64。' }
    $programs = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    $defaultOrca = Join-Path $env:LOCALAPPDATA 'Programs\orca\resources\bin\orca.exe'
    if ($SelectedOrca -and !(Test-Path -LiteralPath $SelectedOrca -PathType Leaf)) { throw "找不到指定的 Orca CLI：$SelectedOrca" }
    $orca = Find-InstalledExecutable 'orca.exe' @($SelectedOrca, $env:ORCA_CLI_COMMAND, $defaultOrca)
    if (!$orca) {
        Install-BundledDependency 'orca' @('/S')
        $orca = Find-InstalledExecutable 'orca.exe' @($defaultOrca, (Join-Path $programs 'orca\resources\bin\orca.exe'))
    }
    if (!$orca) { throw 'Orca 安装后未找到 CLI。请用 -OrcaPath 指定 resources\bin\orca.exe。' }

    $nodeCandidates = @((Join-Path $programs 'nodejs\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))
    $node = Require-InstalledDependency 'node' 'node.exe' $nodeCandidates -Accept ${function:Test-NodeVersion}
    $gitCandidates = @((Join-Path $programs 'Git\cmd\git.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\Git\cmd\git.exe'))
    $git = Require-InstalledDependency 'git' 'git.exe' $gitCandidates @('/CURRENTUSER', '/VERYSILENT', '/NORESTART', '/SP-')
    $ghCandidates = @((Join-Path $programs 'GitHub CLI\gh.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\GitHub CLI\gh.exe'))
    $gh = Require-InstalledDependency 'gh' 'gh.exe' $ghCandidates
    foreach ($binary in @($node, $git, $gh)) {
        $env:Path = "$(Split-Path -Parent $binary);$env:Path"
    }
    return @{ Orca = $orca; Node = $node; Git = $git; GitHub = $gh }
}
