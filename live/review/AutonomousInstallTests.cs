using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using System.Globalization;
using System.Threading;
namespace OrcaLiveProduct {
 // No screen, mouse, model, network or real registration. These tests stage actual frozen
 // module bytes and an explicitly unsigned OWNED test image in the three PE slots.
 static class AutonomousInstallTests {
  const string Header="ORCA-INSTALL-AUTONOMOUS/2";
  static readonly string[] Paths={"agent/agent.mjs",
   "agent/common-epoch.mjs",
   "agent/delivery.mjs",
   "agent/formal-host.mjs",
   "agent/formal-inputs.json",
   "agent/formal-model-authorization.mjs",
   "agent/formal-ports.cjs",
   "agent/handshake.cjs",
   "agent/inputs.json",
   "agent/local-mailbox.mjs",
   "agent/native-policy.cjs",
   "agent/ports.cjs",
   "agent/presentation.mjs",
   "agent/research.mjs",
   "agent/scope.mjs",
   "agent/store.mjs",
   "agent/supervisor.mjs",
   "agent/transport/original-owned-pipe.mjs",
    "agent/window-authority.mjs",
   "agent/windows.mjs",
   "agent/worker-client.mjs",
   "agent/worker-link.mjs",
   "bin/CaptureHost.exe",
   "bin/OrcaLive.exe",
   "contract/core/dist/policy-decisions.mjs",
   "contract/core/dist/worker-boundary.mjs",
   "contract/core/dist/worker-report.mjs",
   "contract/dist/capture-contract.mjs",
   "coordinator.mjs",
   "runtime/node.exe"};
  static readonly BindingFlags StaticPrivate=BindingFlags.NonPublic|BindingFlags.Static,InstancePrivate=BindingFlags.NonPublic|BindingFlags.Instance;
  static int n,fail;static string root,source,exe;
  static void Need(bool b,string why){if(!b)throw new Exception(why);}
  static void Test(string name,Action a){++n;try{a();Console.WriteLine("ok "+n+" - "+name);}catch(Exception e){fail++;Console.WriteLine("not ok "+n+" - "+name+" / "+(e.InnerException??e).GetType().Name+": "+(e.InnerException??e).Message);}}
  static void Deny(Action a){bool rejected=false;try{a();}catch{rejected=true;}Need(rejected,"expected refusal");}
  static byte[] Bytes(string s){return new UTF8Encoding(false,true).GetBytes(s);}
  static string Absolute(string r,string p){return Path.Combine(r,p.Replace('/',Path.DirectorySeparatorChar));}
  static List<ReleaseEntry> Parse(byte[] body){
   var m=typeof(ReleaseVerification).GetMethod("ParseAutonomous",StaticPrivate);
   if(m==null){Console.WriteLine("old version has only observation parser; autonomous contract missing");return ReleaseVerification.Parse(body,Paths);}
   return (List<ReleaseEntry>)m.Invoke(null,new object[]{body});
  }
  static PinnedInventory Open(string folder,List<ReleaseEntry> entries){
   var m=typeof(ReleaseVerification).GetMethod("VerifyAutonomousInventoryReview",StaticPrivate);
   Need(m!=null,"actual autonomous held inventory entry absent");
   return (PinnedInventory)m.Invoke(null,new object[]{folder,entries});
  }
  static object Observe(OwnedProcess child){var m=typeof(OwnedProcess).GetMethod("CurrentOriginalIdentity",InstancePrivate);Need(m!=null,"original kernel process/pipe evidence method absent");return m.Invoke(child,new object[0]);}
  static bool Current(OwnedProcess child,object witness){var m=typeof(OwnedProcess).GetMethod("IsOriginalIdentityCurrent",InstancePrivate);Need(m!=null,"original identity recheck absent");return (bool)m.Invoke(child,new[]{witness});}
  static object Field(object value,string name){var f=value.GetType().GetField(name,BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic);Need(f!=null,"identity field absent: "+name);return f.GetValue(value);}
  static string Stage(){
   string d=Path.Combine(root,"exact-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(d);
   foreach(var rel in Paths){
    string dst=Absolute(d,rel);Directory.CreateDirectory(Path.GetDirectoryName(dst));
    string src=rel.EndsWith(".exe",StringComparison.Ordinal)?exe:rel.StartsWith("agent/",StringComparison.Ordinal)?Absolute(source,"work/"+rel):Absolute(source,rel);
    File.Copy(src,dst,false);
   }
   File.WriteAllBytes(Absolute(d,ReleaseVerification.ManifestName),Manifest(d,Paths,Header));
   File.WriteAllText(Absolute(d,ReleaseVerification.SignatureName),"deliberately invalid unsigned test proof",new UTF8Encoding(false));
   return d;
  }
  static byte[] Manifest(string d,IEnumerable<string> names,string header){
   var lines=new List<string>{header};
   foreach(var rel in names.OrderBy(s=>s,StringComparer.Ordinal)){
    using(var f=File.OpenRead(Absolute(d,rel)))lines.Add(rel+"\t"+ReleaseVerification.Digest(f)+"\t"+f.Length.ToString(CultureInfo.InvariantCulture));
   }
   return Bytes(String.Join("\n",lines)+"\n");
  }
  static OwnedProcess Child(string path){
   string sha;using(var f=File.OpenRead(path))sha=ReleaseVerification.Digest(f);
   return new OwnedProcess(new PinnedFile(path,sha,false),new[]{"--identity-probe"},Path.GetDirectoryName(path));
  }
  static string Line(OwnedProcess p){var read=p.Output.ReadLineAsync();Need(read.Wait(3000),"original owned pipe timeout");return read.Result;}
  static void Echo(OwnedProcess p){string challenge=Guid.NewGuid().ToString("N");p.Input.WriteLine(challenge);Need(Line(p)=="echo\t"+challenge,"actual original inherited pipe echo");}
  static void Locked(string file){Deny(()=>{using(var write=File.Open(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){};});}
  static int ChildMain(){
   using(var p=Process.GetCurrentProcess())Console.WriteLine("ready\t"+p.Id+"\t"+p.StartTime.ToUniversalTime().ToFileTimeUtc()+"\t"+p.SessionId);
   string line;while((line=Console.ReadLine())!=null){if(line=="hold"){Console.WriteLine("holding");Thread.Sleep(1800);}else Console.WriteLine("echo\t"+line);}
   return 0;
  }
  static int Main(string[] args){
   if(args.Length==1&&args[0]=="--identity-probe")return ChildMain();
   if(args.Length!=2)return 2;root=Path.GetFullPath(args[0]);source=Path.GetFullPath(args[1]);exe=Assembly.GetExecutingAssembly().Location;Directory.CreateDirectory(root);
   string d=Stage(),mf=Absolute(d,ReleaseVerification.ManifestName);byte[] body=File.ReadAllBytes(mf);
   Test("actual 30-file versioned autonomous manifest and exact held nonproduction inventory",()=>{
    var entries=Parse(body);Need(entries.Select(e=>e.Path).SequenceEqual(Paths),"actual closure mismatch");
    using(var inv=Open(d,entries)){
     Need(inv.Identity==null,"fixture must never possess signer identity");
     foreach(var r in Paths){Need(inv.Get(r).Length>0,"actual file not held");Locked(Absolute(d,r));}
     Locked(mf);Locked(Absolute(d,ReleaseVerification.SignatureName));
    }
   });
   Test("exact finite closure rejects every omitted file, wrong header, case, extra local intake, duplicate, malformed path and old observation profile",()=>{
    Parse(body);string text=Encoding.UTF8.GetString(body);
    foreach(var missing in Paths)Deny(()=>Parse(Manifest(d,Paths.Where(p=>p!=missing),Header)));
    var lines=text.Split('\n');foreach(var modified in new[]{text.Replace(Header,"ORCA-INSTALL/1"),text.Replace(Header,"ORCA-INSTALL-AUTONOMOUS/1"),text.Replace("agent/agent.mjs","Agent/agent.mjs"),text.Replace("agent/agent.mjs","../agent.mjs"),text.Replace("agent/agent.mjs","agent/intake.mjs"),text.Replace("agent/agent.mjs","agent/agent.mjs:stream"),text.Replace("\n","\r\n"),text.Replace(lines[1],lines[1]+"\n"+lines[1]),text.Replace(lines[1],lines[1].Replace(lines[1].Split('\t')[1],new string('A',64))),"\ufeff"+text})Deny(()=>Parse(Bytes(modified)));
    Deny(()=>ReleaseVerification.Parse(body,ReleaseVerification.Required));
    Need(ReleaseVerification.Required.Length==8,"old observation profile changed");
    Need(ReleaseVerification.Parse(Manifest(d,ReleaseVerification.Required,"ORCA-INSTALL/1"),ReleaseVerification.Required).Count==8,"old observation parser changed");
   });
   Test("physical unsigned inventory denies unexpected local intake, actual bytes mismatch and wrong manifest profile",()=>{
    var entries=Parse(body);string extra=Absolute(d,"agent/intake.mjs");File.Copy(Absolute(source,"work/agent/intake.mjs"),extra,false);Deny(()=>Open(d,entries));File.Delete(extra);
    string changed=Absolute(d,"agent/scope.mjs");byte[] original=File.ReadAllBytes(changed);File.AppendAllText(changed,"// changed physical bytes");Deny(()=>Open(d,entries));File.WriteAllBytes(changed,original);
    File.WriteAllBytes(mf,Manifest(d,ReleaseVerification.Required,"ORCA-INSTALL/1"));Deny(()=>Open(d,entries));File.WriteAllBytes(mf,body);
    using(var inv=Open(d,entries)){Need(inv.Identity==null,"not signed");}
   });
   Test("fixture cannot become production, no Authenticode/runtime signer or host registration",()=>{
    var entries=Parse(body);
    using(var lifetime=new VerifiedInstallLifetime(d,Open(d,entries))){
     Deny(()=>lifetime.RequireProductHost());Deny(()=>lifetime.RequireReleaseIdentity());
    }
    var method=typeof(VerifiedInstallLifetime).GetMethod("VerifyProtectedAutonomousPackage",StaticPrivate);Need(method!=null,"actual protected autonomous verifier entry absent");
    Deny(()=>method.Invoke(null,new object[]{d,Absolute(d,"bin/OrcaLive.exe")}));
    Need(ReleaseVerification.ProductSignerCount==0&&ReleaseVerification.RuntimeSignerCount==0,"original signer uncertainty changed");
   });
   Test("real original suspended-created kernel handle, process birth, session, executable and own inherited pipe identity",()=>{
    using(var child=Child(exe)){
     string[] ready=Line(child).Split('\t');Need(ready.Length==4&&ready[0]=="ready","actual child ready");Echo(child);
     object witness=Observe(child);Need(witness!=null&&Current(child,witness),"original process identity unavailable");
     Need(Convert.ToUInt32(Field(witness,"Pid"))==UInt32.Parse(ready[1]),"kernel PID");
     Need(Convert.ToInt64(Field(witness,"CreationFileTime"))==Int64.Parse(ready[2]),"kernel birth");
     Need(Convert.ToUInt32(Field(witness,"SessionId"))==UInt32.Parse(ready[3]),"kernel session");
     Need(String.Equals((string)Field(witness,"ImagePath"),Path.GetFullPath(exe),StringComparison.OrdinalIgnoreCase),"exact image path");
     using(var file=File.OpenRead(exe))Need((string)Field(witness,"ImageSHA256")==ReleaseVerification.Digest(file),"held file SHA");
     Need(((string)Field(witness,"FileIdentity")).Length>=48,"disk file ID missing");
     Need(ReleaseVerification.IsSHA256((string)Field(witness,"ConnectionId")),"owned pair correlation");
     Locked(exe);Need(child.Stop(),"real process exit");Need(Observe(child)==null&&!Current(child,witness),"retired process identity revived");
    }
   });
   Test("distinct actual same-byte child file/connection cannot substitute; closed endpoint retires witness while original still alive",()=>{
    string other=Path.Combine(root,"copy-"+Guid.NewGuid().ToString("N")+".exe");File.Copy(exe,other,false);
    using(var a=Child(exe))using(var b=Child(other)){
     Need(Line(a).StartsWith("ready\t")&&Line(b).StartsWith("ready\t"),"actual child start");Echo(a);Echo(b);
     var aa=Observe(a);var bb=Observe(b);Need(aa!=null&&bb!=null,"original identities absent");
     Need((string)Field(aa,"ImageSHA256")== (string)Field(bb,"ImageSHA256"),"same bytes fixture");
     Need((string)Field(aa,"FileIdentity")!= (string)Field(bb,"FileIdentity"),"distinct physical images");
     Need((string)Field(aa,"ConnectionId")!= (string)Field(bb,"ConnectionId"),"distinct pipe correlation");
     Need(!Current(a,bb)&&!Current(b,aa)&&Current(a,aa)&&Current(b,bb),"foreign process accepted or invalidated valid original");
     a.Input.WriteLine("hold");Need(Line(a)=="holding"&&a.IsAlive,"actual child hold");
     a.Input.BaseStream.Close();Need(a.IsAlive,"process still alive while original parent endpoint closed");
     Need(Observe(a)==null&&!Current(a,aa),"closed original endpoint evidence revived");
     Need(Current(b,bb),"other child unaffected");Need(b.Stop(),"other actual child stop");
    }
   });
   Test("actual exact 30 inventory and both metadata leases survive retirement until original owned child confirmed exit",()=>{
    var entries=Parse(body);string childImage=Absolute(d,"bin/CaptureHost.exe");string sha;
    using(var f=File.OpenRead(childImage))sha=ReleaseVerification.Digest(f);
    var actualLifetime=new VerifiedInstallLifetime(d,Open(d,entries));
    try{
     using(var child=new OwnedProcess(new PinnedFile(childImage,sha,false),new[]{"--identity-probe"},d,null,actualLifetime.RetainForChild("bin/CaptureHost.exe"))){
      Need(Line(child).StartsWith("ready\t"),"actual unsigned owned test child");Echo(child);
      var witness=Observe(child);Need(witness!=null&&Current(child,witness),"owned child identity");
      actualLifetime.Dispose();Deny(()=>actualLifetime.RetainForChild("bin/CaptureHost.exe"));
      foreach(var r in Paths)Locked(Absolute(d,r));Locked(mf);Locked(Absolute(d,ReleaseVerification.SignatureName));
      Need(child.Stop(),"original kernel exit confirmation");child.Dispose();
      Need(!Current(child,witness),"original identity retired");
     }
     foreach(var r in Paths.Concat(new[]{ReleaseVerification.ManifestName,ReleaseVerification.SignatureName})){
      using(var w=File.Open(Absolute(d,r),FileMode.Open,FileAccess.Write,FileShare.ReadWrite))Need(w.CanWrite,"expected original dependency lock released after exit");
     }
    }finally{actualLifetime.Dispose();}
    var production=typeof(ReleaseVerification).GetMethod("VerifyProductionAutonomous",StaticPrivate);Need(production!=null,"actual signed profile entry unavailable");
    bool originalSignerRefused=false;try{production.Invoke(null,new object[]{d,Absolute(d,"runtime/node.exe")});}
    catch(TargetInvocationException e){originalSignerRefused=e.InnerException!=null&&e.InnerException.Message.Contains("no approved release or runtime signer");}
    Need(originalSignerRefused,"new profile must stop at unchanged empty production allowlists");
   });

   Console.WriteLine("1.."+n);Console.WriteLine("pass="+(n-fail)+" fail="+fail);return fail==0?0:1;
  }
 }
}