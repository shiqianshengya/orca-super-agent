using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.Pkcs;
using OrcaLiveProduct;
using W=OrcaLiveProduct.RuntimeWindowsTrustReview;

static class RuntimeCrlDirectReviewTests {
 static int n;
 static void Need(bool b,string m){if(!b)throw new Exception(m);}
 static void Case(string name,Action a){a();Console.WriteLine("ok "+(++n)+" - "+name);}
 static void Deny(Action a){try{a();}catch(InvalidDataException){return;}throw new Exception("expected specific refusal");}
 static void CryptoDeny(Action a){try{a();}catch(InvalidDataException){return;}catch(CryptographicException){return;}throw new Exception("expected cryptographic refusal");}
 sealed class NativeFixture:IDisposable {
  readonly List<IntPtr> allocations=new List<IntPtr>();
  IntPtr Alloc(int size){var p=Marshal.AllocHGlobal(size);allocations.Add(p);return p;}
  internal IntPtr Array<T>(params T[] items) where T:struct {int size=Marshal.SizeOf(typeof(T));IntPtr p=Alloc(size*items.Length);for(int i=0;i<items.Length;i++)Marshal.StructureToPtr(items[i],IntPtr.Add(p,i*size),false);return p;}
  internal W.Blob Blob(byte[] bytes){IntPtr p=Alloc(bytes.Length);Marshal.Copy(bytes,0,p,bytes.Length);return new W.Blob{Bytes=(uint)bytes.Length,Data=p};}
  internal readonly byte[] Ski={1,2,3,4};
  internal W.CertExtension Ext(string oid,int critical=0,byte[] raw=null){
   if(raw==null){
    if(oid=="2.5.29.20")raw=new byte[]{2,1,1};
    else if(oid=="2.5.29.35")raw=new byte[]{0x30,6,0x80,4,1,2,3,4};
    else if(oid=="2.5.29.21")raw=new byte[]{10,1,1};
    else if(oid=="2.5.29.24")raw=new byte[]{0x18,15}.Concat(System.Text.Encoding.ASCII.GetBytes("20250102000000Z")).ToArray();
    else raw=new byte[]{5,0};
   }
   byte[] bytes=System.Text.Encoding.ASCII.GetBytes(oid+"\0");IntPtr p=Alloc(bytes.Length);Marshal.Copy(bytes,0,p,bytes.Length);return new W.CertExtension{Oid=p,Critical=critical,Value=Blob(raw)};
  }
  internal void Scope(W.CrlInfo info){W.RequireDirectCrlScope(info,Ski);}
  internal W.CrlInfo Crl(W.CertExtension[] crl,W.CertExtension[] entry,bool includeRequired=true){
   var list=crl.ToList();if(includeRequired){if(!list.Any(e=>Marshal.PtrToStringAnsi(e.Oid)=="2.5.29.20"))list.Add(Ext("2.5.29.20"));if(!list.Any(e=>Marshal.PtrToStringAnsi(e.Oid)=="2.5.29.35"))list.Add(Ext("2.5.29.35"));}crl=list.ToArray();
   var result=new W.CrlInfo{Version=1,ExtensionCount=(uint)crl.Length,Extensions=crl.Length>0?Array(crl):IntPtr.Zero};
   if(entry!=null){var one=new W.CrlEntry{Serial=Blob(new byte[]{1}),ExtensionCount=(uint)entry.Length,Extensions=entry.Length>0?Array(entry):IntPtr.Zero};result.EntryCount=1;result.Entries=Array(one);}
   return result;
  }
  public void Dispose(){foreach(var p in allocations)Marshal.FreeHGlobal(p);}
 }
 static void Main(string[] args){
  Need(args.Length==1,"synthetic fixture directory required");
  using(var f=new NativeFixture()){
   Case("unscoped complete direct CRL synthetic allowed structural facts",()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.20"),f.Ext("2.5.29.35")},new[]{f.Ext("2.5.29.21"),f.Ext("2.5.29.24")})));
   Case("issuingDistributionPoint denied regardless of critical flag/value",()=>{Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.28")},null)));Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.28",1)},null)));});
   Case("certificateIssuer entry denied; unreviewed misplaced extension denied",()=>{Deny(()=>f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.29")})));Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.29")},null)));});
   Case("delta indicator and freshestCRL denied",()=>{Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.27")},null)));Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.46")},null)));});
   Case("unknown critical/noncritical, duplicate and misplaced entry extensions denied",()=>{Deny(()=>f.Scope(f.Crl(new[]{f.Ext("1.2.3",1)},null)));Deny(()=>f.Scope(f.Crl(new[]{f.Ext("1.2.3")},null)));Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.20"),f.Ext("2.5.29.20")},null)));Deny(()=>f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.20")})));});
   Case("invalid native bounds denied before array access",()=>{Deny(()=>f.Scope(new W.CrlInfo{Version=1,EntryCount=1}));Deny(()=>f.Scope(new W.CrlInfo{Version=1,ExtensionCount=1}));Deny(()=>f.Scope(new W.CrlInfo{Version=2}));Deny(()=>f.Scope(new W.CrlInfo{Version=1,EntryCount=250001,Entries=new IntPtr(1)}));Deny(()=>f.Scope(new W.CrlInfo{Version=1,ExtensionCount=65,Extensions=new IntPtr(1)}));});
   Case("returned delta, delta entry, revoked entry and absent base all denied",()=>{var x=new W.CrlUse{Size=(uint)Marshal.SizeOf(typeof(W.CrlUse)),Base=new IntPtr(1)};W.RequireDirectCrlUse(x);var bad=x;bad.Delta=new IntPtr(2);Deny(()=>W.RequireDirectCrlUse(bad));bad=x;bad.DeltaEntry=1;Deny(()=>W.RequireDirectCrlUse(bad));bad=x;bad.Entry=new IntPtr(2);Deny(()=>W.RequireDirectCrlUse(bad));bad=x;bad.Base=IntPtr.Zero;Deny(()=>W.RequireDirectCrlUse(bad));});
   Case("CRLNumber RFC5280 INTEGER validates canonical zero/high bit/20 octets and rejects NULL/negative/oversize/trailing",()=>{
    foreach(byte[] ok in new[]{new byte[]{2,1,0},new byte[]{2,2,0,128},new byte[]{2,20,1}.Concat(new byte[19]).ToArray()})f.Scope(f.Crl(new[]{f.Ext("2.5.29.20",0,ok)},null));
    foreach(byte[] bad in new[]{new byte[]{5,0},new byte[]{2,0},new byte[]{2,1,128},new byte[]{2,2,0,1},new byte[]{2,1,1,0},new byte[]{2,0x81,1,1},new byte[]{2,21,1}.Concat(new byte[20]).ToArray()})Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.20",0,bad)},null)));
   });
   Case("authorityKeyIdentifier requires exact primitive keyIdentifier bound to issuer SKI; absent/other forms/duplicate/trailing denied",()=>{
    f.Scope(f.Crl(new[]{f.Ext("2.5.29.35",0,new byte[]{0x30,6,0x80,4,1,2,3,4})},null));
    foreach(byte[] bad in new[]{new byte[]{5,0},new byte[]{0x30,0},new byte[]{0x30,6,0x80,4,1,2,3,9},new byte[]{0x30,6,0xa0,4,1,2,3,4},new byte[]{0x30,3,0x81,1,1},new byte[]{0x30,6,0x80,1,1,0x80,1,2},new byte[]{0x30,6,0x80,4,1,2,3,4,0}})Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.35",0,bad)},null)));
    Deny(()=>W.RequireDirectCrlScope(f.Crl(new W.CertExtension[0],null),new byte[]{9}));
    Deny(()=>W.RequireDirectCrlScope(f.Crl(new W.CertExtension[0],null),null));
   });
   Case("complete CRL requires both mandatory noncritical number and AKI, v2 version",()=>{
    Deny(()=>f.Scope(f.Crl(new W.CertExtension[0],null,false)));
    Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.20")},null,false)));
    Deny(()=>f.Scope(f.Crl(new[]{f.Ext("2.5.29.35")},null,false)));
    var v=f.Crl(new W.CertExtension[0],null);v.Version=0;Deny(()=>f.Scope(v));
   });
   Case("reasonCode only defined ENUMERATED values; complete CRL rejects reserved 7/delta-only 8 and malformed encodings",()=>{
    foreach(byte r in new byte[]{0,1,2,3,4,5,6,9,10})f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.21",0,new byte[]{10,1,r})}));
    foreach(byte[] bad in new[]{new byte[]{5,0},new byte[]{10,1,7},new byte[]{10,1,8},new byte[]{10,1,11},new byte[]{10,1,255},new byte[]{2,1,1},new byte[]{10,2,0,1},new byte[]{10,1,1,0}})Deny(()=>f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.21",0,bad)})));
   });
   Case("invalidityDate exact valid GeneralizedTime UTC seconds; malformed calendar/offset/fraction/trailing denied",()=>{
    f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.24")}));
    foreach(string value in new[]{"20250230000000Z","20250102000060Z","20250102000000+0000","20250102000000.1Z","20250102000000z","2025010200000AZ"}){var raw=System.Text.Encoding.ASCII.GetBytes(value);Deny(()=>f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.24",0,new byte[]{0x18,(byte)raw.Length}.Concat(raw).ToArray())})));}
    foreach(byte[] bad in new[]{new byte[]{5,0},new byte[]{0x17,1,0},new byte[]{0x18,15}.Concat(System.Text.Encoding.ASCII.GetBytes("20250102000000Z")).Concat(new byte[]{0}).ToArray()})Deny(()=>f.Scope(f.Crl(new W.CertExtension[0],new[]{f.Ext("2.5.29.24",0,bad)})));
   });
  }
  // Pure mathematical synthetic token only: private key never on disk, no trust store.
  byte[] token=File.ReadAllBytes(Path.Combine(args[0],"token.der")),sig=File.ReadAllBytes(Path.Combine(args[0],"primary-signature.bin"));
  string pin=File.ReadAllText(Path.Combine(args[0],"synthetic-pin.txt")).Trim();
  DateTime now=new DateTime(2025,1,3,0,0,0,DateTimeKind.Utc),start=new DateTime(2025,1,1,0,0,0,DateTimeKind.Utc),end=new DateTime(2025,2,1,0,0,0,DateTimeKind.Utc);
  string policy="1.2.3.4.5";
  Case("complete VerifyTokenMath path valid isolated ephemeral synthetic TSA identity (not trust)",()=>{
   var info=RuntimeTimestampReview.VerifyTokenMath(token,sig,pin,policy,now,start,end);
   Need(info.Policy==policy&&info.Accuracy==TimeSpan.FromSeconds(1)&&info.GenTime==new DateTime(2025,1,2,0,0,0,DateTimeKind.Utc),"unexpected verified fields");
  });
  Case("synthetic valid CMS wrong TSA pin, wrong policy and changed primary signature denied",()=>{
   CryptoDeny(()=>RuntimeTimestampReview.VerifyTokenMath(token,sig,new string('0',64),policy,now,start,end));
   CryptoDeny(()=>RuntimeTimestampReview.VerifyTokenMath(token,sig,pin,"1.2.3.9",now,start,end));
   byte[] changed=(byte[])sig.Clone();changed[0]^=1;CryptoDeny(()=>RuntimeTimestampReview.VerifyTokenMath(token,changed,pin,policy,now,start,end));
  });
  Case("synthetic CMS signature tamper and future/out-of-period denied",()=>{
   byte[] damaged=(byte[])token.Clone();damaged[damaged.Length-1]^=1;CryptoDeny(()=>RuntimeTimestampReview.VerifyTokenMath(damaged,sig,pin,policy,now,start,end));
   CryptoDeny(()=>RuntimeTimestampReview.VerifyTokenMath(token,sig,pin,policy,start,start,end));
   CryptoDeny(()=>RuntimeTimestampReview.VerifyTokenMath(token,sig,pin,policy,now,now,end));
  });
  Case("synthetic valid token never authorizes actual runtime; real acceptance stays unavailable",()=>Deny(()=>RuntimeTimestampReview.RequireUnavailable()));
  Console.WriteLine("1.."+n);
 }
}