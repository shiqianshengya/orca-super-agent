using System;
using System.IO;
using System.Threading;
using System.Diagnostics;
using System.Security.Cryptography;
namespace OrcaLiveProduct{
 static class ProcessTests{
  static int Main(string[] args){if(args.Length!=1)return 2;string file=Path.GetFullPath(args[0]);string hash;
   using(var s=File.OpenRead(file))using(var h=SHA256.Create())hash=BitConverter.ToString(h.ComputeHash(s)).Replace("-","").ToLowerInvariant();
   var clock=Stopwatch.StartNew();using(var c=new Controller(()=>new ChildFeed(file,hash),NativeClock.Now)){
    if(!c.Begin(true))return 3;var deadline=clock.ElapsedMilliseconds+5000;
    Stats latest;
    while(c.Snapshot(out latest)==CaptureState.Picking&&clock.ElapsedMilliseconds<deadline){Thread.Sleep(10);}
    if(c.Snapshot(out latest)!=CaptureState.Selected||latest.Width!=1920)return 4;
    bool blocked=false;try{using(var writable=File.Open(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite)){} }catch(IOException){blocked=true;}if(!blocked)return 6;
    c.Stop();if(c.Snapshot(out latest)!=CaptureState.Stopped||latest!=null)return 5;
    Console.WriteLine("PASS actual child pin, launch, bounded stdout parse, selected but not active without ARM, held file write-lock, explicit stop, owned process exit.");
   }return 0;
  }
 }
}

