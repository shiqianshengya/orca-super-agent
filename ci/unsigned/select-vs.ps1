param([Parameter(Mandatory)][string]$Tools)
$ErrorActionPreference='Stop'
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64'){throw 'comparison requires standard hosted x64 Windows'}
$vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs=(@((& $vswhere -all -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -format json|Out-String|ConvertFrom-Json)|Where-Object {$_.installationVersion -ceq '17.14.37930.15' -and $_.catalog.productDisplayVersion -match '^17\.14\.46\b' -and $_.productId -eq 'Microsoft.VisualStudio.Product.Enterprise'}|Select-Object -First 1))[0]
if(!$vs){throw 'comparison image does not have the exact official VS2022 17.14.46 Enterprise baseline; no replacement or installer allowed'}
$env:ORCA_COMPARISON_VS='17.14.46 / 17.14.37930.15; not reference IDE 17.14.47'
$vc=Join-Path $vs.installationPath 'VC/Auxiliary/Build/vcvars64.bat'
$wrap=Join-Path $Tools 'vcvars64-comparison.cmd'
if(!(Test-Path -LiteralPath $vc -PathType Leaf)){throw 'missing Visual Studio activation script'}
$line='@call "'+$vc+'" 10.0.26100.0 -vcvars_ver=14.44.35207'
[IO.File]::WriteAllText($wrap,$line+"`r`n",[Text.Encoding]::ASCII)
$envs=& $env:ComSpec /d /c ('call "'+$wrap+'" >nul && set')
if($LASTEXITCODE){throw 'could not activate expected toolset and SDK'}
foreach($line in $envs){$a=$line -split '=',2;if($a.Count -eq 2 -and $a[0] -match '^(?i:PATH|INCLUDE|LIB|LIBPATH|VSINSTALLDIR|VCINSTALLDIR|VCToolsInstallDir|VCToolsVersion|WindowsSdkDir|WindowsSDKVersion|UniversalCRTSdkDir|UCRTVersion|VisualStudioVersion|FrameworkDir64|FrameworkVersion64|VSCMD_ARG_HOST_ARCH|VSCMD_ARG_TGT_ARCH)$'){[Environment]::SetEnvironmentVariable($a[0],$a[1],'Process')}}
if($env:VCToolsVersion -cne '14.44.35207' -or $env:WindowsSDKVersion.TrimEnd('\') -cne '10.0.26100.0' -or $env:UCRTVersion.TrimEnd('\') -cne '10.0.26100.0'){throw 'selected version differs from comparison pin'}
$lock=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'comparison-native-lock.json') -Raw|ConvertFrom-Json
if($lock.files.Count -ne 25){throw 'incomplete comparison lock'}
$toolset=Join-Path $vs.installationPath 'VC/Tools/MSVC/14.44.35207';$sdk=$env:WindowsSdkDir
$cloud=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'cloud-csc-lock.json') -Raw|ConvertFrom-Json
if($cloud.key -cne 'NET/csc.exe' -or $cloud.expectedVS -cne $vs.installationVersion -or @($lock.files|Where-Object {$_.key -ceq $cloud.key}).Count -ne 1){throw 'invalid independent hosted C# reference'}
function Test-HostedCscIdentity([string]$Version,[string]$Sha,[long]$Bytes,[string]$Signature,[string]$Signer,[object]$Reference) {
 return ($Version -ceq $Reference.version -and $Sha -ceq $Reference.sha256 -and $Bytes -eq $Reference.bytes -and $Signature -ceq $Reference.requiredAuthenticodeStatus -and $Signer -ceq $Reference.requiredSimpleSignerName)
}
$observed=@()
foreach($entry in $lock.files){
 $parts=$entry.key.Split('/');$name=$parts[-1]
 if($parts[0] -eq 'VC'){$root=if($parts[1] -eq 'bin'){Join-Path $toolset 'bin/Hostx64/x64'}elseif($parts[1] -eq 'lib'){Join-Path $toolset 'lib/x64'}else{throw 'invalid VC pin'}}
 elseif($parts[0] -eq 'MSBuild'){$root=if($name -eq 'x64'){Join-Path $vs.installationPath 'MSBuild/Current/Bin/amd64'}else{Join-Path $vs.installationPath 'MSBuild/Current/Bin'};$name='MSBuild.exe'}
 elseif($parts[0] -eq 'SDK'){$root=switch($parts[1]){'lib'{Join-Path $sdk 'lib/10.0.26100.0/um/x64'}'ucrt'{Join-Path $sdk 'lib/10.0.26100.0/ucrt/x64'}default {Join-Path $sdk 'bin/10.0.26100.0/x64'}}}
 elseif($parts[0] -eq 'NET'){$root=Join-Path $env:windir 'Microsoft.NET/Framework64/v4.0.30319'}else{throw 'unexpected lock entry'}
 $file=Get-Item -LiteralPath (Join-Path $root $name)
 $h=(Get-FileHash $file.FullName).Hash.ToLowerInvariant()
 $localSame=$h -ceq $entry.sha256 -and $entry.bytes -eq $file.Length
 if($entry.key -ceq 'NET/csc.exe'){
  $sig=Get-AuthenticodeSignature -LiteralPath $file.FullName
  $signer=if($sig.SignerCertificate){$sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false)}else{''}
  $status=$sig.Status.ToString()
  $same=Test-HostedCscIdentity -Version $file.VersionInfo.FileVersion -Sha $h -Bytes $file.Length -Signature $status -Signer $signer -Reference $cloud
  $observed+=@{key=$entry.key;policy='independent hosted .NET security-servicing lock';expectedVersion=$cloud.version;actualVersion=$file.VersionInfo.FileVersion;expectedSha=$cloud.sha256;actualSha=$h;expectedBytes=$cloud.bytes;actualBytes=$file.Length;signatureStatus=$status;signaturePublisher=$signer;localBaselineVersion=$entry.version;localBaselineSha=$entry.sha256;localExact=$localSame;exact=$same}
 }else{
  $observed+=@{key=$entry.key;policy='unchanged exact local comparator component';expectedVersion=$entry.version;actualVersion=$file.VersionInfo.FileVersion;expectedSha=$entry.sha256;actualSha=$h;expectedBytes=$entry.bytes;actualBytes=$file.Length;localExact=$localSame;exact=$localSame}
 }
}
$record=[ordered]@{scope='Independent hosted VS17.14.46 comparison, including Microsoft Server2022 .NET KB5137284 csc identity; local comparison lock remains unchanged. No original 17.14.47 reproducibility claim.';VS='17.14.46';VSBuild=$vs.installationVersion;toolset=$env:VCToolsVersion;sdk=$env:WindowsSDKVersion;ucrt=$env:UCRTVersion;observations=$observed}
$record|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $env:GITHUB_WORKSPACE 'evidence/comparison-toolset.json') -Encoding utf8NoBOM
if(@($observed|Where-Object {!$_.exact}).Count){throw '24 unchanged component locks plus exact independent hosted C# identity rejected: see recorded differences, no fallback'}
$env:ORCA_COMPARISON_VCVARS=$wrap
return $vs
