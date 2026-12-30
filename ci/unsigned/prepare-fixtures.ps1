param([Parameter(Mandatory)][string]$Live)
$ErrorActionPreference='Stop'
# Test-only failure injection needed by unchanged FullChainTests.cs. Not in the production manifest/installer.
# Copy the REAL production coordinator; inject only the two requested failures after its input checks.
$src=[IO.File]::ReadAllText((Join-Path $Live 'coordinator.mjs'));$needle="seq=n;response(token,'OK',seq);"
if([regex]::Matches($src,[regex]::Escape($needle)).Count -ne 1){throw 'fixture injection seam changed; review'}
$log="import{writeFileSync as proofMark}from'node:fs';"
$point="if(n===2&&words[3]==='selected'){proofMark(new URL('./evidence/proof-deny-selected',import.meta.url),'reached selected before acknowledgement');process.exit(0)}"
$after="if(n===2&&words[3]==='selected'){setTimeout(()=>{proofMark(new URL('./evidence/proof-exit-after-ack',import.meta.url),'acknowledged selected; timed exit');process.exit(0)},150)}"
$guard="import{writeFileSync}from'node:fs';setTimeout(()=>{writeFileSync(new URL('./evidence/proof-guard-exit',import.meta.url),'inert lifetime guard expired');process.exit(0)},1000);"
$items=@{'test-deny-selection.mjs'=$log+"`n"+$src.Replace($needle,$point+$needle);'test-exit-after-ack.mjs'=$log+"`n"+$src.Replace($needle,$needle+$after);'test-guard-lifetime.mjs'=$guard}
foreach($name in $items.Keys){$f=Join-Path $Live $name;if(Test-Path -LiteralPath $f){throw "Refusing to replace fixture $name"};[IO.File]::WriteAllText($f,$items[$name],[Text.UTF8Encoding]::new($false))}
