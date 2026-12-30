param([Parameter(Mandatory)][string]$Output)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security.Cryptography.Pkcs
Add-Type -AssemblyName System.Formats.Asn1
$Output=[IO.Path]::GetFullPath($Output)
$dir=[IO.DirectoryInfo]::new($Output)
if(!$dir.Exists){throw 'existing isolated output directory required'}
foreach($file in @('token.der','primary-signature.bin','synthetic-pin.txt')){if([IO.File]::Exists([IO.Path]::Combine($Output,$file))){throw 'refusing to overwrite fixture evidence'}}
$rsa=[System.Security.Cryptography.RSA]::Create(3072)
try {
 $r=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Orca isolated synthetic ephemeral TSA - NOT TRUSTED',$rsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $ekus=[System.Security.Cryptography.OidCollection]::new()
 [void]$ekus.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.8'))
 $r.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($ekus,$true))
 $cert=$r.CreateSelfSigned([DateTimeOffset]::Parse('2024-01-01T00:00:00Z'),[DateTimeOffset]::Parse('2027-01-01T00:00:00Z'))
 try {
  [byte[]]$sig=1,7,2,9,3,11
  $hash=[System.Security.Cryptography.SHA256]::HashData($sig)
  $w=[System.Formats.Asn1.AsnWriter]::new([System.Formats.Asn1.AsnEncodingRules]::DER)
  [void]$w.PushSequence();$w.WriteInteger([long]1);$w.WriteObjectIdentifier('1.2.3.4.5')
  [void]$w.PushSequence();[void]$w.PushSequence();$w.WriteObjectIdentifier('2.16.840.1.101.3.4.2.1');$w.PopSequence();$w.WriteOctetString($hash);$w.PopSequence()
  $w.WriteInteger([long]12345);$w.WriteGeneralizedTime([DateTimeOffset]::Parse('2025-01-02T00:00:00Z'),$true)
  [void]$w.PushSequence();$w.WriteInteger([long]1);$w.PopSequence();$w.PopSequence()
  $tst=$w.Encode()
  $ess=[System.Formats.Asn1.AsnWriter]::new([System.Formats.Asn1.AsnEncodingRules]::DER)
  [void]$ess.PushSequence();[void]$ess.PushSequence();[void]$ess.PushSequence();$ess.WriteOctetString([System.Security.Cryptography.SHA256]::HashData($cert.RawData));$ess.PopSequence();$ess.PopSequence();$ess.PopSequence()
  $oid=[System.Security.Cryptography.Oid]::new('1.2.840.113549.1.9.16.2.47')
  $attr=[System.Security.Cryptography.Pkcs.Pkcs9AttributeObject]::new($oid,$ess.Encode())
  $content=[System.Security.Cryptography.Pkcs.ContentInfo]::new([System.Security.Cryptography.Oid]::new('1.2.840.113549.1.9.16.1.4'),$tst)
  $cms=[System.Security.Cryptography.Pkcs.SignedCms]::new($content,$false)
  $signer=[System.Security.Cryptography.Pkcs.CmsSigner]::new([System.Security.Cryptography.Pkcs.SubjectIdentifierType]::IssuerAndSerialNumber,$cert)
  $signer.IncludeOption=[System.Security.Cryptography.X509Certificates.X509IncludeOption]::EndCertOnly
  $signer.DigestAlgorithm=[System.Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
  [void]$signer.SignedAttributes.Add($attr)
  $cms.ComputeSignature($signer,$true)
  $pin=[Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($cert.RawData)).ToLowerInvariant()
  [IO.File]::WriteAllBytes([IO.Path]::Combine($Output,'token.der'),$cms.Encode())
  [IO.File]::WriteAllBytes([IO.Path]::Combine($Output,'primary-signature.bin'),$sig)
  [IO.File]::WriteAllText([IO.Path]::Combine($Output,'synthetic-pin.txt'),$pin,[Text.UTF8Encoding]::new($false))
  'Synthetic untrusted identity in process only; public CMS token + synthetic signature + hash written. No private key or store import.'
  "publicCertPin=$pin"
 }finally{$cert.Dispose()}
}finally{$rsa.Dispose()}