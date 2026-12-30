using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace OrcaLiveProduct {
  static class WindowInputFenceReview {
    static void Check(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
    static string Dir{get{return AppDomain.CurrentDomain.BaseDirectory;}}
    static int Session{get{using(var p=Process.GetCurrentProcess())return p.SessionId;}}
    static string MutexName(int session,string desktop){
      using(var sha=SHA256.Create())return @"Local\OrcaLive.WindowAction.v1."+BitConverter.ToString(sha.ComputeHash(
        Encoding.UTF8.GetBytes(session.ToString(System.Globalization.CultureInfo.InvariantCulture)+"\0"+desktop))).Replace("-","").ToLowerInvariant();
    }
    static int Hold(string mode,string target){
      Check(Regex.IsMatch(target,@"\AOrcaLiveMouseLab_[0-9a-f]{32}\z"),"not a test desktop key");
      using(var owned=WindowInputLease.TryEnter(Session,target)){
        if(owned==null)return 3;
        File.WriteAllText(Path.Combine(Dir,target+".ready"),Process.GetCurrentProcess().Id.ToString());
        long start=NativeClock.Now();
        while(!File.Exists(Path.Combine(Dir,target+".release"))&&NativeClock.Now()-start<10000)Thread.Sleep(25);
        if(mode=="abandon"){Environment.Exit(74);return 74;}
        return File.Exists(Path.Combine(Dir,target+".release"))?0:6;
      }
    }
    static void WaitReady(string target,Process child){
      long start=NativeClock.Now();
      while(!File.Exists(Path.Combine(Dir,target+".ready"))&&!child.HasExited&&NativeClock.Now()-start<8000)Thread.Sleep(25);
      Check(File.Exists(Path.Combine(Dir,target+".ready"))&&!child.HasExited,"isolated holder did not acquire");
    }
    static void VerifyCrossProcess(string mode){
      string target="OrcaLiveMouseLab_"+Guid.NewGuid().ToString("N");
      string other="OrcaLiveMouseLab_"+Guid.NewGuid().ToString("N");
      using(var keeper=new Mutex(false,MutexName(Session,target)))
      using(var child=Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName,
        "--hold "+mode+" "+target){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Dir})){
        try{
          WaitReady(target,child);
          using(var concurrent=WindowInputLease.TryEnter(Session,target))Check(concurrent==null,"same desktop concurrently admitted");
          using(var disjoint=WindowInputLease.TryEnter(Session,other))Check(disjoint!=null,"disjoint desktop unnecessarily blocked");
        }finally{File.WriteAllText(Path.Combine(Dir,target+".release"),"release");}
        Check(child.WaitForExit(12000),"own holder did not exit");
        Check(child.ExitCode==(mode=="abandon"?74:0),"unexpected holder exit");
        if(mode=="abandon"){
          using(var abandoned=WindowInputLease.TryEnter(Session,target))Check(abandoned==null,"abandoned mutex granted new work");
          Console.WriteLine("abandoned original OS mutex refused; durable authority must still reconcile original operation");
        }else{
          using(var after=WindowInputLease.TryEnter(Session,target))Check(after!=null,"confirmed lock release unavailable");
          Console.WriteLine("real independent Windows processes contend on the same session/desktop mutex; disjoint key unaffected");
        }
      }
    }
    static void Permit(){
      var p=new WindowPermit{Operation="toy-original",Scope=new string('a',64),Fingerprint=new string('b',64),
        Window=new IntPtr(100),Pid=101,ThreadId=102,ProcessCreationFileTime=133000000000000000,
        Session=Session,ExecutableSHA256=new string('c',64),ClassName="ToyClass",Desktop="ToyDesk",
        Element="ToyButton",RuntimeId=new[]{42,1},Tool="click",VerifyElement="ToyResult",
        VerifyRuntimeId=new[]{42,2},ExpectedSHA256=new string('d',64),UntilTick=100,UntilUtcMs=200};
      var exact=p.Snapshot();Check(p.Same(exact),"initial exact snapshot mismatch");
      var changes=new Action<WindowPermit>[]{x=>x.Operation="other",x=>x.Scope=new string('e',64),x=>x.Fingerprint=new string('f',64),
        x=>x.Window=new IntPtr(103),x=>x.Pid++,x=>x.ThreadId++,x=>x.ProcessCreationFileTime++,x=>x.Session++,
        x=>x.ExecutableSHA256=new string('f',64),x=>x.ClassName="Other",x=>x.Desktop="Other",x=>x.Element="Other",
        x=>x.RuntimeId[1]++,x=>x.Tool="set_value",x=>x.Value="other",x=>x.VerifyElement="Other",
        x=>x.VerifyRuntimeId[1]++,x=>x.ExpectedSHA256=new string('f',64),x=>x.UntilTick++,x=>x.UntilUtcMs++};
      foreach(var change in changes){var candidate=p.Snapshot();change(candidate);Check(!exact.Same(candidate),"changed original permit was accepted");}
      int pairs=0;
      for(int i=0;i<changes.Length;i++)for(int j=i+1;j<changes.Length;j++){
        var candidate=p.Snapshot();changes[i](candidate);changes[j](candidate);
        Check(!exact.Same(candidate),"combined original permit changes were accepted");pairs++;
      }
      Check(p.Same(exact),"changed test clone altered original");
      Console.WriteLine("20 original grant fields independently rebound and rejected");
      Console.WriteLine("finite original WindowPermit pairwise combinations="+pairs+" all rejected; exact unchanged");
    }
    static int Main(string[] args){
      try{
        if(args.Length==3&&args[0]=="--hold")return Hold(args[1],args[2]);
        Check(args.Length==0&&Session>0,"interactive session identity unavailable for test mutex");
        Permit();VerifyCrossProcess("release");VerifyCrossProcess("abandon");
        Console.WriteLine("semantic permit/OS exclusion tests pass; no physical mouse/keyboard or authority registration");
        return 0;
      }catch(Exception e){Console.Error.WriteLine(e);return 4;}
    }
  }
}
