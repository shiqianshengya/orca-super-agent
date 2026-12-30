using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace OrcaLiveProduct {
  static class AgentBarPendingDeniedReview {
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static IEnumerable<T> Nodes<T>(DependencyObject obj) where T:DependencyObject {
      if(obj is T)yield return (T)obj;
      for(int i=0;i<VisualTreeHelper.GetChildrenCount(obj);i++)
        foreach(var node in Nodes<T>(VisualTreeHelper.GetChild(obj,i)))yield return node;
    }
    static void Check(bool condition,string message){if(!condition)throw new InvalidOperationException(message);}
    static string Pending(Window w){return (string)typeof(AgentBar).GetField("pending",BindingFlags.NonPublic|BindingFlags.Instance).GetValue(w);}
    static int Run(){
      int phase=0,result=1;string original=null;long began=NativeClock.Now();
      string receipts=Path.Combine(ReviewPins.Root,"requests.ndjson");
      var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(25)};
      timer.Tick+=delegate{
        Window main=Application.Current==null?null:Application.Current.MainWindow;
        try{
          if(NativeClock.Now()-began>13000)throw new TimeoutException("phase "+phase);
          if(main==null||!main.IsLoaded||!(main is AgentBar))return;
          Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");
          var send=Nodes<Button>(main).First(b=>b.Name=="Submit");
          var input=Nodes<TextBox>(main).First(b=>b.Name=="Goal");
          if(phase==0){
            input.Text="isolated original pending";
            if(!send.IsEnabled)return;
            send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));original=Pending(main);
            Check(original.Length>0,"original operation id missing");
            phase=1;return;
          }
          var lines=File.Exists(receipts)?File.ReadAllLines(receipts):new string[0];
          if(phase==1){
            if(lines.Length<1||!Nodes<TextBlock>(main).Any(t=>t.Text=="revoked synthetic authority"))return;
            Check(Pending(main)==original&&input.Text=="isolated original pending","generic denied erased unknown original");
            Check(!send.IsEnabled,"revoked UI accepted new request");
            phase=2;return;
          }
          if(phase==2){
            if(!send.IsEnabled)return;
            send.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));phase=3;return;
          }
          if(phase==3){
            if(lines.Length<2)return;
            var serializer=new JavaScriptSerializer();
            var a=serializer.Deserialize<Dictionary<string,object>>(lines[0]);
            var b=serializer.Deserialize<Dictionary<string,object>>(lines[1]);
            Check(lines.Length==2&&String.Equals((string)a["action"],"submit")&&String.Equals((string)b["action"],"lookup"),"unknown resulted in new submit");
            Check((string)a["id"]==original&&(string)b["id"]==original&&Pending(main)==original,"lookup did not retain the original operation");
            Console.WriteLine("actual local pipe sent one submit and one lookup using same original id after denial and new fixture view");
            result=0;timer.Stop();main.Close();
          }
        }catch(Exception error){Console.Error.WriteLine(error);result=4;timer.Stop();if(Application.Current!=null)Application.Current.Shutdown(4);}
      };
      timer.Start();int app=App.Main(new string[0]);Console.WriteLine("entry=App.Main appExit="+app+" reviewExit="+result+" phase="+phase+" simulated authority, actual local IPC");
      return app==0?result:app;
    }
  }
}
