using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;using System.Globalization;
namespace OrcaLiveProduct{
 static class TrustTests {
  static int n;static string parent;
  static void Need(bool b,string why){if(!b)throw new Exception(why);}
  static void Test(string name,Action run){run();Console.WriteLine("ok "+(++n)+" - "+name);}
  static void Deny(Action a){bool rejected=false;try{a();}catch{rejected=true;}Need(rejected,"expected refusal");}
  static byte[] Bytes(string s){return new UTF8Encoding(false,true).GetBytes(s);}
  static readonly string[] fixturePaths={"bin/main.fixture","runtime/local.fixture"};
  static string NewFixture(){var p=Path.Combine(parent,"trust-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(p);Directory.CreateDirectory(Path.Combine(p,"bin"));Directory.CreateDirectory(Path.Combine(p,"runtime"));foreach(var rel in fixturePaths)File.WriteAllText(Path.Combine(p,rel.Replace('/','\\')),"only synthetic fixture "+rel,new UTF8Encoding(false));
   File.WriteAllBytes(Path.Combine(p,ReleaseVerification.ManifestName),Manifest(p));File.WriteAllText(Path.Combine(p,ReleaseVerification.SignatureName),"deliberately invalid synthetic signature",new UTF8Encoding(false));return p;}
  static byte[] Manifest(string root){
   var lines=new List<string>{"ORCA-INSTALL/1"};foreach(var rel in fixturePaths.OrderBy(s=>s,StringComparer.Ordinal)){string path=Path.Combine(root,rel.Replace('/','\\'));using(var f=File.OpenRead(path)){lines.Add(rel+"\t"+ReleaseVerification.Digest(f)+"\t"+f.Length.ToString(System.Globalization.CultureInfo.InvariantCulture));}}return Bytes(String.Join("\n",lines)+"\n");
  }
  static List<ReleaseEntry> Entries(string root){return ReleaseVerification.Parse(File.ReadAllBytes(Path.Combine(root,ReleaseVerification.ManifestName)),fixturePaths);}
  static ReleaseVerification.SelectedTrustFacts Good(string pin){
   return new ReleaseVerification.SelectedTrustFacts{HasState=true,HasChain=true,StrongPublicKey=true,SelectedSignerPin=pin,DigestOid="2.16.840.1.101.3.4.2.1",SignatureOid="1.2.840.113549.1.1.11"};
  }
  static Tuple<string,VerifiedInstallLifetime> LifetimeFixture(string fake){
   string root=Path.Combine(parent,"lease-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);Directory.CreateDirectory(Path.Combine(root,"bin"));Directory.CreateDirectory(Path.Combine(root,"runtime"));
   var exe=Path.Combine(root,"bin","fixture.exe");File.Copy(fake,exe);File.WriteAllText(Path.Combine(root,"runtime","dependency.fixture"),"test dependency bytes");
   var names=new[]{"bin/fixture.exe","runtime/dependency.fixture"};var lines=new List<string>{"ORCA-INSTALL/1"};
   foreach(var rel in names){string path=Path.Combine(root,rel.Replace('/',Path.DirectorySeparatorChar));using(var st=File.OpenRead(path)){lines.Add(rel+"\t"+ReleaseVerification.Digest(st)+"\t"+st.Length.ToString(CultureInfo.InvariantCulture));}}
   byte[] m=Bytes(String.Join("\n",lines)+"\n");File.WriteAllBytes(Path.Combine(root,ReleaseVerification.ManifestName),m);File.WriteAllText(Path.Combine(root,ReleaseVerification.SignatureName),"synthetic inventory only");
   return Tuple.Create(root,new VerifiedInstallLifetime(root,ReleaseVerification.VerifyInventory(root,ReleaseVerification.Parse(m,names),false)));
  }
  // This is an explicitly unsigned review artifact, not a signer/installer.
  // Required is the actual compiled verification policy's observation-only list.
  static int WriteObservationDraft(string folder){
   string root=Path.GetFullPath(folder).TrimEnd('\\');if(root.Length<=3||!Path.IsPathRooted(root)||(File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)throw new IOException("draft root invalid or reparse point");
   var required=ReleaseVerification.Required;
   if(required.Length!=8||required.Distinct(StringComparer.OrdinalIgnoreCase).Count()!=required.Length||!required.SequenceEqual(required.OrderBy(x=>x,StringComparer.Ordinal))||!required.All(ReleaseVerification.Relative))throw new InvalidDataException("observation inventory changed; review actual release contract");
   var lines=new List<string>{"ORCA-DRAFT/1 - UNSIGNED - NOT INSTALLABLE","SCOPE: OBSERVATION-ONLY payload; paths come from compiled ReleaseVerification.Required","FORMAL AGENT CLOSURE: UNDEFINED - not a complete product; no production agent entry, independently enrolled Owner Main or production host"};
   foreach(string rel in required){
    string p=root;bool present=true;foreach(var segment in rel.Split('/')){p=Path.Combine(p,segment);try{var attrs=File.GetAttributes(p);if((attrs&FileAttributes.ReparsePoint)!=0)throw new IOException("reparse draft dependency");}catch(FileNotFoundException){present=false;break;}catch(DirectoryNotFoundException){present=false;break;}}
    if(present){using(var stream=new FileStream(p,FileMode.Open,FileAccess.Read,FileShare.Read))lines.Add(rel+"\t"+ReleaseVerification.Digest(stream)+"\t"+stream.Length.ToString(CultureInfo.InvariantCulture));}
    else lines.Add(rel+"\tMISSING - exact observation artifact not packaged");
   }
   lines.Add("Product signer allowlist: "+(ReleaseVerification.ProductSignerCount==0?"EMPTY":ReleaseVerification.ProductSignerCount.ToString(CultureInfo.InvariantCulture)+" configured; NOT acceptance"));
   lines.Add("Runtime signer allowlist: "+(ReleaseVerification.RuntimeSignerCount==0?"EMPTY":ReleaseVerification.RuntimeSignerCount.ToString(CultureInfo.InvariantCulture)+" configured; NOT acceptance"));
   lines.Add("No signing, release.manifest, release.manifest.p7s, installation, unique authenticated host registration or complete Agent acceptance is produced by this draft.");
   var evidence=Path.Combine(root,"evidence");Directory.CreateDirectory(evidence);if((File.GetAttributes(evidence)&FileAttributes.ReparsePoint)!=0)throw new IOException("draft evidence reparse point");
   var output=Path.Combine(evidence,"unsigned-install-draft.tsv");try{if((File.GetAttributes(output)&FileAttributes.ReparsePoint)!=0)throw new IOException("draft output reparse point");}catch(FileNotFoundException){}
   File.WriteAllLines(output,lines,new UTF8Encoding(false));foreach(var line in lines)Console.WriteLine(line);return 0;
  }
  static int Main(string[] args){
   if(args.Length==2&&args[0]=="--write-observation-draft")return WriteObservationDraft(args[1]);
   if(args.Length!=2)return 2;parent=Path.GetFullPath(args[0]);
   Test("Exact canonical manifest and held read-only file handles",()=>{string p=NewFixture();using(var inv=ReleaseVerification.VerifyInventory(p,Entries(p),false)){Need(inv.Get("bin/main.fixture").Length>0,"fixture");Deny(()=>{using(var write=File.Open(Path.Combine(p,"bin/main.fixture"),FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){} });}});
   Test("Changed file byte or length rejects",()=>{string p=NewFixture();File.AppendAllText(Path.Combine(p,"bin/main.fixture"),"change");Deny(()=>ReleaseVerification.VerifyInventory(p,Entries(p),false));});
   Test("Unexpected runtime dependency rejects",()=>{string p=NewFixture();File.WriteAllText(Path.Combine(p,"runtime/undeclared.fixture"),"extra");Deny(()=>ReleaseVerification.VerifyInventory(p,Entries(p),false));});
   Test("Missing required deployment path rejects",()=>{string p=NewFixture();var b=Manifest(p);Deny(()=>ReleaseVerification.Parse(b,ReleaseVerification.Required));});
   Test("Forged, traversal, absolute, alternate stream, duplicate, wrong sort and ambiguous bytes reject",()=>{string p=NewFixture();var original=Encoding.UTF8.GetString(Manifest(p));var lines=original.Split('\n');foreach(var x in new[]{original.Replace("bin/main.fixture","../main.fixture"),original.Replace("bin/main.fixture","C:/main.fixture"),original.Replace("bin/main.fixture","bin/main.fixture:stream"),original.Replace("bin/main.fixture","bin//main.fixture"),original.Replace("bin/main.fixture","Bin/main.fixture."),original.Replace("runtime/local.fixture","BIN/main.fixture"),"ORCA-INSTALL/1\n"+lines[2]+"\n"+lines[1]+"\n","\ufeff"+original,original.Replace("\n","\r\n"),original.Replace("bin/main.fixture","bin/main.fixture\0")})Deny(()=>ReleaseVerification.Parse(Bytes(x),fixturePaths));});
   Test("Artifact identity comes from matched locked inventory; fixture cannot become production",()=>{
    var fixture=LifetimeFixture(args[1]);var lifetime=fixture.Item2;string root=fixture.Item1;
    using(lifetime){
     var artifact=lifetime.Artifact("runtime/dependency.fixture");
     string exact=Path.Combine(root,"runtime","dependency.fixture");
     Need(artifact.Path==exact,"wrong manifest artifact path");using(var stream=File.OpenRead(exact)){Need(artifact.Hash==ReleaseVerification.Digest(stream),"wrong checked manifest hash");}
     Deny(()=>lifetime.Artifact("../runtime/dependency.fixture"));Deny(()=>lifetime.Artifact("runtime/unlisted.exe"));
     Deny(()=>lifetime.RequireProductHost());
     Deny(()=>lifetime.RequireProductionArtifact("bin/fixture.exe",Path.Combine(root,"bin","fixture.exe"),lifetime.Artifact("bin/fixture.exe").Hash));
     Deny(()=>VerifiedInstallLifetime.VerifyProtectedPackage(root,Path.Combine(root,"bin","fixture.exe")));
    }
   });
   Test("No product signer: detached verifier stops without certificate operation",()=>{string p=NewFixture();Deny(()=>ReleaseVerification.VerifyDetachedManifest(Manifest(p),new byte[]{1},new string[0]));});
   Test("Invalid CMS rejected without real certificate, trust root or network",()=>{string p=NewFixture();Deny(()=>ReleaseVerification.VerifyDetachedManifest(Manifest(p),Bytes("not a CMS signature"),new[]{new string('0',64)}));});
   Test("Unsigned candidate with missing authorized runtime/signer cannot pass release verifier",()=>{string p=NewFixture();Deny(()=>ReleaseVerification.VerifyProduction(p,Path.Combine(p,"runtime/local.fixture")));});
   Test("Synthetic facts policy: actual selected signer, exact single index, strong algorithm and chain only",()=>{string pin=new string('a',64);ReleaseVerification.VerifySelectedFacts(Good(pin),new[]{pin});
    Action<ReleaseVerification.SelectedTrustFacts>[] changes={v=>v.SelectedSignerPin=new string('b',64),v=>v.HasState=false,v=>v.HasChain=false,v=>v.VerifiedIndex=1,v=>v.SecondarySignatures=1,v=>v.ExtraSigner=true,v=>v.CounterSigners=1,v=>v.UnsignedAttributes=1,v=>v.SignerError=1,v=>v.ChainError=1,v=>v.CertificateError=1,v=>v.RevokedReason=1,v=>v.TestCertificate=true,v=>v.StrongPublicKey=false,v=>v.DigestOid="1.2.840.113549.2.5",v=>v.SignatureOid="1.2.840.113549.1.1.10"};
    foreach(var change in changes){var facts=Good(pin);change(facts);Deny(()=>ReleaseVerification.VerifySelectedFacts(facts,new[]{pin}));}
   });
   Test("Verified dependency locks survive verifier owner disposal and actual synthetic child until original HANDLE confirmed",()=>{
    var fixture=LifetimeFixture(args[1]);string root=fixture.Item1,exe=Path.Combine(root,"bin","fixture.exe"),dep=Path.Combine(root,"runtime","dependency.fixture");
    var lifetime=fixture.Item2;string sha;using(var f=File.OpenRead(exe))sha=ReleaseVerification.Digest(f);string token=new string('a',32);long deadline=NativeClock.Now()+5000;
    using(lifetime)using(var child=new OwnedProcess(new PinnedFile(exe,sha,false),new[]{"--pick",token,deadline.ToString(CultureInfo.InvariantCulture)},root,null,lifetime.RetainForChild("bin/fixture.exe"))){
     child.Input.WriteLine("START\t"+token+"\t"+deadline);Need(child.Output.ReadLine().Contains("picking")&&child.Output.ReadLine().Contains("selected"),"test child");
     lifetime.Dispose();Deny(()=>lifetime.RetainForChild("bin/fixture.exe"));Deny(()=>{using(var write=File.Open(dep,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){}});
     Need(child.Stop(),"actual old handle not exited");child.Dispose();
     using(var write=File.Open(dep,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){Need(write.CanWrite,"released dependency lock after verified exit");}
    }
   });
   Test("Retired installation cannot launch a previously retained unused child lease",()=>{
    var fixture=LifetimeFixture(args[1]);var root=fixture.Item1;var lifetime=fixture.Item2;var exe=Path.Combine(root,"bin","fixture.exe");
    string sha;using(var f=File.OpenRead(exe))sha=ReleaseVerification.Digest(f);
    var hold=lifetime.RetainForChild("bin/fixture.exe");lifetime.Dispose();OwnedProcess unexpected=null;bool denied=false;
    bool resumed=false;Deny(()=>hold.CommitLaunch(()=>resumed=true));Need(!resumed,"retired owner resumed a suspended child");
    try{
     try{unexpected=new OwnedProcess(new PinnedFile(exe,sha,false),new[]{"--pick",new string('a',32),(NativeClock.Now()+5000).ToString(CultureInfo.InvariantCulture)},root,null,hold);}
     catch(InvalidOperationException){denied=true;}
     Need(denied,"retired owner allowed a new child instruction to run");
    } finally {if(unexpected!=null){unexpected.Stop();unexpected.Dispose();}hold.Dispose();lifetime.Dispose();}
   });
   Test("An already owned child dependency lease cannot be reused or release the first child locks",()=>{
    var fixture=LifetimeFixture(args[1]);var root=fixture.Item1;var lifetime=fixture.Item2;var exe=Path.Combine(root,"bin","fixture.exe");
    string sha;using(var f=File.OpenRead(exe))sha=ReleaseVerification.Digest(f);var hold=lifetime.RetainForChild("bin/fixture.exe");
    OwnedProcess first=null,second=null;bool denied=false;
    string[] childArgs={"--pick",new string('a',32),(NativeClock.Now()+5000).ToString(CultureInfo.InvariantCulture)};
    try{
     first=new OwnedProcess(new PinnedFile(exe,sha,false),childArgs,root,null,hold);
     try{second=new OwnedProcess(new PinnedFile(exe,sha,false),childArgs,root,null,hold);}catch(InvalidOperationException){denied=true;}
     Need(denied,"one dependency lease admitted a second owned child");
     lifetime.Dispose();Need(hold.Active,"rejected duplicate disposed the first child's lease");string dep=Path.Combine(root,"runtime","dependency.fixture");
     Deny(()=>{using(var write=File.Open(dep,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){}});
    }finally{if(second!=null){second.Stop();second.Dispose();}if(first!=null){first.Stop();first.Dispose();}hold.Dispose();lifetime.Dispose();}
   });
   Test("Synthetic unconfirmed exit evidence retains its dependency lease after owner retirement",()=>{var fixture=LifetimeFixture(args[1]);var lifetime=fixture.Item2;string dep=Path.Combine(fixture.Item1,"runtime","dependency.fixture");
    var hold=lifetime.RetainForChild("bin/fixture.exe");var unresolved=new UnconfirmedExitException(null,hold);lifetime.Dispose();Need(unresolved.DependencyHold.Active,"unknown lease missing");
    Deny(()=>{using(var write=File.Open(dep,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){}});
    // This is a synthetic hold, not a real unconfirmed child. Test removes the fixture hold explicitly.
    unresolved.DependencyHold.Dispose();using(var writable=File.Open(dep,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){Need(writable.CanWrite,"fixture release");}
   });
   Console.WriteLine("1.."+n);return 0;
  }
 }
}
