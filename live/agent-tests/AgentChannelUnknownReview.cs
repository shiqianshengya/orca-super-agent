using System;
using System.IO;
using System.Collections.Generic;
using System.Reflection;
using System.Threading;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class AgentChannelUnknownReview {
    static void Require(bool valid,string reason){if(!valid)throw new InvalidOperationException(reason);}
    static bool WriteLocked(string target){
      try{using(var f=new FileStream(target,FileMode.Open,FileAccess.Write,FileShare.None)){}return false;}
      catch(IOException){return true;}
    }
    [STAThread]static int Main(){
      try{
        var field=typeof(AgentChannel).GetField("modules",BindingFlags.NonPublic|BindingFlags.Instance);
        var record=typeof(AgentChannel).GetMethod("RecordUnknown",BindingFlags.NonPublic|BindingFlags.Instance);
        Require(field!=null&&record!=null,"test seam missing");
        var target=Path.Combine(ReviewPins.Root,ReviewPins.Entry);
        var sha=ReviewPins.Modules()[ReviewPins.Entry];
        var channel=new AgentChannel(Dispatcher.CurrentDispatcher,_=>{},()=>{});
        ((List<PinnedFile>)field.GetValue(channel)).Add(new PinnedFile(target,sha,false));
        using(var simulatedWait=new ManualResetEvent(false)){
          // Synthetic kernel event models an unavailable process observation; this is NOT an actual process receipt.
          Require((bool)record.Invoke(channel,new object[]{new UnconfirmedExitException(simulatedWait.SafeWaitHandle)}),"unknown not recorded");
          Require(WriteLocked(target),"initial pin absent");
          channel.Dispose();
          Require(channel.ExitUnconfirmed&&WriteLocked(target),"unknown wait released live source pin");
          Require(!channel.Start()&&channel.ExitUnconfirmed,"unknown exit allowed another launch");
          simulatedWait.Set();
          Require(!channel.ExitUnconfirmed&&!WriteLocked(target),"verified signal failed to release pins");
          Require(!channel.Start(),"retired channel reopened after signal");
        }
        var noProof=new AgentChannel(Dispatcher.CurrentDispatcher,_=>{},()=>{});
        ((List<PinnedFile>)field.GetValue(noProof)).Add(new PinnedFile(target,sha,false));
        Require((bool)record.Invoke(noProof,new object[]{new UnconfirmedExitException()}),"missing handle not represented");
        noProof.Dispose();noProof.Dispose();
        Require(noProof.ExitUnconfirmed&&WriteLocked(target)&&!noProof.Start(),"missing original handle released pin or replayed");
        Console.WriteLine("synthetic wait: actual file sharing denies modification until original handle signal; missing handle stays pinned; retired channel never starts");
        GC.KeepAlive(noProof);
        return 0;
      }catch(Exception e){Console.Error.WriteLine(e);return 4;}
    }
  }
}
