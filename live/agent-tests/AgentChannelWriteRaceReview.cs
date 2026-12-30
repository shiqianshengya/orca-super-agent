using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Reflection;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class AgentChannelWriteRaceReview {
    // Deterministically hold the actual writer call before its base StreamWriter reaches the real OS pipe.
    sealed class HeldWriter:StreamWriter {
      internal readonly ManualResetEvent Entered=new ManualResetEvent(false),Release=new ManualResetEvent(false),Completed=new ManualResetEvent(false);
      internal bool WriteFailed;
      internal HeldWriter(Stream s):base(s,new UTF8Encoding(false),1024,true){AutoFlush=true;}
      public override void WriteLine(string value){
        try{
          File.WriteAllText(Path.Combine(ReviewPins.Root,"writer-entered.txt"),"entered");
          Entered.Set();
          if(!Release.WaitOne(5000))throw new TimeoutException("held local pipe");
          base.WriteLine(value);
        }catch{WriteFailed=true;throw;}finally{Completed.Set();}
      }
    }
    static void Need(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
    [STAThread]static int Main(){
      var channel=new AgentChannel(Dispatcher.CurrentDispatcher,_=>{},()=>{});
      HeldWriter writer=null;StreamWriter original=null;
      try{
        Need(channel.Start(),"start failed");
        var child=(OwnedProcess)typeof(AgentChannel).GetField("child",BindingFlags.NonPublic|BindingFlags.Instance).GetValue(channel);
        original=child.Input;writer=new HeldWriter(original.BaseStream);
        typeof(OwnedProcess).GetProperty("Input").SetValue(child,writer,null);
        Need(channel.Post("submit","race-original","isolated toy payload"),"admission failed");
        Need(writer.Entered.WaitOne(5000),"writer did not reach actual pipe call");
        // The toy child observes the gate file and sends a malformed frame; the actual Read loop must fail.
        long start=NativeClock.Now();
        while(channel.IsHealthy&&NativeClock.Now()-start<5000)Thread.Sleep(10);
        Need(!channel.IsHealthy,"actual reader failure not observed");
        Need(!channel.Post("submit","must-not-send","another toy payload"),"new post after failure");
        start=NativeClock.Now();
        while(writer.BaseStream.CanWrite&&NativeClock.Now()-start<1000)Thread.Sleep(10);
        bool closedBeforeRelease=!writer.BaseStream.CanWrite;
        writer.Release.Set();
        Need(writer.Completed.WaitOne(5000),"writer did not finish");
        Thread.Sleep(350);
        string received=Path.Combine(ReviewPins.Root,"pipe-received.log");
        string content=File.Exists(received)?File.ReadAllText(received):"";
        Console.WriteLine("readerFailed=true pipeClosedBeforeRelease="+closedBeforeRelease+" writeFailed="+writer.WriteFailed+" bytes="+Encoding.UTF8.GetByteCount(content));
        Need(!content.Contains("race-original")&&!content.Contains("must-not-send"),"late frame physically reached isolated child stdin");
        Need(closedBeforeRelease&&writer.WriteFailed,"failed channel did not close physical write side");
        var unresolved=typeof(AgentChannel).GetProperty("WriteUnconfirmed",BindingFlags.NonPublic|BindingFlags.Instance);
        Need(unresolved!=null&&(bool)unresolved.GetValue(channel,null),"in-flight write lost its unknown marker");
        channel.Dispose();
        Need(!channel.Start(),"retired channel reopened");
        return 0;
      }catch(Exception e){Console.Error.WriteLine(e);return 4;}
      finally{if(writer!=null)writer.Release.Set();try{channel.Dispose();}catch(Exception e){Console.Error.WriteLine(e);}GC.KeepAlive(original);}
    }
  }
}
