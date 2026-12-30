using System;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class CoexistenceUnknownReview {
    sealed class UnknownFeed:IFeed {
      public int Starts,Stops,Disposals;
      public string Generation;
      public CaptureLine Line;
      public Action Exit;
      public void Start(string token,long deadline,CaptureLine line,Action exit){
        Starts++;Generation=token;Line=line;Exit=exit;
        if(!line("orca.capture/1\t"+token+"\t1\tpicking\t0\t0\t0\t0\t0",null))throw new InvalidOperationException("initial line refused");
      }
      public void Stop(){Stops++;throw new UnconfirmedExitException();}
      public void Dispose(){Disposals++;}
    }
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static IEnumerable<T> Nodes<T>(DependencyObject obj) where T:DependencyObject {
      if(obj is T)yield return (T)obj;
      for(int i=0;i<VisualTreeHelper.GetChildrenCount(obj);i++)
        foreach(var node in Nodes<T>(VisualTreeHelper.GetChild(obj,i)))yield return node;
    }
    static void Check(bool condition,string reason){if(!condition)throw new InvalidOperationException(reason);}
    static void Press(Window win,string name){var b=Nodes<Button>(win).First(x=>x.Name==name);Check(b.IsEnabled&&b.IsVisible,"unavailable control "+name);b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
    static int Run(){
      var field=typeof(Companion).GetField("controller",BindingFlags.NonPublic|BindingFlags.Instance);
      Check(field!=null,"controller not found");
      int phase=0,result=1;long began=NativeClock.Now();
      Companion viewer=null;Controller exact=null;var feed=new UnknownFeed();
      var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(50)};
      timer.Tick+=delegate{
        Window main=Application.Current==null?null:Application.Current.MainWindow;
        try{
          if(NativeClock.Now()-began>12000)throw new TimeoutException("unknown phase "+phase);
          if(main==null||!main.IsLoaded||!(main is AgentBar))return;
          Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");
          if(phase==0){Press(main,"Observe");phase=1;return;}
          if(phase==1){
            viewer=Application.Current.Windows.OfType<Companion>().SingleOrDefault();
            if(viewer==null||!viewer.IsVisible||!viewer.IsLoaded)return;
            // Test only: replace the unsigned idle controller with an actual Controller over a faulting in-memory feed.
            // No production capture/client is started. Exercise the same original lifecycle and WPF owner event routing.
            ((Controller)field.GetValue(viewer)).Dispose();
            exact=new Controller(()=>feed,NativeClock.Now);field.SetValue(viewer,exact);
            Check(exact.Begin(true)&&feed.Starts==1,"admission did not start toy feed exactly once");
            viewer.Close();
            Check(exact.State==CaptureState.ExitUnknown&&exact.HasUnconfirmedLifecycle&&!exact.CanBegin,"unknown stop must remain fail closed");
            phase=2;return;
          }
          if(phase==2){
            Check(!viewer.IsVisible&&ReferenceEquals(viewer,Application.Current.Windows.OfType<Companion>().Single()),"original viewer must be retained");
            Check(ReferenceEquals(field.GetValue(viewer),exact),"original Controller must be retained");
            Check(!feed.Line("orca.capture/1\t"+feed.Generation+"\t2\tselected\t128\t128\t0\t0\t0",()=>{throw new Exception("late commit called");}),"late callback accepted");
            feed.Exit();
            Press(main,"Observe");phase=3;return;
          }
          if(phase==3){
            Check(viewer.IsVisible&&ReferenceEquals(field.GetValue(viewer),exact),"unknown controller changed on reopen");
            Check(exact.State==CaptureState.ExitUnknown&&exact.HasUnconfirmedLifecycle&&!exact.CanBegin,"late exit erased unknown");
            Check(!exact.Begin(true)&&feed.Starts==1,"unknown was resent");
            Press(main,"StopAgent");phase=4;return;
          }
          if(phase==4){
            Check(!viewer.IsVisible&&ReferenceEquals(field.GetValue(viewer),exact),"unknown controller changed on stop");
            Press(main,"Observe");phase=5;return;
          }
          if(phase==5){
            Check(viewer.IsVisible&&ReferenceEquals(field.GetValue(viewer),exact),"unknown controller changed on second reopen");
            Check(exact.State==CaptureState.ExitUnknown&&!exact.CanBegin&&feed.Starts==1&&feed.Stops==1&&feed.Disposals==1,"unknown action replay or release");
            Check(!Nodes<Button>(viewer).First(x=>x.Name=="ObserveStart").IsEnabled,"unsigned capture became executable");
            result=0;Console.WriteLine("synthetic feed: actual Controller retained unknown stop and ignored late selected/exit across WPF close/stop/reopen; starts=1 stops=1 disposals=1; no product capture or OS input");
            // Explicit test-only teardown after all synthetic unknown assertions. Product Close refuses unknown.
            timer.Stop();Application.Current.Shutdown(0);
          }
        }catch(Exception e){Console.Error.WriteLine(e);result=4;timer.Stop();if(Application.Current!=null)Application.Current.Shutdown(4);}
      };
      timer.Start();int code=App.Main(new string[0]);Console.WriteLine("entry=App.Main appExit="+code+" reviewExit="+result+" phase="+phase);
      return code==0?result:code;
    }
  }
}
