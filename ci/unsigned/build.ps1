param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Work,[Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference='Stop'
$Source=(Resolve-Path -LiteralPath $Source).Path;$Work=(Resolve-Path -LiteralPath $Work).Path;$Evidence=(Resolve-Path -LiteralPath $Evidence).Path
$nat=Join-Path $Source 'native';$node=$env:PROOF_NODE;$pnpm=(Get-Command pnpm.exe).Source;$steps=Join-Path $Evidence 'stages.jsonl'
if((git -C $Source rev-parse HEAD).Trim() -ne '711b4d016571859f3cd2be917de1c17c7b63e60b'){throw 'wrong source'}
if((Test-Path (Join-Path $nat 'dist')) -or (Test-Path (Join-Path $nat 'out'))){throw 'clean detached source required'}
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -ne 'shiqianshengya/orca-super-agent'){throw 'wrong runner or repo'}
# Activate the exact compiler for Rust, node-gyp and native subcommands, not just the OrcaLive direct cl call.
$vcEnv=& $env:ComSpec /d /c ('call "'+$env:PROOF_VCVARS+'" >nul && set')
if($LASTEXITCODE){throw 'vcvars64 environment setup failed'}
foreach($line in $vcEnv){$pair=$line -split '=',2;if($pair.Count -eq 2 -and $pair[0] -match '^(?i:PATH|INCLUDE|LIB|LIBPATH|VSINSTALLDIR|VCINSTALLDIR|VCToolsInstallDir|VCToolsVersion|WindowsSdkDir|WindowsSDKVersion|UniversalCRTSdkDir|UCRTVersion|VisualStudioVersion|FrameworkDir64|FrameworkVersion64|VSCMD_ARG_HOST_ARCH|VSCMD_ARG_TGT_ARCH)$'){[Environment]::SetEnvironmentVariable($pair[0],$pair[1],'Process')}}
$env:npm_config_msvs_version=$env:PROOF_VSROOT
$cl=(Get-Command cl.exe).Source;$link=(Get-Command link.exe).Source
$prefix=[IO.Path]::GetFullPath((Join-Path $env:PROOF_VSROOT 'VC/Tools/MSVC'))+[IO.Path]::DirectorySeparatorChar
if(!$cl.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -or !$link.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){throw 'native compiler resolved outside pinned VS'}
@{clFileVersion=(Get-Item $cl).VersionInfo.FileVersion;linkFileVersion=(Get-Item $link).VersionInfo.FileVersion;windowsSdk=$env:WindowsSDKVersion;msvc=$env:VCToolsVersion;rustup=$env:RUSTUP_TOOLCHAIN}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $Evidence 'native-compiler.json')
function Note($step,$state,$detail){@{utc=[datetime]::UtcNow.ToString('o');stage=$step;state=$state;detail=$detail}|ConvertTo-Json -Compress|Add-Content -LiteralPath $steps -Encoding utf8}
function Run([string]$name,[string]$dir,[string]$program,[string[]]$arguments){Note $name 'started' '';Push-Location -LiteralPath $dir;try{& $program @arguments;if($LASTEXITCODE -ne 0){throw "exit $LASTEXITCODE"};Note $name 'passed' ''}catch{Note $name 'failed' $_.Exception.Message;throw}finally{Pop-Location}}
$env:npm_config_cache=Join-Path $Work 'npm-cache';$env:ELECTRON_CACHE=Join-Path $Work 'electron-cache';$env:ELECTRON_BUILDER_CACHE=Join-Path $Work 'electron-builder-cache'
$env:npm_config_store_dir=Join-Path $Work 'pnpm-store';$env:ORCA_BACKGROUND_LAUNCH='1';$env:ORCA_REQUIRE_ORCAD_TEMPLATE='1';$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
foreach($name in @('CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','SIGNPATH_API_TOKEN','GH_TOKEN','GITHUB_TOKEN')){if([Environment]::GetEnvironmentVariable($name)){throw "unexpected build credential: $name"}}
# Third-party lifecycle/build processes must not receive writable GitHub command files or Actions service credentials.
foreach($key in @('GITHUB_ENV','GITHUB_OUTPUT','GITHUB_PATH','GITHUB_STEP_SUMMARY','GITHUB_STATE','ACTIONS_RUNTIME_TOKEN','ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL','ACTIONS_CACHE_URL','ACTIONS_RESULTS_URL','ORCA_WSL_GUEST_OUT_ROOT','ELECTRON_OVERRIDE_DIST_PATH','ELECTRON_BUILDER_BINARIES_DOWNLOAD_OVERRIDE_URL','ORCA_UNIT_MODULE_CACHE_PATH','ORCA_ORCAD_STANDALONE_BUN')){Remove-Item -LiteralPath ("Env:"+$key) -ErrorAction SilentlyContinue}
try {
 Run 'locked desktop dependencies' $nat $pnpm @('install','--frozen-lockfile','--config.virtual-store-dir-max-length=36')
 Run 'locked mobile dependencies' (Join-Path $nat 'mobile') $pnpm @('install','--frozen-lockfile','--config.virtual-store-dir-max-length=36')
 Run 'no lockfile edits' $Source 'git' @('diff','--exit-code','HEAD','--','native/package.json','native/pnpm-lock.yaml','native/pnpm-workspace.yaml','native/mobile/package.json','native/mobile/pnpm-lock.yaml','native/mobile/pnpm-workspace.yaml')
 # Equivalent ordered gates in native package.json build:release, with the documented clean out/main between CLI and electron-vite.
 foreach($s in @('build:wsl-guest','build:native','verify:computer-native','build:cli')){Run $s $nat $pnpm @('run',$s)}
 $main=Join-Path $nat 'out/main';if(Test-Path -LiteralPath $main){$resolved=(Resolve-Path -LiteralPath $main).Path;$required=[IO.Path]::GetFullPath((Join-Path $Source 'native/out/main'));if($resolved -ne $required -or ((Get-Item $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'unsafe generated output path'};Remove-Item -LiteralPath $resolved -Force -Recurse}
 foreach($s in @('build:electron-vite','verify:built-skills-cli','build:web-from-renderer:manifest','build:mobile-web','build:orcad-prebuilds')){Run $s $nat $pnpm @('run',$s)}
 Run 'smoke Windows native server slot' $nat $pnpm @('run','build:orcad-prebuilds','--smoke')
 Run 'build local Windows template and common files' $nat $node @('--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','config/scripts/orcad-distribution/template/build-orcad-template.mjs','--targets','win32-x64')
 $vendor=Join-Path $Work 'upstream-dependencies-only.exe'
 Invoke-WebRequest -Uri 'https://github.com/stablyai/orca/releases/download/v1.4.291/orca-windows-setup.exe' -OutFile $vendor -MaximumRetryCount 2
 if((Get-FileHash $vendor).Hash -ne '4188c17dc11f6d2f85f13e9d88cc6bb99419b3c9fd9620375bc7b94de492b605'){throw 'vendor archive digest'}
 $sg=Get-AuthenticodeSignature -LiteralPath $vendor;if($sg.Status -ne 'Valid' -or $sg.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false) -ne 'SignPath Foundation'){throw 'official upstream vendor signature invalid'}
 $foreign=Join-Path $Work 'foreign';Run 'extract 66 pinned third-party assets only (never use vendor Windows installer as output)' $Source $node @((Join-Path $PSScriptRoot 'prepare-vendor.cjs'),$Source,$foreign,$vendor)
 Run 'assemble exact remote-target template; verify all targets' $Source $node @((Join-Path $PSScriptRoot 'complete-template.cjs'),$Source,$foreign)
 Note 'live product and unchanged full-chain assertions' 'started' ''
 & (Join-Path $PSScriptRoot 'build-live.ps1') -Source $Source -Node $node -Modules (Join-Path $nat 'node_modules') -Vcvars $env:PROOF_VCVARS -LiveBuild (Join-Path $Work 'live-build')
 Note 'live product and unchanged full-chain assertions' 'passed' ''
 Copy-Item -LiteralPath (Join-Path $nat 'out/OrcaLive/release.manifest') -Destination (Join-Path $Evidence 'orcalive-release.manifest')
 $ev=Get-ChildItem -LiteralPath (Join-Path $Work 'live-build/evidence') -Directory -Filter 'build-*';if(@($ev).Count -ne 1){throw 'ambiguous live run'}
 foreach($n in @('observation-host-probe.txt','autonomous-host-probe.txt','control.tap','trust.tap','full.txt','summary.json')){Copy-Item -LiteralPath (Join-Path $ev.FullName $n) -Destination (Join-Path $Evidence ('live-'+$n))}
 Run 'prepack source diff' $Source 'git' @('diff','--exit-code','HEAD')
 Run 'Electron ABI native runtime' $nat $node @('config/scripts/native-build/node-addons/ensure-native-runtime.mjs','--runtime=electron')
 $env:ORCA_REUSE_PREPARED_NATIVE_RUNTIME='1'
 Run 'package NSIS unsigned, no publication' $nat $pnpm @('exec','electron-builder','--config','config/super-agent-windows-preview.cjs','--win','nsis','--x64','--publish','never')
 Run 'verify actual embedded installer payload against unpacked build' $Source $node @((Join-Path $PSScriptRoot 'verify-installer.cjs'),$Source,$Work,$Evidence)
 Run 'verify source identity and actual generated binary stamps after packaging' $Source $node @((Join-Path $PSScriptRoot 'verify-build-stamps.cjs'),$Source,$Work,$Evidence)
} catch {Note 'overall' 'failed' $_.Exception.Message;throw}
Note 'overall' 'passed' 'Unsigned artifact only; not application acceptance, Signing or publication.'
