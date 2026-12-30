$ErrorActionPreference='Stop'
$p=$PSScriptRoot
$review=Join-Path $p 'bin\TrustTests.exe'
if(!(Test-Path -LiteralPath $review -PathType Leaf)){throw 'Compile the actual release verifier (Build-Product / TrustTests.exe) before producing any observation draft.'}
# A single source of truth: this compiled review entry reads ReleaseVerification.Required.
# It produces an OBSERVATION-ONLY unsigned draft, never a formal release package.
& $review '--write-observation-draft' $p
if($LASTEXITCODE -ne 0){throw 'Observation draft failed; no complete release is established.'}
