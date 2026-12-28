# Run in a separate PowerShell process. No installation root is accepted from the caller.
param(
    [Parameter(Mandatory)][ValidatePattern('^offline-[a-f0-9]{8}$')][string]$Evidence,
    [Parameter(Mandatory)][string]$Node22
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
Set-Location -LiteralPath $root
$env:GIT_CONFIG_GLOBAL = 'NUL'
$env:GIT_CONFIG_NOSYSTEM = '1'
$env:GIT_NO_REPLACE_OBJECTS = '1'
$env:GIT_NO_LAZY_FETCH = '1'
$env:GIT_ALLOW_PROTOCOL = 'file'
$env:GIT_TERMINAL_PROMPT = '0'
if ((git branch --show-current) -ne 'audit/s5-contract' -or (git remote)) { throw 'Unexpected branch or remote' }
$work = Join-Path $root 'work'
$lab = Join-Path $work $Evidence
foreach ($folder in $work,$lab) {
    if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked lab' }
}
$build = Get-Content -LiteralPath (Join-Path $lab 'packages.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (git status --porcelain) { throw 'Changed source' }
if ($build.buildExit -ne 0 -or $build.candidate -cne (git rev-parse HEAD)) { throw 'Source and bundle differ' }
$node26 = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
if ((& $node26 --version) -cne 'v26.14.0' -or (& $Node22 --version) -cne 'v22.13.1') { throw 'Unexpected Node' }
$gitExe = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
$dir = (New-Item -ItemType Directory -Path (Join-Path $lab ('drill-' + [Guid]::NewGuid().ToString('N').Substring(0,8)))).FullName
Write-Output "EVIDENCE $dir"
$profileDir = (New-Item -ItemType Directory -Path (Join-Path $dir 'profile')).FullName
$bin = (New-Item -ItemType Directory -Path (Join-Path $dir 'bin')).FullName
$env:HOME = $profileDir
$env:USERPROFILE = $profileDir
$env:LOCALAPPDATA = $profileDir
$env:APPDATA = $profileDir
$env:TEMP = $profileDir
$env:TMP = $profileDir
$env:NPM_CONFIG_OFFLINE = 'true'
$env:ProgramW6432 = (New-Item -ItemType Directory -Path (Join-Path $dir 'programs')).FullName
$env:Path = @($bin,(Split-Path -Parent $node26),(Split-Path -Parent $gitExe),"$env:SystemRoot\System32",$env:SystemRoot,"$env:SystemRoot\System32\WindowsPowerShell\v1.0") -join ';'
$env:NODE_OPTIONS = '--require="' + (Join-Path $root 'review/s4/local-only.cjs').Replace('\','/') + '"'
$env:S4_BLOCK_LOG = Join-Path $dir 'network-blocks.txt'
$env:S4_CLI_LOG = Join-Path $dir 'fixture-calls.txt'
$fixture = Join-Path $bin 'fixture.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe /platform:x64 "/out:$fixture" (Join-Path $PSScriptRoot 'fixture-cli.cs')
if ($LASTEXITCODE) { throw 'Fixture compile failed' }
Copy-Item -LiteralPath $fixture -Destination (Join-Path $bin 'gh.exe')
function Start-Process { throw 'Starting installers, apps and services is forbidden in this drill' }
function Stop-Process { throw 'Stopping existing processes is forbidden in this drill' }
# Only these exact, reviewed preparation scripts may run, even if a new local manifest exists.
$reviewed = @{
 'install.ps1'='be041bc746bbe6916cf24353f57d63ae06c37203d2c2e4bb6003b8632c22982d'
 'bootstrap-deps.ps1'='3955135249ca58024f0366916a78348bec58328072c8c6fd80ceda271ac4f869'
 'setup-dispatcher.ps1'='7bf40ba6d33d5dd632370dfb87c9a270177b4470e6d6a46101a07191f85a64b4'
 'Verify-Release.ps1'='c66566df9a865b68dfa5a32163699258feda8af6cd28dd25f98e999ff2afdeef'
}
if ((Get-FileHash -LiteralPath (Join-Path $root 'distribution/Verify-Release.ps1')).Hash -ne $reviewed['Verify-Release.ps1']) { throw 'Unreviewed verifier' }
foreach ($name in 'old','candidateBuild') {
    $source = Join-Path $lab "$name-bundle"
    if ((Get-Item -LiteralPath $source).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked source' }
    $pin = $build.$name.manifestSHA256
    foreach ($relative in $reviewed.Keys) {
        if ((Get-FileHash -LiteralPath (Join-Path $source $relative)).Hash -ne $reviewed[$relative]) { throw 'Unreviewed installer' }
    }
    & (Join-Path $root 'distribution/Verify-Release.ps1') -Root $source -Bundle -TrustedManifestSHA256 $pin | Out-Null
}
foreach ($id in 'alpha','beta','fresh') {
    $name = if ($id -eq 'fresh') { 'candidateBuild' } else { 'old' }
    $source = Join-Path $lab "$name-bundle"
    $env:S4_FIXTURE = $id
    $env:S4_PROJECT = (New-Item -ItemType Directory -Path (Join-Path $dir "$id-project")).FullName
    $instance = (New-Item -ItemType Directory -Path (Join-Path $dir $id)).FullName
    if (!$instance.StartsWith($dir + '\') -or !$env:S4_PROJECT.StartsWith($dir + '\')) { throw 'Unsafe root' }
    & $gitExe -C $env:S4_PROJECT init -q -b main --template=
    if ($LASTEXITCODE) { throw 'Synthetic git init failed' }
    & $gitExe -C $env:S4_PROJECT -c user.name=fixture -c user.email=fixture@localhost -c core.hooksPath=NUL commit -q --allow-empty -m 'Isolated local fixture'
    if ($LASTEXITCODE) { throw 'Synthetic git commit failed' }
    $prepare = @{
        InstallRoot=$instance
        ProjectPath=$env:S4_PROJECT
        OrcaPath=$fixture
        TrustedManifestSHA256=$build.$name.manifestSHA256
        SkipGitHubLogin=$true
        PrepareOnly=$true
    }
    & (Join-Path $source 'install.ps1') @prepare *> (Join-Path $dir "$id-prepare.txt")
    $configFile = Join-Path $instance 'project.json'
    $config = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($config.projectPath -cne $env:S4_PROJECT -or $config.repoId -cne "synthetic-$id" -or
        $config.orcaPath -cne $fixture -or $config.ghPath -cne (Join-Path $bin 'gh.exe') -or
        ($config.dataDir -cne './state') -or !(Test-Path -LiteralPath (Join-Path $instance 'state/tasks.sqlite'))) {
        throw 'Incorrect synthetic binding or queue'
    }
    [IO.File]::WriteAllText((Join-Path $instance 'watchdog.pause'),'Paused throughout the synthetic trial.')
    if ($id -eq 'fresh') {
        # Record what PrepareOnly overwrites even when the root already exists.
        $config.repoId = 'prior-synthetic-binding'
        $config.approvals = $false
        [IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json -Depth 20))
        [IO.File]::WriteAllText((Join-Path $instance 'queue-target.txt'), 'synthetic-sentinel')
        & (Join-Path $source 'install.ps1') @prepare *> (Join-Path $dir 'fresh-repeat.txt')
        $again = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($again.repoId -ne 'synthetic-fresh' -or !$again.approvals -or
            [IO.File]::ReadAllText((Join-Path $instance 'queue-target.txt')) -cne $configFile) {
            throw 'Unexpected preparation side-effect result'
        }
        Write-Output 'PrepareOnly created an empty queue and a repeat replaced synthetic repoId, approvals and queue-target'
    }
}
$calls = @(Get-Content -LiteralPath $env:S4_CLI_LOG)
if (($calls -join ',') -cne 'alpha status,alpha repo-show,beta status,beta repo-show,fresh status,fresh repo-show,fresh status,fresh repo-show') { throw 'Unexpected fixture call' }
& $node26 --no-warnings (Join-Path $PSScriptRoot 'rehearse.mjs') $Evidence (Split-Path -Leaf $dir) $Node22
if ($LASTEXITCODE -or (Test-Path -LiteralPath $env:S4_BLOCK_LOG)) { throw 'Isolated rehearsal failed' }
if ((Get-Content -LiteralPath $env:S4_CLI_LOG).Count -ne 8) { throw 'Unexpected external adapter request' }
