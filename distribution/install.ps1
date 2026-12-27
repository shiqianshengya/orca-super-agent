param(
    [string]$ProjectPath,
    [string]$BotName,
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'OrcaSuperAgent'),
    [string]$OrcaPath,
    [string]$GitHubRepository,
    [switch]$SkipGitHubLogin,
    [switch]$ConfigureGitHub,
    [switch]$ChooseProject,
    [switch]$VerifyBundle,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$TrustedManifestSHA256,
    [switch]$PrepareOnly,
    [switch]$NoStartup,
    [switch]$ApprovePlugin
)

$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
$utf8 = New-Object System.Text.UTF8Encoding($false)
$verification = @{}
if ($PSBoundParameters.ContainsKey('TrustedManifestSHA256')) { $verification.TrustedManifestSHA256 = $TrustedManifestSHA256 }
$release = & (Join-Path $PSScriptRoot 'Verify-Release.ps1') -Root $PSScriptRoot -Bundle @verification
. (Join-Path $PSScriptRoot 'bootstrap-deps.ps1')
. (Join-Path $PSScriptRoot 'setup-dispatcher.ps1')

function Write-Utf8([string]$Path, [string]$Value) {
    [IO.File]::WriteAllText($Path, $Value, $utf8)
}

function Read-Json([string]$Path) {
    Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Pick-Project {
    Add-Type -AssemblyName System.Windows.Forms
    $picker = New-Object Windows.Forms.FolderBrowserDialog
    $picker.Description = '请选择要交给调度者的 Git 项目根目录'
    try {
        if ($picker.ShowDialog() -ne 'OK') { throw '安装已取消。' }
        return $picker.SelectedPath
    } finally { $picker.Dispose() }
}

function New-TrialProject([string]$Root) {
    $project = Join-Path $Root '试用项目'
    if (!(Test-Path -LiteralPath $project)) {
        $staging = Join-Path $Root ('.project-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $staging -Force | Out-Null
        & $git -C $staging init --quiet -b main
        if ($LASTEXITCODE) { throw '无法初始化试用项目。' }
        Write-Utf8 (Join-Path $staging 'README.md') "# Orca Super-agent 试用项目`n`n试试让调度者只读核对这份 README 并汇报。`n"
        & $git -C $staging -c core.autocrlf=false add -- README.md
        if ($LASTEXITCODE) { throw '无法登记试用项目文件。' }
        & $git -C $staging -c user.name='Orca Super-agent' -c user.email=super-agent@localhost -c commit.gpgsign=false -c core.hooksPath=NUL commit --quiet -m 'Initialize local Orca trial'
        if ($LASTEXITCODE) { throw '无法创建试用项目的初始提交。' }
        [IO.Directory]::Move($staging, $project)
    }
    return $project
}

function Reload-IdleController([string]$Agent, [string]$Configuration, [string]$Node) {
    $status = & $Node --no-warnings $Agent watchdog --config $Configuration --json | ConvertFrom-Json
    if ($LASTEXITCODE -or !$status.controller.pid) { return }
    $processId = [int]$status.controller.pid
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
    if (!$process -or $process.CommandLine -notlike "*$Agent*" -or
        $process.CommandLine -notlike "*$Configuration*" -or $process.CommandLine -notmatch '\sserve\s') { return }
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.ParentProcessId)"
    if (!$owner -or $owner.CommandLine -notlike "*$Agent*" -or
        $owner.CommandLine -notlike "*$Configuration*" -or $owner.CommandLine -notmatch '\swatchdog\s.*--recover') { return }
    $tasks = & $Node --no-warnings $Agent status --config $Configuration --json | ConvertFrom-Json
    if ($LASTEXITCODE) { throw '无法读取原队列状态，已保留原总控。' }
    if (@($tasks | Where-Object state -in 'queued','routing','launching','running','report_pending','cancel_pending').Count) {
        Write-Host '原队列仍有工作。保留正在运行的总控，本次更新在原进程结束并恢复时加载。'
        return
    }
    Stop-Process -Id $processId
    Write-Host '原队列空闲，原 Watchdog 会加载新版总控。'
}

if ($VerifyBundle) {
    $packages = Read-BundledDependencies
    foreach ($key in @('orca', 'git', 'node', 'gh')) { Get-VerifiedInstaller $packages.$key }
    return
}
$dependencies = Initialize-Dependencies $OrcaPath
$OrcaPath = $dependencies.Orca
$node = $dependencies.Node
$git = $dependencies.Git
$gh = $dependencies.GitHub
$root = [IO.Path]::GetFullPath($InstallRoot)
if ($root.Length -gt [IO.Path]::GetPathRoot($root).Length) { $root = $root.TrimEnd('\', '/') }
$defaultRoot = Join-Path $env:LOCALAPPDATA 'OrcaSuperAgent'
$instance = if ($root -ne $defaultRoot) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { ([BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes($root.ToUpperInvariant()))).Replace('-', '').ToLowerInvariant()).Substring(0, 12) }
    finally { $sha.Dispose() }
}
$configPath = Join-Path $root 'project.json'
if (Test-Path -LiteralPath $configPath) { $existing = Read-Json $configPath }
if (!$ProjectPath) {
    $ProjectPath = if ($ChooseProject) { Pick-Project } elseif ($existing.projectPath) { $existing.projectPath } else { New-TrialProject $root }
}
$project = (Get-Item -LiteralPath $ProjectPath).FullName
if ($existing -and $existing.projectPath -ne $project) { throw '这个安装目录已经绑定其他项目。请使用独立的 -InstallRoot。' }
$top = & $git -C $project rev-parse --show-toplevel
if ($LASTEXITCODE -or !$top) { throw '请选择已有至少一个提交的 Git 项目根目录。' }
$canonicalTop = (Get-Item -LiteralPath $top).FullName
if ($canonicalTop -ne $project) { throw "请选择 Git 项目根目录：$canonicalTop" }
& $git -C $project rev-parse --verify HEAD | Out-Null
if ($LASTEXITCODE) { throw 'Git 项目需要至少一个提交，Orca 才能为 Worker 创建工作区。' }

$status = Invoke-Orca @('status') -AllowFailure
if (!$status.result.runtime.reachable -and !$PrepareOnly) {
    $desktop = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $OrcaPath) '..\..\Orca.exe'))
    if (!$status.result.app.running -and !$status.result.app.restarting -and (Test-Path -LiteralPath $desktop -PathType Leaf)) {
        Start-Process -FilePath $desktop
    }
    Write-Host '正在等待 Orca 就绪…'
    for ($attempt = 0; $attempt -lt 30 -and !$status.result.runtime.reachable; $attempt++) {
        Start-Sleep -Seconds 2
        $status = Invoke-Orca @('status') -AllowFailure
    }
}
if (!$status.result.runtime.reachable) { throw 'Orca 尚未就绪。请打开 Orca 完成欢迎页，再运行安装。' }
$repo = Invoke-Orca @('repo', 'show', '--repo', "path:$project") -AllowFailure
if (!$repo.ok) {
    if ($repo.error.code -notin @('repo_not_found', 'not_found', 'invalid_selector')) {
        throw "无法查询 Orca 项目：$($repo.error.message)"
    }
    $repo = Invoke-Orca @('repo', 'add', '--path', $project, '--kind', 'git')
}
if (!$repo.result.repo.id) { throw 'Orca 没有返回项目 ID。' }

$agentDir = Join-Path $root 'orca-super-agent'
$agent = Join-Path $agentDir 'agent.mjs'
$bridge = Join-Path $agentDir 'approval-panel-api.mjs'
$panelDir = Join-Path $root 'orca-approval-card'
$panelSrc = Join-Path $panelDir 'src'
New-Item -ItemType Directory -Path $root,$agentDir,$panelDir,$panelSrc -Force | Out-Null
$inventory = Read-Json (Join-Path $PSScriptRoot 'bundle-manifest.json')
foreach ($entry in $inventory.files) {
    if ($entry.path -cmatch '^orca-super-agent/([a-z0-9.-]+\.(mjs|json)|README\.md)$') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $entry.path) -Destination $agentDir -Force
    }
}
$manifest = Read-Json (Join-Path $PSScriptRoot 'orca-approval-card\orca-plugin.json')
if ($instance) {
    $label = Split-Path -Leaf $project
    $manifest.id = "superagent-queue-$instance"
    $manifest.name = "验收卡 · $label"
    $manifest.contributes.panels[0].title = $manifest.name
} else { $manifest.id = 'superagent-queue-approvals' }
Write-Utf8 (Join-Path $panelDir 'orca-plugin.json') ($manifest | ConvertTo-Json -Depth 12)
foreach ($file in @('review.tsx', 'worker.mjs')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "orca-approval-card\src\$file") -Destination $panelSrc -Force
}
foreach ($file in 'run-queue.ps1','setup-dispatcher.ps1','dispatcher.md','Verify-Release.ps1','configure-continuity.mjs','bundle-manifest.json') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $root -Force
}

if (!$GitHubRepository) { $GitHubRepository = $existing.github.repository }
if (!$GitHubRepository) { $GitHubRepository = ((Split-Path -Leaf $project) -replace '[^a-zA-Z0-9._-]+', '-') -replace '^[-.]+|[-.]+$', '' }
if (!$GitHubRepository) { $GitHubRepository = 'super-agent-project' }
if ($GitHubRepository -notmatch '^(?!-)[A-Za-z0-9._-]{1,100}$' -or $GitHubRepository -in '.', '..') {
    throw 'GitHub 仓库名格式无效。请用 -GitHubRepository 指定仓库名。'
}
$github = @{ repository = $GitHubRepository }
if ($existing.github.owner) { $github.owner = $existing.github.owner }
if ($ConfigureGitHub -and !$PrepareOnly -and !$SkipGitHubLogin) {
    $account = Get-GitHubIdentity $gh
    if (!$account) {
        & $gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key
        if ($LASTEXITCODE -eq 0) { $account = Get-GitHubIdentity $gh }
    }
    if ($account) {
        Write-Host "GitHub 已登录为 $account。创建私有仓库时将核对这个账号。"
        $github.owner = $account
    } else {
        Write-Host 'GitHub 登录未完成。可以继续安装，之后用 gh auth login 补做。'
    }
}
$template = Read-Json (Join-Path $agentDir 'models.example.json')
$config = if ($existing) { $existing } else {
    [pscustomobject][ordered]@{
        mode = 'orca'; projectPath = $project; dataDir = './state'
        maxParallel = $template.maxParallel; pollMs = $template.pollMs; workers = $template.workers
        adaptiveRouting = 'shadow'
        actionPolicy = @{ version = 'pilot-1'; mode = 'shadow'; rules = @{ local_handoff = 'allow' } }
    }
}
$bindings = @{
    orcaPath = $OrcaPath; repoId = $repo.result.repo.id; approvals = $true
    gitPath = $git; ghPath = $gh; github = $github
}
foreach ($default in @{ managedSupervision = $true; router = $template.router; quotaCooldownMs = $template.quotaCooldownMs }.GetEnumerator()) {
    if (!$config.PSObject.Properties[$default.Key]) { $bindings[$default.Key] = $default.Value }
}
foreach ($setting in $bindings.GetEnumerator()) {
    Add-Member -InputObject $config -MemberType NoteProperty -Name $setting.Key -Value $setting.Value -Force
}
Write-Utf8 $configPath ($config | ConvertTo-Json -Depth 12)
Write-Utf8 (Join-Path $root 'queue-target.txt') $configPath
Write-Utf8 (Join-Path $root 'node-path.txt') $node
$binding = @{ node = $node; git = $git; bridge = $bridge; project = $configPath } | ConvertTo-Json -Compress
Write-Utf8 (Join-Path $panelSrc 'local.json') $binding
$legacyBinding = Join-Path $panelSrc 'local.mjs'
if (Test-Path -LiteralPath $legacyBinding -PathType Leaf) {
    $legacy = Get-Content -LiteralPath $legacyBinding -Raw -Encoding UTF8
    if ($legacy -match '^export const binding = \{[^\r\n]+\}\s*$') { Remove-Item -LiteralPath $legacyBinding }
}
$installed = & (Join-Path $root 'Verify-Release.ps1') -Root $root
if ($installed.ReleaseSHA256 -ne $release.ReleaseSHA256) { throw '安装后的发布清单与安装包不一致。' }
Write-Host "已核对发布版 $($installed.Version) · $($installed.RuntimeFiles) 个运行文件"
$queue = & $node --no-warnings $bridge $configPath list
if ($LASTEXITCODE -or !(ConvertFrom-Json -InputObject $queue).ok) { throw '本地任务队列未能初始化。' }
if ($PrepareOnly) { Write-Host "Prepared: $root"; return }

if (!$existing -or $existing.managedSupervision) {
    Write-Host '正在核对项目的 Orca 监督 Run…'
    $supervision = & $node --no-warnings $agent supervise --ensure --config $configPath --json
    if ($LASTEXITCODE -or !(($supervision | ConvertFrom-Json).orcaRunId)) { throw '监督 Run 尚未确认。重新运行安装可接回原绑定。' }
}

$plugin = Invoke-Orca @('plugin', 'install', $panelDir) -AllowFailure
if (!$plugin.ok -and $plugin.error.code -eq 'approval_required') {
    $fingerprint = $plugin.error.data.approvalFingerprint
    if (!$fingerprint) { throw "Orca 未返回插件授权指纹：$($plugin.error.message)" }
    if (!$ApprovePlugin) {
        Write-Host '验收卡插件将以当前 Windows 用户身份运行本机代码，连接这个项目的任务队列。'
        if ((Read-Host '信任本安装包，并同意 Orca 启用验收卡？输入 Y 确认') -ne 'Y') { throw '已暂停插件安装。可重新运行继续。' }
    } else {
        $bundleManifest = Read-Json (Join-Path $PSScriptRoot 'bundle-manifest.json')
        foreach ($file in 'orca-plugin.json','src/review.tsx','src/worker.mjs') {
            $record = @($bundleManifest.files | Where-Object path -ceq "orca-approval-card/$file")
            if ($record.Count -ne 1 -or (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot "orca-approval-card/$file")).Hash -ne $record[0].sha256) {
                throw '验收卡文件校验失败，请重新解压安装包。'
            }
        }
    }
    $plugin = Invoke-Orca @('plugin', 'install', $panelDir, '--approve', $fingerprint)
}
if (!$plugin.ok) { throw "验收卡安装失败：$($plugin.error.message)" }

$botNamePath = Join-Path $root 'dispatcher-name.txt'
if (!$BotName -and (Test-Path -LiteralPath $botNamePath)) { $BotName = (Get-Content -LiteralPath $botNamePath -Raw -Encoding UTF8).Trim() }
if (!$BotName) { $BotName = if ($instance) { "调度者 · $(Split-Path -Leaf $project)" } else { '调度者' } }
$bot = Connect-Dispatcher $root $BotName $OrcaPath $node
Write-Utf8 $botNamePath $(if ($bot) { $bot.id } else { $BotName })
$connectedPath = Join-Path $root 'dispatcher-connected.txt'
if ($bot) { Write-Utf8 $connectedPath $bot.id }
elseif (Test-Path -LiteralPath $connectedPath -PathType Leaf) { Remove-Item -LiteralPath $connectedPath }
$runner = Join-Path $root 'run-queue.ps1'
$powershell = Join-Path $PSHOME 'powershell.exe'
if (!(Test-Path -LiteralPath $powershell)) {
    $powershell = (Get-Command powershell.exe -ErrorAction Stop).Source
}
$runArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$runner`""
if (!$NoStartup) {
    $startup = [Environment]::GetFolderPath('Startup')
    $shell = New-Object -ComObject WScript.Shell
    $name = if ($instance) { "Orca Super-agent $instance.lnk" } else { 'Orca Super-agent.lnk' }
    $shortcut = $shell.CreateShortcut((Join-Path $startup $name))
    $shortcut.TargetPath = $powershell
    $shortcut.Arguments = "$runArgs -WaitForOrca"
    $shortcut.WorkingDirectory = $root
    $shortcut.WindowStyle = 7
    $shortcut.Save()
    try { & $runner -RegisterGuard }
    catch { Write-Warning "独立保活未注册，原登录自启仍保留。 $($_.Exception.Message)" }
}
if ($existing) { Reload-IdleController $agent $configPath $node }
Start-Process -FilePath $powershell -ArgumentList $runArgs -WindowStyle Hidden
if ($bot) { Write-Host "安装完成：$project。打开左侧「$($bot.name)」并选择你已配置的代理。" }
else { Write-Host "试用项目、验收卡和 Watchdog 已安装。在 Orca 左侧新建名为「$BotName」的 Bot，在创建页选择代理并确认。后台会自动绑定队列。" }
