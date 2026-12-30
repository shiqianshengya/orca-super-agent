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
 static class ControlReceiptRestartReview {
  [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
  static BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Instance;
  static T Field<T>(Window w,string name){return (T)typeof(AgentBar).GetField(name,flags).GetValue(w);}
  static IEnumerable<T> Nodes<T>(DependencyObject o) where T:DependencyObject{if(o is T)yield return (T)o;for(int i=0;i<VisualTreeHelper.GetChildrenCount(o);i++)foreach(var x in Nodes<T>(VisualTreeHelper.GetChild(o,i)))yield return x;}
  static Button FindButton(Window w,string name){return Nodes<Button>(w).First(b=>b.Name==name);}
  static void Check(bool b,string m){if(!b)throw new InvalidOperationException(m);}
  static void Press(Button b){Check(b.IsEnabled&&b.IsVisible,"button unavailable "+b.Name);b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
  static string ReadJournal(string path){using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite))using(var reader=new StreamReader(file))return reader.ReadToEnd();}
  static int Run(){string entry=Path.Combine(ReviewPins.Root,ReviewPins.Entry),journal=entry+".control-journal",requests=Path.Combine(Path.GetDirectoryName(entry),"requests.ndjson");bool restart=File.Exists(requests)&&File.ReadAllLines(requests).Length>0;string original=null;int phase=0;long began=NativeClock.Now();var parser=new JavaScriptSerializer();
   if(restart){var previous=File.ReadAllLines(requests);Check(previous.Length==1,"old command count");var req=parser.Deserialize<Dictionary<string,object>>(previous[0]);Check((string)req["action"]=="pause","old original is not pause");original=(string)req["id"];}
   var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(40)};timer.Tick+=delegate {
    Window main=Application.Current==null?null:Application.Current.MainWindow;
    try{if(NativeClock.Now()-began>12000)throw new TimeoutException("phase "+phase);if(main==null||!main.IsLoaded||!(main is AgentBar))return;Check(PrivateDisplay.IsPrivate(),"interactive refused");if(!Field<bool>(main,"ready"))return;
     if(phase==0){if(restart){Check(Field<string>(main,"pendingControl")==original&&Field<string>(main,"pendingControlAction")=="pause"&&Field<string>(main,"pendingControlScope")==new string('a',64)&&Field<bool>(main,"localTakeover"),"original journal not restored");Check(!FindButton(main,"Observe").IsEnabled&&!FindButton(main,"Submit").IsEnabled,"restart authorized capture or new goal");Check(File.ReadAllLines(requests).Length==1,"automatically resent before user lookup");}
      Press(FindButton(main,"Takeover"));phase=1;return;}
     var lines=File.Exists(requests)?File.ReadAllLines(requests):new string[0];
     if(phase==1&&!restart&&lines.Length==1){var req=parser.Deserialize<Dictionary<string,object>>(lines[0]);original=(string)req["id"];Check((string)req["action"]=="pause"&&original.Length==32,"original request was not sent precisely once");Check(ReadJournal(journal).Contains("P\t"+original+"\tpause\t"+new string('a',64)+"\t"),"original intent not persisted before post");main.Close();Check(main.IsVisible&&Field<string>(main,"pendingControl")==original,"unknown control allowed normal close");Console.WriteLine("PASS first real private App.Main sent one pause, exact ID/action/scope/epoch durably prepared, no ACK, graceful close rejected; deliberate own test-process exit 73");timer.Stop();Environment.Exit(73);}
     if(phase==1&&restart&&lines.Length>=2){Check(lines.Length==2,"unexpected duplicate remote command");var req=parser.Deserialize<Dictionary<string,object>>(lines[1]);Check((string)req["action"]=="control_lookup"&&(string)req["text"]=="pause"&&(string)req["id"]==original,"restart resent or wrong original action query");Check(Field<string>(main,"pendingControl")==original&&Field<bool>(main,"localTakeover"),"unknown reply cleared original");Check(!FindButton(main,"Observe").IsEnabled&&!FindButton(main,"Submit").IsEnabled,"unknown reply enabled capture/action");main.Close();Check(main.IsVisible&&ReadJournal(journal).Contains("P\t"+original+"\tpause\t"+new string('a',64)+"\t"),"pending journal dropped");Console.WriteLine("PASS second actual private App.Main reopened durable exact original ID/action/scope/epoch, no autonomous resend, user triggered read-only original lookup, unknown retained and graceful close rejected; deliberate own test-process exit 74");timer.Stop();Environment.Exit(74);}
    }catch(Exception e){Console.WriteLine("RED "+e);timer.Stop();Environment.Exit(4);}
   };timer.Start();return App.Main(new string[0]);
  }
 }
}
