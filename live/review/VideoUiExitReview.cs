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
using System.Windows.Threading;
namespace OrcaLiveProduct {
 static class VideoUiExitReview {
  sealed class BlockedReader:Stream {
   internal readonly ManualResetEvent Entered=new ManualResetEvent(false),Release=new ManualResetEvent(false);
   internal int Closes;
   public override bool CanRead{get{return true;}}public override bool CanSeek{get{return false;}}public override bool CanWrite{get{return false;}}
   public override long Length{get{throw new NotSupportedException();}}public override long Position{get{throw new NotSupportedException();}set{throw new NotSupportedException();}}
   public override int Read(byte[] b,int offset,int count){Entered.Set();Release.WaitOne();return 0;}
   public override void Flush(){}public override long Seek(long v,SeekOrigin o){throw new NotSupportedException();}public override void SetLength(long v){throw new NotSupportedException();}public override void Write(byte[] b,int o,int c){throw new NotSupportedException();}
   protected override void Dispose(bool value){Interlocked.Increment(ref Closes);/* Deliberately NOT releasing actual reader thread on Close. */}
  }
  static IEnumerable<T> Nodes<T>(DependencyObject o) where T:DependencyObject {if(o is T)yield return (T)o;for(int i=0;i<VisualTreeHelper.GetChildrenCount(o);i++)foreach(var x in Nodes<T>(VisualTreeHelper.GetChild(o,i)))yield return x;}
  static void Need(bool b,string message){if(!b)throw new InvalidOperationException(message);}
  static void Press(Window w,string name){var b=Nodes<Button>(w).First(x=>x.Name==name);Need(b.IsEnabled&&b.IsVisible,"button unavailable "+name);b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
  static bool ExitUnknown(Companion v){var property=typeof(Companion).GetProperty("ObservationExitUnconfirmed",BindingFlags.Instance|BindingFlags.NonPublic);return property!=null&&(bool)property.GetValue(v,null);}
  [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
  static int Run(){int phase=0,result=1;long began=NativeClock.Now(),revoked=0;Companion viewer=null;VideoFrameInbox exact=null;AgentVideoObservation metadata=null;var input=new BlockedReader();
   var inboxField=typeof(Companion).GetField("activeVideo",BindingFlags.NonPublic|BindingFlags.Instance);var metadataField=typeof(AgentBar).GetField("videoObservation",BindingFlags.NonPublic|BindingFlags.Instance);
   var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(40)};
   timer.Tick+=delegate {
    Window main=Application.Current==null?null:Application.Current.MainWindow;
    try {
     if(NativeClock.Now()-began>12000)throw new TimeoutException("phase "+phase);
     if(main==null||!main.IsLoaded||!(main is AgentBar))return;
     Need(PrivateDisplay.IsPrivate(),"refuse interactive desktop");
     if(phase==0){Press(main,"Observe");phase=1;return;}
     if(phase==1){viewer=Application.Current.Windows.OfType<Companion>().SingleOrDefault();if(viewer==null||!viewer.IsLoaded||!viewer.IsVisible)return;
      metadata=(AgentVideoObservation)metadataField.GetValue(main);using(var frame=new VideoFrame(1,100,0,1,1,true,new byte[]{1,2,3,4}))metadata.Observe(frame);
      Need(metadata.Status().Contains("1"),"metadata seed failed");exact=new VideoFrameInbox(NativeClock.Now);var token="0123456789abcdef0123456789abcdef";long expiry=NativeClock.Now()+30000;exact.Start(input,token,expiry,()=>{});exact.Admit(token,expiry);Need(input.Entered.WaitOne(1000),"actual reader did not block");inboxField.SetValue(viewer,exact);
      var sw=Stopwatch.StartNew();main.Close();sw.Stop();Need(sw.ElapsedMilliseconds<750,"WPF close waited on blocked reader: "+sw.ElapsedMilliseconds);Need(main.IsVisible,"main closed while reader exit unknown");Need(!exact.Snapshot().Active&&!exact.TryUseLatest(f=>{}),"old video not revoked");Need(metadata.Status().Contains("off"),"retained prior video metadata");Need(ReferenceEquals(inboxField.GetValue(viewer),exact),"lost blocked reader reference");Need(ExitUnknown(viewer),"unknown close not fenced");revoked=NativeClock.Now();phase=2;return;
     }
     if(phase==2&&NativeClock.Now()-revoked>1700){Need(ReferenceEquals(inboxField.GetValue(viewer),exact)&&ExitUnknown(viewer),"lost original blocked reader after timeout");Need(!Nodes<Button>(viewer).First(x=>x.Name=="ObserveStart").IsEnabled,"new source enabled");main.Close();Need(main.IsVisible,"second close discarded unknown reader");Need(input.Closes==1,"duplicate Close on reader stream: "+input.Closes);input.Release.Set();phase=3;revoked=NativeClock.Now();return;}
     if(phase==3&&NativeClock.Now()-revoked>200){Need(exact.Stop(),"original real reader did not complete after release");Need(ExitUnknown(viewer),"late completion improperly restored authority");Need(!Nodes<Button>(viewer).First(x=>x.Name=="ObserveStart").IsEnabled,"new source enabled after unknown");result=0;timer.Stop();Console.WriteLine("PASS fixed main.Close kept original live WPF main and exact blocked reader; immediate revocation/metadata clear; timeout sticky and duplicate close denied; release confirmed reader exit but no new authority.");Application.Current.Shutdown(0);}
    }catch(Exception ex){Console.WriteLine("RED "+ex.GetType().FullName+": "+ex.Message);input.Release.Set();result=4;timer.Stop();try{Application.Current.Shutdown(4);}catch(Exception e){Console.WriteLine("shutdown after failure "+e.GetType().Name+": "+e.Message);}}
   };timer.Start();int app=App.Main(new string[0]);input.Release.Set();Console.WriteLine("entry=App.Main appExit="+app+" reviewExit="+result+" phase="+phase+" actual blocked reader + private WPF; synthetic payload metadata only; no capture/input");return app==0?result:app;
  }
 }
}