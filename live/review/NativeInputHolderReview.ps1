param([string]$Runtime)
$ErrorActionPreference='Stop'
# Uses actual runtime.ps1 definitions; top-level no-operation branch only.
. $Runtime | Out-Null
if(-not ('OrcaDesktopInputLease' -as [type])){[Console]::WriteLine('missing');exit 4}
$lease=[OrcaDesktopInputLease]::TryEnterCurrent()
if($null -eq $lease){[Console]::WriteLine('unavailable');exit 5}
try {
 if(-not $lease.IsCurrent()){throw 'native actual lease not current'}
 $duplicate=[OrcaDesktopInputLease]::TryEnterCurrent()
 if($null -ne $duplicate){$duplicate.Dispose();throw 'native reentrant input'}
 [Console]::WriteLine('held')
 [Console]::Out.Flush()
 if([Console]::ReadLine() -ne 'release'){throw 'original holder release missing'}
}finally{$lease.Dispose()}
$blocked=$false
try{[OrcaDesktopInputLease]::AssertCurrentForEffect()}catch{$blocked=$true}
if($lease.IsCurrent() -or -not $blocked){throw 'retired native gate revived'}
[Console]::WriteLine('released-refused-stale')
exit 0
