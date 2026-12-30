using System;
using System.IO;
using System.Text;
using System.Threading;

namespace OrcaLiveProduct {
 // Product-local memory only. No frame bytes go to a task/database, clipboard,
 // model, log, or external transport. Consumers receive at most the latest frame.
 sealed class VideoFrame : IDisposable {
  internal readonly ulong Sequence,Timestamp100ns,Dropped;
  internal readonly int Width,Height;internal readonly bool Changed;
  byte[] pixels;
  internal VideoFrame(ulong seq,ulong stamp,ulong dropped,int width,int height,bool changed,byte[] bytes){
   Sequence=seq;Timestamp100ns=stamp;Dropped=dropped;Width=width;Height=height;Changed=changed;pixels=bytes;
  }
  // Scoped trusted local consumption only; no persistent image representations.
  internal byte[] Pixels{get{return pixels;}}
  public void Dispose(){var p=Interlocked.Exchange(ref pixels,null);if(p!=null)Array.Clear(p,0,p.Length);}
 }
 sealed class VideoFrameStatus {
  internal readonly ulong Sequence,Timestamp100ns,Dropped,LocalDrops;
  internal readonly bool Changed,Active;
  internal VideoFrameStatus(ulong seq,ulong time,ulong drops,ulong local,bool changed,bool active){Sequence=seq;Timestamp100ns=time;Dropped=drops;LocalDrops=local;Changed=changed;Active=active;}
 }
 sealed class VideoFrameInbox:IDisposable {
  const int HeaderSize=80,MaxWidth=640,MaxHeight=360;
  readonly object gate=new object();
  readonly Func<long> now;
  Stream source;Thread reader,closer;VideoFrame latest,inUse;bool started,ended,disposed,admitted,closeFailed;
  string token;long deadline;ulong lastSequence,lastTimestamp,lastDrops,localDrops,receivedFrames;bool changed;
  int failed;Action lost;Action<VideoFrame> observer;
  internal VideoFrameInbox(Func<long> clock){if(clock==null)throw new ArgumentNullException("clock");now=clock;}
  static bool TokenValid(string t){if(t==null||t.Length!=32)return false;foreach(char c in t)if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;return true;}
  bool SessionLive(){return started&&!ended&&!disposed&&now()<deadline;}
  bool Live(){return SessionLive()&&admitted;}
  internal void Start(Stream pipe,string generation,long expires,Action onLost,Action<VideoFrame> consume=null){
   if(pipe==null||!pipe.CanRead||!TokenValid(generation)||!BitConverter.IsLittleEndian)throw new ArgumentException("video pipe");
   lock(gate){if(started||ended||disposed||expires<=now())throw new InvalidOperationException("video lease");
    started=true;source=pipe;token=generation;deadline=expires;lost=onLost;observer=consume;
    reader=new Thread(ReadLoop){IsBackground=true,Name="OrcaLive video frames"};reader.Start();}
  }
  // The original Controller/Coordinator selected commit must admit this exact
  // token and deadline; a frame arriving before native ARM is a protocol fault.
  internal void Admit(string generation,long expires){lock(gate){if(!SessionLive()||admitted||generation!=token||expires!=deadline)throw new InvalidOperationException("video arm refused");admitted=true;}}
  static bool ReadExact(Stream stream,byte[] bytes,int length,bool allowEmpty){
   int cursor=0;while(cursor<length){int n=stream.Read(bytes,cursor,length-cursor);if(n==0){if(cursor==0&&allowEmpty)return false;throw new EndOfStreamException("partial video frame");}cursor+=n;}return true;
  }
  void ReadLoop(){
   byte[] header=new byte[HeaderSize];byte[] payload=null;bool fault=false;
   try{
    while(true){
     lock(gate){if(!SessionLive())break;}
     if(!ReadExact(source,header,HeaderSize,true)){fault=true;break;}
     if(header[0]!=79||header[1]!=76||header[2]!=86||header[3]!=49||BitConverter.ToUInt32(header,4)!=HeaderSize||
        !String.Equals(Encoding.ASCII.GetString(header,48,32),token,StringComparison.Ordinal))throw new FormatException("video source/version");
     ulong seq=BitConverter.ToUInt64(header,8),ts=BitConverter.ToUInt64(header,16),drop=BitConverter.ToUInt64(header,24);
     uint w=BitConverter.ToUInt32(header,32),h=BitConverter.ToUInt32(header,36),bytes=BitConverter.ToUInt32(header,40),flags=BitConverter.ToUInt32(header,44);
     if(w<1||w>MaxWidth||h<1||h>MaxHeight||bytes!=w*h*4||flags>1||seq==0||ts==0)throw new FormatException("video bounds");
     lock(gate){if(!SessionLive())break;if(!admitted)throw new FormatException("video before arm");if(seq<=lastSequence||ts<=lastTimestamp||drop<lastDrops||seq<receivedFrames+1||drop<seq-(receivedFrames+1))throw new FormatException("video sequence");}
     payload=new byte[(int)bytes];ReadExact(source,payload,payload.Length,false);
     lock(gate){if(!Live())break;
      if(seq<=lastSequence||ts<=lastTimestamp||drop<lastDrops||seq<receivedFrames+1||drop<seq-(receivedFrames+1))throw new FormatException("video sequence");
      lastSequence=seq;lastTimestamp=ts;lastDrops=drop;changed=flags==1;receivedFrames++;
      if(latest!=null){latest.Dispose();localDrops++;}
      latest=new VideoFrame(seq,ts,drop,(int)w,(int)h,changed,payload);payload=null;
     }
     if(observer!=null)TryUseLatest(observer);
    }
   }catch{fault=true;}finally{
    if(payload!=null)Array.Clear(payload,0,payload.Length);Array.Clear(header,0,header.Length);
    bool notify=false;lock(gate){if(!ended&&!disposed&&fault&&now()<deadline&&Interlocked.Exchange(ref failed,1)==0)notify=true;ended=true;admitted=false;ClearLocked();}
    if(notify&&lost!=null){var callback=lost;ThreadPool.QueueUserWorkItem(_=>{try{callback();}catch{}});}
   }
  }
  void ClearLocked(){if(latest!=null){latest.Dispose();latest=null;}if(inUse!=null){inUse.Dispose();inUse=null;}}
  internal VideoFrameStatus Snapshot(){lock(gate){if(!Live()){ClearLocked();return new VideoFrameStatus(0,0,0,0,false,false);}return new VideoFrameStatus(lastSequence,lastTimestamp,lastDrops,localDrops,changed,true);}}
  // Only a trusted, local visual consumer can take a live latest record.
  // One reader, no history: payload is wiped after callback, including fault.
  internal bool TryUseLatest(Action<VideoFrame> consumer){if(consumer==null)throw new ArgumentNullException("consumer");VideoFrame frame;
   lock(gate){if(!Live()||latest==null||inUse!=null)return false;frame=latest;latest=null;inUse=frame;}
   try{consumer(frame);lock(gate){return Live()&&inUse==frame;}}finally{lock(gate){if(inUse==frame)inUse=null;frame.Dispose();}}
  }
  // Withdraw synchronously, but close a potentially blocking stream off the UI.
  // Keep the original pipe/reader/closer rooted until both actually terminate.
  internal void Revoke(){lock(gate){if(disposed)return;ended=true;admitted=false;ClearLocked();
    if(source!=null&&closer==null&&!closeFailed){var original=source;
      try{closer=new Thread(()=>{try{original.Dispose();}catch{lock(gate){closeFailed=true;}}}){IsBackground=true,Name="OrcaLive video pipe close"};closer.Start();}
      catch{closeFailed=true;}
    }
   }}
  static bool Joined(Thread t,int milliseconds){if(t==null)return true;if(t==Thread.CurrentThread)return false;try{return t.Join(Math.Max(0,milliseconds));}catch{return false;}}
  internal bool Stop(){Revoke();Thread t,c;lock(gate){if(disposed)return true;t=reader;c=closer;}
   var elapsed=System.Diagnostics.Stopwatch.StartNew();bool closed=Joined(c,1000);bool read=Joined(t,Math.Max(0,1000-(int)elapsed.ElapsedMilliseconds));
   lock(gate){if(!closed||!read||closeFailed){Interlocked.Exchange(ref failed,1);return false;}disposed=true;source=null;ClearLocked();return true;}
  }
  public void Dispose(){if(!Stop())throw new IOException("video reader exit unconfirmed");}
 }
 // Actual same-product local observation consumer: consumes the whole validated
 // BGRA frame in memory, stores only ephemeral sequence/change information.
 // It cannot approve an action or assert model interpretation.
 sealed class AgentVideoObservation {
  readonly object gate=new object();ulong seq,stamp,frames,lastDigest,epoch;bool changed,hasFrame;
  internal void Observe(VideoFrame frame){ulong generation;lock(gate){generation=epoch;}byte[] p=frame.Pixels;if(p==null)return;ulong digest=1469598103934665603UL;
   foreach(byte v in p){unchecked{digest^=v;digest*=1099511628211UL;}}
   lock(gate){if(generation!=epoch||(hasFrame&&frame.Sequence<=seq))return;changed=!hasFrame||lastDigest!=digest;lastDigest=digest;seq=frame.Sequence;stamp=frame.Timestamp100ns;frames++;hasFrame=true;}}
  internal string Status(){lock(gate){return hasFrame?"Local video frames "+frames+" · seq "+seq+" · ts "+stamp+" · changed "+changed:"Local video off / waiting for verified frame";}}
  internal void Clear(){lock(gate){epoch++;seq=stamp=frames=lastDigest=0;changed=hasFrame=false;}}
 }
}
