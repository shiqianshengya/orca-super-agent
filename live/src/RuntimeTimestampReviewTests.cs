using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Security.Cryptography;
using OrcaLiveProduct;
static class RuntimeTimestampReviewTests {
 static int n;
 static void Need(bool b,string m){if(!b)throw new Exception(m);}
 static void Case(string label,Action test){test();Console.WriteLine("ok "+(++n)+" - "+label);}
 static void Deny(Action test){try{test();}catch(InvalidDataException){return;}throw new Exception("expected specific refusal");}
 static byte[] Join(params byte[][] a){return a.SelectMany(x=>x).ToArray();}
 static byte[] T(int tag,params byte[][] a){var b=Join(a);Need(b.Length<128,"fixture DER length");return Join(new[]{(byte)tag,(byte)b.Length},b);}
 static readonly byte[] Sha256={0x06,0x09,0x60,0x86,0x48,0x01,0x65,0x03,0x04,0x02,0x01};
 static readonly byte[] Policy={0x06,0x02,0x2a,0x03};
 static readonly byte[] Signature={1,2,3,4,5};
 static byte[] Info(string time,byte[] extra,byte[] imprint,byte[] alg){
  return T(0x30,T(2,new byte[]{1}),Policy,T(0x30,T(0x30,alg),T(4,imprint)),T(2,new byte[]{5}),T(0x18,Encoding.ASCII.GetBytes(time)),extra);
 }
 static byte[] Accuracy=T(0x30,T(2,new byte[]{1}));
 static byte[] Digest(){return RuntimeTimestampReview.Hash(RuntimeTimestampReview.Sha256Oid,Signature);}
 static DateTime U(int y,int m,int d){return new DateTime(y,m,d,0,0,0,DateTimeKind.Utc);}
 static void Time(RuntimeTimestampReview.TimestampData x,DateTime now,DateTime start,DateTime end){RuntimeTimestampReview.VerifyTime(x,now,start,end,U(2024,1,1),U(2028,1,1));}
 static void Main(string[] args){
  Need(args.Length==1,"fixture path");
  var valid=Info("20250102123456Z",Accuracy,Digest(),Sha256);
  Case("strict DER v1 timestamp synthetic positive; not trust",()=>{var x=RuntimeTimestampReview.ParseInfo(valid);Need(x.Policy=="1.2.3"&&x.Accuracy==TimeSpan.FromSeconds(1),"fields");RuntimeTimestampReview.VerifyImprint(x,Signature);Time(x,U(2026,1,1),U(2024,1,1),U(2026,1,1));});
  Case("primary signature tamper, swapped timestamp and wrong imprint",()=>{var x=RuntimeTimestampReview.ParseInfo(valid);Deny(()=>RuntimeTimestampReview.VerifyImprint(x,new byte[]{1,2,3,4,6}));var fake=RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",Accuracy,new byte[32],Sha256));Deny(()=>RuntimeTimestampReview.VerifyImprint(fake,Signature));});
  Case("weak/unknown algorithm and wrong digest length",()=>{Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",Accuracy,Digest(),Policy)));Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",Accuracy,new byte[31],Sha256)));});
  Case("malformed DER trailing, indefinite, noncanonical length and out of bounds",()=>{Deny(()=>RuntimeTimestampReview.ParseInfo(Join(valid,new byte[]{0})));Deny(()=>RuntimeTimestampReview.ParseInfo(new byte[]{0x30,0x80,0,0}));Deny(()=>RuntimeTimestampReview.ParseInfo(new byte[]{0x30,0x81,0}));Deny(()=>RuntimeTimestampReview.ParseInfo(new byte[]{0x30,100,0}));});
  Case("noncanonical time and future timestamp",()=>{Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456.10Z",Accuracy,Digest(),Sha256)));Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456+0000",Accuracy,Digest(),Sha256)));Deny(()=>Time(RuntimeTimestampReview.ParseInfo(valid),U(2025,1,1),U(2024,1,1),U(2026,1,1)));});
  Case("expired-before, issued-after signer and precision overlapping boundary",()=>{var x=RuntimeTimestampReview.ParseInfo(valid);Deny(()=>Time(x,U(2026,1,1),U(2025,1,3),U(2026,1,1)));Deny(()=>Time(x,U(2026,1,1),U(2024,1,1),U(2025,1,1)));Deny(()=>Time(x,U(2026,1,1),U(2024,1,1),x.GenTime));});
  Case("TSA expired or not valid at timestamp",()=>{var x=RuntimeTimestampReview.ParseInfo(valid);Deny(()=>RuntimeTimestampReview.VerifyTime(x,U(2026,1,1),U(2024,1,1),U(2026,1,1),U(2024,1,1),U(2025,12,1)));Deny(()=>RuntimeTimestampReview.VerifyTime(x,U(2026,1,1),U(2024,1,1),U(2026,1,1),U(2025,2,1),U(2027,1,1)));});
  Case("undeclared precision, excessive/zero subsecond precision and unreviewed extensions denied",()=>{Deny(()=>Time(RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",new byte[0],Digest(),Sha256)),U(2026,1,1),U(2024,1,1),U(2026,1,1)));Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",T(0x30,T(0x80,new byte[]{0})),Digest(),Sha256)));Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",Join(Accuracy,T(0xa1,new byte[]{0})),Digest(),Sha256)));});
  byte[] cert={3,4,5}, issuer=T(0x30,T(2,new byte[]{7})),serial={8};
  byte[] certHash=RuntimeTimestampReview.Hash(RuntimeTimestampReview.Sha256Oid,cert);
  Case("ESS v2 certificate DER and issuerSerial synthetic binding",()=>{var ess=T(0x30,T(0x30,T(0x30,T(4,certHash),T(0x30,T(0x30,T(0xa4,issuer)),T(2,serial)))));RuntimeTimestampReview.VerifyEssV2(ess,cert,issuer,serial);Deny(()=>RuntimeTimestampReview.VerifyEssV2(ess,new byte[]{9},issuer,serial));Deny(()=>RuntimeTimestampReview.VerifyEssV2(ess,cert,issuer,new byte[]{9}));Deny(()=>RuntimeTimestampReview.VerifyEssV2(ess,cert,T(0x30),serial));});
  Case("duplicate or missing ESS certificate IDs and weak hash denied",()=>{var id=T(0x30,T(4,certHash));Deny(()=>RuntimeTimestampReview.VerifyEssV2(T(0x30,T(0x30,id,id)),cert,issuer,serial));Deny(()=>RuntimeTimestampReview.VerifyEssV2(T(0x30,T(0x30)),cert,issuer,serial));Deny(()=>RuntimeTimestampReview.VerifyEssV2(T(0x30,T(0x30,T(0x30,T(0x30,Policy),T(4,certHash)))),cert,issuer,serial));});
  Case("artifact role, pin, hash and tamper synthetic negative",()=>{string path=Path.Combine(args[0],"runtime-synthetic.bin");File.WriteAllBytes(path,Signature);using(var locked=File.OpenRead(path)){string file=ReleaseVerification.Digest(locked),pin=new string('a',64);locked.Position=0;RuntimeTimestampReview.VerifyArtifactScope("runtime/node.exe",locked,pin,file,pin);Deny(()=>RuntimeTimestampReview.VerifyArtifactScope("bin/OrcaLive.exe",locked,pin,file,pin));Deny(()=>RuntimeTimestampReview.VerifyArtifactScope("runtime/other.exe",locked,pin,file,pin));Deny(()=>RuntimeTimestampReview.VerifyArtifactScope("runtime/node.exe",locked,pin,file,new string('b',64)));Deny(()=>RuntimeTimestampReview.VerifyArtifactScope("runtime/node.exe",locked,pin,new string('b',64),pin));Deny(()=>RuntimeTimestampReview.VerifyArtifactScope("runtime/node.exe",locked,pin,file,""));}});
  Case("invalid CMS cannot supply timestamp authority",()=>{Deny(()=>RuntimeTimestampReview.VerifyTokenMath(new byte[]{1,2},Signature,new string('a',64),"1.2.3",U(2026,1,1),U(2024,1,1),U(2026,1,1)));});
  Case("runtime mode refuses unavailable current trust/revocation evidence unconditionally",()=>Deny(()=>RuntimeTimestampReview.RequireUnavailable()));
  Case("RFC3161 optional tsa directoryName binds exact selected subject; unsupported name rejects",()=>{
   var subject=T(0x30,T(2,new byte[]{7}));
   var x=RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",Join(Accuracy,T(0xa0,T(0xa4,subject))),Digest(),Sha256));
   RuntimeTimestampReview.VerifyTsaDirectoryName(x,subject);
   Deny(()=>RuntimeTimestampReview.VerifyTsaDirectoryName(x,T(0x30,T(2,new byte[]{8}))));
   Deny(()=>RuntimeTimestampReview.ParseInfo(Info("20250102123456Z",Join(Accuracy,T(0xa0,T(0x82,new byte[]{1}))),Digest(),Sha256)));
  });
  Case("native revocation status synthetic: false, revoked, unknown and stale all deny",()=>{
   var good=new RuntimeWindowsTrustReview.RevStatus{Size=(uint)System.Runtime.InteropServices.Marshal.SizeOf(typeof(RuntimeWindowsTrustReview.RevStatus)),HasFreshness=1,Freshness=120};
   RuntimeWindowsTrustReview.RequireRevStatus(true,good,600);
   Deny(()=>RuntimeWindowsTrustReview.RequireRevStatus(false,good,600));
   var bad=good;bad.Error=0x80092010;Deny(()=>RuntimeWindowsTrustReview.RequireRevStatus(true,bad,600));
   bad=good;bad.Reason=1;Deny(()=>RuntimeWindowsTrustReview.RequireRevStatus(true,bad,600));
   bad=good;bad.HasFreshness=0;Deny(()=>RuntimeWindowsTrustReview.RequireRevStatus(true,bad,600));
   bad=good;bad.Freshness=601;Deny(()=>RuntimeWindowsTrustReview.RequireRevStatus(true,bad,600));
  });
  Case("native chain policy synthetic: even true with error refuses; no trust API invoked",()=>{
   var good=new RuntimeWindowsTrustReview.PolicyStatus{Size=(uint)System.Runtime.InteropServices.Marshal.SizeOf(typeof(RuntimeWindowsTrustReview.PolicyStatus))};
   RuntimeWindowsTrustReview.RequirePolicy(true,good);Deny(()=>RuntimeWindowsTrustReview.RequirePolicy(false,good));good.Error=0x800b0109;Deny(()=>RuntimeWindowsTrustReview.RequirePolicy(true,good));
  });
  Case("direct CRL validity and freshness boundaries synthetic",()=>{
   var now=U(2026,1,1);RuntimeWindowsTrustReview.RequireCrlTimes(now.AddSeconds(-100),now.AddSeconds(100),now,600);
   Deny(()=>RuntimeWindowsTrustReview.RequireCrlTimes(now.AddSeconds(-601),now.AddSeconds(100),now,600));Deny(()=>RuntimeWindowsTrustReview.RequireCrlTimes(now.AddSeconds(-100),now.AddSeconds(-1),now,600));Deny(()=>RuntimeWindowsTrustReview.RequireCrlTimes(now.AddSeconds(1),now.AddSeconds(10),now,600));Deny(()=>RuntimeWindowsTrustReview.RequireCrlTimes(now.AddSeconds(-100),now.AddSeconds(100),now,0));
  });
  Case("missing real chain inputs deny before native API calls",()=>{
   var now=U(2026,1,1);Deny(()=>RuntimeWindowsTrustReview.InspectHistoricalCodeSigner(null,now,now,600));Deny(()=>RuntimeWindowsTrustReview.InspectTsaAtBothTimes(null,now,now,600));
  });
  Console.WriteLine("1.."+n);
 }
}