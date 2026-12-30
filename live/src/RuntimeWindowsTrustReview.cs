using System;
using System.IO;
using System.Globalization;
using System.Text;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;

namespace OrcaLiveProduct {
 // Quarantined Windows evidence adapter. Not linked into Build-Product, does not grant
 // production acceptance, install a root, create a store, or acquire network evidence.
 // Invocation with actual data is contingent on independent review of native ABI and cache behavior.
 internal static class RuntimeWindowsTrustReview {
  const uint ChainFlags=0x00000004|0x00000100|0x00002000|0x00000800|0x40000000|0x80000000;
  const uint TimestampTime=0x00000200;
  const uint RevCacheOnly=0x00000002;
  [StructLayout(LayoutKind.Sequential)] internal struct FT {public uint Low,High;}
  [StructLayout(LayoutKind.Sequential)] internal struct Usage {public uint Count;public IntPtr Oids;}
  [StructLayout(LayoutKind.Sequential)] internal struct UsageMatch {public uint Type;public Usage Usage;}
  [StructLayout(LayoutKind.Sequential)] internal struct ChainPara {
   public uint Size;public UsageMatch RequestedUsage,RequestedIssuancePolicy;public uint UrlTimeout;
   public int CheckFreshness;public uint Freshness;public IntPtr CacheResync,StrongSign;public uint StrongFlags;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct Trust {public uint Error,Info;}
  [StructLayout(LayoutKind.Sequential)] internal struct ChainContext {
   public uint Size;public Trust Trust;public uint Count;public IntPtr Chains;public uint LowerCount;public IntPtr LowerChains;
   public int HasFreshness;public uint Freshness,CreateFlags;public Guid ChainId;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct SimpleChain {
   public uint Size;public Trust Trust;public uint Count;public IntPtr Elements,TrustList;
   public int HasFreshness;public uint Freshness;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct Element {
   public uint Size;public IntPtr Cert;public Trust Trust;public IntPtr RevInfo,IssuerUsage,AppUsage,ErrorInfo;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct RevInfo {
   public uint Size,Result;public IntPtr Oid,Specific;public int HasFreshness;public uint Freshness;public IntPtr CrlInfo;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct PolicyPara {public uint Size,Flags;public IntPtr Extra;}
  [StructLayout(LayoutKind.Sequential)] internal struct PolicyStatus {public uint Size,Error;public int ChainIndex,ElementIndex;public IntPtr Extra;}
  [StructLayout(LayoutKind.Sequential)] internal struct CrlUse {public uint Size;public IntPtr Base,Delta,Entry;public int DeltaEntry;}
  [StructLayout(LayoutKind.Sequential)] internal struct RevPara {
   public uint Size;public IntPtr Issuer;public uint StoreCount;public IntPtr Stores,CrlStore,TimeToUse;
   public uint UrlTimeout;public int CheckFreshness;public uint Freshness;public IntPtr CurrentTime,CrlInfo,CacheResync,ChainPara;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct RevStatus {public uint Size,Index,Error,Reason;public int HasFreshness;public uint Freshness;}
  [StructLayout(LayoutKind.Sequential)] internal struct Blob {public uint Bytes;public IntPtr Data;}
  [StructLayout(LayoutKind.Sequential)] internal struct Alg {public IntPtr Oid;public Blob Parameters;}
  [StructLayout(LayoutKind.Sequential)] internal struct CrlContext {public uint Encoding;public IntPtr Encoded;public uint Bytes;public IntPtr Info,Store;}
  [StructLayout(LayoutKind.Sequential)] internal struct CrlInfo {
   public uint Version;public Alg Algorithm;public Blob Issuer;public FT ThisUpdate,NextUpdate;public uint EntryCount;public IntPtr Entries;public uint ExtensionCount;public IntPtr Extensions;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct CrlEntry {public Blob Serial;public FT RevocationDate;public uint ExtensionCount;public IntPtr Extensions;}
  [StructLayout(LayoutKind.Sequential)] internal struct CertExtension {public IntPtr Oid;public int Critical;public Blob Value;}
  [DllImport("crypt32.dll",ExactSpelling=true,SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
  static extern bool CertGetCertificateChain(IntPtr engine,IntPtr cert,ref FT time,IntPtr additional,ref ChainPara para,uint flags,IntPtr reserved,out IntPtr chain);
  [DllImport("crypt32.dll",ExactSpelling=true)] static extern void CertFreeCertificateChain(IntPtr chain);
  [DllImport("crypt32.dll",ExactSpelling=true,SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
  static extern bool CertVerifyCertificateChainPolicy(IntPtr policy,IntPtr context,ref PolicyPara para,ref PolicyStatus status);
  [DllImport("crypt32.dll",ExactSpelling=true,SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
  static extern bool CertVerifyRevocation(uint encoding,uint type,uint count,[In] IntPtr[] contexts,uint flags,ref RevPara para,ref RevStatus status);
  [DllImport("crypt32.dll",ExactSpelling=true,SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
  static extern bool CryptVerifyCertificateSignatureEx(IntPtr provider,uint encoding,uint subjectType,IntPtr subject,uint issuerType,IntPtr issuer,uint flags,IntPtr extra);
  [DllImport("crypt32.dll",ExactSpelling=true)] [return:MarshalAs(UnmanagedType.Bool)] static extern bool CertFreeCRLContext(IntPtr context);
  static void Need(bool b,string why){RuntimeTimestampReview.Need(b,why);}
  static uint Size<T>(){return (uint)Marshal.SizeOf(typeof(T));}
  static T Read<T>(IntPtr ptr) where T:struct {Need(ptr!=IntPtr.Zero,"missing native evidence");return (T)Marshal.PtrToStructure(ptr,typeof(T));}
  static FT FileTime(DateTime utc){Need(utc.Kind==DateTimeKind.Utc,"UTC required");long t=utc.ToFileTimeUtc();return new FT{Low=(uint)t,High=(uint)(t>>32)};}
  static DateTime Date(FT time){return DateTime.FromFileTimeUtc(((long)time.High<<32)|time.Low);}
  static byte[] Bytes(Blob b){Need(b.Bytes>0&&b.Bytes<=65536&&b.Data!=IntPtr.Zero,"native blob bounds");byte[] bytes=new byte[(int)b.Bytes];Marshal.Copy(b.Data,bytes,0,bytes.Length);return bytes;}
  internal static void RequireCrlTimes(DateTime from,DateTime to,DateTime now,uint maxAge){
   Need(maxAge>0&&maxAge<=86400&&from.Kind==DateTimeKind.Utc&&to.Kind==DateTimeKind.Utc&&now.Kind==DateTimeKind.Utc&&from<=now&&now<=to&&now-from<=TimeSpan.FromSeconds(maxAge),"CRL stale, future or expired");
  }
  internal static void RequireRevStatus(bool apiResult,RevStatus result,uint maxAge){
   Need(apiResult,"current cache-only revocation unavailable");
   Need(maxAge>0&&maxAge<=86400&&result.Size>=Size<RevStatus>()&&result.Error==0&&result.Reason==0&&result.HasFreshness!=0&&result.Freshness<=maxAge,"revocation status unknown/revoked/stale");
  }
  internal static void RequirePolicy(bool apiResult,PolicyStatus status){
   Need(apiResult&&status.Size>=Size<PolicyStatus>()&&status.Error==0,"authenticode chain policy denied");
  }
  // RFC5280 conservative direct complete CRL subset: neither distribution-point scoped
  // nor indirect nor delta processing is implemented. Reject IDP even when indirectCRL
  // happens to be false, and reject ALL unreviewed extension types (critical or not).
  // RFC5280 5.2.1, 5.2.3, 5.3.1, 5.3.2 and 4.1.2.5.2.
  // Narrow bounded profile: all supported values are below 128 content bytes, so
  // long or indefinite length forms have no valid role here. Require exactly one
  // complete TLV at every nesting level; never accept an OID/length alone.
  static byte[] ReadShortDer(byte[] raw,int tag,int min,int max){
   Need(raw!=null&&raw.Length>=2&&raw[0]==tag&&raw[1]<128&&raw[1]>=min&&raw[1]<=max&&raw.Length==2+raw[1],"CRL extension DER tag/length/trailing data");
   return raw.Skip(2).ToArray();
  }
  internal static void RequireExtensionValue(string oid,byte[] raw,byte[] issuerKeyIdentifier){
   if(oid=="2.5.29.20"){
    byte[] n=ReadShortDer(raw,2,1,20);
    Need((n[0]&128)==0&&(n.Length==1||n[0]!=0||(n[1]&128)!=0),"CRLNumber negative or noncanonical integer");
   }else if(oid=="2.5.29.35"){
    // RFC5280 requires the keyIdentifier method for CRLs. Additional issuer/serial
    // forms are valid in other contexts but not handled here: reject rather than
    // infer issuer identity. Bind the keyIdentifier to actual issuer SKI DER.
    byte[] aki=ReadShortDer(ReadShortDer(raw,0x30,3,66),0x80,1,64);
    Need(issuerKeyIdentifier!=null&&issuerKeyIdentifier.Length>0&&issuerKeyIdentifier.Length<=64&&RuntimeTimestampReview.Equal(aki,issuerKeyIdentifier),"CRL authorityKeyIdentifier does not match issuer subjectKeyIdentifier");
   }else if(oid=="2.5.29.21"){
    byte reason=ReadShortDer(raw,10,1,1)[0];
    Need(reason<=6||reason==9||reason==10,"unsupported/undefined or delta-only CRL reason");
   }else if(oid=="2.5.29.24"){
    byte[] rawDate=ReadShortDer(raw,0x18,15,15);
    Need(rawDate[14]==(byte)'Z'&&rawDate.Take(14).All(c=>c>='0'&&c<='9'),"invalidityDate must use UTC whole seconds");
    DateTime parsed;
    Need(DateTime.TryParseExact(Encoding.ASCII.GetString(rawDate),"yyyyMMddHHmmss'Z'",CultureInfo.InvariantCulture,DateTimeStyles.AssumeUniversal|DateTimeStyles.AdjustToUniversal,out parsed),"invalidityDate calendar");
   }else throw new InvalidDataException("unreviewed CRL extension value");
  }
  static void RequireExtensions(uint count,IntPtr ptr,bool entry,byte[] issuerKeyIdentifier){
   Need(count<=64&&(count==0||ptr!=IntPtr.Zero),"CRL extension bounds");
   var seen=new System.Collections.Generic.HashSet<string>(StringComparer.Ordinal);
   for(int i=0;i<count;i++){
    var extension=Read<CertExtension>(IntPtr.Add(ptr,checked(i*(int)Size<CertExtension>())));
    Need(extension.Oid!=IntPtr.Zero&&extension.Value.Bytes>0&&extension.Value.Bytes<=128&&extension.Value.Data!=IntPtr.Zero,"invalid CRL extension");
    string oid=Marshal.PtrToStringAnsi(extension.Oid);
    Need(!String.IsNullOrEmpty(oid)&&oid.Length<=128&&seen.Add(oid),"duplicate/invalid CRL extension");
    Need(oid!="2.5.29.28"&&oid!="2.5.29.29"&&oid!="2.5.29.27"&&oid!="2.5.29.46","indirect/scoped/delta CRL evidence unsupported");
    Need(extension.Critical==0&&(entry?new[]{"2.5.29.21","2.5.29.24"}:new[]{"2.5.29.20","2.5.29.35"}).Contains(oid),"unreviewed CRL extension");
    RequireExtensionValue(oid,Bytes(extension.Value),issuerKeyIdentifier);
   }
   if(!entry)Need(seen.Contains("2.5.29.20")&&seen.Contains("2.5.29.35"),"complete CRL requires CRLNumber and authorityKeyIdentifier");
  }
  internal static void RequireDirectCrlScope(CrlInfo info,byte[] issuerKeyIdentifier){
   Need(info.Version==1&&info.EntryCount<=250000&&(info.EntryCount==0||info.Entries!=IntPtr.Zero),"CRL entry bounds/version");
   Need(issuerKeyIdentifier!=null&&issuerKeyIdentifier.Length>0&&issuerKeyIdentifier.Length<=64,"issuer subjectKeyIdentifier absent/unsupported");
   RequireExtensions(info.ExtensionCount,info.Extensions,false,issuerKeyIdentifier);
   for(int i=0;i<info.EntryCount;i++){
    var entry=Read<CrlEntry>(IntPtr.Add(info.Entries,checked(i*(int)Size<CrlEntry>())));
    Need(entry.Serial.Bytes>0&&entry.Serial.Bytes<=64&&entry.Serial.Data!=IntPtr.Zero,"CRL entry serial bounds");
    RequireExtensions(entry.ExtensionCount,entry.Extensions,true,issuerKeyIdentifier);
   }
  }
  internal static void RequireDirectCrlUse(CrlUse used){
   Need(used.Size>=Size<CrlUse>()&&used.Base!=IntPtr.Zero&&used.Entry==IntPtr.Zero&&used.Delta==IntPtr.Zero&&used.DeltaEntry==0,"direct complete non-delta CRL evidence absent, revoked or unsupported");
  }
  // This conservative profile supports direct issuer CRL evidence only. If the handler returns
  // OCSP-only or indirect CRL, no suitable native proof exists here and it must refuse.
  static void VerifyCrl(IntPtr context,IntPtr issuer,DateTime now,uint maxAge){
   var c=Read<CrlContext>(context);Need(c.Bytes>0&&c.Bytes<=16*1024*1024&&c.Encoded!=IntPtr.Zero&&c.Info!=IntPtr.Zero,"CRL bounds");
   var info=Read<CrlInfo>(c.Info);string oid=Marshal.PtrToStringAnsi(info.Algorithm.Oid);
   Need(new[]{"1.2.840.113549.1.1.11","1.2.840.113549.1.1.12","1.2.840.113549.1.1.13","1.2.840.10045.4.3.2","1.2.840.10045.4.3.3","1.2.840.10045.4.3.4"}.Contains(oid),"CRL signature algorithm");
   using(var cert=new X509Certificate2(issuer)){
    Need(RuntimeTimestampReview.Equal(Bytes(info.Issuer),cert.SubjectName.RawData),"CRL issuer mismatch");
    var usages=cert.Extensions.OfType<X509KeyUsageExtension>().ToArray();Need(usages.Length==1&&(usages[0].KeyUsages&X509KeyUsageFlags.CrlSign)!=0,"CRL issuer key usage");
    var ski=cert.Extensions.OfType<X509SubjectKeyIdentifierExtension>().ToArray();Need(ski.Length==1&&!ski[0].Critical,"CRL issuer subjectKeyIdentifier");
    RequireDirectCrlScope(info,ReadShortDer(ski[0].RawData,4,1,64));
   }
   DateTime from=Date(info.ThisUpdate),to=Date(info.NextUpdate);
   RequireCrlTimes(from,to,now,maxAge);
   Need(CryptVerifyCertificateSignatureEx(IntPtr.Zero,1,3,context,2,issuer,1,IntPtr.Zero),"CRL issuer signature invalid");
  }
  static void VerifyRevocation(IntPtr cert,IntPtr issuer,DateTime now,uint maxAge){
   using(var selected=new X509Certificate2(cert)){Need(!selected.Extensions.Cast<X509Extension>().Any(e=>e.Oid.Value=="2.5.29.46"),"certificate requires unreviewed delta CRL mechanism");}
   IntPtr ft=Marshal.AllocHGlobal((int)Size<FT>()),crl=Marshal.AllocHGlobal((int)Size<CrlUse>());
   Marshal.StructureToPtr(FileTime(now),ft,false);Marshal.StructureToPtr(new CrlUse{Size=Size<CrlUse>()},crl,false);
   try{
    var para=new RevPara{Size=Size<RevPara>(),Issuer=issuer,TimeToUse=ft,CurrentTime=ft,CheckFreshness=1,Freshness=maxAge,CrlInfo=crl};
    var result=new RevStatus{Size=Size<RevStatus>(),Error=UInt32.MaxValue,Index=UInt32.MaxValue};
    RequireRevStatus(CertVerifyRevocation(1,1,1,new[]{cert},RevCacheOnly,ref para,ref result),result,maxAge);
    var used=Read<CrlUse>(crl);RequireDirectCrlUse(used);
    VerifyCrl(used.Base,issuer,now,maxAge);
    // Delta is denied; no relation between base/delta has been established.
   }finally{var used=Read<CrlUse>(crl);if(used.Delta!=IntPtr.Zero&&used.Delta!=used.Base)CertFreeCRLContext(used.Delta);if(used.Base!=IntPtr.Zero)CertFreeCRLContext(used.Base);Marshal.FreeHGlobal(crl);Marshal.FreeHGlobal(ft);}
  }
  internal static void InspectHistoricalCodeSigner(X509Certificate2 signer,DateTime genTime,DateTime now,uint approvedMaxAgeSeconds){
   InspectChain(signer,genTime,now,false,true,approvedMaxAgeSeconds);
  }
  internal static void InspectTsaAtBothTimes(X509Certificate2 tsa,DateTime genTime,DateTime now,uint approvedMaxAgeSeconds){
   InspectChain(tsa,genTime,now,true,true,approvedMaxAgeSeconds);
   InspectChain(tsa,now,now,true,false,approvedMaxAgeSeconds);
  }
  // Returns no authorization object; the caller must separately bind the actual WVT-selected
  // PE primary and TSA chain, signed token, inventory, exact authoritative pins and time.
  // No default revocation-age allowance. The value must be selected by approved profile.
  static void InspectChain(X509Certificate2 leaf,DateTime time,DateTime now,bool timestampAuthority,bool historicalLeaf,uint approvedMaxAgeSeconds){
   Need(leaf!=null&&approvedMaxAgeSeconds>0&&approvedMaxAgeSeconds<=86400&&now.Kind==DateTimeKind.Utc&&time.Kind==DateTimeKind.Utc&&time<=now,"missing/invalid approved chain evidence bounds");
   Need(IntPtr.Size==8,"unreviewed native ABI");
   string usage=timestampAuthority?"1.3.6.1.5.5.7.3.8":"1.3.6.1.5.5.7.3.3";
   if(timestampAuthority&&leaf!=null)Need(leaf.NotBefore.ToUniversalTime()<=now&&now<=leaf.NotAfter.ToUniversalTime(),"TSA must also be currently valid");
   if(!historicalLeaf)Need(time==now,"current-use chain must use now");
   Need(leaf.NotBefore.ToUniversalTime()<=time&&time<=leaf.NotAfter.ToUniversalTime(),"leaf validity");
   IntPtr oid=Marshal.StringToCoTaskMemAnsi(usage),oids=Marshal.AllocHGlobal(IntPtr.Size),chain=IntPtr.Zero;
   Marshal.WriteIntPtr(oids,oid);
   try{
    var para=new ChainPara{Size=Size<ChainPara>(),RequestedUsage=new UsageMatch{Type=0,Usage=new Usage{Count=1,Oids=oids}},CheckFreshness=1,Freshness=approvedMaxAgeSeconds};
    FT ft=FileTime(time);uint flags=ChainFlags|(historicalLeaf?TimestampTime:0);
    Need(CertGetCertificateChain(IntPtr.Zero,leaf.Handle,ref ft,IntPtr.Zero,ref para,flags,IntPtr.Zero,out chain),"cache-only chain unavailable");
    var c=Read<ChainContext>(chain);Need(c.Size>=Size<ChainContext>()&&c.Trust.Error==0&&c.Count==1&&c.LowerCount==0&&c.Chains!=IntPtr.Zero&&c.HasFreshness!=0&&c.Freshness<=approvedMaxAgeSeconds&&(c.CreateFlags&flags)==flags,"chain trust/freshness/flags ambiguous");
    var simple=Read<SimpleChain>(Marshal.ReadIntPtr(c.Chains));Need(simple.Size>=Size<SimpleChain>()&&simple.Trust.Error==0&&simple.Count>=2&&simple.Count<=16&&simple.Elements!=IntPtr.Zero&&simple.TrustList==IntPtr.Zero&&simple.HasFreshness!=0&&simple.Freshness<=approvedMaxAgeSeconds,"simple chain unavailable or ambiguous");
    var policy=new PolicyPara{Size=Size<PolicyPara>()};var status=new PolicyStatus{Size=Size<PolicyStatus>(),Error=UInt32.MaxValue};
    RequirePolicy(CertVerifyCertificateChainPolicy(new IntPtr(timestampAuthority?3:2),chain,ref policy,ref status),status);
    var elements=new Element[(int)simple.Count];
    for(int i=0;i<elements.Length;i++){
     var e=Read<Element>(Marshal.ReadIntPtr(simple.Elements,i*IntPtr.Size));elements[i]=e;Need(e.Size>=Size<Element>()&&e.Cert!=IntPtr.Zero&&e.Trust.Error==0,"chain element status");
     using(var cert=new X509Certificate2(e.Cert)){
      if(i==0)Need(RuntimeTimestampReview.Equal(leaf.RawData,cert.RawData),"chain leaf mismatch");
      if(i>0||!historicalLeaf)Need(cert.NotBefore.ToUniversalTime()<=now&&now<=cert.NotAfter.ToUniversalTime(),"current chain certificate validity");
     }
     if(i<elements.Length-1){var r=Read<RevInfo>(e.RevInfo);Need(r.Size>=Size<RevInfo>()&&r.Result==0&&r.HasFreshness!=0&&r.Freshness<=approvedMaxAgeSeconds,"chain revocation evidence absent");}
    }
    for(int i=0;i<elements.Length-1;i++)VerifyRevocation(elements[i].Cert,elements[i+1].Cert,now,approvedMaxAgeSeconds);
   }finally{if(chain!=IntPtr.Zero)CertFreeCertificateChain(chain);Marshal.FreeHGlobal(oids);Marshal.FreeCoTaskMem(oid);GC.KeepAlive(leaf);}
  }
 }
}