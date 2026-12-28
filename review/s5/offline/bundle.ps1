# Run only from the independent local audit checkout. Never invoke a launcher.
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
Set-Location -LiteralPath $root
$env:GIT_CONFIG_GLOBAL = 'NUL'
$env:GIT_CONFIG_NOSYSTEM = '1'
$env:GIT_ALLOW_PROTOCOL = 'file'
$env:GIT_NO_LAZY_FETCH = '1'
$env:GIT_NO_REPLACE_OBJECTS = '1'
$env:GIT_TERMINAL_PROMPT = '0'
if ((git branch --show-current) -ne 'audit/s5-contract' -or (git remote) -or (git rev-parse HEAD) -cne $Commit) {
    throw 'Requires the isolated local branch and exact HEAD'
}
if (git status --porcelain) { throw 'Untracked or modified source' }
git diff --quiet HEAD
if ($LASTEXITCODE) { throw 'Modified source' }
$work = Join-Path $root 'work'
if ((Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked work directory' }
$lab = (New-Item -ItemType Directory -Path (Join-Path $work ('offline-' + [Guid]::NewGuid().ToString('N').Substring(0,8)))).FullName
Write-Output "EVIDENCE $lab"
$profileDir = (New-Item -ItemType Directory -Path (Join-Path $lab 'profile')).FullName
$env:HOME = $profileDir
$env:USERPROFILE = $profileDir
$env:APPDATA = $profileDir
$env:LOCALAPPDATA = $profileDir
$env:TEMP = $profileDir
$env:TMP = $profileDir
$env:NPM_CONFIG_OFFLINE = 'true'
$env:NPM_CONFIG_CACHE = Join-Path $work 'npm-offline'
$env:NPM_CONFIG_IGNORE_SCRIPTS = 'true'
$env:NPM_CONFIG_AUDIT = 'false'
$env:NPM_CONFIG_FUND = 'false'
$env:NPM_CONFIG_UPDATE_NOTIFIER = 'false'
$env:NPM_CONFIG_USERCONFIG = Join-Path $profileDir 'user.npmrc'
$env:NPM_CONFIG_GLOBALCONFIG = Join-Path $profileDir 'global.npmrc'
$env:CI = 'true'
$env:NODE_OPTIONS = '--require="' + (Join-Path $root 'review/s4/local-only.cjs').Replace('\','/') + '"'
$env:S4_BLOCK_LOG = Join-Path $lab 'network-blocks.txt'
$node = (Get-Command node.exe -CommandType Application).Source
$gitExe = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
$env:Path = @((Split-Path -Parent $node), (Split-Path -Parent $gitExe), "$env:SystemRoot\System32", $env:SystemRoot, "$env:SystemRoot\System32\WindowsPowerShell\v1.0") -join ';'
$report = [ordered]@{
  candidate=$Commit
  release='NO-GO'
  signed=$false
  engine=(& $node --version)
  git=(git --version)
  powershell=$PSVersionTable.PSVersion.ToString()
  reference='008fe3cb1cd739433907f5710c0b9662d39d0c79'
}
function Save-AuditResult {
    [IO.File]::WriteAllText((Join-Path $lab 'packages.json'), ($report | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
}
function Get-AuditDigest([string]$FileName) {
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $FileName).Hash.ToLowerInvariant()
}
function Build-LocalPackage([string]$Name, [string]$Revision) {
    $source = (New-Item -ItemType Directory -Path (Join-Path $lab "$Name-src")).FullName
    $archive = Join-Path $lab "$Name-source.tar"
    git -c core.autocrlf=false archive --format=tar -o $archive $Revision -- distribution outputs/orca-super-agent outputs/orca-approval-card mobile
    if ($LASTEXITCODE) { throw 'git archive failed' }
    tar.exe -xf $archive -C $source
    if ($LASTEXITCODE) { throw 'source extraction failed' }
    $vendor = New-Item -ItemType Directory -Path (Join-Path $source 'work/offline-vendor') -Force
    $packages = Get-Content -LiteralPath (Join-Path $source 'distribution/packages.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($item in 'orca','git','node','gh') {
        $package = $packages.$item
        if ($package.file -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*\.(exe|msi)$') { throw 'Unexpected vendor filename' }
        $file = Join-Path $work "offline-vendor/$($package.file)"
        if ((Get-AuditDigest $file) -cne $package.sha256) { throw "Media hash mismatch: $item" }
        Copy-Item -LiteralPath $file -Destination $vendor.FullName
    }
    if ((Get-AuditDigest (Join-Path $source 'distribution/install.ps1')) -cne 'be041bc746bbe6916cf24353f57d63ae06c37203d2c2e4bb6003b8632c22982d') { throw 'Unreviewed installer' }
    $version = 'trial.' + $Revision.Substring(0,12)
    $bundle = Join-Path $lab "Orca-SuperAgent-Windows-x64-$version.zip"
    $builder = Join-Path $source 'distribution/build-trial-bundle.ps1'
    $build = & $builder -Version $version -OutputPath $bundle
    $compare = & $builder -VerifyPath $bundle -CompareSource -ExpectedSHA256 $build.SHA256
    if (!$compare.SourceCompared) { throw 'Source comparison failed' }
    $unpacked = Join-Path $lab "$Name-bundle"
    [IO.Compression.ZipFile]::ExtractToDirectory($bundle, $unpacked)
    $manifest = Get-AuditDigest (Join-Path $unpacked 'bundle-manifest.json')
    $verify = & (Join-Path $source 'distribution/Verify-Release.ps1') -Root $unpacked -Bundle -TrustedManifestSHA256 $manifest
    if (!$verify.ManifestPinned) { throw 'Failed to pin local manifest' }
    $checked = @(& (Join-Path $unpacked 'install.ps1') -VerifyBundle -TrustedManifestSHA256 $manifest)
    if ($checked.Count -ne 4) { throw 'Missing verified offline dependencies' }
    $report[$Name] = [ordered]@{
      sha=$Revision
      version=$version
      zip=(Split-Path -Leaf $bundle)
      sha256=(Get-AuditDigest $bundle)
      sourceCompared=$compare.SourceCompared
      files=$compare.Files
      runtime=$verify.RuntimeFiles
      manifestSHA256=$manifest
      verifyBundle=$checked.Count
    }
    Save-AuditResult
    Write-Output "$Name $version, runtime $($verify.RuntimeFiles), verified $($compare.Files) entries"
    if ($Name -eq 'candidateBuild') {
        $exe = & (Join-Path $source 'distribution/build-trial-exe.ps1') -Bundle $bundle
        $report.launcher = [ordered]@{ file=(Split-Path -Leaf $exe.Path); sha256=(Get-AuditDigest $exe.Path); executed=$false }
        Save-AuditResult
        $mobile = Get-Content -LiteralPath (Join-Path $source 'mobile/package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $mobileName = "Orca-Mobile-$($mobile.version)-Windows.zip"
        & $node (Join-Path $source 'mobile/package.mjs') $lab 1> (Join-Path $lab 'mobile.stdout.raw') 2> (Join-Path $lab 'mobile.stderr.raw')
        if ($LASTEXITCODE -or (Test-Path -LiteralPath $env:S4_BLOCK_LOG)) { throw 'Offline mobile build failed' }
        $report.mobile = [ordered]@{ file=$mobileName; sha256=(Get-AuditDigest (Join-Path $lab $mobileName)); npmOffline=$true }
        Save-AuditResult
    }
}
try {
    Build-LocalPackage 'old' $report.reference
    Build-LocalPackage 'candidateBuild' $Commit
    if ((git rev-parse HEAD) -cne $Commit) { throw 'Source moved' }
    if (Test-Path -LiteralPath $env:S4_BLOCK_LOG) { throw 'Blocked unexpected network access' }
    $report.buildExit = 0
    Save-AuditResult
} catch {
    $report.buildExit = 1
    $report.failure = $_.Exception.Message
    Save-AuditResult
    throw
}
