using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
namespace OrcaLiveProduct {
 static class IntegratedVideoRevocationReview {
  sealed class BlockingFeed:IFeed {
   internal readonly ManualResetEvent Entered=new ManualResetEvent(false),Release=new ManualResetEvent(false);
   public void Start(string token,long deadline,CaptureLine line,Action exit){}
   public void Stop(){Entered.Set();Release.WaitOne();}public void Dispose(){}
  }
  sealed class BlockingRead:Stream {
   internal readonly ManualResetEvent Entered=new ManualResetEvent(false),Release=new ManualResetEvent(false);
   public override bool CanRead{get{return true;}}public override bool CanSeek{get{return false;}}public override bool CanWrite{get{return false;}}
   public override long Length{get{throw new NotSupportedException();}}public override long Position{get{throw new NotSupportedException();}set{throw new NotSupportedException();}}
   public override int Read(byte[] b,int o,int n){Entered.Set();Release.WaitOne();return 0;}protected override void Dispose(bool value){}
   public override void Flush(){}public override long Seek(long o,SeekOrigin s){throw new NotSupportedException();}public override void SetLength(long v){throw new NotSupportedException();}public override void Write(byte[] b,int o,int n){throw new NotSupportedException();}
  }
  static BindingFlags flags=BindingFlags.Instance|BindingFlags.NonPublic;
  static IEnumerable<T> Nodes<T>(DependencyObject o) where T:DependencyObject{if(o is T)yield return (T)o;for(int i=0;i<VisualTreeHelper.GetChildrenCount(o);i++)foreach(var x in Nodes<T>(VisualTreeHelper.GetChild(o,i)))yield return x;}
  static void Need(bool b,string why){if(!b)throw new InvalidOperationException(why);}
  static byte[] Pixels(BitmapSource source){var result=new byte[16];source.CopyPixels(result,8,0);return result;}
  [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
  static int Run(){int phase=0,result=1;long began=NativeClock.Now(),fakeNow=0,revoked=0;var feed=new BlockingFeed();var input=new BlockingRead();Companion viewer=null;Controller controller=null;VideoFrameInbox exact=null;BitmapSource old=null;Image image=null;Thread ending=null;
   var controllerField=typeof(Companion).GetField("controller",flags);var inboxField=typeof(Companion).GetField("activeVideo",flags);var previewField=typeof(Companion).GetField("videoPreview",flags);var monitorField=typeof(Companion).GetField("timer",flags);var refresh=typeof(Companion).GetMethod("Refresh",flags);
   var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(40)};timer.Tick+=delegate {
    Window main=Application.Current==null?null:Application.Current.MainWindow;
    try{if(NativeClock.Now()-began>12000)throw new TimeoutException("phase "+phase);if(main==null||!main.IsLoaded||!(main is AgentBar))return;Need(PrivateDisplay.IsPrivate(),"interactive refused");
     if(phase==0){var button=Nodes<Button>(main).First(x=>x.Name=="Observe");Need(button.IsEnabled,"review observer unavailable");button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));phase=1;return;}
     if(phase==1){viewer=Application.Current.Windows.OfType<Companion>().SingleOrDefault();if(viewer==null||!viewer.IsVisible||!viewer.IsLoaded)return;
      ((DispatcherTimer)monitorField.GetValue(viewer)).Stop();((Controller)controllerField.GetValue(viewer)).Dispose();controller=new Controller(()=>feed,()=>Interlocked.Read(ref fakeNow));controllerField.SetValue(viewer,controller);Need(controller.Begin(true),"test-only controller failed");
      exact=new VideoFrameInbox(NativeClock.Now);var token="0123456789abcdef0123456789abcdef";long deadline=NativeClock.Now()+30000;exact.Start(input,token,deadline,()=>{});exact.Admit(token,deadline);Need(input.Entered.WaitOne(1000),"reader not blocked");inboxField.SetValue(viewer,exact);
      var preview=(LocalVideoPreview)previewField.GetValue(viewer);long gen=preview.Begin(NativeClock.Now()+30000);using(var f=new VideoFrame(1,(ulong)((double)Stopwatch.GetTimestamp()*10000000.0/Stopwatch.Frequency),0,2,2,true,Enumerable.Repeat((byte)55,16).ToArray()))preview.Offer(gen,f);image=Nodes<Image>(viewer).First(x=>x.Name=="LiveVideoImage");phase=2;return;}
     if(phase==2){old=image.Source as BitmapSource;if(old==null)return;Need(Pixels(old).All(x=>x==55),"actual WPF frame absent");Interlocked.Exchange(ref fakeNow,60000);ending=new Thread(controller.Pulse){IsBackground=true};ending.Start();Need(feed.Entered.WaitOne(1000),"controller Stop not blocked");Need(controller.State==CaptureState.Revoking,"not revoked");
      refresh.Invoke(viewer,null);Need(image.Source==null&&Pixels(old).All(x=>x==0),"expired/revoking controller left old WPF pixels visible");Need(ReferenceEquals(inboxField.GetValue(viewer),exact)&&!exact.Snapshot().Active,"original blocked reader not retained/revoked");revoked=NativeClock.Now();phase=3;return;}
     if(phase==3&&NativeClock.Now()-revoked>1600){Need(image.Source==null&&viewer.ObservationExitUnconfirmed&&ReferenceEquals(inboxField.GetValue(viewer),exact),"unknown exit resurrected old preview");input.Release.Set();feed.Release.Set();ending.Join(2000);result=0;timer.Stop();Console.WriteLine("PASS actual private WPF visible old frame zeroed immediately on real controller deadline Revoking, old blocked reader and original teardown retained; no later frame needed; physical exit unknown remains locked.");Application.Current.Shutdown(0);}
    }catch(Exception error){Console.WriteLine("RED "+error.GetBaseException().Message);input.Release.Set();feed.Release.Set();if(ending!=null)ending.Join(2000);result=4;timer.Stop();try{Application.Current.Shutdown(4);}catch{}}
   };timer.Start();int app=App.Main(new string[0]);input.Release.Set();feed.Release.Set();Console.WriteLine("actual private App.Main appExit="+app+" reviewExit="+result+" phase="+phase+"; synthetic pixel/blocked reader fixture, no WGC or user input");return app==0?result:app;
  }
 }
}
