using System;
using System.IO;
using System.Threading;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class AgentChannelStartReview {
    static string[] Markers(){
      string p=Path.Combine(ReviewPins.Root,"launches.txt");
      return File.Exists(p)?File.ReadAllLines(p):new string[0];
    }
    static void WaitForFirst(){
      long start=NativeClock.Now();
      while(Markers().Length<1&&NativeClock.Now()-start<5000)Thread.Sleep(25);
      if(Markers().Length!=1)throw new InvalidOperationException("first node child did not register");
    }
    [STAThread]static int Main(){
      var channel=new AgentChannel(Dispatcher.CurrentDispatcher,_=>{},()=>{});
      try{
        if(!channel.Start())throw new InvalidOperationException("first owned process did not start");
        WaitForFirst();
        bool second=channel.Start();
        Thread.Sleep(250);
        Console.WriteLine("secondStart="+second+" markers="+String.Join(",",Markers()));
        if(second||Markers().Length!=1)throw new InvalidOperationException("a second Start created a new child");
        channel.Dispose();
        if(channel.Start())throw new InvalidOperationException("disposed channel was reopened");
        Console.WriteLine("one owned local child; repeated and post-disposal Start refused");
        return 0;
      }catch(Exception e){Console.Error.WriteLine(e);return 4;}
      finally{try{channel.Dispose();}catch(Exception e){Console.Error.WriteLine(e);}}
    }
  }
}
