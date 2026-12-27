param([Parameter(Mandatory)][string]$Hostname, [Parameter(Mandatory)][guid]$TunnelId)
$ErrorActionPreference='Stop'
if($Hostname.Length -gt 253 -or $Hostname -cnotmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' -or
    $Hostname -match '\.(localhost|local|lhr\.life|trycloudflare\.com)$'){throw 'Use a dedicated lowercase DNS name.'}
$dir=Join-Path $env:LOCALAPPDATA 'OrcaMobileCenter'
[IO.Directory]::CreateDirectory($dir) | Out-Null
$file=Join-Path "$HOME\.cloudflared" "$TunnelId.json"
$cf=(Get-Command cloudflared.exe -CommandType Application).Source
if($cf -notin @("${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe","$env:ProgramFiles\cloudflared\cloudflared.exe")){throw 'Use the signed Windows installation under Program Files.'}
$signature=Get-AuthenticodeSignature -FilePath $cf
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Cloudflare, Inc\.') {throw 'Expected a signed Cloudflare client.'}
if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw 'Missing named tunnel credentials.'}
$yml=Join-Path $dir 'fixed-tunnel.yml'
$origin=Join-Path $dir 'fixed-origin.txt'
$url="https://$Hostname"
if((Test-Path -LiteralPath $origin) -and [IO.File]::ReadAllText($origin).Trim() -cne $url){throw 'Already bound to a different hostname.'}
$cfg=@"
tunnel: $TunnelId
credentials-file: '$($file.Replace("'", "''"))'
protocol: http2
metrics: 127.0.0.1:47633
ingress:
  - hostname: $Hostname
    service: http://127.0.0.1:47632
  - service: http_status:404
"@
if((Test-Path -LiteralPath $yml) -and [IO.File]::ReadAllText($yml).Replace("`r","").Trim() -cne $cfg.Replace("`r","").Trim()){throw 'Check the existing tunnel configuration first.'}
[IO.File]::WriteAllText($yml,$cfg)
& $cf tunnel --config $yml ingress validate
if($LASTEXITCODE){throw 'Ingress validation failed.'}
[IO.File]::WriteAllText((Join-Path $dir 'fixed-client.txt'),$cf)
[IO.File]::WriteAllText($origin,$url)
Write-Output "Fixed HTTPS relay configured. Restart only the mobile center and check the pairing page at http://127.0.0.1:47631/"
