param([string]$Node='C:\Program Files\nodejs\node.exe',[string]$Tsc='C:\Users\Administrator\Documents\Codex\orca-ts-audit-1227-s3-dot\review\node_modules\typescript\bin\tsc',[string]$Types='C:\Users\Administrator\Documents\Codex\orca-ts-audit-1227-s3-dot\review\node_modules\@types')
$ErrorActionPreference='Stop';$p=$PSScriptRoot
$expected=@{'worker-report.mts'='f203c4a839c753406202d1cddc95e14d605939b7d9ed4c24c39f2e6f282e9c65';'policy-decisions.mts'='42daad4aa2cc324efbbafaa4a34ba402e28fdf9acefcc500d5b48adfbb0d94d5'}
foreach($n in $expected.Keys){if((Get-FileHash "$p/contract/core/src/$n").Hash -ne $expected[$n]){throw "original core pin $n"}}
Push-Location $p
try{ & $Node $Tsc -p tsconfig.core.json --typeRoots $Types;if($LASTEXITCODE -ne 0){exit 1}; & $Node $Tsc -p tsconfig.json;if($LASTEXITCODE -ne 0){exit 1}}finally{Pop-Location}

