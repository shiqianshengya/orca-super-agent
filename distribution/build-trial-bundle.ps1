[CmdletBinding(DefaultParameterSetName = 'Build')]
param(
    [Parameter(ParameterSetName = 'Build', Mandatory = $true)]
    [ValidatePattern('^trial[.-][A-Za-z0-9][A-Za-z0-9.-]{0,49}$')]
    [string]$Version,
    [Parameter(ParameterSetName = 'Build')]
    [string]$OutputPath,
    [Parameter(ParameterSetName = 'Verify', Mandatory = $true)]
    [string]$VerifyPath,
    [Parameter(ParameterSetName = 'Verify')]
    [switch]$CompareSource,
    [Parameter(ParameterSetName = 'Verify')]
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSHA256
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$entryTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
$manifestName = 'bundle-manifest.json'

function Get-Hash([IO.Stream]$Stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Get-TextEntry($Entry) {
    $reader = [IO.StreamReader]::new($Entry.Open(), $utf8, $true)
    try { return $reader.ReadToEnd() }
    finally { $reader.Dispose() }
}

function Get-RuntimePaths($Paths) {
    return @($Paths | Where-Object {
        $_ -match '^orca-super-agent/.+\.(mjs|json)$' -or $_ -match '^orca-approval-card/src/.+\.(mjs|tsx)$' -or
        $_ -in 'run-queue.ps1','setup-dispatcher.ps1','dispatcher.md','Verify-Release.ps1','configure-continuity.mjs'
    })
}

function Test-TrialArchive([string]$Path) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $entries = @{}
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)*$' -or
                $entries.ContainsKey($entry.FullName)) {
                throw "Unexpected or duplicate ZIP entry: $($entry.FullName)"
            }
            $entries.Add($entry.FullName, $entry)
        }
        if (!$entries.ContainsKey($manifestName)) { throw 'Bundle manifest is missing.' }
        $manifest = Get-TextEntry $entries[$manifestName] | ConvertFrom-Json
        if ($manifest.schemaVersion -notin 1,2 -or $manifest.files.Count -ne ($entries.Count - 1)) {
            throw 'Invalid bundle manifest or file count.'
        }
        $listed = @{}
        foreach ($file in $manifest.files) {
            if ($manifest.schemaVersion -eq 2 -and $file.path -match '(?i)(?:^|/)(?:local\.(?:json|mjs)|project\.json|config\.json|SOUL\.md|MEMORY\.md|\.env(?:\.[^/]+)?|\.git|\.orca|state|credentials?)(?:$|/)|\.(?:sqlite[\w.-]*|pem|key)$') {
                throw "A machine-local file was listed in the bundle: $($file.path)"
            }
            if ($file.path -eq $manifestName -or !$entries.ContainsKey($file.path) -or $listed.ContainsKey($file.path)) {
                throw "Unexpected or duplicate path in manifest: $($file.path)"
            }
            $listed.Add($file.path, $file)
            $entry = $entries[$file.path]
            $stream = $entry.Open()
            try { $actual = Get-Hash $stream }
            finally { $stream.Dispose() }
            if ($entry.FullName -cne $file.path -or $entry.Length -ne $file.size -or $actual -cne $file.sha256) {
                throw "SHA-256, size, or path mismatch: $($file.path)"
            }
        }
        if ($manifest.schemaVersion -eq 2) {
            $expected = Get-RuntimePaths $manifest.files.path
            if ($manifest.runtimeFiles.Count -ne $expected.Count -or
                (($manifest.runtimeFiles | Sort-Object -Unique) -join "`n") -cne (($expected | Sort-Object) -join "`n")) {
                throw 'The release runtime manifest is missing files or contains unrelated files.'
            }
        }
        $packages = Get-TextEntry $entries['vendor/packages.json'] | ConvertFrom-Json
        foreach ($key in 'orca', 'git', 'node', 'gh') {
            $package = $packages.$key
            $vendorFile = $listed["vendor/$($package.file)"]
            if (!$vendorFile -or $vendorFile.sha256 -ine $package.sha256) {
                throw "Bundled installer does not match vendor/packages.json: $key"
            }
        }
        return $manifest
    }
    finally { $zip.Dispose() }
}

if ($PSCmdlet.ParameterSetName -eq 'Verify') {
    $path = (Resolve-Path -LiteralPath $VerifyPath).Path
    $digest = (Get-FileHash -LiteralPath $path).Hash
    if ($PSBoundParameters.ContainsKey('ExpectedSHA256') -and $digest -ne $ExpectedSHA256) { throw 'Unexpected ZIP digest.' }
    $verified = Test-TrialArchive $path
    $result = [pscustomobject]@{ Path = $path; Version = $verified.version; Files = $verified.files.Count; SHA256 = $digest; SourceCompared = $false }
    if (!$CompareSource) { return $result }
}

if (!$VerifyPath -and !$OutputPath) { $OutputPath = Join-Path $workspace "outputs/Orca-SuperAgent-Windows-x64-$Version.zip" }
if (!$VerifyPath) {
    $output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
    if ([IO.Path]::GetExtension($output) -ine '.zip' -or !(Test-Path -LiteralPath (Split-Path -Parent $output) -PathType Container)) {
        throw 'OutputPath must be a ZIP in an existing directory.'
    }
    if (Test-Path -LiteralPath $output) { throw "Release already exists. Choose a new version or output path: $output" }
    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}

# Deliberately omit machine-generated local.mjs, local profiles, credentials, databases, and tests.
$files = [ordered]@{}
foreach ($file in 'Install.cmd', 'install.ps1', 'bootstrap-deps.ps1', 'run-queue.ps1', 'setup-dispatcher.ps1', 'dispatcher.md', 'Verify-Release.ps1', 'configure-continuity.mjs', 'README.md', 'PILOT.md') {
    $files.Add($file, "distribution/$file")
}
foreach ($file in 'agent.mjs', 'action-policy.mjs', 'approval-panel-api.mjs', 'approvals.mjs', 'codex.mjs', 'collaboration.mjs',
    'controller.mjs', 'delivery.mjs', 'dsh-continuity.mjs', 'gemini-router.mjs', 'github-repo.mjs', 'handoff.mjs', 'models.example.json', 'nodes.mjs', 'orca.mjs', 'preview.mjs',
    'queue-mcp.mjs', 'quota.mjs', 'router.mjs', 'self-heal.mjs', 'site-handoff.mjs', 'site-observations.mjs',
    'study.mjs', 'disk-identity.mjs', 'contract-v2.mjs', 'native-v2.mjs', 'model-v2.mjs', 'repository-v2.mjs', 'operation-journal.mjs', 'execution-fence.mjs', 'policy-decisions.mjs', 'sqlite-dispatch.mjs', 'control-flow.mjs', 'supervision.mjs', 'task-commands.mjs', 'task-plan.mjs', 'worker-report.mjs', 'README.md') {
    $files.Add("orca-super-agent/$file", "outputs/orca-super-agent/$file")
}
foreach ($file in 'orca-plugin.json', 'src/review.tsx', 'src/worker.mjs', 'README.md') {
    $files.Add("orca-approval-card/$file", "outputs/orca-approval-card/$file")
}
foreach ($folder in 'orca-super-agent','orca-approval-card/src') {
    $runtime = Get-ChildItem -LiteralPath (Join-Path $workspace "outputs/$folder") -File | Where-Object {
        $_.Extension -in '.mjs','.js','.cjs','.ts','.tsx','.jsx' -and $_.Name -notmatch '\.test\.'
    }
    foreach ($file in $runtime) {
        if (!$files.Contains("$folder/$($file.Name)")) { throw "Runtime source omitted from release: $folder/$($file.Name)" }
    }
}
$files.Add('vendor/packages.json', 'distribution/packages.json')
$packages = [IO.File]::ReadAllText((Join-Path $workspace 'distribution/packages.json'), $utf8) | ConvertFrom-Json
foreach ($key in 'orca', 'git', 'node', 'gh') {
    $package = $packages.$key
    if ($package.file -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*\.(exe|msi)$' -or $package.sha256 -notmatch '^[a-f0-9]{64}$') {
        throw "Invalid vendor metadata: $key"
    }
    $files.Add("vendor/$($package.file)", "work/offline-vendor/$($package.file)")
    $actual = Get-FileHash -LiteralPath (Join-Path $workspace $files["vendor/$($package.file)"]) -Algorithm SHA256
    if ($actual.Hash -ine $package.sha256) { throw "Unexpected source installer hash: $($package.file)" }
}

if ($CompareSource) {
    if ($verified.schemaVersion -ne 2 -or $verified.files.Count -ne $files.Count) { throw 'Unexpected archive inventory.' }
    foreach ($entry in $verified.files) {
        if ($entry.path -cnotin $files.Keys) { throw "Unexpected source path: $($entry.path)" }
        $source = Join-Path $workspace $files[$entry.path]
        if ($entry.path.EndsWith('.ps1')) {
            $encoding = [Text.UTF8Encoding]::new($true)
            $bytes = [byte[]]($encoding.GetPreamble() + $encoding.GetBytes([IO.File]::ReadAllText($source, $utf8)))
            $stream = [IO.MemoryStream]::new($bytes, $false)
            try { $hash = Get-Hash $stream } finally { $stream.Dispose() }
        } else { $hash = (Get-FileHash -LiteralPath $source).Hash }
        if ($entry.sha256 -ine $hash) { throw "Archive differs from source: $($entry.path)" }
    }
    if ($digest -ne (Get-FileHash -LiteralPath $path).Hash) { throw 'Archive changed during verification.' }
    $result.SourceCompared = $true
    return $result
}

$temporary = "$output.$([Guid]::NewGuid().ToString('N')).tmp"
$comparison = "$temporary.manifest"
try {
    $archive = [IO.Compression.ZipFile]::Open($temporary, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $records = foreach ($name in $files.Keys) {
            $source = Join-Path $workspace $files[$name]
            if ($name -match '\.(mjs|tsx|ps1|json|md|cmd)$') {
                $content = [IO.File]::ReadAllText($source, $utf8)
                if ($content -match '(?i)\bgh[pousr]_[a-z0-9]{30,}\b|\bgithub_pat_[a-z0-9_]{40,}\b|\bsk-(?:proj|svcacct)-[a-z0-9_-]{20,}\b|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|[a-z]:[\\/]+users[\\/]+[^\\/"''\s]+[\\/]') {
                    throw "Release input contains a private key, token, or absolute user path: $name"
                }
            }
            $sourceStream = [IO.File]::OpenRead($source)
            try {
                if ($name -match '^orca-super-agent/.+\.mjs$') {
                    & $node --check $source
                    if ($LASTEXITCODE -ne 0) { throw "Packaged module failed syntax validation: $name" }
                }
                if ($name.EndsWith('.ps1')) {
                    # Windows PowerShell 5.1 requires the BOM to read Chinese source literals.
                    $scriptText = [IO.File]::ReadAllText($source, $utf8)
                    $bom = [Text.UTF8Encoding]::new($true).GetPreamble()
                    $sourceStream.Dispose()
                    $sourceStream = [IO.MemoryStream]::new([byte[]]($bom + $utf8.GetBytes($scriptText)), $false)
                }
                $hash = Get-Hash $sourceStream
                $sourceStream.Position = 0
                $method = if ($name -match '\.(exe|msi)$') { [IO.Compression.CompressionLevel]::NoCompression }
                    else { [IO.Compression.CompressionLevel]::Optimal }
                $entry = $archive.CreateEntry($name, $method)
                $entry.LastWriteTime = $entryTime
                $compressed = $entry.Open()
                try { $sourceStream.CopyTo($compressed) }
                finally { $compressed.Dispose() }
                [ordered]@{ path = $name; size = $sourceStream.Length; sha256 = $hash }
            }
            finally { $sourceStream.Dispose() }
        }
        $manifest = [ordered]@{ schemaVersion = 2; version = $Version; platform = 'windows-x64'; files = @($records)
            runtimeFiles = @(Get-RuntimePaths $files.Keys) }
        $manifestBytes = $utf8.GetBytes(($manifest | ConvertTo-Json -Depth 6 -Compress) + "`n")
        $entry = $archive.CreateEntry($manifestName, [IO.Compression.CompressionLevel]::Optimal)
        $entry.LastWriteTime = $entryTime
        $stream = $entry.Open()
        try { $stream.Write($manifestBytes, 0, $manifestBytes.Length) }
        finally { $stream.Dispose() }
    }
    finally { $archive.Dispose() }

    $verified = Test-TrialArchive $temporary
    [IO.File]::WriteAllBytes($comparison, $manifestBytes)
    & (Join-Path $PSScriptRoot 'Verify-Release.ps1') -Root $workspace -ManifestPath $comparison -SourceTree | Out-Null
    [IO.File]::Move($temporary, $output)
    [pscustomobject]@{ Path = $output; Version = $verified.version; Files = $verified.files.Count; SHA256 = (Get-FileHash -LiteralPath $output).Hash }
}
finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
    if (Test-Path -LiteralPath $comparison) { Remove-Item -LiteralPath $comparison }
}
