param([switch]$WaitForOrca, [string]$ConfigPath, [string]$AgentPath, [string]$NodePath)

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
    $lockPath = if ($ConfigPath) { $config } else { $root }
    $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lockPath.ToUpperInvariant()))).Replace('-', '')
} finally { $sha.Dispose() }
$mutex = New-Object Threading.Mutex($false, "Local\OrcaSuperAgent-$hash")
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { return }
    if ($WaitForOrca) {
        while (!(Get-Process -Name Orca -ErrorAction SilentlyContinue)) {
            Start-Sleep -Seconds 5
        }
    }
    $botName = Join-Path $root 'dispatcher-name.txt'
    $connected = Join-Path $root 'dispatcher-connected.txt'
    if ((Test-Path -LiteralPath $botName) -and !(Test-Path -LiteralPath $connected)) {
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
