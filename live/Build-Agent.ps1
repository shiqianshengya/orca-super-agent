param(
 [string]$Node='C:\Program Files\nodejs\node.exe',
 [string]$Tsc='C:\Users\Administrator\Documents\Codex\orca-ts-audit-1227-s3-dot\review\node_modules\typescript\bin\tsc',
 [string]$Esbuild='D:\Orca-Audit-S8-1e7f416\v2-native-typecheck-repair-20261229\node_modules\esbuild\lib\main.js',
 [string]$TypeRoots,
 [switch]$PortsOnly
)
$ErrorActionPreference='Stop'
$env:ORCA_BACKGROUND_LAUNCH='1'
$types=Join-Path (Split-Path (Split-Path (Split-Path $Tsc))) '@types'
if ($TypeRoots) { $types=$TypeRoots }
Push-Location $PSScriptRoot
try {
 & $Node agent/bundle.cjs $Esbuild
 if ($LASTEXITCODE) { throw 'Pinned ports build failed' }
 # The TypeScript formal-host imports this actual independent compiled
 # module. Clean builds cannot rely on a previous work/agent artifact.
 $base=Split-Path -Parent $PSScriptRoot
 & $Node agent/formal-host-bundle.cjs (Join-Path $base 'native') (Join-Path $base 'client') $Esbuild
 if ($LASTEXITCODE) { throw 'Pinned formal host ports build failed' }
 if (!$PortsOnly) {
   & $Node --max-old-space-size=512 $Tsc -p agent/tsconfig.json --typeRoots $types
   if ($LASTEXITCODE) { throw 'Strict agent typecheck failed' }
 }
} finally { Pop-Location }
