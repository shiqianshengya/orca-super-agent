$ErrorActionPreference='Stop'
$node=(Get-Command node.exe -CommandType Application).Source
& $node -e "const [a,b]=process.versions.node.split('.').map(Number);if(a<22||(a===22&&b<13))process.exit(1)"
if($LASTEXITCODE){throw '请先安装 Node.js 22.13 或更新版本。'}
$base=Join-Path $env:LOCALAPPDATA 'OrcaMobileCenter'
$binding=Join-Path $base 'queue-root.txt'
$dest=Join-Path $base '3.0.0-pilot.1'
if((Test-Path -LiteralPath $dest) -and [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('') -ne [IO.Path]::GetFullPath($dest).TrimEnd('')){
    throw '该版本已存在，请先关闭手机服务并备份后更新。'
}
if(!(Test-Path -LiteralPath $binding)){
    $roots=@('OrcaSuperAgent','OrcaSuperAgent-PLC' | ForEach-Object {Join-Path $env:LOCALAPPDATA $_} |
      Where-Object {(Test-Path (Join-Path $_ 'project.json')) -and (Test-Path (Join-Path $_ 'queue-target.txt'))})
    if(!$roots.Count){throw '请先安装并配置自己的 Orca Super-Agent 队列。'}
    $selected=$roots[0]
    if($roots.Count -gt 1){
        for($i=0;$i -lt $roots.Count;$i++){Write-Host "$i $($roots[$i])"}
        $n=Read-Host '选择本机队列编号'
        if($n -notmatch '^\d+$' -or [int]$n -ge $roots.Count){throw '选择无效。'}
        $selected=$roots[[int]$n]
    }
    [IO.Directory]::CreateDirectory($base)|Out-Null
    [IO.File]::WriteAllText($binding,$selected)
}
& $node (Join-Path $PSScriptRoot 'relay-client.mjs') enroll
if($LASTEXITCODE){throw '绑定失败，请检查邀请码。'}
if([IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\') -ne [IO.Path]::GetFullPath($dest).TrimEnd('\')){
    if(Test-Path $dest){throw '该版本已存在，请先关闭手机服务并备份后更新。'}
    [IO.Directory]::CreateDirectory($dest)|Out-Null
    Get-ChildItem -LiteralPath $PSScriptRoot -Force |Copy-Item -Destination $dest -Recurse
}
$vbs=Join-Path $base 'relay-start.vbs'
$line='CreateObject("WScript.Shell").Run """'+$node+'"" --no-warnings ""'+(Join-Path $dest 'health.mjs')+'""", 0, False'
[IO.File]::WriteAllText($vbs,$line,[Text.Encoding]::Unicode)
$link=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Orca Mobile Relay.lnk'))
$link.TargetPath="$env:WINDIR\System32\wscript.exe"
$link.Arguments='//B //NoLogo "'+$vbs+'"'
$link.Save()
& $node (Join-Path $dest 'open.mjs')
if($LASTEXITCODE){throw '手机服务启动失败，请检查 startup.log。'}
Write-Host '绑定完成，请打开 http://127.0.0.1:47631/ 为自己的手机配对。'
