using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Threading;
using System.Security.Cryptography;
using System.Text; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles; using System.Threading.Tasks;
namespace OrcaLiveProduct {
 public enum CaptureState {Off,Picking,Selected,Active,Revoking,Stopped,Expired,Faulted,ExitUnknown}
 public sealed class Stats {
  public readonly long Width,Height,Frames,Changes,Dropped;
  public Stats(long w,long h,long f,long c,long d){Width=w;Height=h;Frames=f;Changes=c;Dropped=d;}
 }
 public delegate bool CaptureLine(string line,Action selectedCommit);
 public interface IArmable {void Arm(string token,long deadline);}
 public interface IGuardedFeed {void BindGuard(Microsoft.Win32.SafeHandles.SafeWaitHandle handle);}
 public interface IFeed:IDisposable {void Start(string generation,long deadline,CaptureLine line,Action exit);void Stop();}
 public sealed class Controller:IDisposable {
  sealed class Session {
   public string Id;public IFeed Feed;public long Deadline;public readonly TaskCompletionSource<bool> StartupDone=new TaskCompletionSource<bool>();
   public Exception StartupError,StopError;public CaptureState Requested;public bool Revoked;public long RevokeAt;
  }
  readonly object mutex=new object();readonly Func<IFeed> make;readonly Func<long> clock;Session current,uncertain;string id;
  long seq,deadline,pulse;bool hardFault,armed;readonly Timer watchdog;
  CaptureState state;public CaptureState State{get{lock(mutex){return state;}}private set{state=value;}}public Stats Latest{get;private set;}
  public Controller(Func<IFeed> source,Func<long> ticks,bool realWatchdog=false){make=source;clock=ticks;State=CaptureState.Off;if(realWatchdog)watchdog=new Timer(_=>Pulse(),null,50,50);}
  public bool CanBegin{get{lock(mutex){return !hardFault&&current==null;}}} internal long RemainingMilliseconds{get{lock(mutex){return id!=null&&current!=null&&!current.Revoked?Math.Max(0,deadline-clock()):0;}}}
  public bool Begin(bool explicitlyConfirmed){
   Session run;
   lock(mutex){
    if(!explicitlyConfirmed||hardFault||current!=null)return false;id=Guid.NewGuid().ToString("N");seq=0;armed=false;pulse=clock();deadline=pulse+60000;Latest=null;State=CaptureState.Picking;
    try{run=new Session{Id=id,Deadline=deadline,Feed=make()};current=run;}catch{id=null;State=CaptureState.Faulted;return false;}
   }
   // The lifecycle object belongs to BOTH startup and withdrawal, including errors arriving after id invalidation.
   try{run.Feed.Start(run.Id,run.Deadline,(s,arm)=>Accept(run.Id,s,arm),()=>Gone(run.Id));}
   catch(Exception e){run.StartupError=e;}
   finally{run.StartupDone.TrySetResult(true);}
   if(run.StartupError!=null){End(run.Id,UnknownException(run.StartupError)?CaptureState.ExitUnknown:CaptureState.Faulted);return false;}
   lock(mutex){return current==run&&!run.Revoked;}
  }
  public void Pulse(){PulseCore(false);} internal void RequestPulse(){PulseCore(true);} void PulseCore(bool deferCompletion){string t=null;CaptureState s=CaptureState.Off;lock(mutex){
   if(current!=null&&current.Revoked&&clock()-current.RevokeAt>=3500){hardFault=true;uncertain=current;State=CaptureState.ExitUnknown;return;}
   if(id==null)return;if(clock()>=deadline){t=id;s=CaptureState.Expired;}
   else if((State==CaptureState.Active||State==CaptureState.Selected)&&clock()-pulse>1500){t=id;s=CaptureState.Faulted;}}
   if(t!=null)End(t,s,deferCompletion);
  }
  public CaptureState Snapshot(out Stats latest){lock(mutex){latest=Latest;return State;}}
  static long Num(string s){long n;if(!long.TryParse(s,NumberStyles.None,CultureInfo.InvariantCulture,out n)||n<0||n>5000000)throw new FormatException();return n;}
  bool Accept(string from,string line,Action selectedCommit){
   CaptureState? end=null;
   lock(mutex){
    if(id!=from||current==null||current.Revoked)return false;
    try{
     if(line==null||line.Length>196)throw new FormatException();var a=line.Split('\t');
     if(a.Length!=9||a[0]!="orca.capture/1"||a[1]!=id||Num(a[2])!=seq+1)throw new FormatException();
     long w=Num(a[4]),h=Num(a[5]),f=Num(a[6]),c=Num(a[7]),d=Num(a[8]);if(c>f)throw new FormatException();
     if(a[3]!="selected"&&selectedCommit!=null)throw new FormatException();
     seq++;
     switch(a[3]){
      case "picking":if(State!=CaptureState.Picking||seq!=1||w!=0||h!=0||f!=0||c!=0||d!=0)throw new FormatException();break;
      case "selected":
       if(State!=CaptureState.Picking||seq!=2||w<64||w>4096||h<64||h>2160||f!=0||c!=0||d!=0||clock()>=deadline)throw new FormatException();
       State=CaptureState.Selected;Latest=new Stats(w,h,0,0,0);pulse=clock();
       // A single local revocation/ARM commit fence. If Stop has won, this branch cannot run.
       // If this branch wins, ARM is submitted and subsequent Stop revokes in-flight read observation.
       if(selectedCommit!=null){if(armed||clock()>=deadline)throw new InvalidOperationException("expired selected");armed=true;selectedCommit();}
       break;
      case "active":case "sample":
       bool begin=a[3]=="active";long age=clock();if(age>=deadline){end=CaptureState.Expired;break;}
       if(!armed||(begin?(State!=CaptureState.Selected||seq!=3):State!=CaptureState.Active)||w<64||w>4096||h<64||h>2160||(Latest!=null&&(Latest.Width!=w||Latest.Height!=h||f<Latest.Frames||c<Latest.Changes||d<Latest.Dropped)))throw new FormatException();
       State=CaptureState.Active;Latest=new Stats(w,h,f,c,d);pulse=age;break;
      case "stopped":end=CaptureState.Stopped;break;case "expired":end=CaptureState.Expired;break;case "failed":end=CaptureState.Faulted;break;default:throw new FormatException();
     }
    }catch{end=CaptureState.Faulted;}
   }
   if(end.HasValue){End(from,end.Value);return false;}return true;
  }
  void Gone(string token){End(token,CaptureState.Faulted);}
  void End(string token,CaptureState state,bool deferCompletion=false){
   Session run;lock(mutex){if(token!=id||current==null||current.Revoked)return;run=current;run.Revoked=true;run.Requested=state;run.RevokeAt=clock();id=null;Latest=null;State=CaptureState.Revoking;}
   // During startup never wait on that same thread. Withdrawal may close the underlying transports,
   // but cannot publish confirmed exit until the startup outcome has also been received.
   if(!deferCompletion&&run.StartupDone.Task.IsCompleted)Complete(run);else ThreadPool.QueueUserWorkItem(_=>Complete(run));
  }
  static bool UnknownException(Exception e){if(e==null)return false;if(e is UnconfirmedExitException)return true;var a=e as AggregateException;if(a!=null){foreach(var inner in a.InnerExceptions)if(UnknownException(inner))return true;}return UnknownException(e.InnerException);}
  void Complete(Session run){
   try{run.Feed.Stop();}catch(Exception e){run.StopError=e;}try{run.Feed.Dispose();}catch(Exception e){if(run.StopError==null)run.StopError=e;}
   bool startupKnown=run.StartupDone.Task.Wait(2500);
   lock(mutex){
    if(current!=run)return;
    bool unknown=hardFault||!startupKnown||UnknownException(run.StartupError)||run.StopError!=null||run.Requested==CaptureState.ExitUnknown;
    if(unknown){hardFault=true;uncertain=run;State=CaptureState.ExitUnknown;}else{current=null;State=run.Requested;}
   }
  }
  public bool HasUnconfirmedLifecycle{get{lock(mutex){return uncertain!=null;}}}
  public void Stop(){string token;lock(mutex){token=id;}if(token!=null)End(token,CaptureState.Stopped);}
  internal void RequestStop(){string token;lock(mutex){token=id;}if(token!=null)End(token,CaptureState.Stopped,true);}
  public void Dispose(){if(watchdog!=null)watchdog.Dispose();Stop();}
 }
 static class OwnedJob {
  [StructLayout(LayoutKind.Sequential)]struct Basic {public long PerProcess,PerJob;public uint Flags;public UIntPtr Min,Max;public uint Limit;public UIntPtr Affinity;public uint Priority,Scheduling;}
  [StructLayout(LayoutKind.Sequential)]struct Io {public ulong A,B,C,D,E,F;}
  [StructLayout(LayoutKind.Sequential)]struct Extended {public Basic Basic;public Io Io;public UIntPtr A,B,C,D;}
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CreateJobObject(IntPtr a,string name);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetInformationJobObject(IntPtr job,int kind,ref Extended value,uint size);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
  internal static IntPtr Create(){var j=CreateJobObject(IntPtr.Zero,null);if(j==IntPtr.Zero)throw new InvalidOperationException("job creation failed");var e=new Extended();e.Basic.Flags=0x2000; if(!SetInformationJobObject(j,9,ref e,(uint)Marshal.SizeOf(typeof(Extended)))){Close(j);throw new InvalidOperationException("job isolation failed");}return j;}
  internal static bool Attach(IntPtr j,IntPtr p){return AssignProcessToJobObject(j,p);}
  internal static void Close(IntPtr h){if(h!=IntPtr.Zero)CloseHandle(h);}
 }
 sealed class ChildFeed:IFeed,IArmable,IGuardedFeed {
  OwnedProcess child;readonly object gate=new object();bool ended;
  readonly string exe,sha;readonly bool protectedInstall;readonly VerifiedInstallLifetime verifiedLifetime;readonly VideoFrameInbox videoInbox;readonly Action<VideoFrame> videoConsumer;SafeWaitHandle guard;string session;long until;bool armed;
  public ChildFeed(string exactExe,string expectedSha,bool protectedFiles=false,VerifiedInstallLifetime lifetime=null,VideoFrameInbox video=null,Action<VideoFrame> consume=null){exe=exactExe;sha=expectedSha;protectedInstall=protectedFiles;verifiedLifetime=lifetime;videoInbox=video;videoConsumer=consume;}
  public void BindGuard(SafeWaitHandle handle){lock(gate){if(ended||child!=null||guard!=null){handle.Dispose();throw new InvalidOperationException("guard binding unavailable");}guard=handle;}}
  public void Start(string token,long deadline,CaptureLine line,Action exit){
   lock(gate){
    if(ended||child!=null||(protectedInstall&&(guard==null||verifiedLifetime==null))||(videoInbox!=null&&(!protectedInstall||guard==null||verifiedLifetime==null)))throw new InvalidOperationException();
    if(protectedInstall)verifiedLifetime.RequireProductionArtifact("bin/CaptureHost.exe",exe,sha);
    var pin=new PinnedFile(exe,sha,protectedInstall);try{string mode=videoInbox==null?"--pick":"--pick-video";string[] args=guard==null?new[]{mode,token,deadline.ToString(CultureInfo.InvariantCulture)}:new[]{mode,token,deadline.ToString(CultureInfo.InvariantCulture),guard.DangerousGetHandle().ToInt64().ToString(CultureInfo.InvariantCulture)};child=new OwnedProcess(pin,args,Path.GetDirectoryName(exe),guard,protectedInstall?verifiedLifetime.RetainForChild("bin/CaptureHost.exe"):null,videoInbox!=null);}catch{pin.Dispose();throw;}finally{if(guard!=null){guard.Dispose();guard=null;}}
    session=token;until=deadline;var owned=child; // process is already assigned to an owned Job before any native instruction ran
    if(videoInbox!=null){var pipe=owned.TakeVideoOutput();try{videoInbox.Start(pipe,token,deadline,exit,videoConsumer);}catch{try{pipe.Dispose();}catch{}throw;}}
    owned.Input.WriteLine("START\t"+token+"\t"+deadline.ToString(CultureInfo.InvariantCulture));
    var reader=new Thread(delegate(){
     try{var s=owned.Output;var b=new StringBuilder(196);for(;;){int ch=s.Read();if(ch<0)break;if(ch=='\n'){line(b.ToString().TrimEnd('\r'),null);b.Clear();}else{if(b.Length>=196)throw new FormatException("line bound");b.Append((char)ch);}}}catch{}finally{exit();}
    });reader.IsBackground=true;reader.Start();
   }
  }
  public void Arm(string token,long deadline){
   lock(gate){if(ended||child==null||armed||token!=session||deadline!=until||NativeClock.Now()>=until)throw new InvalidOperationException("capture arm refused");if(videoInbox!=null)videoInbox.Admit(token,deadline);armed=true;child.Input.WriteLine("ARM\t"+token+"\t"+deadline.ToString(CultureInfo.InvariantCulture));}
  }
  public void Stop(){
   lock(gate){
    if(ended)return;ended=true;if(videoInbox!=null)videoInbox.Revoke();if(guard!=null){guard.Dispose();guard=null;}var p=child;child=null;
    Exception failure=null,videoFailure=null;if(p!=null){try{if(!p.Stop())throw p.UnknownExit();}catch(Exception e){failure=e;}finally{try{p.Dispose();}catch(Exception e){if(failure==null)failure=e;}}}
    if(videoInbox!=null){try{videoInbox.Dispose();}catch(Exception){videoFailure=new UnconfirmedExitException();}}
    if(failure!=null&&videoFailure!=null)throw new AggregateException(failure,videoFailure);if(failure!=null)throw failure;if(videoFailure!=null)throw videoFailure;
   }
  }
  public void Dispose(){Stop();}
 }
}
