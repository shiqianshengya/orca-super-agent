param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Node,[Parameter(Mandatory)][string]$Modules,[Parameter(Mandatory)][string]$Vcvars,[Parameter(Mandatory)][string]$LiveBuild)
$ErrorActionPreference='Stop'
$Source=(Resolve-Path -LiteralPath $Source).Path;$Modules=(Resolve-Path -LiteralPath $Modules).Path;$live=[IO.Path]::GetFullPath($LiveBuild)
$tsPackage=Get-Content (Join-Path $Modules 'typescript/package.json') -Raw|ConvertFrom-Json
$tsc=Join-Path $Modules ('typescript/'+$tsPackage.bin.tsc)
$types=Join-Path $Modules '@types'
if(!(Test-Path -LiteralPath $Vcvars -PathType Leaf) -or !(Test-Path -LiteralPath $tsc -PathType Leaf)){throw 'Missing pinned compiler or vcvars'}
& $Node (Join-Path $PSScriptRoot 'stage-live-source.cjs') $Source $live;if($LASTEXITCODE){throw 'tracked source materialization failed'}
& $Node (Join-Path $PSScriptRoot 'build-live-bundles.cjs') $Source $Modules $live;if($LASTEXITCODE){throw 'bundle equivalence failed'}
Push-Location -LiteralPath $live
try {
 & $Node $tsc -p agent/tsconfig.json --typeRoots $types;if($LASTEXITCODE){throw 'agent tsc'}
 [void][IO.Directory]::CreateDirectory((Join-Path $live 'bin'));[void][IO.Directory]::CreateDirectory((Join-Path $live 'evidence'))
 # Adapt ONLY the build tools' machine-dependent paths. Originals and all product sources stay untouched. Write generated driver siblings solely in this isolated checkout.
 $product=[IO.File]::ReadAllText((Join-Path $live 'Build-Product.ps1'));$cpp=[IO.File]::ReadAllText((Join-Path $live 'Build-Native.cmd'));
 $a='& "$p/Build-TS.ps1" -Node $Node';$b='& "$p/Build-Native.cmd"';$c='C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat'
 foreach($pair in @(@($product,$a),@($product,$b),@($cpp,$c))){if(([regex]::Matches($pair[0],[regex]::Escape($pair[1]))).Count -ne 1){throw 'Unexpected build driver signature'}}
 $env:ORCA_PROOF_PORTABLE_CORE=Join-Path $PSScriptRoot 'portable-core.ps1';$env:ORCA_PROOF_TSC=$tsc;$env:ORCA_PROOF_TYPES=$types
 $product=$product.Replace($a,'& $env:ORCA_PROOF_PORTABLE_CORE -SourceLive $p -Node $Node -Tsc $env:ORCA_PROOF_TSC -Types $env:ORCA_PROOF_TYPES').Replace($b,'& "$p/Build-Native.ci.cmd"')
 $pp=Join-Path $live 'Build-Product.ci.ps1';$cc=Join-Path $live 'Build-Native.ci.cmd';if((Test-Path $pp) -or (Test-Path $cc)){throw 'fresh drivers required'}
 [IO.File]::WriteAllText($pp,$product,[Text.UTF8Encoding]::new($true));[IO.File]::WriteAllText($cc,$cpp.Replace($c,$Vcvars).Replace("`r`n","`n").Replace("`n","`r`n"),[Text.Encoding]::ASCII)
 & (Join-Path $PSScriptRoot 'prepare-fixtures.ps1') -Live $live
 & $pp -Node $Node
 foreach($flag in @('proof-deny-selected','proof-exit-after-ack','proof-guard-exit')){if(!(Test-Path -LiteralPath (Join-Path $live ('evidence/'+$flag)))){throw "Fault injection not reached: $flag"}}
}finally{Pop-Location}
[void][IO.Directory]::CreateDirectory((Join-Path $Source 'native/out'))
& $Node (Join-Path $Source 'native/config/orcalive-stage.cjs') $live $Node;if($LASTEXITCODE){throw 'complete 30-component staging refused'}
