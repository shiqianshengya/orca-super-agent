using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
namespace OrcaLiveProduct {
 static class IntegratedProductUiReview {
  [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
  static IEnumerable<T> Nodes<T>(DependencyObject o) where T:DependencyObject{if(o is T)yield return (T)o;for(int i=0;i<VisualTreeHelper.GetChildrenCount(o);i++)foreach(var x in Nodes<T>(VisualTreeHelper.GetChild(o,i)))yield return x;}
  static void Check(bool ok,string reason){if(!ok)throw new InvalidOperationException(reason);}
  static Button FindButton(Window w,string name){return Nodes<Button>(w).First(b=>b.Name==name);}
  static void Press(Button b){Check(b.IsEnabled&&b.IsVisible,"button unavailable "+b.Name);b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
  static void RenderOwnWindow(Window w,string name){Check(PrivateDisplay.IsPrivate()&&w.IsLoaded&&w.IsVisible,"refuse nonprivate or nonown window");w.UpdateLayout();var root=(Visual)w.Content;int width=(int)Math.Ceiling(w.ActualWidth*2),height=(int)Math.Ceiling(w.ActualHeight*2);Check(width>0&&height>0,"layout");var bitmap=new RenderTargetBitmap(width,height,192,192,PixelFormats.Pbgra32);bitmap.Render(root);var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(bitmap));using(var stream=new FileStream(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,name),FileMode.CreateNew,FileAccess.Write))encoder.Save(stream);Console.WriteLine("rendered actual own product visual "+name+" "+width+"x"+height+" (not desktop capture)");}
  static int Run(){int phase=0,result=1;long began=NativeClock.Now();Companion companion=null;var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(50)};
   timer.Tick+=delegate{
    Window main=Application.Current==null?null:Application.Current.MainWindow;
    try{if(NativeClock.Now()-began>12000)throw new TimeoutException("phase "+phase);if(main==null||!main.IsLoaded||!(main is AgentBar))return;Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");
     if(phase==0){var goal=Nodes<TextBox>(main).First(x=>x.Name=="Goal");Check(goal.IsEnabled&&!FindButton(main,"Submit").IsEnabled,"unsigned production submitted goal");goal.Text="整理并核对项目资料，等待正式授权";Check(goal.Text.Length>0&&!FindButton(main,"Submit").IsEnabled,"freeform goal incorrectly submitted");RenderOwnWindow(main,"OrcaLive-actual-product-goal-closed.png");Press(FindButton(main,"Observe"));phase=1;return;}
     if(phase==1){companion=Application.Current.Windows.OfType<Companion>().SingleOrDefault();if(companion==null||!companion.IsLoaded||!companion.IsVisible)return;
      var consent=Nodes<CheckBox>(companion).First(x=>x.Name=="VideoConsent");var image=Nodes<Image>(companion).First(x=>x.Name=="LiveVideoImage");var status=Nodes<TextBlock>(companion).First(x=>x.Name=="LiveVideoStatus");Check(!consent.IsEnabled&&!FindButton(companion,"ObserveStart").IsEnabled&&image.Source==null&&status.Text.Contains("视频关闭"),"unsigned real product capture not denied");RenderOwnWindow(companion,"OrcaLive-actual-product-video-closed.png");Press(FindButton(main,"Takeover"));phase=2;return;}
     if(phase==2){Check(!companion.IsVisible&&!FindButton(main,"Observe").IsEnabled&&!FindButton(main,"Submit").IsEnabled,"takeover local fence absent");var notice=Nodes<TextBlock>(main).First(x=>x.Name=="TakeoverState");Check(notice.Text.Contains("Worker状态未知"),"unsafe physical stop claim");RenderOwnWindow(main,"OrcaLive-actual-product-takeover.png");result=0;timer.Stop();main.Close();}
    }catch(Exception e){Console.WriteLine(e);result=4;timer.Stop();Application.Current.Shutdown(4);}
   };timer.Start();int app=App.Main(new string[0]);Console.WriteLine("actual production App.Main appExit="+app+" reviewExit="+result+" phase="+phase+"; unsigned/unregistered capture and submit denied; no desktop pixels, no model or worker");return app==0?result:app;
  }
 }
}
