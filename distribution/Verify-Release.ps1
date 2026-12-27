param(
    [string]$Root = $PSScriptRoot,
    [string]$ManifestPath = (Join-Path $Root 'bundle-manifest.json'),
    [switch]$SourceTree,
    [switch]$Bundle,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$TrustedManifestSHA256
)

$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
$pinned = $PSBoundParameters.ContainsKey('TrustedManifestSHA256')
$manifestFile = (Get-Item -LiteralPath $ManifestPath -Force).FullName
$raw = [IO.File]::ReadAllBytes($manifestFile)
$stream = [IO.MemoryStream]::new($raw, $false)
try { $fingerprint = (Get-FileHash -InputStream $stream).Hash.ToLowerInvariant() }
finally { $stream.Dispose() }
if ($pinned -and $fingerprint -ne $TrustedManifestSHA256) {
    throw 'Manifest does not match the independently trusted digest.'
}
$manifest = [Text.UTF8Encoding]::new($false, $true).GetString($raw).TrimStart([char]0xfeff) | ConvertFrom-Json
if ($manifest.schemaVersion -ne 2 -or !$manifest.runtimeFiles.Count) { throw '这个版本没有可核对的运行文件清单。' }
$records = @{}
foreach ($file in $manifest.files) {
    if ($file.path -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)*$' -or
        $file.sha256 -notmatch '^[0-9a-f]{64}$') { throw 'Invalid release path or digest.' }
    if ($records.ContainsKey($file.path)) { throw '发布清单包含重复路径。' }
    $records.Add($file.path, $file.sha256)
}
$runtime = @($records.Keys | Where-Object {
    $_ -match '^orca-super-agent/.+\.(mjs|json)$' -or $_ -match '^orca-approval-card/src/.+\.(mjs|tsx)$' -or
    $_ -in 'run-queue.ps1','setup-dispatcher.ps1','dispatcher.md','Verify-Release.ps1','configure-continuity.mjs'
})
if ($runtime.Count -ne $manifest.runtimeFiles.Count -or
    (Compare-Object -ReferenceObject $runtime -DifferenceObject @($manifest.runtimeFiles) -CaseSensitive)) {
    throw 'Runtime list does not match the release inventory.'
}
foreach ($name in $manifest.runtimeFiles) {
    if ($name -cnotmatch '^((orca-super-agent/[a-z0-9.-]+\.(mjs|json))|(orca-approval-card/src/[a-z0-9.-]+\.(tsx|mjs))|(configure-continuity\.mjs)|([a-zA-Z0-9.-]+\.(ps1|md)))$' -or
        !$records.ContainsKey($name)) { throw '发布清单包含无效的运行文件。' }
}
if ($Bundle) {
    if ($SourceTree) { throw 'Bundle verification requires a staged package.' }
    foreach ($required in 'install.ps1','bootstrap-deps.ps1','setup-dispatcher.ps1','Verify-Release.ps1','vendor/packages.json') {
        if (!$records.ContainsKey($required)) { throw "Missing installer input: $required" }
    }
    # Only a staged bundle is a closed inventory. An installed root also holds local project data.
    if ($pinned) {
        $base = Get-Item -LiteralPath $Root -Force
        $folders = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
        $folders.Push($base)
        while ($folders.Count) {
            $folder = $folders.Pop()
            if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked bundle directory.' }
            foreach ($item in $folder.EnumerateFileSystemInfos()) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked bundle entry.' }
                if ($item -is [IO.DirectoryInfo]) { $folders.Push($item); continue }
                if ($item.FullName -ceq $manifestFile) { continue }
                $relative = $item.FullName.Substring($base.FullName.Length).TrimStart('\','/').Replace('\','/')
                if ($relative -cnotin $records.Keys) { throw "Unlisted bundle file: $relative" }
            }
        }
    }
}
$names = if ($Bundle) { $records.Keys } else { $manifest.runtimeFiles }
$issues = foreach ($name in $names) {
    $path = if (!$SourceTree) { Join-Path $Root $name }
        elseif ($name.Contains('/')) { Join-Path $Root "outputs/$name" }
        else { Join-Path $Root "distribution/$name" }
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { "缺少 $name"; continue }
    $hash = if ($SourceTree -and $name.EndsWith('.ps1')) {
        $utf8 = [Text.UTF8Encoding]::new($true)
        $bytes = [byte[]]($utf8.GetPreamble() + $utf8.GetBytes([IO.File]::ReadAllText($path)))
        $stream = [IO.MemoryStream]::new($bytes)
        try { (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
    } else { (Get-FileHash -LiteralPath $path).Hash }
    if ($hash -ne $records[$name]) { "内容不同 $name" }
}
if ($issues) { throw ($issues -join "`n") }
if ($fingerprint -ne (Get-FileHash -LiteralPath $ManifestPath).Hash) { throw 'Manifest changed during verification.' }
[pscustomobject]@{ Version = $manifest.version; RuntimeFiles = $manifest.runtimeFiles.Count; ReleaseSHA256 = $fingerprint; ManifestPinned = $pinned }
