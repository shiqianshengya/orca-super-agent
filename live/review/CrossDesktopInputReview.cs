using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
namespace OrcaLiveProduct {
 // Actual Windows PowerShell -Serve, original Live kernel mutex, then the same
 // actual new arbiter both ways. Every app target is intentionally empty, so the
 // old path fails before window enumeration or any screen/key/mouse/effect.
 static class CrossDesktopInputReview {
  static int tests,failed;static string runtime,holder;
  [DllImport("user32.dll")]static extern IntPtr GetThreadDesktop(uint id);
  [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")]static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
  [DllImport("user32.dll")]static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool GetUserObjectInformation(IntPtr h,int index,StringBuilder b,uint size,out uint n);
  static int Session {get{using(var self=Process.GetCurrentProcess())return self.SessionId;}}
  static string Name(IntPtr h){uint n;var b=new StringBuilder(256);return h!=IntPtr.Zero&&GetUserObjectInformation(h,2,b,512,out n)?b.ToString():null;}
  static string CurrentDesktop(){
   var h=OpenInputDesktop(0,false,1);Need(h!=IntPtr.Zero,"actual interactive desktop unavailable");
   try{string actual=Name(h),local=Name(GetThreadDesktop(GetCurrentThreadId()));Need(Session>0&&!String.IsNullOrEmpty(actual)&&actual==local,"current input desktop mismatch");return actual;}
   finally{CloseDesktop(h);}
  }
  static void Need(bool value,string why){if(!value)throw new Exception(why);}
  static void Test(string name,Action a){++tests;try{a();Console.WriteLine("ok "+tests+" - "+name);}catch(Exception e){failed++;Console.WriteLine("not ok "+tests+" - "+name+" / "+e.Message);}}
  static string Quote(string s){return "\""+s+"\"";}
  static string PowerShell {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"System32","WindowsPowerShell","v1.0","powershell.exe");}}
  static Process Child(string args){
   var info=new ProcessStartInfo(PowerShell,"-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned "+args){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};
   var p=Process.Start(info);p.ErrorDataReceived+=delegate(object s,DataReceivedEventArgs e){if(!String.IsNullOrWhiteSpace(e.Data))Console.WriteLine("owned PowerShell stderr: "+e.Data);};p.BeginErrorReadLine();return p;
  }
  static string Read(Process p){var t=p.StandardOutput.ReadLineAsync();Need(t.Wait(20000),"actual helper stdout timeout");return t.Result;}
  static void Stop(Process p){
   try{p.StandardInput.Close();}catch{}
   if(!p.WaitForExit(5000)){p.Kill();p.WaitForExit(5000);throw new Exception("only own helper had to stop");}
  }
  static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
  static IDictionary<string,object> Packet(Process p,string tool,bool restore,int id){
   // Empty app is deliberate. Find-OrcaProcess and launch return before any
   // Get-Process/window enumeration, so even the old red cannot access other
   // user windows or execute input.
   p.StandardInput.WriteLine(Json.Serialize(new {tool,restoreWindow=restore,requestId=id,app="",noScreenshot=true}));p.StandardInput.Flush();
   var line=Read(p);Need(line!=null,"no JSON response");var obj=Json.Deserialize<Dictionary<string,object>>(line);
   Need(Convert.ToInt32(obj["requestId"])==id,"actual original request id mismatch");return obj;
  }
  static string Error(IDictionary<string,object> obj){Need(!(bool)obj["ok"]&&obj.ContainsKey("error"),"unexpected effect response for empty target");return Convert.ToString(obj["error"]);}
  static bool IsBusy(string err){return err!=null&&err.IndexOf("desktop_input_busy_or_unavailable",StringComparison.Ordinal)>=0;}
  static bool AppAbsent(string err){return err!=null&&err.IndexOf("appNotFound",StringComparison.Ordinal)>=0;}
  static Process Serve(){var p=Child("-File "+Quote(runtime)+" -Serve");try{var ready=Read(p);Need(ready!=null&&ready.Contains("\"ready\":true"),"actual Windows runtime did not become ready");return p;}catch{try{Stop(p);}finally{p.Dispose();}throw;}}
  static Type Arbiter(){return typeof(WindowInputLease).Assembly.GetType("OrcaLiveProduct.OrcaDesktopInputLease");}
  static IDisposable EnterActual(int session,string desktop){
   var t=Arbiter();Need(t!=null,"actual shared Live arbiter missing");return (IDisposable)t.GetMethod("TryEnterActual",BindingFlags.Public|BindingFlags.Static).Invoke(null,new object[]{session,desktop});
  }
  static bool Current(IDisposable lease){return (bool)lease.GetType().GetMethod("IsCurrent").Invoke(lease,new object[0]);}
  // This synthetic unique desktop key tests actual kernel abandonment WITHOUT
  // poisoning/occupying the real desktop input key or touching any window.
  static string ReviewMutexName(string key){
   using(var sha=System.Security.Cryptography.SHA256.Create())return @"Local\OrcaLive.WindowAction.v1."+BitConverter.ToString(sha.ComputeHash(
    Encoding.UTF8.GetBytes(Session.ToString(System.Globalization.CultureInfo.InvariantCulture)+"\0"+key))).Replace("-","").ToLowerInvariant();
  }
  static int ChildAbandon(string key){
   Need(System.Text.RegularExpressions.Regex.IsMatch(key,@"\AOrcaSharedInputLab_[0-9a-f]{32}\z"),"not our unique test key");
   using(var original=WindowInputLease.TryEnter(Session,key)){Need(original!=null,"synthetic kernel test key unavailable");Environment.Exit(74);return 74;}
  }

  static int Main(string[] args){
   if(args.Length==2&&args[0]=="--abandon")return ChildAbandon(args[1]);
   if(args.Length!=2)return 2;runtime=Path.GetFullPath(args[0]);holder=Path.GetFullPath(args[1]);
   string desktop=CurrentDesktop();
   Test("actual legacy Orca Windows runtime read-only handshake/state remains independent while existing Live mutex held",()=>{
    using(var lease=WindowInputLease.TryEnter(Session,desktop))using(var p=Serve()){
     Need(lease!=null,"actual original same-desktop mutex already held");
     try{
      Need((bool)Packet(p,"handshake",false,1)["ok"],"read-only handshake refused");
      Need(AppAbsent(Error(Packet(p,"get_app_state",false,2))),"pure read unexpectedly takes input mutex");
     }finally{Stop(p);}
    }
   });
   Test("actual same desktop original Live lock prevents all eleven side-effectful Windows runtime paths before target lookup; no input",()=>{
    using(var p=Serve()){
     try{
      using(var lease=WindowInputLease.TryEnter(Session,desktop)){
       Need(lease!=null,"actual original mutex unavailable");int admitted=0,denied=0,id=10;
       foreach(var tool in new[]{"click","perform_secondary_action","scroll","drag","type_text","press_key","hotkey","paste_text","set_value","launch_app","get_app_state"}){
        string err=Error(Packet(p,tool,tool=="get_app_state",id++));
        if(IsBusy(err))denied++;else if(AppAbsent(err))admitted++;else throw new Exception("unexpected actual harmless target error");
       }
       Console.WriteLine("actual contention denied="+denied+" before target lookup; reached empty-app validation="+admitted+"; actual input=0");
       Need(denied==11&&admitted==0,"legacy action entered while original Live owns kernel reservation");
      }
      Need(AppAbsent(Error(Packet(p,"click",false,100))),"clean release did not restore original invalid-target validation");
     }finally{Stop(p);}
    }
   });
   Test("actual native Windows runtime's live arbiter holder excludes new Live provider, only exact real desktop, no reentry or post-retirement gate",()=>{
    using(var p=Child("-File "+Quote(holder)+" "+Quote(runtime))){
     try{
      string held=Read(p);Need(held=="held","actual native arbiter holder missing/denied: "+held);
      using(var occupied=EnterActual(Session,desktop))Need(occupied==null,"Live actual provider admitted while native holds same real desktop");
      p.StandardInput.WriteLine("release");p.StandardInput.Flush();
      Need(Read(p)=="released-refused-stale","actual native owner cleanup or stale effect refusal");
      Need(p.WaitForExit(5000)&&p.ExitCode==0,"native original holder not cleanly exited");
     }finally{if(!p.HasExited)Stop(p);}
    }
    using(var foreign=EnterActual(Session,desktop+"-foreign"))Need(foreign==null,"other desktop identity admitted from current desktop");
    var lease=EnterActual(Session,desktop);Need(lease!=null&&Current(lease),"real Live actual admission unavailable after clean release");
    using(var duplicate=EnterActual(Session,desktop))Need(duplicate==null,"same thread reentrant input");
    lease.Dispose();Need(!Current(lease),"retired original Live action gate revived");
   });
   Test("actual OS abandoned isolated fixture key poisons this process and cannot grant real desktop admission",()=>{
    string key="OrcaSharedInputLab_"+Guid.NewGuid().ToString("N");
    using(var keeper=new System.Threading.Mutex(false,ReviewMutexName(key)))using(var child=Process.Start(new ProcessStartInfo(
      Assembly.GetExecutingAssembly().Location,"--abandon "+key){UseShellExecute=false,CreateNoWindow=true})){
     if(!child.WaitForExit(5000)){child.Kill();child.WaitForExit(5000);throw new Exception("own isolated crash child timeout");}
     Need(child.ExitCode==74,"own real crash child did not abandon the kernel lock");
     var acquire=Arbiter().GetMethod("Acquire",BindingFlags.NonPublic|BindingFlags.Static);
     Need(acquire!=null,"actual shared kernel acquire path missing");
     // Review-only reflection on the distinct synthetic key: the abandoned
     // kernel mutex is observed before real-desktop matching. No input is possible.
     Need(acquire.Invoke(null,new object[]{Session,key,GetCurrentThreadId()})==null,"actual abandoned object granted an effect lease");
     using(var refused=EnterActual(Session,desktop))Need(refused==null,"abandoned old execution revived actual local provider");
    }
   });

   Console.WriteLine("1.."+tests);Console.WriteLine("pass="+(tests-failed)+" fail="+failed);return failed==0?0:1;
  }
 }
}