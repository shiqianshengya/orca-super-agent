using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
namespace OrcaLiveProduct {
 static class ReleaseMetadataLifetimeReview {
  static void Check(bool b,string m){if(!b)throw new Exception(m);}
  static readonly string[] Names={"bin/fixture.exe","runtime/dependency.fixture"};
  static string Fixture(string parent,string fake){
   string root=Path.Combine(parent,"metadata-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(Path.Combine(root,"bin"));Directory.CreateDirectory(Path.Combine(root,"runtime"));
   File.Copy(fake,Path.Combine(root,"bin","fixture.exe"));File.WriteAllText(Path.Combine(root,"runtime","dependency.fixture"),"fixture payload");
   var lines=new List<string>{"ORCA-INSTALL/1"};foreach(var n in Names){using(var f=File.OpenRead(Path.Combine(root,n.Replace('/',Path.DirectorySeparatorChar))))lines.Add(n+"\t"+ReleaseVerification.Digest(f)+"\t"+f.Length.ToString(CultureInfo.InvariantCulture));}
   File.WriteAllBytes(Path.Combine(root,ReleaseVerification.ManifestName),new UTF8Encoding(false).GetBytes(String.Join("\n",lines)+"\n"));
   File.WriteAllText(Path.Combine(root,ReleaseVerification.SignatureName),"explicit invalid review CMS: not a production signature",new UTF8Encoding(false));return root;
  }
  static List<ReleaseEntry> Entries(string root){return ReleaseVerification.Parse(File.ReadAllBytes(Path.Combine(root,ReleaseVerification.ManifestName)),Names);}
  static bool CanWrite(string root,string name){try{using(var f=new FileStream(Path.Combine(root,name),FileMode.Open,FileAccess.Write,FileShare.ReadWrite))return f.CanWrite;}catch(IOException){return false;}}
  static void RequireLocked(string root,string stage){foreach(var m in new[]{ReleaseVerification.ManifestName,ReleaseVerification.SignatureName})Check(!CanWrite(root,m),stage+" original "+m+" was writable");}
  static void RequireReleased(string root){foreach(var m in new[]{ReleaseVerification.ManifestName,ReleaseVerification.SignatureName})Check(CanWrite(root,m),"metadata lock not released after original confirmed exit: "+m);}
  static void Deny(Action action,string why){bool refused=false;try{action();}catch{refused=true;}Check(refused,why);}
  static void LockLifetime(string parent,string fake){
   string root=Fixture(parent,fake);var lifetime=new VerifiedInstallLifetime(root,ReleaseVerification.VerifyInventory(root,Entries(root),false));
   string exe=Path.Combine(root,"bin","fixture.exe"),sha=lifetime.Artifact("bin/fixture.exe").Hash,token=new string('a',32);long deadline=NativeClock.Now()+5000;
   OwnedProcess child=null;
   try{
    child=new OwnedProcess(new PinnedFile(exe,sha,false),new[]{"--pick",token,deadline.ToString(CultureInfo.InvariantCulture)},root,null,lifetime.RetainForChild("bin/fixture.exe"));
    child.Input.WriteLine("START\t"+token+"\t"+deadline.ToString(CultureInfo.InvariantCulture));
    Check(child.Output.ReadLine().Contains("picking")&&child.Output.ReadLine().Contains("selected"),"actual owned child fixture unavailable");
    RequireLocked(root,"active verifier/actual child");lifetime.Dispose();
    RequireLocked(root,"retired parent while original child still alive");
    Check(child.Stop(),"original process handle unconfirmed");child.Dispose();child=null;
    RequireReleased(root);
    Console.WriteLine("PASS exact manifest/signature deny actual writes while original verifier and real child live; retained through owner retirement; released only after original process HANDLE confirmation. Invalid CMS fixture only.");
   }finally{if(child!=null){child.Stop();child.Dispose();}lifetime.Dispose();}
  }
  static void Mismatch(string parent,string fake){
   string root=Fixture(parent,fake);var earlier=Entries(root);string manifest=Path.Combine(root,ReleaseVerification.ManifestName);
   var body=File.ReadAllText(manifest);body=body.Replace(earlier[0].Hash,new string('0',64));File.WriteAllBytes(manifest,new UTF8Encoding(false).GetBytes(body));
   Deny(()=>{using(var inv=ReleaseVerification.VerifyInventory(root,earlier,false)){} },"old parsed entries accepted despite mutable original metadata mismatch");
   RequireReleased(root);Console.WriteLine("PASS current held manifest must agree with originally parsed entries; mismatch rejected; no leaked metadata lock");
  }
  static void Unconfirmed(string parent,string fake){
   string root=Fixture(parent,fake);var lifetime=new VerifiedInstallLifetime(root,ReleaseVerification.VerifyInventory(root,Entries(root),false));var lease=lifetime.RetainForChild("bin/fixture.exe");
   try{var unknown=new UnconfirmedExitException(null,lease);lifetime.Dispose();Check(unknown.DependencyHold.Active,"lost original dependency hold");RequireLocked(root,"synthetic unresolved original owner lifecycle");Deny(()=>lifetime.RequireProductHost(),"fixture promoted to production");}
   finally{lease.Dispose();lifetime.Dispose();}
   RequireReleased(root);Console.WriteLine("PASS synthetic unresolved child retains both metadata locks and fixture cannot produce real host authority; explicit fixture cleanup released");
  }
  static void Identity(string parent,string fake){
   string root=Fixture(parent,fake);var inv=ReleaseVerification.VerifyInventory(root,Entries(root),false);
   using(var lifetime=new VerifiedInstallLifetime(root,inv)){
    Check(inv.Identity==null,"fixture manufactured signed identity");
    Deny(()=>lifetime.RequireReleaseIdentity(),"fixture returned production package identity");
    Deny(()=>lifetime.RequireProductHost(),"fixture activated production host");
    Deny(()=>ReleaseVerification.VerifyProduction(root,Path.Combine(root,"runtime","node.exe")),"empty production signers accepted");
   }
   RequireReleased(root);Console.WriteLine("PASS exact-byte fixture has no production identity; protected release and host gate remain closed");
  }
  static int Main(string[] args){try{if(args.Length!=3)return 2;if(args[0]=="lock")LockLifetime(args[1],args[2]);else if(args[0]=="mismatch")Mismatch(args[1],args[2]);else if(args[0]=="unknown")Unconfirmed(args[1],args[2]);else if(args[0]=="identity")Identity(args[1],args[2]);else return 2;return 0;}catch(Exception e){Console.WriteLine("RED "+e);return 4;}}
 }
}
