param([Parameter(Mandatory)][string]$Bundle)

$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
$zip = (Resolve-Path -LiteralPath $Bundle).Path
$verified = & (Join-Path $PSScriptRoot 'build-trial-bundle.ps1') -VerifyPath $zip -CompareSource
$output = [IO.Path]::ChangeExtension($zip, 'exe')
if (Test-Path -LiteralPath $output) { throw "Installer already exists: $output" }
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
$source = Join-Path $PSScriptRoot 'trial-launcher.cs'
$staging = "$output.$([Guid]::NewGuid().ToString('N')).tmp"
try {
    & $compiler /nologo /target:exe /platform:x64 /optimize+ "/out:$staging" "/resource:$zip,OrcaTrial.zip" `
        /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll $source
    if ($LASTEXITCODE) { throw "Launcher compilation failed: $LASTEXITCODE" }
    if ($verified.SHA256 -ne (Get-FileHash -LiteralPath $zip).Hash) { throw 'Archive changed during compilation.' }
    [IO.File]::Move($staging, $output)
    [pscustomobject]@{ Path = $output; Version = $verified.Version; SHA256 = (Get-FileHash -LiteralPath $output).Hash }
} finally {
    if (Test-Path -LiteralPath $staging -PathType Leaf) { Remove-Item -LiteralPath $staging }
}
