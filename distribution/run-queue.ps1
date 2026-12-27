param([switch]$WaitForOrca, [string]$ConfigPath, [string]$AgentPath, [string]$NodePath,
      [switch]$RegisterGuard, [switch]$Ensure, [switch]$GuardLoop)

$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
$node = if ($NodePath) { (Get-Item -LiteralPath $NodePath).FullName } else { (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'node-path.txt') -Raw -Encoding UTF8).Trim() }
$config = if ($ConfigPath) { (Get-Item -LiteralPath $ConfigPath).FullName } else { Join-Path $PSScriptRoot 'project.json' }
$agent = if ($AgentPath) { (Get-Item -LiteralPath $AgentPath).FullName } else { Join-Path $PSScriptRoot 'orca-super-agent\agent.mjs' }
$root = Split-Path -Parent $config
$manifest = Join-Path $root 'bundle-manifest.json'
if (Test-Path -LiteralPath $manifest -PathType Leaf) {
    & (Join-Path $root 'Verify-Release.ps1') -Root $root -ManifestPath $manifest | Out-Null
}
$settings = Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($binary in @($settings.gitPath, $settings.ghPath)) {
    if ($binary) { $env:Path = "$(Split-Path -Parent $binary);$env:Path" }
}
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $lockPath = if ($config -ieq (Join-Path $root 'project.json')) { $root } else { $config }
    $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lockPath.ToUpperInvariant()))).Replace('-', '')
} finally { $sha.Dispose() }
$ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$paused = Join-Path $root 'watchdog.pause'
if ($RegisterGuard -or $Ensure -or $GuardLoop) {
    if ($AgentPath -or $ConfigPath -or $NodePath) { throw 'Guard requires the installed paths.' }
    $vbs = Join-Path $root 'watchdog-guard.vbs'
    if ($RegisterGuard) {
        $line = 'CreateObject("WScript.Shell").Run """' + $ps + '"" -NonInteractive -NoProfile -ExecutionPolicy Bypass -File ""' + $PSCommandPath + '"" -GuardLoop", 0, False'
        [IO.File]::WriteAllText($vbs, $line, [Text.Encoding]::Unicode)
        $link = Join-Path ([Environment]::GetFolderPath('Startup')) ('OrcaQueue-' + $hash.Substring(0,16) + '.lnk')
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
        $shortcut.TargetPath = "$env:WINDIR\System32\wscript.exe"
        $shortcut.Arguments = '//B //NoLogo "' + $vbs + '"'
        $shortcut.WorkingDirectory = $root
        $shortcut.Save()
        Start-Process -FilePath $shortcut.TargetPath -ArgumentList $shortcut.Arguments -WindowStyle Hidden
        return
    }
    $role = if ($GuardLoop) { 'Loop' } else { 'Check' }
    $guard = New-Object Threading.Mutex($false, "Local\OrcaHealth-$role-$hash")
    $locked = $false
    try {
    try { $locked = $guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    if ($GuardLoop) {
        while (Test-Path -LiteralPath $vbs) {
            try { & $PSCommandPath -Ensure }
            catch { [IO.File]::WriteAllText((Join-Path $root 'guard-error.txt'), [DateTime]::UtcNow.ToString('o') + ' ' + $_.Exception.GetType().Name) }
            Start-Sleep -Seconds 30
        }
        return
    }
    if ((Test-Path -LiteralPath $paused) -or !(Get-Process -Name Orca -ErrorAction SilentlyContinue)) { return }
    $watch = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop | Where-Object {
        $_.ExecutablePath -eq $node -and $_.CommandLine -and $_.CommandLine.Contains($agent) -and
        $_.CommandLine.Contains($config) -and $_.CommandLine -match '\s+watchdog\s+--config\s' -and $_.CommandLine.EndsWith(' --follow --recover')
    })
    $state = [ordered]@{ at = [DateTime]::UtcNow.ToString('o'); watchdogs = $watch.Count; healthy = $false; active = $null; action = 'observe' }
    if (Test-Path -LiteralPath (Join-Path $root 'project.json')) {
        try {
            $status = & $node --no-warnings $agent patrol --config $config --local --json 2>$null | ConvertFrom-Json
            if ($LASTEXITCODE -eq 0 -and $null -ne $status) {
                $state.healthy = $status.healthy
                $state.active = $status.active
            }
        } catch { $state.action = 'read_failed' }
    }
    # The launcher mutex remains visible when WMI cannot read another process's command line.
    $held = $false
    try {
        $existing = [Threading.Mutex]::OpenExisting("Local\OrcaSuperAgent-$hash")
        try { $held = $true } finally { $existing.Dispose() }
    } catch [Threading.WaitHandleCannotBeOpenedException] {}
    if ($watch.Count -eq 0 -and !$held -and !(Test-Path -LiteralPath $paused)) {
        $state.action = 'restart_watchdog'
        Start-Process -FilePath $ps -ArgumentList ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -WaitForOrca') -WindowStyle Hidden -WorkingDirectory $root
    } elseif ($watch.Count -gt 1 -or !$state.healthy) { $state.action = 'review' }
    $record = $state | ConvertTo-Json -Compress
    $log = Join-Path $root 'guard-health.log'
    if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 1048576) {
        [IO.File]::Copy($log, "$log.previous", $true)
        [IO.File]::WriteAllText($log, '')
    }
    [IO.File]::AppendAllText($log, $record + [Environment]::NewLine)
    if ($state.action -eq 'review') { exit 2 }
    } finally {
        if ($locked) { $guard.ReleaseMutex() }
        $guard.Dispose()
    }
    return
}
$mutex = New-Object Threading.Mutex($false, "Local\OrcaSuperAgent-$hash")
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { return }
    if (Test-Path -LiteralPath $paused) { return }
    if ($WaitForOrca) {
        while (!(Get-Process -Name Orca -ErrorAction SilentlyContinue)) {
            Start-Sleep -Seconds 5
        }
    }
    if (Test-Path -LiteralPath $paused) { return }
    $botName = Join-Path $root 'dispatcher-name.txt'
    $connected = Join-Path $root 'dispatcher-connected.txt'
    # A retained secondary installation must not rebind the primary queue's MCP bridge.
    $preserveBinding = $false
    $policyFile = Join-Path $root 'delivery-policy.json'
    if (Test-Path -LiteralPath $policyFile -PathType Leaf) {
        try {
            $policy = Get-Content -LiteralPath $policyFile -Raw -Encoding UTF8 | ConvertFrom-Json
            $preserveBinding = $policy.preserveBinding -is [bool] -and $policy.preserveBinding
        } catch { $preserveBinding = $true }
    }
    if (!$preserveBinding -and (Test-Path -LiteralPath $botName) -and !(Test-Path -LiteralPath $connected)) {
        $setup = Start-Job -ArgumentList $root,$settings.orcaPath,$node -ScriptBlock {
            param($Root, $OrcaPath, $Node)
            $ErrorActionPreference = 'Stop'
            . (Join-Path $Root 'setup-dispatcher.ps1')
            $nameFile = Join-Path $Root 'dispatcher-name.txt'
            $readyFile = Join-Path $Root 'dispatcher-connected.txt'
            while (!(Test-Path -LiteralPath $readyFile)) {
                try {
                    $status = Invoke-Orca @('status') -AllowFailure
                    if ($status.result.runtime.reachable) {
                        $name = (Get-Content -LiteralPath $nameFile -Raw -Encoding UTF8).Trim()
                        $bot = Connect-Dispatcher $Root $name $OrcaPath $Node
                        if ($bot) {
                            [IO.File]::WriteAllText($readyFile, $bot.id)
                            break
                        }
                    }
                } catch {
                    Add-Content -LiteralPath (Join-Path $Root 'dispatcher-setup.log') -Value $_.Exception.Message -Encoding UTF8
                    if ($_.Exception.Message -match '绑定其他队列|同名 Bot') { break }
                }
                Start-Sleep -Seconds 5
            }
        }
    }
    & $node --disable-warning=ExperimentalWarning $agent watchdog --config $config --follow --recover *>> (Join-Path $root 'queue.log')
    exit $LASTEXITCODE
} finally {
    if ($setup) { Remove-Job -Job $setup -Force -ErrorAction SilentlyContinue }
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
