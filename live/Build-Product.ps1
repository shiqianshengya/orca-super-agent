param([string]$Node='C:\Program Files\nodejs\node.exe')
$ErrorActionPreference='Stop'
$p=$PSScriptRoot
$run=New-Item -ItemType Directory -Path "$p/evidence/build-$([guid]::NewGuid().ToString('N').Substring(0,10))"
& "$p/Build-TS.ps1" -Node $Node *> "$run/tsc.txt";if($LASTEXITCODE -ne 0){Get-Content "$run/tsc.txt";throw 'TS compile failed'}
& "$p/Build-Native.cmd" *> "$run/cpp.txt";if($LASTEXITCODE -ne 0){Get-Content "$run/cpp.txt" -Tail 15;throw 'native compile failed'}
$sha=(Get-FileHash "$p/bin/CaptureHost.exe").Hash.ToLowerInvariant()
# Production app derives runtime/host/module bytes from the independently verified signed installation manifest.
$fx='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$refs=@('WPF\WindowsBase.dll','WPF\PresentationCore.dll','WPF\PresentationFramework.dll','System.Xaml.dll','System.dll','System.Core.dll')|ForEach-Object{'/reference:'+(Join-Path $fx $_)}
$compiler=Join-Path $fx csc.exe
& $compiler /nologo /warnaserror+ /langversion:5 /platform:x64 /optimize+ /target:winexe "/out:$p\bin\OrcaLive.exe" @refs "/reference:$fx\System.Web.Extensions.dll" "$p\src\App.cs" "$p\src\AgentBar.cs" "$p\src\AgentChannel.cs" "$p\src\OriginalOwnedPipeSession.cs" "$p\src\ControlIntentJournal.cs" "$p\src\WindowActionProvider.cs" "/reference:$fx\WPF\UIAutomationClient.dll" "/reference:$fx\WPF\UIAutomationTypes.dll" "$p\src\CoordinatorFeed.cs" "$p\src\CaptureControl.cs" "$p\src\VideoStream.cs" "$p\src\VideoPreview.cs" "$p\src\OwnedProcess.cs" "$p\src\InstallVerification.cs" "/reference:$fx\System.Security.dll" *> "$run/wpf.txt"
if($LASTEXITCODE -ne 0){Get-Content "$run/wpf.txt";throw 'C# WPF failed'}
# Actual WPF entry verifies the same protected observation host as Companion,
# then exits without starting an Application, reader, coordinator or capture.
# A build-tree image is not the signed protected Program Files product.
$probe=Start-Process -FilePath "$p/bin/OrcaLive.exe" -ArgumentList '--verify-observation-host' -WindowStyle Hidden -PassThru -Wait
"build-tree observation host exit=$($probe.ExitCode)" | Set-Content -LiteralPath "$run/observation-host-probe.txt" -Encoding UTF8
if($probe.ExitCode -ne 4){throw 'Build-tree observation host must be refused; no install or registration established.'}
# Separately versioned autonomous code inventory, never LOCAL_INTAKE or capture.
$autonomousProbe=Start-Process -FilePath "$p/bin/OrcaLive.exe" -ArgumentList '--verify-autonomous-host' -WindowStyle Hidden -PassThru -Wait
"build-tree autonomous host exit=$($autonomousProbe.ExitCode)" | Set-Content -LiteralPath "$run/autonomous-host-probe.txt" -Encoding UTF8
if($autonomousProbe.ExitCode -ne 4){throw 'Build-tree autonomous host must be refused; no signer, formal owner or enrollment established.'}
& $compiler /nologo /warnaserror+ /langversion:5 /platform:x64 /optimize+ /target:exe "/out:$p\bin\ControlTests.exe" "$p\src\CaptureControl.cs" "$p\src\VideoStream.cs" "$p\src\OwnedProcess.cs" "$p\src\InstallVerification.cs" "/reference:$fx\System.Security.dll" "$p\src\ControlTests.cs" *> "$run/control-build.txt"
if($LASTEXITCODE -ne 0){Get-Content "$run/control-build.txt";throw 'C# tests failed'}
& $compiler /nologo /warnaserror+ /langversion:5 /platform:x64 /target:exe "/out:$p\bin\FakeCaptureHost.exe" "$p\src\FakeHost.cs" *> "$run/fake.txt"
if($LASTEXITCODE -ne 0){throw 'fake build failed'}
& $compiler /nologo /warnaserror+ /langversion:5 /platform:x64 /target:exe "/out:$p\bin\ProcessTests.exe" "$p\src\CaptureControl.cs" "$p\src\VideoStream.cs" "$p\src\OwnedProcess.cs" "$p\src\InstallVerification.cs" "/reference:$fx\System.Security.dll" "$p\src\ProcessTests.cs" *> "$run/process-build.txt"
if($LASTEXITCODE -ne 0){throw 'process build failed'}
& "$p/bin/ProcessTests.exe" "$p/bin/FakeCaptureHost.exe" *> "$run/process.txt";if($LASTEXITCODE -ne 0){Get-Content "$run/process.txt";throw 'process test failed'}
& $compiler /nologo /warnaserror+ /langversion:5 /platform:x64 /target:exe "/out:$p\bin\FullChainTests.exe" "$p\src\CaptureControl.cs" "$p\src\VideoStream.cs" "$p\src\OwnedProcess.cs" "$p\src\InstallVerification.cs" "/reference:$fx\System.Security.dll" "$p\src\CoordinatorFeed.cs" "$p\src\FullChainTests.cs" *> "$run/full-build.txt"
if($LASTEXITCODE -ne 0){Get-Content "$run/full-build.txt";throw 'full chain build failed'}
& "$p/bin/FullChainTests.exe" $p $Node "$p/bin/FakeCaptureHost.exe" *> "$run/full.txt";if($LASTEXITCODE -ne 0){Get-Content "$run/full.txt";throw 'full chain failed'}
& $compiler /nologo /warnaserror+ /langversion:5 /platform:x64 /target:exe "/out:$p\bin\TrustTests.exe" "$p\src\CaptureControl.cs" "$p\src\VideoStream.cs" "$p\src\OwnedProcess.cs" "$p\src\InstallVerification.cs" "$p\src\TrustTests.cs" "/reference:$fx\System.Security.dll" *> "$run/trust-build.txt"
if($LASTEXITCODE -ne 0){Get-Content "$run/trust-build.txt";throw 'trust verifier build failed'}
& "$p/bin/TrustTests.exe" $run.FullName "$p/bin/FakeCaptureHost.exe" *> "$run/trust.tap";if($LASTEXITCODE -ne 0){Get-Content "$run/trust.tap";throw 'trust fixtures failed'}
& "$p/Make-InstallDraft.ps1" *> "$run/unsigned-install-draft.txt"
# Explicit self-test path returns before WinRT initialization. Real capture/visible app NEVER launched by this script.
& "$p/bin/CaptureHost.exe" --path-self-test *> "$run/native-path-test.txt";if($LASTEXITCODE -ne 0){throw 'native lexical path tests failed'}
& "$p/bin/CaptureHost.exe" --trust-self-test *> "$run/native-trust.txt";if($LASTEXITCODE -ne 0){throw 'unestablished production trust must remain closed'}
& "$p/bin/CaptureHost.exe" --policy-check *> "$run/native-policy.txt";if($LASTEXITCODE -ne 4){throw 'unprotected candidate must refuse real mode'}
& "$p/bin/CaptureHost.exe" --self-test *> "$run/cpp-self-test.txt";if($LASTEXITCODE -ne 0){throw 'native bounds check failed'}
& "$p/bin/ControlTests.exe" *> "$run/control.tap";if($LASTEXITCODE -ne 0){Get-Content "$run/control.tap";throw 'controller tests failed'}
[ordered]@{native=$sha;wpf=(Get-FileHash "$p/bin/OrcaLive.exe").Hash;realCaptureStarted=$false;realInputStarted=$false;childTest='bounds only';controller='synthetic IFeed';output=$run.FullName}|ConvertTo-Json|Set-Content "$run/summary.json" -Encoding UTF8
Write-Output $run.FullName
