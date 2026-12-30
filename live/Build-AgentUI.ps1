param(
  [ValidateSet('Unsigned','Intake','Lab')][string]$Profile='Intake',
  [switch]$Verify
)
$ErrorActionPreference='Stop'
$p=$PSScriptRoot
$fx='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$dir=Join-Path $p ("work\ui-"+$Profile.ToLowerInvariant())
$bin=Join-Path $dir 'bin'
[void][IO.Directory]::CreateDirectory($bin)
$refs=@('WPF\UIAutomationClient.dll','WPF\UIAutomationTypes.dll','WPF\WindowsBase.dll','WPF\PresentationCore.dll','WPF\PresentationFramework.dll',
  'System.Xaml.dll','System.dll','System.Core.dll','System.Security.dll','System.Web.Extensions.dll') |
  ForEach-Object{'/reference:'+(Join-Path $fx $_)}
$files=@('App','WindowActionProvider','AgentBar','AgentChannel','ControlIntentJournal','CoordinatorFeed','CaptureControl','VideoStream','VideoPreview','OwnedProcess','InstallVerification','CompiledPin') |
  ForEach-Object{Join-Path $p "src\$_.cs"}
$flags=@('/nologo','/warnaserror+','/langversion:5','/codepage:65001','/platform:x64','/optimize+')
if($Profile -ne 'Unsigned') {
  $flags+='/define:LOCAL_INTAKE'
  $modules=@('agent.mjs','delivery.mjs','presentation.mjs','research.mjs','scope.mjs','store.mjs','supervisor.mjs','windows.mjs','formal-model-authorization.mjs','window-authority.mjs','ports.cjs') |
    ForEach-Object{"work/agent/$_"}
  if($Profile -eq 'Lab') {
    if(!$Verify){throw 'Laboratory fixture is review only'}
    $flags+='/define:LAB_PROFILE'
    $entry='agent-tests/lab-host.mjs';$modules+='agent-tests/environment.mjs'
  } else { $entry='work/agent/intake.mjs' }
  $modules+=$entry
  $rows=($modules|ForEach-Object{'{"'+$_+'","'+(Get-FileHash -LiteralPath (Join-Path $p $_)).Hash.ToLowerInvariant()+'"}'}) -join ','
  $cs='using System.Collections.Generic; namespace OrcaLiveProduct { static class ReviewPins { internal const string Root=@"'+$p+'",Bin=@"'+$bin+'",Entry=@"'+$entry+'"; internal static Dictionary<string,string> Modules(){return new Dictionary<string,string>{'+$rows+'};} } }'
  [IO.File]::WriteAllText("$dir\ReviewPins.cs",$cs,[Text.UTF8Encoding]::new($false))
  $files+="$dir\ReviewPins.cs"
}
if ($Profile -ne 'Lab') {
  & "$fx\csc.exe" @flags /target:winexe "/out:$bin\OrcaLive.exe" @refs @files
  if($LASTEXITCODE){throw 'WPF build failed'}
  "Built $bin\OrcaLive.exe"
}
if ($Verify) {
  if($Profile -eq 'Intake') {
    $testPath="work/ui-intake/review-"+[guid]::NewGuid().ToString('N')
    [void][IO.Directory]::CreateDirectory("$p/$testPath")
    foreach($key in $modules){Copy-Item -LiteralPath "$p/$key" -Destination "$p/$testPath/"}
    $testPins=$cs.Replace('work/agent/',$testPath+'/')
    [IO.File]::WriteAllText("$dir\TestPins.cs",$testPins,[Text.UTF8Encoding]::new($false))
    $files[$files.Length-1]="$dir\TestPins.cs"
  }
  & "$fx\csc.exe" @flags /target:exe /main:OrcaLiveProduct.WpfReview "/out:$bin\WpfReview.exe" @refs @files "$p\agent-tests\PrivateDisplay.cs" "$p\agent-tests\WpfReview.cs"
  if($LASTEXITCODE){throw 'WPF review build failed'}
  & "$bin\WpfReview.exe"
  if($LASTEXITCODE){throw "WPF review failed with $LASTEXITCODE"}
}
