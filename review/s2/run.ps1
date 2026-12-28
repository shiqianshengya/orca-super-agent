[CmdletBinding()]
param([Parameter(Mandatory)][string]$Node22,[string]$Node26=(Get-Command node.exe).Source)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '../..')
$root = (Get-Location).Path
$iso = (New-Item -ItemType Directory -Force -Path work/t).FullName
$env:TEMP=$iso
$env:TMP=$iso
$env:HOME=$iso
$env:USERPROFILE=$iso
$env:APPDATA=$iso
$env:LOCALAPPDATA=$iso
$env:GIT_CONFIG_NOSYSTEM='1'
$env:GIT_CONFIG_GLOBAL='NUL'
$env:GIT_TERMINAL_PROMPT='0'
$env:ORCA_BACKGROUND_LAUNCH='1'
$env:NPM_CONFIG_OFFLINE='true'
$env:CI='true'
Get-ChildItem Env: | Where-Object Name -Match 'TOKEN|_API_|PASSWORD|SECRET|^GH_|^ORCA_(?!BACKGROUND)|^DSH_|^CODEX_|PROXY' | ForEach-Object { Remove-Item -LiteralPath ('Env:'+$_.Name) }
$ev = (New-Item -ItemType Directory -Force -Path ('work/verification-'+[Guid]::NewGuid().ToString('N').Substring(0,8))).FullName
Write-Output $ev
$base='73d22c766e98ad14f4bed888e2846d1b70027865'
$head = git rev-parse HEAD
$head | Set-Content -LiteralPath (Join-Path $ev 'tested.txt') -Encoding utf8NoBOM
if (Test-Path -LiteralPath 'work/base') {
    # Never mix a previous export with a new one or delete old evidence.
    $dbase = (New-Item -ItemType Directory -Path (Join-Path $ev 'original')).FullName
} else {
    $dbase = (New-Item -ItemType Directory -Path 'work/base').FullName
}
$env:S2_EXPORT = $dbase
git archive --format=tar -o (Join-Path $ev 'source.tar') $base outputs/orca-super-agent
if ($LASTEXITCODE) { throw 'base archive failed' }
tar.exe -xf (Join-Path $ev 'source.tar') -C $dbase
if ($LASTEXITCODE) { throw 'base extraction failed' }
function Invoke-IsolatedCheck([string]$Label, [string]$Runtime, [string[]]$Arguments) {
    $file = Join-Path $ev ($Label+'.txt')
    $started = [DateTime]::UtcNow
    & $Runtime @Arguments > $file 2>&1
    $code = $LASTEXITCODE
    [ordered]@{label=$Label;node=(& $Runtime --version);arguments=$Arguments;start=$started.ToString('o');end=[DateTime]::UtcNow.ToString('o');exit=$code} |
        ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $ev 'commands.jsonl') -Encoding utf8NoBOM
    if ($code -ne 0) { Get-Content $file -Tail 18; throw "Failed $Label ($code)" }
    Write-Output "OK $Label"
}
Invoke-IsolatedCheck 'build' $Node26 @('review/node_modules/typescript/bin/tsc','-p','review/tsconfig.json')
Invoke-IsolatedCheck 'proof' $Node26 @('review/s2/verify.cjs')
Invoke-IsolatedCheck 'previous-proof' $Node26 @('review/verify.cjs')
foreach ($pair in @(@('22',$Node22,'v22.13.1'),@('26',$Node26,'v26.14.0'))) {
    $label,$node,$expected = $pair
    if ((& $node --version) -ne $expected) { throw "Expected $expected" }
    foreach ($variant in 'before','after') {
        foreach ($harness in 'lab','repository') {
            Invoke-IsolatedCheck "$label-$variant-$harness" $node @('--no-warnings',"review/s2/$harness.mjs","--$variant")
        }
    }
    Invoke-IsolatedCheck "$label-regression" $node @('--no-warnings','--test','--test-concurrency=4','outputs/orca-super-agent/*.test.mjs',
        'mobile/test/*.test.mjs','distribution/*.test.mjs','review/*.test.mjs','review/s2/*.test.mjs')
}
Write-Output "Verified $head in $ev"
