param([Parameter(Mandatory)][string]$Work,[Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference='Stop'
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64'){throw 'only GitHub-hosted Windows x64'}
$tools=Join-Path $Work 'tools';[void][IO.Directory]::CreateDirectory($tools);[void][IO.Directory]::CreateDirectory($Evidence)
function GetPinned($uri,$dest,$hash,$alg='SHA256'){Invoke-WebRequest -Uri $uri -OutFile $dest -MaximumRetryCount 2;if((Get-FileHash -LiteralPath $dest -Algorithm $alg).Hash -ne $hash){throw "unexpected $alg $uri"}}
$nodeZip=Join-Path $tools 'node.zip';GetPinned 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip' $nodeZip '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
Expand-Archive -LiteralPath $nodeZip -DestinationPath $tools;$nodeDir=Join-Path $tools 'node-v24.24.0-win-x64';$node=Join-Path $nodeDir 'node.exe'
if((Get-FileHash $node).Hash -ne '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'){throw 'Node.exe pin'}
# Bind the native binary distribution to the exact wrapper pin declared in native/package.json.
$wrapper=Join-Path $tools 'pnpm-wrapper.tgz'
GetPinned 'https://registry.npmjs.org/pnpm/-/pnpm-12.18.0.tgz' $wrapper '9d7882d5dc82147ecfc4e062aa34834e0ad0296710a1837a1115ae012127d36b7109e321ac1598a1dd0a65597681b1e99917e12ed0d749eae91187943363beb3' 'SHA512'
$pkgJson=& tar.exe -xOf $wrapper 'package/package.json';if($LASTEXITCODE){throw 'pnpm wrapper manifest'}
$pkg=($pkgJson|Out-String|ConvertFrom-Json);if($pkg.version -ne '12.18.0' -or $pkg.optionalDependencies.'@pnpm/exe.win32-x64' -ne '12.18.0'){throw 'wrapper/native package association changed'}
$pz=Join-Path $tools 'pnpm-win32-x64.tgz';$sig='5FJkghO7RLRkQpWxeVEygW9XsmnNuxzPfXbgwFWCHsFyFhpDn/vOdL88ToQEM0Kt5igdW5s6U0/IDH8Dvkt3pg==';GetPinned 'https://registry.npmjs.org/@pnpm/exe.win32-x64/-/exe.win32-x64-12.18.0.tgz' $pz ([Convert]::ToHexString([Convert]::FromBase64String($sig))) 'SHA512'
$pnpmDir=Join-Path $tools 'pnpm';[void][IO.Directory]::CreateDirectory($pnpmDir);& tar.exe -xf $pz -C $pnpmDir;if($LASTEXITCODE){throw 'pnpm extraction'};$bin=Join-Path $pnpmDir 'package';$pnpm=Join-Path $bin 'pnpm.exe'
# Official standalone 7zr release 26.07. This binary is hash-pinned from its author release; it is not claimed Authenticode-signed.
$seven=Join-Path $tools '7zr-26.07.exe'
GetPinned 'https://github.com/ip7z/7zip/releases/download/26.07/7zr.exe' $seven '62eaefc9b69b9e9946438f552ba465521988c10611ed5e703e6bbb15747f2beb'
if((Get-Item -LiteralPath $seven).Length -ne 601600){throw 'fixed author 7zr asset length'}
$sevenVersion=@(& $seven i|Select-Object -First 5)
if($LASTEXITCODE -or -not (($sevenVersion -join ' ') -match '7-Zip\s+\(r\)\s+26\.07\b')){throw 'unexpected standalone 7zr version'}
$sevenSigner=(Get-AuthenticodeSignature -LiteralPath $seven).Status.ToString()
$pnpmVersion=(& $pnpm --version |Out-String).Trim();if($LASTEXITCODE -or $pnpmVersion -ne '12.18.0'){throw 'pnpm pin'}
function Assert-RustIdentity([string[]]$Lines,[int]$ExitCode) {
 if($ExitCode -ne 0){throw "rustc -Vv exit $ExitCode"}
 $fields=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
 foreach($entry in $Lines){foreach($line in ($entry -split '\r?\n')){
   $m=[regex]::Match($line.TrimEnd([char]13),'^(host|release): ([A-Za-z0-9._+-]+)$')
   if(!$m.Success -and $line -cmatch '^(host|release):'){throw 'Invalid rustc identity field'}
   if($m.Success -and !$fields.TryAdd($m.Groups[1].Value,$m.Groups[2].Value)){throw 'Duplicate rustc identity field'}
 }}
 if(!$fields.ContainsKey('release') -or !$fields.ContainsKey('host')){throw 'Missing rustc release/host'}
 if($fields['release'] -cne '1.101.0' -or $fields['host'] -cne 'x86_64-pc-windows-msvc'){throw "Rust identity mismatch: release=$($fields['release']), host=$($fields['host'])"}
 return [ordered]@{release=$fields['release'];host=$fields['host']}
}
$env:RUSTUP_TOOLCHAIN='1.101.0-x86_64-pc-windows-msvc'
& rustup toolchain install $env:RUSTUP_TOOLCHAIN --profile minimal;if($LASTEXITCODE){throw 'Rust toolchain'}
$rustLines=@(& rustup run $env:RUSTUP_TOOLCHAIN rustc -Vv);$rustExit=$LASTEXITCODE
$rust=$rustLines -join [Environment]::NewLine
# Fixed tool metadata is public. Log the actual invocation data before the assertion to distinguish a bad executable from a parser error.
[ordered]@{requested=$env:RUSTUP_TOOLCHAIN;exit=$rustExit;stdout=$rustLines}|ConvertTo-Json -Depth 3|Set-Content -LiteralPath (Join-Path $Evidence 'rustc-identity.json') -Encoding utf8NoBOM
$rustIdentity=Assert-RustIdentity -Lines $rustLines -ExitCode $rustExit
Write-Host "Verified Rust release $($rustIdentity.release) / $($rustIdentity.host)"
$python=(Get-Command python.exe).Source;$pv=(& $python --version |Out-String).Trim();if($pv -ne 'Python 3.12.10' -or $LASTEXITCODE){throw 'Python pin'}
# Source tests request python3 even on Windows: explicit same-version isolated alias.
$pythonCopy=Join-Path $tools 'python-pinned'
$originalDir=Split-Path -Parent $python
Copy-Item -LiteralPath $originalDir -Destination $pythonCopy -Recurse
Copy-Item -LiteralPath (Join-Path $pythonCopy 'python.exe') -Destination (Join-Path $pythonCopy 'python3.exe') -Force
$python=Join-Path $pythonCopy 'python.exe'
$pythonAlias=Join-Path $pythonCopy 'python3.exe'
if((& $pythonAlias --version|Out-String).Trim() -ne 'Python 3.12.10' -or $LASTEXITCODE -or (Get-FileHash $pythonAlias).Hash -ne (Get-FileHash $python).Hash){throw 'pinned python3 alias validation'}
$vs=& (Join-Path $PSScriptRoot 'select-vs.ps1') -Tools $tools
$vc=$env:ORCA_COMPARISON_VCVARS;if(!(Test-Path $vc)){throw 'vcvars64 unavailable'}
$toolVersion=[ordered]@{scope='VS17.14.46 comparison, not reference 17.14.47 reproducibility';image=$env:ImageVersion;imageOS=$env:ImageOS;windows=[Environment]::OSVersion.Version.ToString();vs=$vs.catalog.productDisplayVersion;vsInstallation=$vs.installationVersion;python=$pv;rust=$rust;node=(& $node -v);nodeSha256=(Get-FileHash $node).Hash;pnpm=$pnpmVersion;pnpmSha256=(Get-FileHash $pnpm).Hash;pnpmArchiveSha512=[Convert]::ToHexString([Convert]::FromBase64String($sig));sevenzipVersion='26.07';sevenzipSha256=(Get-FileHash $seven).Hash;sevenzipAuthenticode=$sevenSigner;dotNetFx=(Get-Item "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe").VersionInfo.FileVersion}
$toolVersion|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $Evidence 'toolchain.json') -Encoding utf8NoBOM
@("PROOF_NODE=$node","PROOF_SEVENZIP=$seven","PROOF_VCVARS=$vc","PROOF_VSROOT=$($vs.installationPath)","PYTHON=$python","npm_config_python=$python","RUSTUP_TOOLCHAIN=$env:RUSTUP_TOOLCHAIN")|Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
@($nodeDir,$bin,$pythonCopy)|Out-File -FilePath $env:GITHUB_PATH -Append -Encoding utf8
