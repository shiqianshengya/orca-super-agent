param(
    [string]$Root = $PSScriptRoot,
    [string]$ManifestPath = (Join-Path $Root 'bundle-manifest.json'),
    [switch]$SourceTree
)

$ErrorActionPreference = 'Stop'
$manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.schemaVersion -ne 2 -or !$manifest.runtimeFiles.Count) { throw '这个版本没有可核对的运行文件清单。' }
$records = @{}
foreach ($file in $manifest.files) {
    if ($records.ContainsKey($file.path)) { throw '发布清单包含重复路径。' }
    $records.Add($file.path, $file.sha256)
}
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $issues = foreach ($name in $manifest.runtimeFiles) {
        if ($name -cnotmatch '^((orca-super-agent/[a-z0-9.-]+\.(mjs|json))|(orca-approval-card/src/[a-z0-9.-]+\.(tsx|mjs))|([a-zA-Z0-9.-]+\.(ps1|md)))$' -or
            !$records.ContainsKey($name)) { throw '发布清单包含无效的运行文件。' }
        $path = if (!$SourceTree) { Join-Path $Root $name }
            elseif ($name.Contains('/')) { Join-Path $Root "outputs/$name" }
            else { Join-Path $Root "distribution/$name" }
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { "缺少 $name"; continue }
        $bytes = if ($SourceTree -and $name.EndsWith('.ps1')) {
            $utf8 = [Text.UTF8Encoding]::new($true)
            [byte[]]($utf8.GetPreamble() + $utf8.GetBytes([IO.File]::ReadAllText($path)))
        } else { [IO.File]::ReadAllBytes($path) }
        if ([BitConverter]::ToString($sha.ComputeHash([byte[]]$bytes)).Replace('-', '') -ne $records[$name]) { "内容不同 $name" }
    }
    if ($issues) { throw ($issues -join "`n") }
    $fingerprint = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($ManifestPath))).Replace('-', '').ToLowerInvariant()
    [pscustomobject]@{ Version = $manifest.version; RuntimeFiles = $manifest.runtimeFiles.Count; ReleaseSHA256 = $fingerprint }
} finally { $sha.Dispose() }
