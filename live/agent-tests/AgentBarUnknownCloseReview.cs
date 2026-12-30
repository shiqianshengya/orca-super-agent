using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class AgentBarUnknownCloseReview {
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static IEnumerable<T> Nodes<T>(DependencyObject obj) where T:DependencyObject {
      if(obj is T)yield return (T)obj;
      for(int i=0;i<VisualTreeHelper.GetChildrenCount(obj);i++)
        foreach(var child in Nodes<T>(VisualTreeHelper.GetChild(obj,i)))yield return child;
    }
    static void Check(bool condition,string reason){if(!condition)throw new InvalidOperationException(reason);}
    static int Run(){
      int phase=0,result=1;long began=NativeClock.Now();AgentChannel channel=null;
      var simulated=new ManualResetEvent(false);
      var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(50)};
      timer.Tick+=delegate{
        Window main=Application.Current==null?null:Application.Current.MainWindow;
        try{
          if(NativeClock.Now()-began>10000)throw new TimeoutException("retirement phase "+phase);
          if(main==null||!main.IsLoaded||!(main is AgentBar))return;
          Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");
          if(phase==0){
            channel=(AgentChannel)typeof(AgentBar).GetField("channel",BindingFlags.NonPublic|BindingFlags.Instance).GetValue(main);
            // Synthetic missing process exit proof only; actual WPF Closing/Cancel and state routing.
            var record=typeof(AgentChannel).GetMethod("RecordUnknown",BindingFlags.NonPublic|BindingFlags.Instance);
            Check((bool)record.Invoke(channel,new object[]{new UnconfirmedExitException(simulated.SafeWaitHandle)}),"retirement marker refused");
            main.Close();phase=1;return;
          }
          if(phase==1){
            Check(main.IsVisible&&channel.ExitUnconfirmed,"unknown exit did not retain main window");
            Check(!Nodes<Button>(main).First(b=>b.Name=="Submit").IsEnabled,"unknown exit allowed submission");
            Check(!channel.Start(),"unknown exit allowed relaunch");
            simulated.Set();
            Check(!channel.ExitUnconfirmed&&!channel.Start(),"original signal did not retain retirement");
            result=0;timer.Stop();main.Close();
          }
        }catch(Exception e){Console.Error.WriteLine(e);result=4;timer.Stop();try{simulated.Set();}catch{}if(main!=null)main.Close();else if(Application.Current!=null)Application.Current.Shutdown(4);}
      };
      timer.Start();int app=App.Main(new string[0]);simulated.Dispose();
      Console.WriteLine("entry=App.Main appExit="+app+" reviewExit="+result+" phase="+phase+" synthetic exit proof; no capture/input");
      return app==0?result:app;
    }
  }
}
