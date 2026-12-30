using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using OrcaLiveProduct;

// Review-only actual OrcaLive VideoFrameInbox and AgentVideoObservation consume
// native WGC raw frames. No pixel dumps, screenshot files or network.
static class VideoReview {
 [DllImport("kernel32.dll")]static extern ulong GetTickCount64();
 static long Clock(){return (long)GetTickCount64();}
 static double Qpc100ns(){return (double)Stopwatch.GetTimestamp()*10000000.0/Stopwatch.Frequency;}
 static string Metrics(string label,List<double> values){if(values.Count==0)return label+"=unavailable";var sorted=new List<double>(values);sorted.Sort();double total=0;foreach(double v in sorted)total+=v;int p95=(int)Math.Ceiling(sorted.Count*0.95)-1;return String.Format(CultureInfo.InvariantCulture,"{0} ms n={1} avg={2:F3} p95={3:F3} max={4:F3}",label,sorted.Count,total/sorted.Count,sorted[p95],sorted[sorted.Count-1]);}
 static bool KnownToyColor(VideoFrame frame,byte[] pixels){int i=((frame.Height/2)*frame.Width+frame.Width/2)*4;int b=pixels[i],g=pixels[i+1],r=pixels[i+2];int[][] expected={new[]{190,32,20},new[]{12,170,63},new[]{40,55,222},new[]{230,180,15}};foreach(int[] c in expected)if(Math.Abs(r-c[0])<=14&&Math.Abs(g-c[1])<=14&&Math.Abs(b-c[2])<=14)return true;return false;}
 static int Main(string[] args){
  if(args.Length!=1)return 2;
  var start=new ProcessStartInfo(args[0]){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
  var observation=new AgentVideoObservation();int count=0,changed=0,invalid=0,toyFrames=0,badQpc=0;ulong seq=0,stamp=0,firstStamp=0,nativeDropped=0,localDropped=0;var receiveMs=new List<double>();var consumeMs=new List<double>();
  using(var child=Process.Start(start))using(var inbox=new VideoFrameInbox(Clock)){
   long expiry=Clock()+9000;inbox.Start(child.StandardError.BaseStream,"0123456789abcdef0123456789abcdef",expiry,delegate{},delegate(VideoFrame frame){
    double received=Qpc100ns();byte[] p=frame.Pixels;if(p==null||p.Length!=frame.Width*frame.Height*4||frame.Sequence<=seq||frame.Timestamp100ns<=stamp){Interlocked.Increment(ref invalid);return;}
    seq=frame.Sequence;stamp=frame.Timestamp100ns;nativeDropped=frame.Dropped;localDropped=inbox.Snapshot().LocalDrops;if(firstStamp==0)firstStamp=stamp;if(KnownToyColor(frame,p))Interlocked.Increment(ref toyFrames);observation.Observe(frame);double done=Qpc100ns();double latency=(received-frame.Timestamp100ns)/10000.0,consumed=(done-frame.Timestamp100ns)/10000.0;if(!Stopwatch.IsHighResolution||latency<0||consumed<latency||consumed>10000){Interlocked.Increment(ref badQpc);}else{receiveMs.Add(latency);consumeMs.Add(consumed);}Interlocked.Increment(ref count);if(frame.Changed)Interlocked.Increment(ref changed);
   });
   inbox.Admit("0123456789abcdef0123456789abcdef",expiry);
   if(!child.WaitForExit(9000)){try{child.Kill();child.WaitForExit(1000);}catch{}Console.WriteLine("private-wgc test deadline; process stopped or unresolved");return 8;}
   string native=child.StandardOutput.ReadToEnd();Console.Write(native);int ec=child.ExitCode;
   Thread.Sleep(100);bool readerStopped=inbox.Stop();int final=count;Thread.Sleep(100);
   bool stopped=readerStopped&&!inbox.Snapshot().Active&&count==final&&!inbox.TryUseLatest(delegate(VideoFrame f){});
   Console.WriteLine("consumerFrames="+count+" changedFrames="+changed+" knownOwnToyColorFrames="+toyFrames+" invalid="+invalid+" lastSeq="+seq+" stopped="+stopped+" nativeExit="+ec);
   double fps=count>1&&stamp>firstStamp?(count-1)*10000000.0/(stamp-firstStamp):0;
   Console.WriteLine(String.Format(CultureInfo.InvariantCulture,"sourceTimestampSpanFPS={0:F2} nativeDropped={1} localDropped={2} sequenceGap={3} QPCfreq={4} highResolution={5} badQpc={6}",fps,nativeDropped,localDropped,seq>(ulong)count?seq-(ulong)count:0,Stopwatch.Frequency,Stopwatch.IsHighResolution,badQpc));
   Console.WriteLine(Metrics("capture-to-local-consumer-receive",receiveMs));Console.WriteLine(Metrics("capture-to-local-consumer-finished",consumeMs));
   Console.WriteLine("WPF screen presentation latency: not measured (real local consumer, no display of pixels)");
   Console.WriteLine(observation.Status());observation.Clear();
   return ec==0&&count>=3&&changed>=2&&toyFrames>=2&&invalid==0&&badQpc==0&&receiveMs.Count==count&&stopped?0:9;
  }
 }
}
