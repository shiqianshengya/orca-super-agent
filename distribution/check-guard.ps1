# Windows integration check. Never use a project or settings from an installation.
$ErrorActionPreference='Stop'
if(!(Get-Process -Name Orca -ErrorAction SilentlyContinue)){throw 'Open Orca for the same startup condition as a normal login.'}
$node=(Get-Command node.exe).Source
$root=Join-Path ([IO.Path]::GetTempPath()) ('orca-guard-'+[guid]::NewGuid())
$agent=Join-Path $root 'orca-super-agent\agent.mjs'
$file=Join-Path $root 'run-queue.ps1'
$cfg=Join-Path $root 'project.json'
$log=Join-Path $root 'guard-health.log'
$pause=Join-Path $root 'watchdog.pause'
$ps=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$sha=[Security.Cryptography.SHA256]::Create()
try { $hash=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToUpperInvariant()))).Replace('-','') }
finally { $sha.Dispose() }
$name='OrcaQueue-'+$hash.Substring(0,16)
$link=Join-Path ([Environment]::GetFolderPath('Startup')) "$name.lnk"
if(Test-Path -LiteralPath $link){throw 'Unexpected collision'}
function Read-GuardFixture([switch]$Cleanup) {
    $rows=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq $node -and $_.CommandLine -and $_.CommandLine.Contains($agent) -and $_.CommandLine.Contains($cfg) })
    $script:w=@($rows|Where-Object {$_.CommandLine.Contains(' watchdog ')})
    $script:s=@($rows|Where-Object {$_.CommandLine.Contains(' serve ')})
    if(!$Cleanup -and ($w.Count -gt 1 -or $s.Count -gt 1)){throw 'Duplicate watchdog or controller'}
}
function Wait-GuardFixture([int]$timeout,[int]$old=0){
    $until=(Get-Date).AddSeconds($timeout)
    do {
        Start-Sleep -Milliseconds 800
        Read-GuardFixture
        if($w.Count -eq 1 -and $s.Count -eq 1 -and $s[0].ParentProcessId -eq $w[0].ProcessId -and $old -ne $s[0].ProcessId){
            $health=& $node --no-warnings $agent patrol --config $cfg --local --json | ConvertFrom-Json
            if($health.healthy -and $health.active -eq 0){return}
        }
    }while((Get-Date) -lt $until)
    if(Test-Path $log){Get-Content $log -Tail 2}
    throw 'Guard recovery timed out'
}
function Stop-FixturePid($row){
    $p=Get-Process -Id $row.ProcessId
    if([Math]::Abs(($p.StartTime-$row.CreationDate).TotalSeconds) -gt 1 -or !$row.CommandLine.Contains($agent)){throw 'Uncertain identity'}
    Stop-Process -InputObject $p
    if(!$p.WaitForExit(5000)){throw 'Process still alive'}
}
New-Item -ItemType Directory -Path $root | Out-Null
try {
    Copy-Item -LiteralPath "$PSScriptRoot\..\outputs\orca-super-agent" -Destination "$root\orca-super-agent" -Recurse
    [IO.File]::WriteAllText($file,[IO.File]::ReadAllText("$PSScriptRoot\run-queue.ps1"),[Text.UTF8Encoding]::new($true))
    [IO.File]::WriteAllText("$root\node-path.txt",$node)
    [IO.File]::WriteAllText($cfg,'{"mode":"codex","projectPath":"./empty","dataDir":"./state","pollMs":500,"staleMs":5000}')
    Write-Output "Fixture $root"
    & $ps -NoProfile -ExecutionPolicy Bypass -File $file -RegisterGuard
    if($LASTEXITCODE){throw 'Guard registration failed'}
    $args0='-NoProfile -ExecutionPolicy Bypass -File "'+$file+'"'
    foreach($suffix in @('',(' -ConfigPath "'+$cfg+'"'),' -Ensure',' -Ensure')){
        Start-Process -FilePath $ps -ArgumentList ($args0+$suffix) -WindowStyle Hidden
    }
    Wait-GuardFixture 15
    Start-Sleep -Seconds 3
    Read-GuardFixture
    $watch=$w[0].ProcessId
    $owner=$s[0].ProcessId
    Write-Output "PASS simultaneous startup watchdog=$watch controller=$owner"
    Stop-FixturePid $s[0]
    Wait-GuardFixture 27 $owner
    if($w[0].ProcessId -ne $watch){throw 'Outer watchdog changed'}
    $owner=$s[0].ProcessId
    Write-Output "PASS inner crash recovery controller=$owner"
    [IO.File]::WriteAllText($pause,'')
    Stop-FixturePid $w[0]
    Start-Sleep -Seconds 3
    & $ps -NoProfile -ExecutionPolicy Bypass -File $file -Ensure
    Read-GuardFixture
    if($w.Count -or $s.Count){throw 'Maintenance flag ignored'}
    Write-Output 'PASS maintenance respected, old controller drained'
    Remove-Item -LiteralPath $pause
    Wait-GuardFixture 85 $owner
    if($w[0].ProcessId -eq $watch){throw 'Did not recover watchdog'}
    Write-Output "PASS scheduled recovery watchdog=$($w[0].ProcessId) controller=$($s[0].ProcessId)"
    & $ps -NoProfile -ExecutionPolicy Bypass -File $file -Ensure
    if($LASTEXITCODE -or !((Get-Content -LiteralPath $log -Tail 1 | ConvertFrom-Json).healthy)){throw 'Unhealthy local observation'}
    & $node --no-warnings -e "const db=new(require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true});for(const t of ['tasks','dispatch_audit'])if(db.prepare('SELECT count(*) n FROM '+t).get().n!==0)process.exit(1)" "$root\state\tasks.sqlite"
    if($LASTEXITCODE){throw 'Unexpected tasks or launches'}
    Get-Content -LiteralPath $log -Tail 3
    Write-Output 'PASS zero tasks and zero dispatch receipts'
} finally {
    [IO.File]::WriteAllText($pause,'')
    if(Test-Path -LiteralPath $link){Remove-Item -LiteralPath $link}
    $vbs=Join-Path $root 'watchdog-guard.vbs'
    if(Test-Path -LiteralPath $vbs){Remove-Item -LiteralPath $vbs}
    Read-GuardFixture -Cleanup
    foreach($row in $w){Stop-FixturePid $row}
    Write-Output 'Test guard removed. Isolated test log and data retained.'
}
