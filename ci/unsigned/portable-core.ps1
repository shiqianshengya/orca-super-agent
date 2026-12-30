param([Parameter(Mandatory)][string]$SourceLive,[Parameter(Mandatory)][string]$Node,[Parameter(Mandatory)][string]$Tsc,[Parameter(Mandatory)][string]$Types)
$ErrorActionPreference='Stop'
# The two published Windows text blobs are CRLF; the existing independent SHA guard requires LF.
# Only the two copies used for compilation are normalized. Keep the original verifier and both expected SHA values.
$out=Join-Path $SourceLive 'work/core-pin-build';if(Test-Path -LiteralPath $out){throw 'fresh core workspace required'}
foreach($d in @('contract/core/src','src')){[void][IO.Directory]::CreateDirectory((Join-Path $out $d))}
foreach($n in @('Build-TS.ps1','tsconfig.json','tsconfig.core.json')){Copy-Item -LiteralPath (Join-Path $SourceLive $n) -Destination (Join-Path $out $n)}
foreach($d in @('contract/core/src','src')){Get-ChildItem -LiteralPath (Join-Path $SourceLive $d) -File -Filter '*.mts'|ForEach-Object{Copy-Item -LiteralPath $_.FullName -Destination (Join-Path (Join-Path $out $d) $_.Name)}}
$pins=@{'worker-report.mts'='f203c4a839c753406202d1cddc95e14d605939b7d9ed4c24c39f2e6f282e9c65';'policy-decisions.mts'='42daad4aa2cc324efbbafaa4a34ba402e28fdf9acefcc500d5b48adfbb0d94d5'}
foreach($name in $pins.Keys){$f=Join-Path $out ('contract/core/src/'+$name);$utf8=[Text.UTF8Encoding]::new($false,$true);$v=$utf8.GetString([IO.File]::ReadAllBytes($f)).Replace("`r`n","`n");[IO.File]::WriteAllText($f,$v,$utf8);if((Get-FileHash $f).Hash -ne $pins[$name]){throw "unexpected core bytes: $name"}}
& (Join-Path $out 'Build-TS.ps1') -Node $Node -Tsc $Tsc -Types $Types;if($LASTEXITCODE){throw 'production core TypeScript compiler rejected source'}
foreach($d in @('contract/core/dist','contract/dist')){$to=Join-Path $SourceLive $d;[void][IO.Directory]::CreateDirectory($to);Get-ChildItem -LiteralPath (Join-Path $out $d) -File -Filter '*.mjs'|ForEach-Object{Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $to $_.Name)}}
