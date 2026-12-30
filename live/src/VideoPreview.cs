using System;
using System.Diagnostics;
using System.Globalization;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace OrcaLiveProduct {
 // Product-local latest-frame preview. No file, clipboard, encoder, model or network.
 // The Image lives in the same capture-excluded Companion window, never a new capture target.
 sealed class LocalVideoPreview {
  sealed class Pending:IDisposable {
   internal readonly ulong Sequence,Timestamp,Dropped;internal readonly int Width,Height;internal readonly bool Changed;internal byte[] Pixels;
   internal Pending(VideoFrame frame,byte[] pixels){Sequence=frame.Sequence;Timestamp=frame.Timestamp100ns;Dropped=frame.Dropped;Width=frame.Width;Height=frame.Height;Changed=frame.Changed;Pixels=pixels;}
   public void Dispose(){var p=Interlocked.Exchange(ref Pixels,null);if(p!=null)Array.Clear(p,0,p.Length);}
  }
  readonly object gate=new object();readonly Image image;readonly TextBlock status;readonly Dispatcher dispatcher;readonly Action failed;readonly TextBlock placeholder;readonly DispatcherTimer leaseTimer;
  Pending latest;WriteableBitmap bitmap;bool active,queued;long epoch,deadline;ulong count,dropped,sequence,firstStamp,lastStamp;
    internal LocalVideoPreview(Image image,TextBlock status,Action failed,TextBlock placeholder=null){this.image=image;this.status=status;dispatcher=image.Dispatcher;this.failed=failed;this.placeholder=placeholder;
   leaseTimer=new DispatcherTimer(DispatcherPriority.Send,dispatcher){Interval=TimeSpan.FromMilliseconds(50)};leaseTimer.Tick+=delegate{bool expired;lock(gate){expired=active&&NativeClock.Now()>=deadline;}if(expired){Revoke();if(failed!=null)failed();}};Revoke();}
  void RequireUi(){if(!dispatcher.CheckAccess())throw new InvalidOperationException("preview UI thread required");}
  internal long Begin(long expires){RequireUi();Revoke();long now=NativeClock.Now();if(expires<=now||expires-now>60000)throw new InvalidOperationException("preview lease");lock(gate){active=true;deadline=expires;epoch++;image.Visibility=Visibility.Visible;status.Text="等待已授权屏幕/窗口的连续视频帧";if(placeholder!=null){placeholder.Text="等待已授权来源";placeholder.Visibility=Visibility.Visible;}leaseTimer.Start();return epoch;}}
  // An old owned pipe cannot submit to a new selection. Exactly one pending frame
  // plus one dispatcher callback; slower preview drops older frames instead of queuing pixels.
  internal void Offer(long generation,VideoFrame frame){
   if(frame==null)return;byte[] data=frame.Pixels;if(data==null||frame.Width<1||frame.Width>640||frame.Height<1||frame.Height>360||data.Length!=frame.Width*frame.Height*4)return;
   lock(gate){if(!active||NativeClock.Now()>=deadline||generation!=epoch||frame.Sequence<=sequence||(latest!=null&&frame.Sequence<=latest.Sequence))return;
    byte[] copy=new byte[data.Length];Buffer.BlockCopy(data,0,copy,0,copy.Length);
    if(latest!=null){latest.Dispose();dropped++;}latest=new Pending(frame,copy);
    if(!queued){queued=true;try{dispatcher.BeginInvoke(DispatcherPriority.Render,new Action(()=>Drain(generation)));}
      catch{queued=false;active=false;latest.Dispose();latest=null;}}
   }
  }
  void Drain(long generation){RequireUi();Pending next;ulong localDrops;
   bool expired=false;lock(gate){if(generation!=epoch)return;queued=false;if(!active||latest==null)return;expired=NativeClock.Now()>=deadline;next=latest;latest=null;localDrops=dropped;}if(expired){next.Dispose();Revoke();if(failed!=null)failed();return;}
   try{
    if(bitmap==null||bitmap.PixelWidth!=next.Width||bitmap.PixelHeight!=next.Height){ClearSurface();bitmap=new WriteableBitmap(next.Width,next.Height,96,96,PixelFormats.Bgra32,null);image.Source=bitmap;}
    // Fresh clock check before committing pixels: a queued render may outlive the grant.
    lock(gate){expired=!active||generation!=epoch||NativeClock.Now()>=deadline;}
    if(expired){Revoke();if(failed!=null)failed();return;}
    bitmap.WritePixels(new Int32Rect(0,0,next.Width,next.Height),next.Pixels,next.Width*4,0);
    lock(gate){expired=!active||generation!=epoch||NativeClock.Now()>=deadline;if(!expired){count++;sequence=next.Sequence;if(firstStamp==0)firstStamp=next.Timestamp;lastStamp=next.Timestamp;}}
    if(expired){Revoke();if(failed!=null)failed();return;}if(placeholder!=null)placeholder.Visibility=Visibility.Collapsed;
    double fps=count>1&&lastStamp>firstStamp?(count-1)*10000000.0/(lastStamp-firstStamp):0;
    double now=(double)Stopwatch.GetTimestamp()*10000000.0/Stopwatch.Frequency;
    double ms=(now-next.Timestamp)/10000.0;
    string latency=Stopwatch.IsHighResolution&&ms>=0&&ms<60000?ms.ToString("F1",CultureInfo.InvariantCulture)+" ms":"未测";
    status.Text=String.Format(CultureInfo.InvariantCulture,"{0}×{1} · 预览 {2:F1} fps · seq {3} · 捕获丢旧 {4} / 预览丢旧 {5} · 变化 {6}\n写入预览缓冲 {7}（非屏幕实际呈现延迟）",next.Width,next.Height,fps,sequence,next.Dropped,localDrops,next.Changed,latency);
   }catch{Revoke();if(failed!=null)failed();}
   finally{next.Dispose();}
  }
  // Overwrite the current managed WPF surface before detaching it. The OS/GPU
  // is outside this code's memory ownership; no claim of wiping dumps/pagefile.
  void ClearSurface(){RequireUi();var original=bitmap;bitmap=null;try{if(original!=null){int stride=original.PixelWidth*4;var blank=new byte[stride*original.PixelHeight];try{original.WritePixels(new Int32Rect(0,0,original.PixelWidth,original.PixelHeight),blank,stride,0);}finally{Array.Clear(blank,0,blank.Length);}}}catch{}finally{image.Source=null;}}
  internal void Revoke(){RequireUi();leaseTimer.Stop();lock(gate){active=false;deadline=0;epoch++;queued=false;if(latest!=null){latest.Dispose();latest=null;}count=dropped=sequence=firstStamp=lastStamp=0;}ClearSurface();image.Visibility=Visibility.Collapsed;if(placeholder!=null){placeholder.Text="视频预览关闭 · 等待明确授权";placeholder.Visibility=Visibility.Visible;}status.Text="视频关闭 · 需重新明确授权和选择来源";}
 }
}
