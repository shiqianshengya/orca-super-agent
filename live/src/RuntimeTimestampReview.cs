using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Cryptography.Pkcs;
using System.Security.Cryptography.X509Certificates;
using System.Text;

namespace OrcaLiveProduct {
 // REVIEW ONLY: Runtime timestamp evidence is not authorization. The production verifier
 // cannot call this helper to accept a file. Current cache-only, per-issuer revocation proof
 // and actual live WinVerifyTrust binding remain compulsory before enabling this mode.
 internal static class RuntimeTimestampReview {
  internal const string TimestampOid="1.3.6.1.4.1.311.3.3.1", TstInfoOid="1.2.840.113549.1.9.16.1.4", EssV2Oid="1.2.840.113549.1.9.16.2.47";
  internal const string Sha256Oid="2.16.840.1.101.3.4.2.1", Sha384Oid="2.16.840.1.101.3.4.2.2", Sha512Oid="2.16.840.1.101.3.4.2.3";
  internal static void Need(bool condition,string reason){if(!condition)throw new InvalidDataException(reason);}
  internal static bool Equal(byte[] a,byte[] b){if(a==null||b==null||a.Length!=b.Length)return false;int d=0;for(int i=0;i<a.Length;i++)d|=a[i]^b[i];return d==0;}
  internal static byte[] Hash(string oid,byte[] bytes){
   Need(bytes!=null&&bytes.Length>0,"missing input bytes");
   using(HashAlgorithm h=oid==Sha256Oid?(HashAlgorithm)SHA256.Create():oid==Sha384Oid?(HashAlgorithm)SHA384.Create():oid==Sha512Oid?(HashAlgorithm)SHA512.Create():null){
    Need(h!=null,"unapproved digest");return h.ComputeHash(bytes);
   }
  }
  // Strict bounded DER reader for the narrow reviewed timestamp fields, not a general CMS parser.
  sealed class Der {
   readonly byte[] b;int p;readonly int end;
   internal Der(byte[] bytes){Need(bytes!=null&&bytes.Length>0&&bytes.Length<=262144,"DER bounds");b=bytes;end=b.Length;}
   Der(byte[] bytes,int start,int length){b=bytes;p=start;end=start+length;}
   internal bool More{get{return p<end;}}internal int Peek{get{Need(More,"DER eof");return b[p];}}
   internal Der Get(int tag){
    Need(More&&b[p++]==tag&&p<end,"unexpected DER tag/length");int first=b[p++],len=first;
    if((first&128)!=0){int count=first&127;Need(count>0&&count<=3&&p+count<=end&&b[p]!=0,"noncanonical DER length");len=0;for(int i=0;i<count;i++)len=(len<<8)|b[p++];Need(len>=128,"short DER length");}
    Need(len>=0&&len<=end-p,"DER length outside parent");var result=new Der(b,p,len);p+=len;return result;
   }
   internal byte[] Rest(){byte[] a=new byte[end-p];Buffer.BlockCopy(b,p,a,0,a.Length);p=end;return a;}
   internal void Done(){Need(!More,"unexpected DER trailing field");}
   internal byte[] Bytes(int tag){return Get(tag).Rest();}
   internal byte[] Positive(int tag,int max){byte[] a=Bytes(tag);Need(a.Length>0&&a.Length<=max&&(a[0]&128)==0&&(a.Length==1||a[0]!=0||(a[1]&128)!=0),"noncanonical positive integer");return a;}
   internal int Number(int tag,int max){byte[] a=Positive(tag,4);int n=0;foreach(byte x in a)n=(n<<8)|x;Need(n>=0&&n<=max,"numeric range");return n;}
   internal string Oid(){
    byte[] a=Bytes(6);Need(a.Length>0&&a.Length<=64,"OID size");var sb=new StringBuilder();ulong value=0;bool start=true;int arcs=0;
    foreach(byte x in a){Need(!start||x!=128,"noncanonical OID");Need(value<=(UInt64.MaxValue>>7),"OID overflow");value=(value<<7)|(uint)(x&127);start=false;
     if((x&128)==0){if(arcs==0){ulong first=value<40?0UL:value<80?1UL:2UL;sb.Append(first);sb.Append('.');sb.Append(value-first*40);}else{sb.Append('.');sb.Append(value);}arcs++;value=0;start=true;}}
    Need(start&&arcs>0,"unterminated OID");return sb.ToString();
   }
   internal string Algorithm(){var d=Get(0x30);string oid=d.Oid();if(d.More){Need(d.Bytes(5).Length==0,"algorithm parameters");}d.Done();return oid;}
  }
  internal sealed class TimestampData {internal string Policy,DigestOid;internal byte[] Imprint,TsaDirectoryName;internal DateTime GenTime;internal TimeSpan? Accuracy;}
  static DateTime ReadTime(byte[] raw){
   string s=Encoding.ASCII.GetString(raw);Need(raw.All(x=>x<128)&&s.Length>=15&&s.Length<=23&&s.EndsWith("Z",StringComparison.Ordinal),"timestamp UTC format");
   Need(s.Take(14).All(Char.IsDigit),"timestamp UTC digits");DateTime t;
   Need(DateTime.TryParseExact(s.Substring(0,14),"yyyyMMddHHmmss",CultureInfo.InvariantCulture,DateTimeStyles.AssumeUniversal|DateTimeStyles.AdjustToUniversal,out t),"invalid timestamp UTC");
   if(s.Length==15)return t;Need(s[14]=='.',"timestamp fractional separator");string fraction=s.Substring(15,s.Length-16);Need(fraction.Length>0&&fraction.Length<=7&&fraction.All(Char.IsDigit)&&fraction[fraction.Length-1]!='0',"noncanonical fractional timestamp");
   return t.AddTicks(Int64.Parse(fraction.PadRight(7,'0'),CultureInfo.InvariantCulture));
  }
  internal static TimestampData ParseInfo(byte[] content){
   var root=new Der(content);var d=root.Get(0x30);root.Done();Need(d.Number(2,1)==1,"timestamp version");
   string policy=d.Oid();var imprint=d.Get(0x30);string oid=imprint.Algorithm();byte[] hash=imprint.Bytes(4);imprint.Done();
   Need(hash.Length==(oid==Sha256Oid?32:oid==Sha384Oid?48:oid==Sha512Oid?64:0)&&hash.Length>0,"timestamp imprint algorithm/size");
   Need(d.Positive(2,32).Any(x=>x!=0),"timestamp serial zero");
   DateTime when=ReadTime(d.Bytes(0x18));TimeSpan? accuracy=null;
   if(d.More&&d.Peek==0x30){var a=d.Get(0x30);int seconds=0,ms=0,us=0;bool any=false;
    if(a.More&&a.Peek==2){seconds=a.Number(2,3600);any=true;}
    if(a.More&&a.Peek==0x80){ms=a.Number(0x80,999);Need(ms>0,"accuracy millis");any=true;}
    if(a.More&&a.Peek==0x81){us=a.Number(0x81,999);Need(us>0,"accuracy micros");any=true;}
    a.Done();Need(any,"empty accuracy");accuracy=TimeSpan.FromTicks((long)seconds*TimeSpan.TicksPerSecond+(long)ms*TimeSpan.TicksPerMillisecond+us*10L);}
   if(d.More&&d.Peek==1){byte[] v=d.Bytes(1);Need(v.Length==1&&v[0]==255,"noncanonical ordering");}
   if(d.More&&d.Peek==2){Need(d.Positive(2,64).Any(x=>x!=0),"invalid nonce");} // no request nonce proof
   // RFC3161 optional tsa [0] EXPLICIT GeneralName, narrowly support directoryName [4].
   // The returned DER MUST be bound to the actual selected TSA subject before trusting it.
   byte[] tsaName=null;
   if(d.More&&d.Peek==0xa0){var name=d.Get(0xa0);var directory=name.Get(0xa4);tsaName=directory.Rest();var derName=new Der(tsaName);derName.Get(0x30);derName.Done();name.Done();}
   // Other GeneralName variants, unreviewed extensions and trailing fields remain denied.
   d.Done();return new TimestampData{Policy=policy,DigestOid=oid,Imprint=hash,GenTime=when,Accuracy=accuracy,TsaDirectoryName=tsaName};
  }
  internal static void VerifyTsaDirectoryName(TimestampData info,byte[] actualSubject){Need(info!=null&&(info.TsaDirectoryName==null||Equal(info.TsaDirectoryName,actualSubject)),"timestamp TSA directoryName mismatch");}
  internal static void VerifyImprint(TimestampData info,byte[] signature){Need(info!=null&&signature!=null&&signature.Length<=16384&&Equal(info.Imprint,Hash(info.DigestOid,signature)),"timestamp primary signature imprint mismatch");}
  internal static void VerifyTime(TimestampData info,DateTime now,DateTime signerFrom,DateTime signerTo,DateTime tsaFrom,DateTime tsaTo){
   Need(info!=null&&info.Accuracy.HasValue&&info.Accuracy.Value>=TimeSpan.Zero&&info.Accuracy.Value<=TimeSpan.FromHours(1),"approved timestamp precision unavailable");
   Need(now.Kind==DateTimeKind.Utc&&info.GenTime.Kind==DateTimeKind.Utc&&signerFrom.Kind==DateTimeKind.Utc&&signerTo.Kind==DateTimeKind.Utc&&tsaFrom.Kind==DateTimeKind.Utc&&tsaTo.Kind==DateTimeKind.Utc,"UTC required");
   DateTime earliest=info.GenTime-info.Accuracy.Value,latest=info.GenTime+info.Accuracy.Value;
   Need(earliest>=signerFrom&&latest<=signerTo&&earliest>=tsaFrom&&latest<=tsaTo&&latest<=now&&now>=tsaFrom&&now<=tsaTo,"timestamp outside signer/TSA/current validity");
  }
  static byte[] StripInteger(byte[] a){return a.Length>1&&a[0]==0?a.Skip(1).ToArray():a;}
  internal static void VerifyEssV2(byte[] encoded,byte[] certDer,byte[] issuerDer,byte[] serialBigEndian){
   var root=new Der(encoded);var signing=root.Get(0x30);root.Done();var ids=signing.Get(0x30);var id=ids.Get(0x30);ids.Done();
   string digest=id.Peek==0x30?id.Algorithm():Sha256Oid;Need(Equal(id.Bytes(4),Hash(digest,certDer)),"ESSCertIDv2 mismatch");
   if(id.More){var issuerSerial=id.Get(0x30);var names=issuerSerial.Get(0x30);var directoryName=names.Get(0xa4);Need(Equal(directoryName.Rest(),issuerDer),"ESS issuer directoryName mismatch");names.Done();
    Need(Equal(StripInteger(issuerSerial.Positive(2,64)),StripInteger(serialBigEndian)),"ESS issuer serial mismatch");issuerSerial.Done();}
   id.Done();signing.Done();
  }
  // Mathematical CMS checks only. No implicit trust or revocation is inferred from CheckSignature(true).
  // Frameworks without SignatureAlgorithm introspection cannot satisfy the profile, and refuse.
  internal static TimestampData VerifyTokenMath(byte[] token,byte[] primarySignature,string approvedTsaPin,string approvedPolicy,DateTime now,DateTime signerFrom,DateTime signerTo){
   Need(token!=null&&token.Length>0&&token.Length<=262144,"timestamp token bounds");
   var frame=new Der(token);frame.Get(0x30);frame.Done();
   var cms=new SignedCms();cms.Decode(token);Need(cms.ContentInfo.ContentType.Value==TstInfoOid&&cms.SignerInfos.Count==1,"timestamp content/signer count");
   var ts=cms.SignerInfos[0];Need(ts.UnsignedAttributes.Count==0&&ts.CounterSignerInfos.Count==0,"nested timestamp signer");
   Hash(ts.DigestAlgorithm.Value,token);var prop=ts.GetType().GetProperty("SignatureAlgorithm");var sig=prop==null?null:prop.GetValue(ts,null) as Oid;
   Need(sig!=null&&new[]{"1.2.840.113549.1.1.1","1.2.840.113549.1.1.11","1.2.840.113549.1.1.12","1.2.840.113549.1.1.13","1.2.840.10045.4.3.2","1.2.840.10045.4.3.3","1.2.840.10045.4.3.4"}.Contains(sig.Value),"timestamp algorithm unavailable/unapproved");
   using(var cert=ts.Certificate){Need(cert!=null,"missing TSA cert");
    Need(ReleaseVerification.DigestBytes(cert.RawData)==approvedTsaPin,"TSA not authorized");
    var eku=cert.Extensions.OfType<X509EnhancedKeyUsageExtension>().ToArray();Need(eku.Length==1&&eku[0].Critical&&eku[0].EnhancedKeyUsages.Count==1&&eku[0].EnhancedKeyUsages[0].Value=="1.3.6.1.5.5.7.3.8","TSA EKU");
    using(var rsa=cert.GetRSAPublicKey())using(var ec=cert.GetECDsaPublicKey()){Need((rsa!=null&&rsa.KeySize>=2048)||(ec!=null&&ec.KeySize>=256),"TSA weak key");}
    var attrs=ts.SignedAttributes.Cast<CryptographicAttributeObject>().ToArray();Need(attrs.All(a=>a.Values.Count==1)&&attrs.Select(a=>a.Oid.Value).Distinct(StringComparer.Ordinal).Count()==attrs.Length,"ambiguous signed attributes");
    Need(attrs.All(a=>new[]{"1.2.840.113549.1.9.3","1.2.840.113549.1.9.4","1.2.840.113549.1.9.5",EssV2Oid}.Contains(a.Oid.Value)),"unreviewed timestamp signed attribute profile");
    Need(attrs.Count(a=>a.Oid.Value=="1.2.840.113549.1.9.3")==1&&attrs.Count(a=>a.Oid.Value=="1.2.840.113549.1.9.4")==1&&attrs.Count(a=>a.Oid.Value==EssV2Oid)==1,"required timestamp attributes");
    VerifyEssV2(attrs.Single(a=>a.Oid.Value==EssV2Oid).Values[0].RawData,cert.RawData,cert.IssuerName.RawData,cert.GetSerialNumber().Reverse().ToArray());
    cms.CheckSignature(true);var info=ParseInfo(cms.ContentInfo.Content);Need(info.Policy==approvedPolicy,"timestamp policy not approved");VerifyImprint(info,primarySignature);VerifyTsaDirectoryName(info,cert.SubjectName.RawData);
    VerifyTime(info,now,signerFrom,signerTo,cert.NotBefore.ToUniversalTime(),cert.NotAfter.ToUniversalTime());return info;
   }
  }
  // No runtime timestamp enrollment exists. Even if an approved artifact/profile is supplied to
  // an isolated reviewer, mathematical evidence cannot promote it to acceptance. A future
  // implementation must establish live WVT binding and genuine current fresh revocation proof.
  // Artifact scope checks for the isolated reviewer. Inputs are not approved merely because
  // they are supplied here; this helper never returns release authorization.
  internal static void VerifyArtifactScope(string relative,FileStream locked,string observedSelectedPin,string approvedFileSha,string approvedSignerPin){
   Need(relative=="runtime/node.exe"&&locked!=null&&locked.CanRead&&!locked.CanWrite,"runtime-only locked artifact");
   Need(!String.IsNullOrEmpty(approvedFileSha)&&approvedFileSha.Length==64&&!String.IsNullOrEmpty(approvedSignerPin)&&approvedSignerPin.Length==64,"missing artifact/signer authorization");
   Need(approvedFileSha.All(c=>c>='0'&&c<='9'||c>='a'&&c<='f')&&approvedSignerPin.All(c=>c>='0'&&c<='9'||c>='a'&&c<='f'),"invalid pin encoding");
   Need(observedSelectedPin==approvedSignerPin,"runtime selected signer pin mismatch");
   long position=locked.Position;
   try{locked.Position=0;Need(locked.Length>0&&locked.Length<=512L*1024*1024&&ReleaseVerification.Digest(locked)==approvedFileSha,"runtime artifact hash mismatch");}
   finally{locked.Position=position;}
  }
  internal static void RequireUnavailable(){throw new InvalidDataException("RFC3161 runtime acceptance unavailable: current fresh cache-only revocation and live WVT binding not established");}
 }
}