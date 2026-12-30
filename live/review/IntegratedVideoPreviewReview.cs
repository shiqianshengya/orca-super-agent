using System;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
namespace OrcaLiveProduct {
 static class IntegratedVideoPreviewReview {
  static void Check(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
  static ulong Timestamp(){return (ulong)((double)Stopwatch.GetTimestamp()*10000000.0/Stopwatch.Frequency);}
  static void Pump(){var frame=new DispatcherFrame();Dispatcher.CurrentDispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle,new Action(()=>frame.Continue=false));Dispatcher.PushFrame(frame);}
  static void Feed(LocalVideoPreview preview,long generation,ulong seq,byte value){var bytes=Enumerable.Repeat(value,16).ToArray();using(var frame=new VideoFrame(seq,Timestamp(),0,2,2,true,bytes))preview.Offer(generation,frame);Check(bytes.All(x=>x==0),"source not wiped by owner");}
  static byte[] Pixels(BitmapSource source){var result=new byte[16];source.CopyPixels(result,8,0);return result;}
  [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
  static int Run(){Check(PrivateDisplay.IsPrivate(),"interactive desktop refused");var image=new Image();var text=new TextBlock();var shell=new StackPanel();shell.Children.Add(image);shell.Children.Add(text);var window=new Window{Content=shell,Width=240,Height=160,ShowInTaskbar=false,ShowActivated=false};
   window.Show();Pump();int failures=0;var preview=new LocalVideoPreview(image,text,()=>failures++);Check(image.Source==null&&image.Visibility==Visibility.Collapsed,"implicit preview");
   long first=preview.Begin(NativeClock.Now()+60000);Exception error=null;var sender=new Thread(()=>{try{Feed(preview,first,1,0x11);Feed(preview,first,2,0x44);}catch(Exception e){error=e;}});sender.Start();sender.Join();if(error!=null)throw error;Pump();var original=(BitmapSource)image.Source;Check(original!=null&&Pixels(original).All(x=>x==0x44),"actual WPF latest frame incorrect");Check(text.Text.Contains("seq 2")&&text.Text.Contains("1"),"preview status not linked to actual frame");
   // Queue an old frame and revoke before dispatcher render. Original WPF bitmap is cleared and detached.
   Feed(preview,first,3,0x77);preview.Revoke();Pump();Check(image.Source==null&&image.Visibility==Visibility.Collapsed&&Pixels(original).All(x=>x==0),"revocation retained actual WPF pixel surface");
   long second=preview.Begin(NativeClock.Now()+60000);Feed(preview,first,4,0x99);Pump();Check(image.Source==null,"stale original generation rendered after renewal");Feed(preview,second,1,0x33);Pump();var next=(BitmapSource)image.Source;Check(next!=null&&Pixels(next).All(x=>x==0x33),"new explicit generation not rendered");preview.Revoke();Pump();Check(image.Source==null&&Pixels(next).All(x=>x==0)&&failures==0,"new generation surface not cleared");long expiry=preview.Begin(NativeClock.Now()+150);Feed(preview,expiry,1,0x66);Thread.Sleep(250);Pump();Check(image.Source==null&&failures==1,"expired queued frame rendered or source not retired");window.Close();Console.WriteLine("PASS actual private WPF Image/WriteableBitmap latest pixels, bounded drop, UI-thread render, old queued frame revoked, old surface zeroed, old generation rejected, new explicit generation works. Synthetic pixels only, no WGC/desktop capture or input.");return 0;
  }
 }
}
