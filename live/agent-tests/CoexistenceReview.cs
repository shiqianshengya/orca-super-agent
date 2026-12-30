using System;
using System.Linq;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class CoexistenceReview {
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static IEnumerable<T> Nodes<T>(DependencyObject obj) where T:DependencyObject {
      if(obj is T)yield return (T)obj;
      int n=VisualTreeHelper.GetChildrenCount(obj);
      for(int i=0;i<n;i++)foreach(var node in Nodes<T>(VisualTreeHelper.GetChild(obj,i)))yield return node;
    }
    static Button ButtonOf(Window win,string name){return Nodes<Button>(win).First(x=>x.Name==name);}
    static void Check(bool condition,string reason){if(!condition)throw new InvalidOperationException(reason);}
    static void Press(Window win,string name){var b=ButtonOf(win,name);Check(b.IsEnabled&&b.IsVisible,"unavailable control "+name);b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
    static int Run(){
      int phase=0,exit=1;Companion original=null;long began=NativeClock.Now();
      var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(50)};
      timer.Tick+=delegate{
        Window main=Application.Current==null?null:Application.Current.MainWindow;
        try{
          if(NativeClock.Now()-began>12000)throw new TimeoutException("coexistence phase "+phase);
          if(main==null||!main.IsLoaded||!(main is AgentBar))return;
          Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");
          if(phase==0){
            Check(!ButtonOf(main,"Submit").IsEnabled,"unsigned agent submission must be disabled");
            var open=ButtonOf(main,"Observe");
            Check(open.IsVisible&&open.IsEnabled,"original observation must be directly accessible from unsigned main bar");
            Press(main,"Observe");phase=1;return;
          }
          if(phase==1){
            original=Application.Current.Windows.OfType<Companion>().SingleOrDefault();
            if(original==null||!original.IsVisible||!original.IsLoaded)return;
            Check(!ButtonOf(original,"ObserveStart").IsEnabled,"unsigned original observation must not start");
            Check(!Nodes<CheckBox>(original).Single().IsEnabled,"unsigned consent must be disabled");
            original.Close();phase=2;return;
          }
          if(phase==2){
            Check(!original.IsVisible,"closing viewer must hide it");
            Check(ReferenceEquals(original,Application.Current.Windows.OfType<Companion>().Single()),"closing viewer must retain the original controller/window");
            Press(main,"Observe");phase=3;return;
          }
          if(phase==3){
            Check(original.IsVisible&&ReferenceEquals(original,Application.Current.Windows.OfType<Companion>().Single()),"reopen must reuse exact original viewer");
            Press(main,"StopAgent");phase=4;return;
          }
          if(phase==4){
            Check(!original.IsVisible&&ReferenceEquals(original,Application.Current.Windows.OfType<Companion>().Single()),"stop must retain original unknown-capable controller");
            Press(main,"Observe");phase=5;return;
          }
          if(phase==5){
            Check(original.IsVisible&&ReferenceEquals(original,Application.Current.Windows.OfType<Companion>().Single()),"stop/reopen must not reset original lifecycle");
            Check(!ButtonOf(original,"ObserveStart").IsEnabled,"unsigned capture still blocked after reopen");
            exit=0;Console.WriteLine("original observation and AgentBar coexist; exact viewer retained across close/stop; unsigned capture and submit denied; no physical capture/input");
            timer.Stop();main.Close();
          }
        }catch(Exception ex){Console.Error.WriteLine(ex);exit=4;timer.Stop();if(main!=null)main.Close();else if(Application.Current!=null)Application.Current.Shutdown(4);}
      };
      timer.Start();int app=App.Main(new string[0]);Console.WriteLine("entry=App.Main appExit="+app+" reviewExit="+exit+" phase="+phase);
      return app==0?exit:app;
    }
  }
}
