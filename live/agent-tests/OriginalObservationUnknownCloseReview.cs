using System;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class OriginalObservationUnknownCloseReview {
    sealed class UnknownFeed:IFeed {
      internal int Starts,Stops;
      public void Start(string token,long deadline,CaptureLine line,Action exit){Starts++;}
      public void Stop(){Stops++;throw new UnconfirmedExitException();}
      public void Dispose(){}
    }
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static IEnumerable<T> Nodes<T>(DependencyObject obj) where T:DependencyObject {
      if(obj is T)yield return (T)obj;
      for(int i=0;i<VisualTreeHelper.GetChildrenCount(obj);i++)
        foreach(var child in Nodes<T>(VisualTreeHelper.GetChild(obj,i)))yield return child;
    }
    static void Check(bool condition,string reason){if(!condition)throw new InvalidOperationException(reason);}
    static void Press(Window win,string name){var b=Nodes<Button>(win).First(x=>x.Name==name);Check(b.IsEnabled&&b.IsVisible,"unavailable "+name);b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
    static int Run(){
      int phase=0,result=1;long began=NativeClock.Now();Companion viewer=null;Controller exact=null;var feed=new UnknownFeed();
      var field=typeof(Companion).GetField("controller",BindingFlags.NonPublic|BindingFlags.Instance);
      var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(50)};
      timer.Tick+=delegate{
        Window main=Application.Current==null?null:Application.Current.MainWindow;
        try{
          if(NativeClock.Now()-began>12000)throw new TimeoutException("phase "+phase);
          if(main==null||!main.IsLoaded||!(main is AgentBar))return;
          Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");
          if(phase==0){Press(main,"Observe");phase=1;return;}
          if(phase==1){
            viewer=Application.Current.Windows.OfType<Companion>().SingleOrDefault();
            if(viewer==null||!viewer.IsVisible||!viewer.IsLoaded)return;
            ((Controller)field.GetValue(viewer)).Dispose();
            exact=new Controller(()=>feed,NativeClock.Now);field.SetValue(viewer,exact);
            Check(exact.Begin(true),"toy observation did not start");
            exact.Stop();
            Check(exact.State==CaptureState.ExitUnknown&&!exact.CanBegin&&exact.HasUnconfirmedLifecycle,"fixture unknown not established");
            phase=2;
            main.Close(); // Old code exits the app immediately; new code must cancel this real close.
            Check(main.IsVisible,"main closed with original observation unknown");
            return;
          }
          if(phase==2){
            Check(main.IsVisible&&ReferenceEquals(viewer,Application.Current.Windows.OfType<Companion>().Single()),"original viewer lost while observation unknown");
            Check(ReferenceEquals(exact,field.GetValue(viewer))&&exact.State==CaptureState.ExitUnknown&&!exact.CanBegin,"original Controller lost");
            Check(!exact.Begin(true)&&feed.Starts==1&&feed.Stops==1,"unknown was restarted");
            main.Close();Check(main.IsVisible,"second close discarded unknown observation");
            result=0;timer.Stop();
            // Test-harness-only forced shutdown of the synthetic private process after asserting both rejected closes.
            // No real capture/provider or unconfirmed physical process is involved.
            Application.Current.Shutdown(0);
          }
        }catch(Exception e){Console.Error.WriteLine(e);result=4;timer.Stop();if(Application.Current!=null)Application.Current.Shutdown(4);}
      };
      timer.Start();int app=App.Main(new string[0]);Console.WriteLine("entry=App.Main appExit="+app+" reviewExit="+result+" phase="+phase+" synthetic unknown observation; no capture/input");
      return app==0?result:app;
    }
  }
}
