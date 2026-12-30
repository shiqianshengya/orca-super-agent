using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Globalization;using Microsoft.Win32.SafeHandles;
namespace OrcaLiveProduct{
 sealed class CoordinatorLink:IDisposable {
  readonly object mutex=new object();readonly string node,entry,root,nodeHash;readonly Dictionary<string,string> modules; readonly bool protectedInstall;readonly VerifiedInstallLifetime verifiedLifetime;
  readonly List<PinnedFile> files=new List<PinnedFile>();OwnedProcess process;readonly AutoResetEvent replyEvent=new AutoResetEvent(false);
  Thread readThread;string response;bool waiting,bad,closed,selectedAck,armSent;long deadline;string token;long sequence;
  public CoordinatorLink(string nodePath,string nodeSha,string entryPath,string package,Dictionary<string,string> pins,bool production,VerifiedInstallLifetime lifetime=null){
   node=nodePath;nodeHash=nodeSha;entry=entryPath;root=package;modules=new Dictionary<string,string>(pins,StringComparer.Ordinal);protectedInstall=production;verifiedLifetime=lifetime;
  }
  public void Start(string generation,long until,Action disconnected){
   lock(mutex){
    if(closed||process!=null)throw new InvalidOperationException();token=generation;deadline=until;
    if(protectedInstall){if(verifiedLifetime==null)throw new IOException("verified release lifetime missing");verifiedLifetime.RequireProductionArtifact("runtime/node.exe",node,nodeHash);verifiedLifetime.RequireProductionCoordinator(root,entry,modules);}
    try{
     foreach(var kv in modules){string path=Path.GetFullPath(Path.Combine(root,kv.Key));if(!path.StartsWith(Path.GetFullPath(root).TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("module outside package");files.Add(new PinnedFile(path,kv.Value,protectedInstall));}
     var exe=new PinnedFile(node,nodeHash,protectedInstall);try{process=new OwnedProcess(exe,new[]{entry},root,null,protectedInstall?verifiedLifetime.RetainForChild("runtime/node.exe"):null);}catch{exe.Dispose();throw;}
     var owned=process;
     var reader=new Thread(delegate(){
      try{var s=owned.Output;var b=new StringBuilder(160);for(;;){int c=s.Read();if(c<0)break;if(c=='\n'){Accept(b.ToString().TrimEnd('\r'));b.Clear();}else{if(b.Length>=160)throw new IOException("oversized response");b.Append((char)c);}}}catch{}finally{bool unexpected;lock(mutex){unexpected=!closed;if(unexpected)bad=true;replyEvent.Set();}if(unexpected)disconnected();}
     });reader.IsBackground=true;readThread=reader;reader.Start();
    }catch{foreach(var f in files)f.Dispose();files.Clear();throw;}
   }
   long remaining=deadline-NativeClock.Now();if(remaining<=0||remaining>60000)throw new InvalidOperationException("capture lease expired");
   Exchange("START\t"+generation+"\t"+remaining.ToString(CultureInfo.InvariantCulture),"READY",0);
  }
  void Accept(string line){lock(mutex){if(closed)return;if(!waiting||response!=null){bad=true;}else response=line;replyEvent.Set();}}
  void Exchange(string line,string expected,long seq){
   OwnedProcess p;
   lock(mutex){if(closed||bad||waiting||process==null||NativeClock.Now()>=deadline)throw new InvalidOperationException("coordinator unavailable");waiting=true;response=null;replyEvent.Reset();p=process;}
   try{
    p.Input.WriteLine(line);
    long remaining=deadline-NativeClock.Now();if(remaining<=0||!replyEvent.WaitOne((int)Math.Min(remaining,850)))throw new IOException("coordinator timeout");
    lock(mutex){
     if(bad||closed||response!="orca.coord/1\t"+token+"\t"+expected+"\t"+seq.ToString(CultureInfo.InvariantCulture)||NativeClock.Now()>=deadline)throw new IOException("unverified coordinator receipt");
    }
   }finally{lock(mutex){waiting=false;response=null;}}
  }
  bool LiveLocked(){return !closed&&!bad&&process!=null&&process.IsAlive&&NativeClock.Now()<deadline;}
  public SafeWaitHandle DuplicateGuard(){lock(mutex){if(!LiveLocked())throw new IOException("coordinator not live");return process.DuplicateLifetimeGuard();}}
  // The Controller invokes this only while its revocation/send fence is held.
  // Local coordinator EOF/Stop observation serializes on the same link lock. Physical process death
  // is also checked independently by native through the inherited non-rebindable wait handle.
  public void CommitSelected(Action sendArm){lock(mutex){if(!LiveLocked()||!selectedAck||armSent||sequence!=2)throw new IOException("selection not admitted");armSent=true;sendArm();}}
  public void Observe(string line){
   var fields=line.Split('\t');if(fields.Length!=9||fields[1]!=token)throw new IOException("capture source mismatch");
   long seq;if(!Int64.TryParse(fields[2],NumberStyles.None,CultureInfo.InvariantCulture,out seq)||seq!=sequence+1)throw new IOException("capture sequence mismatch");
   Exchange("OBS\t"+line,"OK",seq);lock(mutex){if(!LiveLocked())throw new IOException("coordinator disconnected");sequence=seq;if(seq==2&&fields[3]=="selected")selectedAck=true;}
  }
  public void Stop(){
   OwnedProcess p;lock(mutex){if(closed)return;closed=true;p=process;process=null;replyEvent.Set();}
   Exception processError=null,readerError=null;try{if(p!=null){try{if(!p.Stop())throw p.UnknownExit();}catch(Exception e){processError=e;}finally{try{p.Dispose();}catch(Exception e){if(processError==null)processError=e;}}}}
   finally{try{foreach(var f in files)f.Dispose();files.Clear();if(readThread!=null&&Thread.CurrentThread!=readThread){if(!readThread.Join(1000))readerError=new UnconfirmedExitException();}replyEvent.Dispose();}catch(Exception e){readerError=e;}}if(processError!=null&&readerError!=null)throw new AggregateException(processError,readerError);if(processError!=null)throw processError;if(readerError!=null)throw readerError;
  }
  public void Dispose(){Stop();}
 }
 sealed class PairedFeed:IFeed {
  readonly IFeed native;readonly CoordinatorLink link;readonly Action afterSelectedAck;volatile bool ended;
  public PairedFeed(IFeed capture,CoordinatorLink coordinator,Action testAfterSelectedAck=null){native=capture;link=coordinator;afterSelectedAck=testAfterSelectedAck;}
  public void Start(string token,long deadline,CaptureLine line,Action exit){
   if(ended)throw new InvalidOperationException();link.Start(token,deadline,()=>{if(!ended)exit();});if(ended)throw new InvalidOperationException();
   var guarded=native as IGuardedFeed;if(guarded==null)throw new IOException("lifetime guard adapter absent");guarded.BindGuard(link.DuplicateGuard());
   native.Start(token,deadline,(s,_unused)=>{
    if(ended)return false;
    try{
     link.Observe(s);
     if(s.Split('\t')[3]=="selected"){
      var arm=native as IArmable;if(arm==null)throw new IOException("capture arm adapter absent");
      if(afterSelectedAck!=null)afterSelectedAck(); // synthetic race seam, not set by product
      // No send after this callback. Controller atomically accepts and commits, or refuses.
      return line(s,()=>link.CommitSelected(()=>arm.Arm(token,deadline)));
     }
     return line(s,null);
    }catch{if(!ended)exit();return false;}
   },()=>{if(!ended)exit();});
  }
  public void Stop(){ended=true;Exception a=null,b=null;try{native.Stop();}catch(Exception e){a=e;}try{link.Stop();}catch(Exception e){b=e;}if(a!=null&&b!=null)throw new AggregateException(a,b);if(a!=null)throw a;if(b!=null)throw b;}
  public void Dispose(){Stop();}
 }
}