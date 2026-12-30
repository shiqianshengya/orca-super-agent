param([Parameter(Mandatory)][string]$Tools)
$ErrorActionPreference='Stop'
$vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
function SelectFixed {
 $x=(& $vswhere -all -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -format json |Out-String|ConvertFrom-Json)
 @($x | Where-Object {$_.installationVersion -eq '17.14.38010.16' -and $_.catalog.productDisplayVersion -match '^17\.14\.47\b'} | Sort-Object @{Expression={if($_.productId -eq 'Microsoft.VisualStudio.Product.BuildTools'){0}else{1}}})|Select-Object -First 1
}
$vs=SelectFixed
if(!$vs){
 if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows'){throw 'only disposable hosted Windows runner may install compiler'}
 # Fixed version link in Microsoft's release history. Never use the mutable aka.ms/latest bootstrap or change the user's VS.
 $uri='https://download.visualstudio.microsoft.com/download/pr/818333a1-5ddd-4c7f-90ab-8c5c9d9fe944/de480153078779146cadda957cf99c535a54faf6ec23bd7bd8b419de8c55b929/vs_BuildTools.exe'
 $f=Join-Path $Tools 'vs_BuildTools-17.14.47.exe';Invoke-WebRequest $uri -OutFile $f -MaximumRetryCount 2
 if((Get-FileHash -LiteralPath $f).Hash -ne 'de480153078779146cadda957cf99c535a54faf6ec23bd7bd8b419de8c55b929'){throw 'fixed VS bootstrap digest'}
 $sig=Get-AuthenticodeSignature -LiteralPath $f
 if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false) -ne 'Microsoft Corporation'){throw 'unverified VS bootstrap signer'}
 $vsDir=Join-Path $Tools 'buildtools-17.14.47'
 $setup=Start-Process -FilePath $f -ArgumentList @('--quiet','--wait','--norestart','--nocache','--installPath',('"'+$vsDir+'"'),'--add','Microsoft.VisualStudio.Workload.VCTools','--includeRecommended') -Wait -PassThru -WindowStyle Hidden
 if($setup.ExitCode -ne 0){throw "VS setup exit $($setup.ExitCode); do not continue after pending reboot/error"}
 $vs=SelectFixed
}
if(!$vs){throw 'exact VS 17.14.47 build 17.14.38010.16 unavailable'}
return $vs
