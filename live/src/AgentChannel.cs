using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using System.Web.Script.Serialization;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  sealed class QueueItem {
    public string id {get;set;}
    public string text {get;set;}
    public override string ToString(){return text;}
  }

  sealed class AgentView {
    public string protocol {get;set;}
    public int seq {get;set;}
    public string reply {get;set;}
    public string id {get;set;}
    public string profile {get;set;}
    public string agent {get;set;}
    public string session {get;set;}
    public string model {get;set;}
    public bool bound {get;set;}
    public bool intakeAllowed {get;set;}public string controlScopeStamp {get;set;}
    public bool paused {get;set;}
    public string selected {get;set;}
    public string goal {get;set;}
    public string activity {get;set;}
    public string evidence {get;set;}
    public string next {get;set;}
    public string progress {get;set;}
    public string context {get;set;}
    public int count {get;set;}
    public QueueItem[] queue {get;set;}
    public string[] tree {get;set;}
    public string[] memory {get;set;}
    public string[] results {get;set;}
    public string[] approvals {get;set;}
    public string[] details {get;set;}
  }

  sealed class AgentChannel:IDisposable {
    readonly List<PinnedFile> modules=new List<PinnedFile>();
    readonly Dispatcher dispatcher;
    readonly Action<AgentView> receive;
    readonly Action lost;
    readonly Queue<string> frames=new Queue<string>();
    readonly AutoResetEvent available=new AutoResetEvent(false);
    readonly object gate=new object(),lifecycle=new object();
    readonly List<UnconfirmedExitException> unresolved=new List<UnconfirmedExitException>();
    bool startAttempted,resourcesReleased,writeUnconfirmed,controlAuthorized,videoAuthorized;
    string inFlight;
    internal bool WriteUnconfirmed{get{lock(gate){return writeUnconfirmed;}}}
    internal bool ControlAuthorized{get{lock(gate){return controlAuthorized;}}}
    internal bool VideoAuthorized{get{lock(gate){return videoAuthorized;}}}
    [DllImport("kernel32.dll",SetLastError=true)]static extern uint WaitForSingleObject(SafeWaitHandle handle,uint milliseconds);
    OwnedProcess child=null;
    Thread reader=null,writer=null;
    volatile bool closed;
    int failed;

    internal AgentChannel(Dispatcher ui,Action<AgentView> update,Action fail){
      dispatcher=ui;receive=update;lost=fail;
    }
    internal bool IsHealthy{get{return !closed&&child!=null&&Volatile.Read(ref failed)==0;}}
    internal bool Start(){lock(lifecycle){
      if(closed||startAttempted)return false;startAttempted=true;
#if LOCAL_INTAKE
      try {
        string root=Path.GetFullPath(ReviewPins.Root), entry=Path.GetFullPath(Path.Combine(root,ReviewPins.Entry));
        if(!String.Equals(Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\'),
            ReviewPins.Bin,StringComparison.OrdinalIgnoreCase))throw new IOException("review output moved");
        if(!entry.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new IOException("entry");
        foreach(var pin in ReviewPins.Modules()){
          string path=Path.GetFullPath(Path.Combine(root,pin.Key));
          if(!path.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new IOException("pin");
          modules.Add(new PinnedFile(path,pin.Value,false));
        }
        // Retain an independent executable pin alongside module pins until the original wait handle is confirmed.
        modules.Add(new PinnedFile(CompiledPin.NodePath,CompiledPin.NodeSHA,false));
        var node=new PinnedFile(CompiledPin.NodePath,CompiledPin.NodeSHA,false);
        try {child=new OwnedProcess(node,new[]{entry},root);}
        catch {node.Dispose();throw;}
        reader=new Thread(Read){IsBackground=true,Name="OrcaLive status"};
        writer=new Thread(Write){IsBackground=true,Name="OrcaLive intake"};
        reader.Start();writer.Start();
        return true;
      } catch(Exception e){RecordUnknown(e);Dispose();return false;}
#else
      // A release must bind a verified host and a current owner via StartFormal.
      return false;
#endif
    }
    }
    internal bool StartFormal(VerifiedInstallLifetime verifiedInstall,bool requestVideoTransport,bool requestControl){lock(lifecycle){
      if(closed||startAttempted||verifiedInstall==null)return false;startAttempted=true;
      ChildDependencyLease lease=null;
      PinnedFile node=null;
      try {
        verifiedInstall.RequireProductHost();
        var identity=verifiedInstall.RequireReleaseIdentity();
        TrustedHostRegistry.RequireCapabilities(identity,requestVideoTransport,requestControl);
        string root=identity.PackageRoot;
        var autonomousModules=verifiedInstall.AutonomousModules();
        var entryArtifact=verifiedInstall.Artifact("agent/formal-host.mjs");
        foreach(var pin in autonomousModules){
          string path=Path.GetFullPath(Path.Combine(root,pin.Key.Replace('/',Path.DirectorySeparatorChar)));
          if(!path.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase))throw new IOException("pin");
          modules.Add(new PinnedFile(path,pin.Value,true));
        }
        var nodeArtifact=verifiedInstall.Artifact("runtime/node.exe");
        modules.Add(new PinnedFile(nodeArtifact.Path,nodeArtifact.Hash,true));
        node=new PinnedFile(nodeArtifact.Path,nodeArtifact.Hash,true);
        lease=verifiedInstall.RetainForChild("runtime/node.exe");
        child=new OwnedProcess(node,new[]{entryArtifact.Path},root,null,lease,requestVideoTransport);
        node=null;lease=null;
        lock(gate){videoAuthorized=requestVideoTransport;controlAuthorized=requestControl;}
        reader=new Thread(Read){IsBackground=true,Name="OrcaLive formal status"};
        writer=new Thread(Write){IsBackground=true,Name="OrcaLive formal control"};
        reader.Start();writer.Start();
        return true;
      } catch(Exception e){
        if(lease!=null)lease.DisposeIfUnclaimed();
        if(node!=null)node.Dispose();
        RecordUnknown(e);Dispose();return false;
      }
    }}
    internal bool Post(string action,string id,string text){
      if(!IsHealthy)return false;
#if !LOCAL_INTAKE
      if(!ControlAuthorized)return false;
#endif
      var frame=new JavaScriptSerializer().Serialize(new {protocol="orca-live.ui/1",action=action,id=id,text=text});
      if(frame.Length>8192)return false;
      lock(gate){
        if(!IsHealthy||frames.Count>=32)return false;
        frames.Enqueue(frame);available.Set();
      }
      return true;
    }
    void Broken(){
      bool notify=false;Stream writeSide=null;
      lock(gate){
        if(!closed&&Interlocked.Exchange(ref failed,1)==0){
          if(inFlight!=null)writeUnconfirmed=true;
          frames.Clear();available.Set();notify=true;
          try{if(child!=null&&child.Input!=null)writeSide=child.Input.BaseStream;}catch{}
        }
      }
      if(notify){
        try{dispatcher.BeginInvoke(lost);}catch{}
        // Do not await a possibly blocked writer under gate. Close the actual write handle;
        // already admitted/in-flight bytes may have reached the peer and remain unknown.
        try{if(writeSide!=null)writeSide.Close();}catch{}
      }
    }
    void Write(){
      try {
        while(IsHealthy){
          string frame=null;
          lock(gate){if(IsHealthy&&frames.Count>0){frame=frames.Dequeue();inFlight=frame;}}
          if(frame==null){if(!IsHealthy)return;available.WaitOne();continue;}
          bool returned=false;
          try{
            if(!IsHealthy)return;
            child.Input.WriteLine(frame);returned=true;
          }catch{Broken();return;}
          finally{lock(gate){if(!returned||!IsHealthy)writeUnconfirmed=true;inFlight=null;}}
        }
      } catch {Broken();}
    }
    void Read(){
      var json=new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=12};
      try {
        var b=new StringBuilder();
        int seq=0;
        while(!closed){
          int c=child.Output.Read();
          if(c<0)break;
          if(c!='\n'){if(b.Length>=65536)throw new IOException("large frame");b.Append((char)c);continue;}
          var view=json.Deserialize<AgentView>(b.ToString());
          b.Clear();
          if(view==null||view.protocol!="orca-live.ui/1"||view.seq!=++seq||
            view.queue==null||view.queue.Length>36||view.details==null||view.details.Length>24)
              throw new IOException("invalid status");
          if(IsHealthy)dispatcher.BeginInvoke(new Action<AgentView>(v=>{if(IsHealthy)receive(v);}),view);
        }
      } catch {} finally {Broken();}
    }
    bool RecordUnknown(Exception failure){
      var unknown=failure as UnconfirmedExitException;
      if(unknown!=null){if(!unresolved.Contains(unknown))unresolved.Add(unknown);return true;}
      var aggregate=failure as AggregateException;
      if(aggregate!=null){bool found=false;foreach(var inner in aggregate.InnerExceptions)found=RecordUnknown(inner)||found;return found;}
      return failure.InnerException!=null&&RecordUnknown(failure.InnerException);
    }
    // Only the exact original process wait handle (not a PID, timeout or ordinary child state)
    // may release an unresolved exit. Missing or failed observation leaves every source pin held.
    void ReleaseIfConfirmed(){
      if(!closed||resourcesReleased)return;
      for(int i=unresolved.Count-1;i>=0;i--){
        var pending=unresolved[i];var wait=pending.ProcessWait;
        if(wait==null||wait.IsClosed||wait.IsInvalid||WaitForSingleObject(wait,0)!=0)continue;
        if(pending.DependencyHold!=null)pending.DependencyHold.Dispose();
        wait.Dispose();unresolved.RemoveAt(i);
      }
      if(unresolved.Count!=0||(reader!=null&&reader.IsAlive)||(writer!=null&&writer.IsAlive))return;
      foreach(var p in modules)p.Dispose();
      modules.Clear();available.Dispose();resourcesReleased=true;
    }
    internal bool ExitUnconfirmed {get{lock(lifecycle){ReleaseIfConfirmed();return closed&&!resourcesReleased;}}}
    public void Dispose(){lock(lifecycle){
      if(closed){ReleaseIfConfirmed();return;}
      lock(gate){closed=true;if(inFlight!=null)writeUnconfirmed=true;frames.Clear();available.Set();}
      if(child!=null){
        try{if(!child.Stop())RecordUnknown(child.UnknownExit());}
        catch(Exception e){if(!RecordUnknown(e))RecordUnknown(child.UnknownExit());}
        finally{try{child.Dispose();}catch(Exception e){if(!RecordUnknown(e))RecordUnknown(new UnconfirmedExitException());}}
      }
      if(reader!=null&&reader.IsAlive)reader.Join(300);
      if(writer!=null&&writer.IsAlive)writer.Join(300);
      ReleaseIfConfirmed();
    }}
  }
}
