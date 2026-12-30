using System;
using System.IO;
using System.Linq;
using System.Globalization;
using System.Collections.Generic;
namespace OrcaLiveProduct {
 static class ReleaseDraftClosureReview {
  static void Need(bool condition,string reason){if(!condition)throw new Exception(reason);}
  static void Deny(Action f,string why){bool denied=false;try{f();}catch{denied=true;}Need(denied,why);}
  static int Main(string[] args){try{
   if(args.Length!=2)return 2;string root=Path.GetFullPath(args[0]),draft=args[1];var lines=File.ReadAllLines(draft);
   Need(lines.Length>8&&lines[0]=="ORCA-DRAFT/1 - UNSIGNED - NOT INSTALLABLE","wrong unsigned draft header");
   Need(lines.Count(x=>x.StartsWith("SCOPE: OBSERVATION-ONLY payload; paths come from compiled ReleaseVerification.Required",StringComparison.Ordinal))==1,"missing explicitly observation-only draft scope");
   Need(lines.Count(x=>x.StartsWith("FORMAL AGENT CLOSURE: UNDEFINED - not a complete product",StringComparison.Ordinal))==1,"missing complete-product block");
   var payload=lines.Where(x=>x.Contains("\t")).Select(x=>x.Split('\t')).ToArray();
   Need(payload.Select(x=>x[0]).SequenceEqual(ReleaseVerification.Required),"draft payload paths differ from actual compiled verifier's required list");
   foreach(var entry in payload){
    var p=Path.Combine(root,entry[0].Replace('/',Path.DirectorySeparatorChar));
    if(!File.Exists(p)){Need(entry.Length==2&&entry[1]=="MISSING - exact observation artifact not packaged","missing artifact represented as available");continue;}
    using(var f=new FileStream(p,FileMode.Open,FileAccess.Read,FileShare.Read)){Need(entry.Length==3&&entry[1]==ReleaseVerification.Digest(f)&&entry[2]==f.Length.ToString(CultureInfo.InvariantCulture),"draft payload digest/size mismatch");}
   }
   Need(!File.Exists(Path.Combine(root,ReleaseVerification.ManifestName))&&!File.Exists(Path.Combine(root,ReleaseVerification.SignatureName)),"draft generated formal files");
   Deny(()=>ReleaseVerification.Parse(File.ReadAllBytes(draft),ReleaseVerification.Required),"review draft parsed as signed release manifest");
   Deny(()=>ReleaseVerification.VerifyProduction(root,Path.Combine(root,"runtime","node.exe")),"draft accepted as verified production");
   Console.WriteLine("PASS actual compiled verifier and draft have identical ordered 8 observation-only payload rows; formal Agent closure is undefined; no signed release manifest or production acceptance.");
   return 0;
  }catch(Exception e){Console.WriteLine("RED "+e);return 4;}}
 }
}
