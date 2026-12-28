param([Parameter(Mandatory)][string]$Label)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new();$OutputEncoding=[Text.UTF8Encoding]::new()
$failedJobs=@()
Set-Location (Join-Path $PSScriptRoot '../..')
$root=(Get-Location).Path
$sha=(git rev-parse HEAD)
$ev=(New-Item -ItemType Directory -Path "work/history-$Label-$($sha.Substring(0,8))-$([Guid]::NewGuid().ToString('N').Substring(0,6))").FullName
Write-Output $ev
$iso=(New-Item -ItemType Directory -Path (Join-Path $ev 'tmp')).FullName
foreach($key in @('TEMP','TMP','HOME','USERPROFILE','APPDATA','LOCALAPPDATA')){[Environment]::SetEnvironmentVariable($key,$iso,'Process')}
$env:GIT_CONFIG_NOSYSTEM='1';$env:GIT_CONFIG_GLOBAL='NUL';$env:GIT_TERMINAL_PROMPT='0';$env:ORCA_BACKGROUND_LAUNCH='1';$env:NPM_CONFIG_OFFLINE='true';$env:CI='true'
Get-ChildItem Env: | Where-Object Name -Match 'TOKEN|_API_|PASSWORD|SECRET|^GH_|^ORCA_(?!BACKGROUND)|^DSH_|^CODEX_|PROXY' | ForEach-Object { Remove-Item -LiteralPath ('Env:'+$_.Name) }
$sha | Set-Content -LiteralPath (Join-Path $ev 'tested.txt') -Encoding utf8NoBOM
$bins=@(@('22',$env:ORCA_NODE22,'v22.13.1'),@('26','C:\Program Files\nodejs\node.exe','v26.14.0'))
foreach($pair in $bins){
 $label,$node,$ver=$pair
 if((& $node --version) -ne $ver){throw "Expected $ver"}
 $env:S3_HISTORY_EVIDENCE=(New-Item -ItemType Directory -Path (Join-Path $ev $label)).FullName
 foreach($job in @(@('history','review/s3/history-lanes.mjs','--s2'),@('repeat','review/s3/repeat-r23.mjs'),@('check','review/node_modules/typescript/bin/tsc','--noEmit','-p','review/tsconfig.json'),@('proof','review/s2/verify.cjs'),@('previous-proof','review/verify.cjs'))){
   $name=$job[0]; $argv=@($job[1..($job.Length-1)])
   $start=[datetime]::UtcNow
   & $node @argv > (Join-Path $env:S3_HISTORY_EVIDENCE "$name.txt") 2>&1
   $code=$LASTEXITCODE
   [ordered]@{sha=$sha;node=$ver;name=$name;args=$argv;start=$start.ToString('o');end=[datetime]::UtcNow.ToString('o');exit=$code}|ConvertTo-Json -Compress|Add-Content (Join-Path $ev 'commands.jsonl')
   if($code){Get-Content (Join-Path $env:S3_HISTORY_EVIDENCE "$name.txt") -Tail 10;$failedJobs+=("$label/$name/$code");continue}
   Write-Output "OK $label $name"
 }
}

if($failedJobs.Count){throw ('Original assertions failed: '+($failedJobs -join ', '))}
