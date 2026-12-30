using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Collections.Concurrent;
using System.Diagnostics;
using OrcaLiveProduct;
static class VideoProtocolReview {
 const string Token="0123456789abcdef0123456789abcdef";
 const string Other="fedcba9876543210fedcba9876543210";
 // Synthetic protocol fixtures ONLY: no WGC/API truth claim in this executable.
 sealed class Input:Stream {
  readonly BlockingCollection<byte[]> frames=new BlockingCollection<byte[]>();
  byte[] current;int cursor;
  internal void Send(byte[] bytes){frames.Add(bytes);}
  internal void End(){frames.CompleteAdding();}
  public override int Read(byte[] buffer,int offset,int count){
   if(current==null||cursor>=current.Length){if(!frames.TryTake(out current,Timeout.Infinite))return 0;cursor=0;}
   int n=Math.Min(count,current.Length-cursor);Array.Copy(current,cursor,buffer,offset,n);cursor+=n;return n;
  }
  protected override void Dispose(bool disposing){if(disposing){try{frames.CompleteAdding();}catch{} }base.Dispose(disposing);}
  public override bool CanRead{get{return true;}}public override bool CanSeek{get{return false;}}public override bool CanWrite{get{return false;}}
  public override long Length{get{throw new NotSupportedException();}}public override long Position{get{throw new NotSupportedException();}set{throw new NotSupportedException();}}
  public override void Flush(){throw new NotSupportedException();}public override long Seek(long p,SeekOrigin o){throw new NotSupportedException();}
  public override void SetLength(long n){throw new NotSupportedException();}public override void Write(byte[] b,int o,int n){throw new NotSupportedException();}
 }
 sealed class BlockingCloseInput:Stream {
  internal readonly ManualResetEvent ReadEntered=new ManualResetEvent(false),CloseEntered=new ManualResetEvent(false),Release=new ManualResetEvent(false);
  internal int Closes;
  public override int Read(byte[] bytes,int offset,int count){ReadEntered.Set();Release.WaitOne();return 0;}
  protected override void Dispose(bool disposing){Interlocked.Increment(ref Closes);CloseEntered.Set();Release.WaitOne();}
  public override bool CanRead{get{return true;}}public override bool CanSeek{get{return false;}}public override bool CanWrite{get{return false;}}
  public override long Length{get{throw new NotSupportedException();}}public override long Position{get{throw new NotSupportedException();}set{throw new NotSupportedException();}}
  public override void Flush(){throw new NotSupportedException();}public override long Seek(long p,SeekOrigin o){throw new NotSupportedException();}public override void SetLength(long n){throw new NotSupportedException();}public override void Write(byte[] b,int o,int n){throw new NotSupportedException();}
 }
 static void Put(byte[] packet,int offset,byte[] value){Array.Copy(value,0,packet,offset,value.Length);}
 static byte[] Packet(string token,ulong seq,ulong stamp,ulong drops,uint width=2,uint height=2,uint flags=1,uint? bytes=null){
  uint payload=bytes??width*height*4;int actual=(int)Math.Min(payload,1024U);byte[] p=new byte[80+actual];
  Put(p,0,Encoding.ASCII.GetBytes("OLV1"));Put(p,4,BitConverter.GetBytes(80U));Put(p,8,BitConverter.GetBytes(seq));Put(p,16,BitConverter.GetBytes(stamp));Put(p,24,BitConverter.GetBytes(drops));
  Put(p,32,BitConverter.GetBytes(width));Put(p,36,BitConverter.GetBytes(height));Put(p,40,BitConverter.GetBytes(payload));Put(p,44,BitConverter.GetBytes(flags));Put(p,48,Encoding.ASCII.GetBytes(token));
  for(int i=80;i<p.Length;i++)p[i]=17;return p;
 }
 static void Need(bool yes,string why){if(!yes)throw new Exception(why);}
 static bool Wait(Func<bool> condition){var timer=Stopwatch.StartNew();while(timer.ElapsedMilliseconds<1300){if(condition())return true;Thread.Sleep(5);}return condition();}
 static void Reject(string name,byte[] bad,bool admit=true,byte[] first=null,bool end=false){
  int count=0,lost=0;using(var input=new Input())using(var inbox=new VideoFrameInbox(()=>100)){
   inbox.Start(input,Token,500,()=>Interlocked.Increment(ref lost),f=>Interlocked.Increment(ref count));if(admit)inbox.Admit(Token,500);
   if(first!=null){input.Send(first);Need(Wait(()=>count==1),"valid seed");}
   input.Send(bad);if(end)input.End();Need(Wait(()=>lost==1),"no rejected fault: "+name);
   Need(count==(first==null?0:1)&&!inbox.Snapshot().Active,"accepted malformed "+name);
   Need(!inbox.TryUseLatest(f=>{}),"retained rejected frame");
  }Console.WriteLine("PASS synthetic protocol "+name);
 }
 static void MainCases(){
  Reject("before-arm",Packet(Token,1,1000,0),false);
  Reject("wrong-token",Packet(Other,1,1000,0));
  Reject("duplicate-sequence",Packet(Token,1,1001,0),true,Packet(Token,1,1000,0));
  Reject("stale-timestamp",Packet(Token,2,999,0),true,Packet(Token,1,1000,0));
  Reject("unaccounted-gap",Packet(Token,3,1001,0),true,Packet(Token,1,1000,0));
  Reject("drop-regression",Packet(Token,2,1001,0),true,Packet(Token,1,1000,1));
  Reject("oversize",Packet(Token,1,1000,0,641,2));
  Reject("bad-length",Packet(Token,1,1000,0,2,2,1,4));
  Reject("bad-flags",Packet(Token,1,1000,0,2,2,5));
  byte[] good=Packet(Token,1,1000,0);Array.Resize(ref good,85);Reject("truncated",good,true,null,true);
  using(var input=new Input())using(var inbox=new VideoFrameInbox(()=>100)){
   inbox.Start(input,Token,500,()=>{});inbox.Admit(Token,500);
   input.Send(Packet(Token,1,1000,0));input.Send(Packet(Token,2,1100,0));input.Send(Packet(Token,4,1300,1));
   Need(Wait(()=>inbox.Snapshot().Sequence==4),"latest did not arrive");var snapshot=inbox.Snapshot();
   Need(snapshot.Dropped==1&&snapshot.LocalDrops==2,"drop latest");
   byte[] data=null;Need(inbox.TryUseLatest(f=>{Need(f.Sequence==4,"not latest");data=f.Pixels;}),"consume latest");
   Need(data!=null&&Array.TrueForAll(data,v=>v==0),"retained frame bytes");Need(!inbox.TryUseLatest(f=>{}),"history exposed");
   Need(inbox.Stop(),"reader stop unconfirmed");Need(!inbox.Snapshot().Active,"stop active");bool reused=false;try{inbox.Admit(Token,500);reused=true;}catch(InvalidOperationException){}Need(!reused,"old arm revived");
  }Console.WriteLine("PASS synthetic latest-only/drop/wipe/stop");
  long now=100;int delivered=0;
  using(var input=new Input())using(var inbox=new VideoFrameInbox(()=>Interlocked.Read(ref now))){
   inbox.Start(input,Token,500,()=>{},f=>Interlocked.Increment(ref delivered));inbox.Admit(Token,500);
   Interlocked.Exchange(ref now,501);input.Send(Packet(Token,1,1000,0));Thread.Sleep(100);
   Need(delivered==0&&!inbox.Snapshot().Active,"expired delivered");Need(inbox.Stop(),"expired reader stop unconfirmed");
  }Console.WriteLine("PASS synthetic lease-expiry");
  using(var input=new Input())using(var inbox=new VideoFrameInbox(()=>100)){
   int lost=0;inbox.Start(input,Other,500,()=>Interlocked.Increment(ref lost),f=>{throw new Exception("old scope frame");});inbox.Admit(Other,500);
   input.Send(Packet(Token,1,1000,0));Need(Wait(()=>lost==1),"old generation not rejected");Need(!inbox.Snapshot().Active,"old generation revived");
  }Console.WriteLine("PASS synthetic recovery-requires-new-generation");
  using(var input=new Input())using(var inbox=new VideoFrameInbox(()=>100))using(var entered=new ManualResetEvent(false))using(var release=new ManualResetEvent(false)){
   inbox.Start(input,Token,500,()=>{},f=>{entered.Set();release.WaitOne();});inbox.Admit(Token,500);input.Send(Packet(Token,1,1000,0));
   Need(entered.WaitOne(1300),"blocked consumer not entered");Need(!inbox.Stop(),"unconfirmed reader falsely stopped");Need(!inbox.Snapshot().Active&&!inbox.TryUseLatest(f=>{}),"revoked frame remained");
   release.Set();Need(inbox.Stop(),"reader did not finish after callback release");
  }Console.WriteLine("PASS synthetic unknown-reader-exit/revoke/wait");
  var blocked=new BlockingCloseInput();using(var inbox=new VideoFrameInbox(()=>100)){
   inbox.Start(blocked,Token,500,()=>{});inbox.Admit(Token,500);Need(blocked.ReadEntered.WaitOne(1000),"blocked pipe reader did not enter");
   var timer=Stopwatch.StartNew();try{inbox.Revoke();Need(timer.ElapsedMilliseconds<750,"blocked Close ran synchronously");Need(blocked.CloseEntered.WaitOne(1000),"closer not started");
    Need(!inbox.Stop(),"blocked closer falsely confirmed");Need(!inbox.Snapshot().Active&&inbox.Snapshot().Sequence==0,"withdrawn state exposed");
    inbox.Revoke();Need(blocked.Closes==1,"duplicate stream dispose");
   }finally{blocked.Release.Set();}
   Need(inbox.Stop()&&blocked.Closes==1,"original reader and closer not confirmed after release");bool reopened=false;try{inbox.Start(blocked,Other,500,()=>{});reopened=true;}catch(InvalidOperationException){}Need(!reopened,"retired inbox reused");
  }Console.WriteLine("PASS synthetic blocked-pipe-close/asynchronous-revoke/exact-once");
 }
 static int Main(){try{MainCases();Console.WriteLine("synthetic-only protocol tests passed");return 0;}catch(Exception e){Console.WriteLine("FAIL "+e.Message);return 1;}}
}
