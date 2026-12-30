using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Security.Cryptography;
using System.Reflection;
using System.Threading.Tasks;
namespace OrcaLiveProduct {
 static class OriginalPipeReview {
  static string node,script,root,nativeScript,nativeRoot,nativeLoader;static int total,fail;
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
  static void Need(bool v,string why){if(!v)throw new Exception(why);}
  static void Test(string name,Action test){total++;try{test();Console.WriteLine("ok "+total+" - "+name);}catch(Exception ex){fail++;Console.WriteLine("not ok "+total+" - "+name+" / "+ex.GetType().Name+": "+ex.Message);}}
  static string Sha(string p){using(var stream=File.OpenRead(p))using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
  static Dictionary<string,object> Dict(object v){return (Dictionary<string,object>)v;}
  static Dictionary<string,object> Load(string path){return Dict(Json.DeserializeObject(File.ReadAllText(path)));}
  static OwnedProcess Spawn(string mode,string path,string variant="normal"){return new OwnedProcess(new PinnedFile(node,Sha(node),false),new[]{script,mode,path,variant},root);}
  static OwnedProcess Native(string mode,string path,string variant="normal"){return new OwnedProcess(new PinnedFile(node,Sha(node),false),new[]{"--experimental-loader",nativeLoader,nativeScript,mode,path,variant,nativeRoot},root);}
  static string NativeTool(string mode,string path,string variant="normal"){using(var c=Native(mode,path,variant)){string value=Line(c);Need(c.Stop(),"native utility exit");return value;}}
  static string Line(OwnedProcess child){var t=child.Output.ReadLineAsync();Need(t.Wait(8000)&&t.Result!=null,"fixture utility did not finish");return t.Result;}
  static string Tool(string mode,string path,string variant="normal"){using(var c=Spawn(mode,path,variant)){string s=Line(c);Need(c.Stop(),"fixture utility did not exit");return s;}}
  static string New(string name){string path=Path.Combine(root,name);Need(Tool("setup",path).Contains("independently prepared"),"fixture preparation");return path;}
  static Dictionary<string,object> Inspect(string path){return Dict(Json.DeserializeObject(Tool("inspect",path)));}
  static void Count(string path,int count){Need(Convert.ToInt32(Inspect(path)["count"])==count,"actual inbox count not "+count);}
  static OriginalOwnedPipeSession Bind(OwnedProcess c,string path,Func<bool> current,string scope=null){var f=Load(Path.Combine(path,"fixture.json"));return OriginalOwnedPipeSession.Open(c,scope??(string)f["scope"],(string)f["epochSHA256"],current);}
  static byte[] Wire(string path,string op){return File.ReadAllBytes(Path.Combine(path,op+".json"));}
  static Dictionary<string,object> Reply(byte[] b){Need(b!=null,"unexpected unknown reply");return Dict(Json.DeserializeObject(Encoding.UTF8.GetString(b)));}
  static string Applied(byte[] b){var r=Reply(b);var proof=Dict(r["proof"]);Need((string)proof["state"]=="applied"&&(bool)Dict(r["result"])["delivered"],"physical local receipt not applied");return (string)proof["receiptId"];}
  static void Stop(OwnedProcess c){Need(c.Stop(),"original process exit not confirmed");}
  static void Replay(OwnedProcess c,OriginalOwnedPipeSession link,byte[] body){
   // Test-only reflection of this self-owned ephemeral channel. Replay the
   // previously valid authenticated frame sequence. No secret is printed.
   var flags=BindingFlags.Instance|BindingFlags.NonPublic;
   var key=(byte[])typeof(OriginalOwnedPipeSession).GetField("key",flags).GetValue(link);
   var session=(string)typeof(OriginalOwnedPipeSession).GetField("session",flags).GetValue(link);
   const string protocol="orca-live-owned-pipe/1";var payload=Convert.ToBase64String(body);var seq="1";string tag;
   using(var h=new HMACSHA256(key))tag=BitConverter.ToString(h.ComputeHash(Encoding.ASCII.GetBytes(String.Join("|",new[]{protocol,session,"req",seq,payload})))).Replace("-","").ToLowerInvariant();
   c.Input.Write(protocol+"|req|"+seq+"|"+payload+"|"+tag+"\n");c.Input.Flush();
  }
  static void WithdrawIntent(){
   string p=New("exact-intent-withdrawal");using(var c=Spawn("child",p,"withdraw-after-precheck"))using(var link=Bind(c,p,()=>true)){
    Need(link!=null,"actual original challenge");Need(link.Exchange(Wire(p,"mutate"))==null&&!link.IsCurrent,"once true per-intent grant wrongly reused after withdrawal");Stop(c);
   }Count(p,0);
  }
  static void Expiry(){
   string p=Path.Combine(root,"held-clock");Need(Tool("setup",p,"short").Contains("independently prepared"),"short original epoch setup");
   using(var c=Spawn("child",p,"held-clock"))using(var link=Bind(c,p,()=>true)){
    Need(link!=null,"actual short credential handshake");System.Threading.Thread.Sleep(4000);
    Need(link.Exchange(Wire(p,"mutate"))==null&&!link.IsCurrent,"held wall clock extended original monotonic deadline");Stop(c);
   }Count(p,0);
  }
  static int Main(string[] args){
   if(args.Length!=3&&args.Length!=4&&args.Length!=6&&args.Length!=7)return 2;node=Path.GetFullPath(args[0]);script=Path.GetFullPath(args[1]);root=Path.GetFullPath(args[2]);Directory.CreateDirectory(root);
   if(args.Length==4){if(args[3]=="withdraw-only")Test("independent per-intent grant withdrawal after first validation denied at actual SQLite receive",WithdrawIntent);else Test("original expiry cannot revive under held process wall clock",Expiry);Console.WriteLine("1.."+total);Console.WriteLine("pass="+(total-fail)+" fail="+fail);return fail==0?0:1;}
   if(args.Length>=6){nativeScript=Path.GetFullPath(args[3]);nativeRoot=Path.GetFullPath(args[4]);nativeLoader=new Uri(Path.GetFullPath(args[5])).AbsoluteUri;}
   if(args.Length!=7){
   Test("same owned process private challenge; original SQLite receipt and status, exact persisted row",()=>{
    string p=New("positive");string receipt;
    using(var c=Spawn("child",p))using(var link=Bind(c,p,()=>true)){
     Need(link!=null&&link.IsCurrent,"original two-way proof");receipt=Applied(link.Exchange(Wire(p,"mutate")));Need(Applied(link.Exchange(Wire(p,"status")))==receipt,"exact original receipt mismatch");
     Need(Bind(c,p,()=>true)==null,"same physical child rebind allowed");Stop(c);
    }Count(p,1);
   });
   Test("different scope and child challenge integrity denied, same child not rebound",()=>{
    string p=New("scope");using(var c=Spawn("child",p)){Need(Bind(c,p,()=>true,new string('0',64))==null,"foreign scope accepted");Need(Bind(c,p,()=>true)==null,"scope failure revived");Stop(c);}Count(p,0);
    string q=New("challenge");using(var c=Spawn("child",q,"bad-challenge")){Need(Bind(c,q,()=>true)==null,"bad challenge accepted");Need(Bind(c,q,()=>true)==null,"bad challenge revived");Stop(c);}Count(q,0);
   });
   Test("valid original pipe possession without independent intent authorization cannot write SQLite",()=>{
    string p=New("denied");using(var c=Spawn("child",p,"deny"))using(var link=Bind(c,p,()=>true)){Need(link!=null,"challenge should prove transport");Need(link.Exchange(Wire(p,"mutate"))==null&&!link.IsCurrent,"missing authority treated as grant");Need(Bind(c,p,()=>true)==null,"retired session revived");Stop(c);}Count(p,0);
   });
   Test("original actual commit then physical child exits without response; separate new status recovers one receipt",()=>{
    string p=New("lost");using(var c=Spawn("child",p,"lost"))using(var link=Bind(c,p,()=>true)){Need(link!=null,"loss fixture handshake");Need(link.Exchange(Wire(p,"mutate"))==null&&!link.IsCurrent,"lost response falsely returned");Need(link.Exchange(Wire(p,"mutate"))==null,"old connection resent");Stop(c);}
    Count(p,1);using(var c=Spawn("child",p))using(var link=Bind(c,p,()=>true)){Need(link!=null,"new independently bound status connection");Applied(link.Exchange(Wire(p,"status")));Stop(c);}Count(p,1);
   });
   foreach(string role in new[]{"owner","transport"})Test("actual common "+role+" SQLite retirement after two-way challenge prohibits original receive",()=>{
    string p=New("retire-"+role);using(var c=Spawn("child",p))using(var link=Bind(c,p,()=>true)){Need(link!=null,"original handshake");Need(Tool("retire",p,role)=="retired "+role,"actual retirement");Need(link.Exchange(Wire(p,"mutate"))==null&&!link.IsCurrent,"retired epoch forwarded");Stop(c);}Count(p,0);
   });
   Test("valid MAC replay of old exact frame sequence rejected; durable original receipt count stays one",()=>{
    string p=New("replay");using(var c=Spawn("child",p))using(var link=Bind(c,p,()=>true)){Need(link!=null,"initial challenge");byte[] body=Wire(p,"mutate");Applied(link.Exchange(body));Replay(c,link,body);Need(link.Exchange(Wire(p,"status"))==null&&!link.IsCurrent,"sequence replay not retired");Stop(c);}Count(p,1);
   });
   Test("parent independent revocation after handshake permanently retires connection",()=>{
    bool active=true;string p=New("parent");using(var c=Spawn("child",p))using(var link=Bind(c,p,()=>active)){Need(link!=null,"original challenge");active=false;Need(link.Exchange(Wire(p,"mutate"))==null,"missing independent parent authorization");active=true;Need(!link.IsCurrent&&Bind(c,p,()=>true)==null,"original authority revived");Stop(c);}Count(p,0);
   });
   Test("independent per-intent grant withdrawal after first validation denied at actual SQLite receive",WithdrawIntent);
   Test("original expiry cannot revive under held process wall clock",Expiry);
   }
   if(nativeScript!=null){
    Test("actual f638 independently prepared native original SQLite accepted/taken/ack read through exact owned pipe stays diagnostic unknown",()=>{
     string p=Path.Combine(root,"native");Need(NativeTool("setup",p).Contains("without owner enrollment"),"native exact pre-enrollment fixture");
     using(var c=Native("child",p,"initial"))using(var link=Bind(c,p,()=>true)){
      Need(link!=null,"native live original challenge");var diagnostic=Reply(link.Exchange(Wire(p,"observe")));
      // Native proof remains diagnostic and unknown even under still current
      // original owner. Do not demand facts from a retired native registration.
      Need(diagnostic.ContainsKey("native")&&(string)diagnostic["state"]=="unknown"&&(string)diagnostic["native"]=="local-terminal-mail-diagnostic"&&(bool)diagnostic["accepted"]&&(bool)diagnostic["taken"]&&(bool)diagnostic["explicitAck"],"native live original diagnostic facts unavailable/not unknown");
      Need((string)diagnostic["messageId"]==(string)Load(Path.Combine(p,"actual-native-facts.json"))["messageId"],"native original message identity");
      link.Dispose();Stop(c); // original stdin EOF -> actual independently bound owner's close, not simulated retirement.
     }
     var own=Dict(Json.DeserializeObject(NativeTool("inspect",p)));var counts=(object[])own["counts"];Need(counts.Length==3&&Convert.ToInt32(counts[0])==1&&Convert.ToInt32(counts[1])==1&&Convert.ToInt32(counts[2])==1,"native original persisted exactly one of each fact");
     Need(Convert.ToInt32(Dict(own["epoch"])["owner_retired"])==1,"original owner close did not commit retirement");
     using(var c=Native("child",p))using(var link=Bind(c,p,()=>true)){
      Need(link!=null,"new physical challenge shouldn't create a grant");var diagnostic=Reply(link.Exchange(Wire(p,"observe")));Need(diagnostic.Count==1&&(string)diagnostic["state"]=="unknown","native retired current observations must remain unknown");
      Need(link.Exchange(Wire(p,"foreign"))==null&&!link.IsCurrent,"foreign native operation read");Stop(c);
     }
    });
   }
   Console.WriteLine("1.."+total);Console.WriteLine("pass="+(total-fail)+" fail="+fail);return fail==0?0:1;
  }
 }
}
