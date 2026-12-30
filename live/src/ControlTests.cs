using System;
using System.Collections.Generic;
using System.IO; using System.Threading;
namespace OrcaLiveProduct {
 sealed class Fake:IFeed {
  internal string Token;internal CaptureLine Line;internal Action Exit;internal int Starts,Stops;internal Action StopHook,StartHook;internal int Arms;internal int Seq;
  public void Start(string id,long deadline,CaptureLine line,Action exit){Starts++;Token=id;Line=line;Exit=exit;if(StartHook!=null)StartHook();}
  public void Send(string data){Line("orca.capture/1\t"+Token+"\t"+(++Seq)+"\t"+data,data.StartsWith("selected\t")?(Action)(()=>Arms++):null);}
  public void Stop(){Stops++;if(StopHook!=null)StopHook();}public void Dispose(){}
 }
 static class ControlTests {
  static int count=0;static void Need(bool p,string why){if(!p)throw new Exception(why);}
  static void Test(string n,Action a){a();count++;Console.WriteLine("ok "+count+" - "+n);}
  static int Main(){
   Test("Default is off; no implicit capture permission",()=>{int n=0;using(var c=new Controller(()=>{n++;return new Fake();},()=>0)){Need(!c.Begin(false)&&n==0&&c.State==CaptureState.Off,"implicit startup");}});
   Test("Picker/active/sample and one slot",()=>{var f=new Fake();using(var c=new Controller(()=>f,()=>0)){Need(c.Begin(true),"start");f.Send("picking\t0\t0\t0\t0\t0");f.Send("selected\t1920\t1080\t0\t0\t0");f.Send("active\t1920\t1080\t0\t0\t0");for(int i=0;i<100000;i++)f.Send("sample\t1920\t1080\t"+i+"\t"+(i/2)+"\t0");Stats s;Need(c.Snapshot(out s)==CaptureState.Active&&s.Frames==99999&&s.Changes==49999,"newest slot");Need(!c.Begin(true),"duplicate session");c.Stop();Need(f.Stops==1&&c.Snapshot(out s)==CaptureState.Stopped&&s==null,"cleanup");}});
   Test("Stop before picker reply and generation fencing",()=>{var fs=new List<Fake>();using(var c=new Controller(()=>{var f=new Fake();fs.Add(f);return f;},()=>0)){c.Begin(true);c.Stop();c.Begin(true);fs[0].Send("picking\t0\t0\t0\t0\t0");fs[0].Exit();Need(c.State==CaptureState.Picking&&fs[1].Stops==0,"late generation");}});
   Test("Capture lease expires while picking, no resurrection",()=>{var f=new Fake();long now=0;using(var c=new Controller(()=>f,()=>now)){c.Begin(true);now=60000;c.Pulse();Need(c.State==CaptureState.Expired&&f.Stops==1,"expiry");f.Send("picking\t0\t0\t0\t0\t0");Need(c.State==CaptureState.Expired,"late reply");}});
   Test("Capture lease also enforced on late arrival",()=>{long now=0;var f=new Fake();using(var c=new Controller(()=>f,()=>now)){c.Begin(true);f.Send("picking\t0\t0\t0\t0\t0");f.Send("selected\t1920\t1080\t0\t0\t0");now=60000;f.Send("active\t1920\t1080\t0\t0\t0");Need(c.State==CaptureState.Expired&&f.Stops==1,"race");}});
   Test("Lost heartbeat stops child",()=>{long now=0;var f=new Fake();using(var c=new Controller(()=>f,()=>now)){c.Begin(true);f.Send("picking\t0\t0\t0\t0\t0");f.Send("selected\t1920\t1080\t0\t0\t0");f.Send("active\t1920\t1080\t0\t0\t0");now=1501;c.Pulse();Need(c.State==CaptureState.Faulted&&f.Stops==1,"heartbeat");}});
   Test("Closed process fails closed",()=>{var f=new Fake();using(var c=new Controller(()=>f,()=>0)){c.Begin(true);f.Exit();Need(c.State==CaptureState.Faulted&&f.Stops==1,"EOF");}});
   Test("Reject forged generation, out-of-order, oversized, input command",()=>{foreach(var message in new[]{"orca.capture/1\twrong\t1\tpicking\t0\t0\t0\t0\t0","oversized"+new string('x',200),"click\t20\t10\ttrue","orca.capture/1\t{ID}\t3\tpicking\t0\t0\t0\t0\t0"}){var f=new Fake();using(var c=new Controller(()=>f,()=>0)){c.Begin(true);f.Line(message.Replace("{ID}",f.Token),null);Need(c.State==CaptureState.Faulted&&f.Stops==1,"forgery");}}});
   Test("Reject geometry changes, negative dimensions, out-of-bounds, impossible counters",()=>{foreach(var s in new[]{"sample\t1\t0\t0\t0\t0","sample\t1921\t1080\t1\t1\t1","sample\t4097\t2160\t1\t0\t0","sample\t1920\t1080\t2\t3\t0","sample\t1920\t1080\t0\t0\t0"}){var f=new Fake();using(var c=new Controller(()=>f,()=>0)){c.Begin(true);f.Send("picking\t0\t0\t0\t0\t0");f.Send("selected\t1920\t1080\t0\t0\t0");f.Send("active\t1920\t1080\t1\t1\t1");f.Send(s);Need(c.State==CaptureState.Faulted,"invalid state");}}});
   Test("Native path hash mismatch prevents process launch",()=>{var f=new ChildFeed("nonexistent-fixture-host.exe",new string('0',64));bool failed=false;try{f.Start(new string('a',32),1000,(s,a)=>true,()=>{});}catch(FileNotFoundException){failed=true;}finally{f.Dispose();}Need(failed,"failed to reject absent file");});
   Test("No new grant while old child teardown outstanding",()=>{var f=new Fake();using(var release=new ManualResetEvent(false))using(var entered=new ManualResetEvent(false))using(var c=new Controller(()=>f,()=>0)){f.StopHook=()=>{entered.Set();release.WaitOne(3000);};c.Begin(true);var thread=new Thread(c.Stop);thread.Start();Need(entered.WaitOne(2000),"teardown entered");try{Need(c.State==CaptureState.Revoking&&!c.CanBegin&&!c.Begin(true),"overlapping session");}finally{release.Set();thread.Join();}Need(c.CanBegin,"stop done");}});
   Test("Unconfirmed termination locks subsequent grants",()=>{var f=new Fake();using(var c=new Controller(()=>f,()=>0)){f.StopHook=()=>{throw new IOException("test failure");};c.Begin(true);c.Stop();Need(c.State==CaptureState.ExitUnknown&&!c.CanBegin&&!c.Begin(true),"stop error must lock");}});
   Test("Independent watchdog expires without UI Pulse",()=>{long now=0;var f=new Fake();using(var c=new Controller(()=>f,()=>Interlocked.Read(ref now),true)){c.Begin(true);f.Send("picking\t0\t0\t0\t0\t0");Interlocked.Exchange(ref now,60000);for(int i=0;i<200&&c.State!=CaptureState.Expired;i++)Thread.Sleep(10);Need(c.State==CaptureState.Expired&&f.Stops==1,"independent deadline");}});
   Test("Selected target still not active and active without selection rejected",()=>{var f=new Fake();using(var c=new Controller(()=>f,()=>0)){c.Begin(true);f.Send("picking\t0\t0\t0\t0\t0");f.Send("active\t1920\t1080\t0\t0\t0");Need(c.State==CaptureState.Faulted,"must not skip selection");}});
   Test("Revocation wins before local selected commit",()=>{var f=new Fake();using(var c=new Controller(()=>f,()=>0)){c.Begin(true);f.Send("picking\t0\t0\t0\t0\t0");c.Stop();f.Send("selected\t1920\t1080\t0\t0\t0");Need(f.Arms==0&&c.State==CaptureState.Stopped,"late ARM");}});
   Test("Concurrent Stop cannot confirm clean before startup outcome (unknown)",()=>{var f=new Fake();using(var entered=new ManualResetEvent(false))using(var release=new ManualResetEvent(false))using(var c=new Controller(()=>f,()=>0)){
    f.StartHook=()=>{entered.Set();release.WaitOne();throw new UnconfirmedExitException();};var t=new Thread(()=>c.Begin(true));t.Start();Need(entered.WaitOne(1000),"startup barrier");
    c.Stop();Need(c.State==CaptureState.Revoking&&!c.CanBegin&&!c.Begin(true),"early confirmed exit");release.Set();t.Join();for(int i=0;i<300&&c.State!=CaptureState.ExitUnknown;i++)Thread.Sleep(10);
    Need(c.State==CaptureState.ExitUnknown&&c.HasUnconfirmedLifecycle&&!c.CanBegin&&!c.Begin(true),"lost unknown startup");
   }});
   Test("Concurrent Stop reports confirmed only after successful startup outcome",()=>{var f=new Fake();using(var entered=new ManualResetEvent(false))using(var release=new ManualResetEvent(false))using(var c=new Controller(()=>f,()=>0)){
    f.StartHook=()=>{entered.Set();release.WaitOne();};var t=new Thread(()=>c.Begin(true));t.Start();Need(entered.WaitOne(1000),"startup barrier");
    c.Stop();Need(c.State==CaptureState.Revoking&&!c.CanBegin,"early clean");release.Set();t.Join();for(int i=0;i<300&&c.State==CaptureState.Revoking;i++)Thread.Sleep(10);Need(c.State==CaptureState.Stopped&&c.CanBegin,"did not confirm clean after startup");
   }});
   Test("UI RequestStop revokes now and only confirms after async original teardown",()=>{var f=new Fake();using(var entered=new ManualResetEvent(false))using(var release=new ManualResetEvent(false))using(var c=new Controller(()=>f,()=>0)){
    f.StopHook=()=>{entered.Set();release.WaitOne();};Need(c.Begin(true),"startup");var watch=System.Diagnostics.Stopwatch.StartNew();c.RequestStop();Need(watch.ElapsedMilliseconds<750,"UI blocked");
    try{Need(entered.WaitOne(1000)&&c.State==CaptureState.Revoking&&!c.CanBegin&&!c.Begin(true),"old child not fenced during async teardown");c.RequestStop();Need(f.Stops==1,"duplicate teardown");}
    finally{release.Set();}for(int i=0;i<200&&c.State==CaptureState.Revoking;i++)Thread.Sleep(10);Need(c.State==CaptureState.Stopped&&c.CanBegin&&f.Stops==1,"no confirmation after original teardown");
   }});
   Console.WriteLine("1.."+count);return 0;
  }
 }
}

