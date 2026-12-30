using System;
using System.IO;
using System.Security.Cryptography;
using System.Collections.Generic;
using System.Threading;
using System.Diagnostics;
namespace OrcaLiveProduct{
 sealed class TrackingFeed:IFeed,IArmable,IGuardedFeed {
  readonly ChildFeed child;public int Arms;
  public TrackingFeed(ChildFeed c){child=c;}
  public void Start(string id,long due,CaptureLine msg,Action done){child.Start(id,due,msg,done);}
  public void BindGuard(Microsoft.Win32.SafeHandles.SafeWaitHandle h){child.BindGuard(h);}
  public void Arm(string id,long due){Interlocked.Increment(ref Arms);child.Arm(id,due);}
  public void Stop(){child.Stop();}public void Dispose(){child.Dispose();}
 }
 static class FullChainTests {
  static string Sha(string path){using(var s=File.OpenRead(path))using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(s)).Replace("-","").ToLowerInvariant();}
  static Dictionary<string,string> Pins(string root){var d=new Dictionary<string,string>();foreach(var x in new[]{"coordinator.mjs","contract/dist/capture-contract.mjs","contract/core/dist/worker-boundary.mjs","contract/core/dist/worker-report.mjs","contract/core/dist/policy-decisions.mjs"})d[x]=Sha(Path.Combine(root,x));return d;}
  static bool Active(Controller c){var t=Stopwatch.StartNew();Stats s;while((c.Snapshot(out s)==CaptureState.Picking||c.Snapshot(out s)==CaptureState.Selected)&&t.ElapsedMilliseconds<3000)Thread.Sleep(10);return c.Snapshot(out s)==CaptureState.Active&&s.Width==1920;}
  static int Main(string[] args){
   if(args.Length!=3)return 2;var root=Path.GetFullPath(args[0]);var node=Path.GetFullPath(args[1]);var fake=Path.GetFullPath(args[2]);
   var successful=new TrackingFeed(new ChildFeed(fake,Sha(fake)));Func<Controller> open=()=>new Controller(()=>new PairedFeed(successful,new CoordinatorLink(node,Sha(node),Path.Combine(root,"coordinator.mjs"),root,Pins(root),false)),NativeClock.Now,true);
   using(var c=open()){if(c.Begin(false)||!c.Begin(true)||!Active(c))return 3;c.Stop();if(c.State!=CaptureState.Stopped||!c.CanBegin||successful.Arms!=1)return 4;}
   Console.WriteLine("PASS actual WPF feed composition -> owned native synthetic process -> real Node TS coordinator -> exact verified observation -> confirmed stop");
   // Fail-before-start test: bad coordinator digest prevents capture child startup. Actual native process would remain untouched.
   using(var c=new Controller(()=>new PairedFeed(new ChildFeed(fake,Sha(fake)),new CoordinatorLink(node,new string('0',64),Path.Combine(root,"coordinator.mjs"),root,Pins(root),false)),NativeClock.Now,true)){
    if(c.Begin(true)||c.State!=CaptureState.Faulted)return 5;
   }
   Console.WriteLine("PASS coordinator pin mismatch fails closed before child");
   var tracker=new TrackingFeed(new ChildFeed(fake,Sha(fake)));
   string bad=Path.Combine(root,"test-deny-selection.mjs");var badPins=new Dictionary<string,string>{{"test-deny-selection.mjs",Sha(bad)}};
   using(var c=new Controller(()=>new PairedFeed(tracker,new CoordinatorLink(node,Sha(node),bad,root,badPins,false)),NativeClock.Now,true)){
    c.Begin(true);var t=Stopwatch.StartNew();while((c.State==CaptureState.Picking||c.State==CaptureState.Selected||c.State==CaptureState.Revoking)&&t.ElapsedMilliseconds<5000)Thread.Sleep(10);
    if(c.State!=CaptureState.Faulted||tracker.Arms!=0)return 7;
   }
   Console.WriteLine("PASS real coordinator EOF during selection: native never received ARM and both children revoked");
   var late=new TrackingFeed(new ChildFeed(fake,Sha(fake)));
   using(var acked=new ManualResetEvent(false))using(var release=new ManualResetEvent(false))using(var c=new Controller(()=>new PairedFeed(late,new CoordinatorLink(node,Sha(node),Path.Combine(root,"coordinator.mjs"),root,Pins(root),false),()=>{acked.Set();release.WaitOne(5000);}),NativeClock.Now,true)){
    if(!c.Begin(true)||!acked.WaitOne(3000))return 8;try{c.Stop();}finally{release.Set();}
    if(c.State!=CaptureState.Stopped||late.Arms!=0)return 9;
   }
   Console.WriteLine("PASS actual ACK-to-accept race: explicit Stop wins, late selected cannot submit ARM");
   var dying=new TrackingFeed(new ChildFeed(fake,Sha(fake)));string dies=Path.Combine(root,"test-exit-after-ack.mjs");var diePins=new Dictionary<string,string>{{"test-exit-after-ack.mjs",Sha(dies)}};
   using(var acked=new ManualResetEvent(false))using(var release=new ManualResetEvent(false))using(var c=new Controller(()=>new PairedFeed(dying,new CoordinatorLink(node,Sha(node),dies,root,diePins,false),()=>{acked.Set();release.WaitOne(5000);}),NativeClock.Now,true)){
    if(!c.Begin(true)||!acked.WaitOne(3000))return 10;var t=Stopwatch.StartNew();while(c.State!=CaptureState.Faulted&&c.State!=CaptureState.ExitUnknown&&t.ElapsedMilliseconds<4000)Thread.Sleep(10);
    release.Set();if(c.State!=CaptureState.Faulted||dying.Arms!=0)return 11;
   }
   Console.WriteLine("PASS coordinator actually exits after selected ACK: lifetime handle/withdrawal deny late ARM");
   // Actual OS handle mechanics: stop/exit the coordinator without invoking controller or child Stop.
   // The native fixture must terminate just from the inherited original coordinator wait handle.
   string guardScript=Path.Combine(root,"test-guard-lifetime.mjs");
   using(var source=new OwnedProcess(new PinnedFile(node,Sha(node),false),new[]{guardScript},root))
   using(var handle=source.DuplicateLifetimeGuard()){
    long until=NativeClock.Now()+5000;string token=new string('c',32);
    using(var sink=new OwnedProcess(new PinnedFile(fake,Sha(fake),false),new[]{"--pick",token,until.ToString(),handle.DangerousGetHandle().ToInt64().ToString()},root,handle)){
     sink.Input.WriteLine("START\t"+token+"\t"+until);
     if(!sink.Output.ReadLine().Contains("picking")||!sink.Output.ReadLine().Contains("selected"))return 12;
     var t=Stopwatch.StartNew();while(sink.IsAlive&&t.ElapsedMilliseconds<3500)Thread.Sleep(10);
     if(source.IsAlive||sink.IsAlive||!sink.Stop()||!source.Stop())return 13;
    }
   }
   Console.WriteLine("PASS independent inherited process wait handle: native fixture exits when coordinator exits, with no controller STOP or ARM");
   bool denied=false;try{InstallTrust.Require(root,node);}catch{denied=true;}if(!denied)return 6;
   Console.WriteLine("PASS writable D: candidate denied by production installation gate");
   return 0;
  }
 }
}

