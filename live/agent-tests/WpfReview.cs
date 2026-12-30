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
  static class WpfReview {
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static IEnumerable<T> Nodes<T>(DependencyObject obj) where T:DependencyObject {
      if(obj is T)yield return (T)obj;
      int n=VisualTreeHelper.GetChildrenCount(obj);
      for(int i=0;i<n;i++)foreach(var node in Nodes<T>(VisualTreeHelper.GetChild(obj,i)))yield return node;
    }
    static T Named<T>(Window win,string name) where T:FrameworkElement {
      return Nodes<T>(win).First(x=>x.Name==name);
    }
    static void Press(Window win,string name){
      var b=Named<Button>(win,name);
      if(!b.IsEnabled||!b.IsVisible)throw new InvalidOperationException("unavailable control "+name);
      b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    }
    static void Render(Window win,string name) {
      if(!PrivateDisplay.IsPrivate()||!(win is AgentBar))throw new InvalidOperationException("window scope");
      win.UpdateLayout();
      int width=(int)Math.Ceiling(win.ActualWidth*2),height=(int)Math.Ceiling(win.ActualHeight*2);
      var bmp=new RenderTargetBitmap(width,height,192,192,PixelFormats.Pbgra32);
      bmp.Render(win);
      var png=new PngBitmapEncoder();
      png.Frames.Add(BitmapFrame.Create(bmp));
      using(var stream=File.Create(name+".png"))png.Save(stream);
      Console.WriteLine("render="+name+" width="+width+" height="+height);
    }
    static int Run(){
      int step=0,exit=1;
      bool observed=false;
      string last="";
      long start=NativeClock.Now();
      var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(20)};
      timer.Tick+=delegate{
        Window win=Application.Current==null?null:Application.Current.MainWindow;
        try {
          if(NativeClock.Now()-start>16000)throw new TimeoutException("UI step "+step);
          if(win==null||!win.IsLoaded||!(win is AgentBar))return;
          if(!PrivateDisplay.IsPrivate())throw new InvalidOperationException("lost isolation");
          var texts=String.Join(" | ",Nodes<TextBlock>(win).Where(t=>t.IsVisible).Select(t=>t.Text));
          if(last!=texts){Console.WriteLine("step="+step+" ms="+(NativeClock.Now()-start)+" "+texts);last=texts;}
          var input=Named<TextBox>(win,"Goal");
#if !LOCAL_INTAKE
          if(!texts.Contains("未签名"))return;
          input.Text="本机检查";
          if(Named<Button>(win,"Submit").IsEnabled)throw new InvalidOperationException("unsigned submission");
          Render(win,"unsigned");
          exit=0;timer.Stop();win.Close();
#else
          if(step==0){
            if(!texts.Contains("隔离"))return;
            Render(win,"idle");
            input.Text="用 PowerShell 查询 503 重试原始日志";
            Press(win,"Submit");step=1;return;
          }
          if(step==1){
            if(input.Text!="")return;
#if LAB_PROFILE
            if(!observed&&texts.Contains("PowerShell")&&texts.Contains("执行中")){
              observed=true;Render(win,"running");
            }
            if(!texts.Contains("已核验")||!texts.Contains("retry.log"))return;
            if(!observed)throw new InvalidOperationException("missing live tool status");
#else
            if(!texts.Contains("待绑定"))return;
#endif
            Render(win,"receipt");Press(win,"Details");step=2;return;
          }
          if(step==2){Render(win,"queue");Press(win,"Page1");step=3;return;}
          if(step==3){Render(win,"tree");Press(win,"Page2");step=4;return;}
          if(step==4){
#if LAB_PROFILE
            if(!texts.Contains("已验证经验"))throw new InvalidOperationException("missing experience");
#endif
            Render(win,"memory");Press(win,"Page3");step=5;return;
          }
          if(step==5){Render(win,"results");Press(win,"Page4");step=6;return;}
          if(step==6){Render(win,"approval");Press(win,"Page5");step=7;return;}
          if(step==7){Render(win,"evidence");Press(win,"PauseAgent");step=8;return;}
          if(step==8){
            if((string)Named<Button>(win,"PauseAgent").Content!="恢复")return;
            Render(win,"pause");Press(win,"PauseAgent");step=9;return;
          }
          if(step==9){
            if((string)Named<Button>(win,"PauseAgent").Content!="暂停")return;
            Press(win,"StopAgent");step=10;return;
          }
          if(step==10){
            if((string)Named<Button>(win,"PauseAgent").Content!="恢复")return;
            Render(win,"stop");exit=0;timer.Stop();win.Close();
          }
#endif
        } catch(Exception error) {
          Console.Error.WriteLine(error);exit=4;timer.Stop();
          if(win!=null)win.Close();else if(Application.Current!=null)Application.Current.Shutdown(4);
        }
      };
      timer.Start();
      int appCode=App.Main(new string[0]);
      Console.WriteLine("entry=App.Main applicationExit="+appCode+" reviewExit="+exit+" step="+step+" observed="+observed);
      return appCode==0?exit:appCode;
    }
  }
}
