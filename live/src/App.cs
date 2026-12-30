using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using System.Windows.Input;
using System.Windows.Interop;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.IO;
using System.Threading;
namespace OrcaLiveProduct{
 static class Native {
  [DllImport("user32.dll")]static extern bool SetWindowDisplayAffinity(IntPtr h,uint a); [DllImport("user32.dll")]static extern bool GetWindowDisplayAffinity(IntPtr h,out uint a);internal static bool Exclude(IntPtr h){return h!=IntPtr.Zero&&SetWindowDisplayAffinity(h,0x11)&&IsExcluded(h);} internal static bool IsExcluded(IntPtr h){uint result;return h!=IntPtr.Zero&&GetWindowDisplayAffinity(h,out result)&&result==0x11;}
  [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")]internal static extern IntPtr GetStyle(IntPtr h,int index);
  [DllImport("user32.dll",EntryPoint="SetWindowLongPtrW")]internal static extern IntPtr SetStyle(IntPtr h,int index,IntPtr value);
 }
 sealed class PreviewInk:Window {
  readonly TextBlock label;public bool Safe{get;private set;}
  public PreviewInk(){
   Width=248;Height=52;WindowStyle=WindowStyle.None;ResizeMode=ResizeMode.NoResize;AllowsTransparency=true;Background=Brushes.Transparent;ShowActivated=false;ShowInTaskbar=false;Focusable=false;Topmost=true;IsHitTestVisible=false;
   label=new TextBlock{FontSize=14,Foreground=Brushes.White,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(14,0,14,0)};
   Content=new Border{CornerRadius=new CornerRadius(13),Background=new SolidColorBrush(Color.FromArgb(235,24,47,65)),Child=label};
   SourceInitialized+=delegate{var h=new WindowInteropHelper(this).Handle;long mask=0x20|0x80|0x08000000;Native.SetStyle(h,-20,new IntPtr(Native.GetStyle(h,-20).ToInt64()|mask));Safe=(Native.GetStyle(h,-20).ToInt64()&mask)==mask&&Native.Exclude(h);if(!Safe)Hide();};
  }
  public void Update(string s){label.Text=s;}
 }
 sealed class Companion:Window{
  Controller controller;VerifiedInstallLifetime installation;readonly TextBlock heading,detail;readonly CheckBox consent,videoConsent;readonly Button start,stop;readonly DispatcherTimer timer;PreviewInk ink;
  bool safe=false;bool installed=false;bool inkInitialized,closingForHost;readonly Func<bool> ownerCaptureSafe;readonly Action<VideoFrame> ownerVideoConsumer;readonly Action ownerVideoClear;VideoFrameInbox activeVideo;bool videoRetiring,videoExitUnknown;readonly LocalVideoPreview videoPreview;long previewGeneration;
  static Brush B(string v){return (Brush)new BrushConverter().ConvertFromString(v);}
  static Button Btn(string s,string bg){return new Button{Content=s,FontSize=13,Height=34,MinWidth=116,Foreground=Brushes.White,Background=B(bg),BorderThickness=new Thickness(0),Margin=new Thickness(0,4,8,0),Padding=new Thickness(12,0,12,0)};}
  public Companion():this(null,null,null){}
  internal Companion(Func<bool> hostSafe,Action<VideoFrame> videoConsumer=null,Action clearVideo=null){
   ownerCaptureSafe=hostSafe;ownerVideoConsumer=videoConsumer;ownerVideoClear=clearVideo;
   Title="Orca Live";WindowStartupLocation=WindowStartupLocation.CenterScreen;WindowStyle=WindowStyle.None;Topmost=true;ShowInTaskbar=true;AllowsTransparency=true;ResizeMode=ResizeMode.NoResize;Background=Brushes.Transparent;Width=472;SizeToContent=SizeToContent.Height;
   var shell=new Border{Background=B("#F0203547"),CornerRadius=new CornerRadius(18),BorderThickness=new Thickness(1),BorderBrush=B("#486B87"),Padding=new Thickness(20)};
   var box=new StackPanel();shell.Child=box;Content=shell;
   var row=new DockPanel();var x=Btn("关闭","#354D60");x.MinWidth=48;x.Width=55;DockPanel.SetDock(x,Dock.Right);row.Children.Add(x);x.Click+=delegate{Close();};row.Children.Add(new TextBlock{Text="ORCA  /  LIVE",Foreground=B("#D7E8F8"),FontSize=19,FontWeight=FontWeights.SemiBold,VerticalAlignment=VerticalAlignment.Center});box.Children.Add(row);row.MouseLeftButtonDown+=delegate{try{DragMove();}catch{}};
   heading=new TextBlock{Text="未授权",Foreground=B("#89C9FF"),FontSize=23,Margin=new Thickness(0,15,0,4),FontWeight=FontWeights.SemiBold};box.Children.Add(heading);detail=new TextBlock{Foreground=B("#C6D8E6"),Text="长任务首选在 Windows 选择器中明确选择一个显示器（整屏），也可选择单个窗口；观察不授予鼠键或外发权限。",FontSize=13,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,0,0,12)};box.Children.Add(detail);
   consent=new CheckBox{Content="仅本机采样所选屏幕/窗口，60 秒后停止",Foreground=B("#E4F0FA"),Margin=new Thickness(0,0,0,8)};consent.Name="ObserveConsent";box.Children.Add(consent);
   videoConsent=new CheckBox{Content="本机连续视频预览（仅选定源，不保存或上传）",Foreground=B("#E4F0FA"),Margin=new Thickness(0,0,0,8)};videoConsent.Name="VideoConsent";box.Children.Add(videoConsent);
   var previewArea=new Grid{Height=170};
   var image=new Image{Name="LiveVideoImage",Stretch=Stretch.Uniform,HorizontalAlignment=HorizontalAlignment.Center};previewArea.Children.Add(image);
   var placeholder=new TextBlock{Name="LiveVideoPlaceholder",Text="视频预览关闭 · 等待明确授权",Foreground=B("#92B4CB"),FontSize=13,HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center};previewArea.Children.Add(placeholder);
   box.Children.Add(new Border{Background=B("#142635"),BorderBrush=B("#486B87"),BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(9),Margin=new Thickness(0,3,0,6),Child=previewArea});
   var videoStatus=new TextBlock{Name="LiveVideoStatus",Foreground=B("#A5C8DA"),TextWrapping=TextWrapping.Wrap,FontSize=12,Margin=new Thickness(0,0,0,8)};box.Children.Add(videoStatus);
   videoPreview=new LocalVideoPreview(image,videoStatus,()=>{StopObservation();Refresh();},placeholder);
   var buttons=new StackPanel{Orientation=Orientation.Horizontal};start=Btn("选择屏幕/窗口","#246A9E");stop=Btn("停止  Esc","#8A4654");start.Name="ObserveStart";stop.Name="ObserveStop";buttons.Children.Add(start);buttons.Children.Add(stop);box.Children.Add(buttons);
   box.Children.Add(new TextBlock{Text="动作执行关闭 · 无模型或网络连接",Foreground=B("#A5C8DA"),Margin=new Thickness(0,15,0,0),FontSize=12});
   string root=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,".."));
   try{installation=App.VerifyCurrentObservationHost(root);installed=true;}
   catch{installed=false;}
   controller=new Controller(()=>{
    var verified=installation;if(!installed||verified==null)throw new InvalidOperationException("production installation unavailable");
    verified.RequireProductHost();
    var capture=verified.Artifact("bin/CaptureHost.exe");var node=verified.Artifact("runtime/node.exe");
    var entry=verified.Artifact("coordinator.mjs");
    var selectedVideo=activeVideo;long generation=previewGeneration;
    Action<VideoFrame> consume=selectedVideo==null?null:(Action<VideoFrame>)(frame=>{if(ownerVideoConsumer!=null)ownerVideoConsumer(frame);videoPreview.Offer(generation,frame);});
    return new PairedFeed(new ChildFeed(capture.Path,capture.Hash,true,verified,selectedVideo,consume),
      new CoordinatorLink(node.Path,node.Hash,entry.Path,root,verified.CoordinatorModules(),true,verified));
   },NativeClock.Now,true);
   start.Click+=delegate{if(!CanCapture()||!controller.CanBegin||activeVideo!=null||videoRetiring||videoExitUnknown||consent.IsChecked!=true)return;bool grant=consent.IsChecked==true;bool videoGrant=videoConsent.IsChecked==true;consent.IsChecked=false;videoConsent.IsChecked=false;ClearVideo();if(videoGrant){activeVideo=new VideoFrameInbox(NativeClock.Now);previewGeneration=videoPreview.Begin(NativeClock.Now()+60000);}if(!controller.Begin(grant))ClearVideo();Refresh();};
   stop.Click+=delegate{StopObservation();Refresh();};consent.Checked+=delegate{Refresh();};consent.Unchecked+=delegate{Refresh();};
   PreviewKeyDown+=delegate(object sender,KeyEventArgs e){if(e.Key==Key.Escape){StopObservation();Refresh();}};
   SourceInitialized+=delegate{safe=installed&&Native.Exclude(new WindowInteropHelper(this).Handle);if(!installed)detail.Text="正式签名及受信宿主核验尚未完成；当前候选禁止真实捕获。";else if(!safe)detail.Text="无法排除浮层自捕获。捕获已禁用。";};
   Loaded+=delegate{if(inkInitialized){Refresh();return;}inkInitialized=true;ink=new PreviewInk();ink.Left=Left;ink.Top=Top+ActualHeight+8;ink.Update("捕获关闭");ink.Show();if(!ink.Safe){safe=false;ink.Close();ink=null;}Refresh();};
   IsVisibleChanged+=delegate{if(ink!=null){if(IsVisible&&ink.Safe){if(!ink.IsVisible)ink.Show();}else if(ink.IsVisible)ink.Hide();}Refresh();};
   LocationChanged+=delegate{if(ink!=null){ink.Left=Left;ink.Top=Top+ActualHeight+8;}};
   timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(100)};timer.Tick+=delegate{if(!CanCapture())StopObservation();if(activeVideo!=null&&(controller.RemainingMilliseconds<=0||controller.State==CaptureState.Revoking))ClearVideo();controller.RequestPulse();Refresh();};timer.Start();
   Closing+=delegate(object sender,System.ComponentModel.CancelEventArgs e){if(ownerCaptureSafe!=null&&!closingForHost){e.Cancel=true;SuspendObservation();return;}StopObservation();if(ObservationExitUnconfirmed){e.Cancel=true;Refresh();return;}timer.Stop();installed=false;try{controller.Dispose();}finally{if(installation!=null){installation.Dispose();installation=null;}if(ink!=null){ink.Close();ink=null;}}};
  }
  // UI owns an exact video generation until real reader and pipe-close confirmation.
  // Immediate withdrawal/metadata clear must never await a blocked reader on the UI.
  void ClearVideo(){videoPreview.Revoke();var original=activeVideo;try{if(original!=null){original.Revoke();if(!videoRetiring&&!videoExitUnknown){videoRetiring=true;
    ThreadPool.QueueUserWorkItem(_=>{bool confirmed=false;try{confirmed=original.Stop();}catch{}Dispatcher.BeginInvoke(new Action(()=>{
      if(!ReferenceEquals(activeVideo,original))return;videoRetiring=false;if(confirmed)activeVideo=null;else videoExitUnknown=true;Refresh();
    }));});}}}finally{if(ownerVideoClear!=null)ownerVideoClear();}}
  void StopObservation(){ClearVideo();controller.RequestStop();}
  internal void SuspendObservation(){StopObservation();consent.IsChecked=false;videoConsent.IsChecked=false;if(ink!=null&&ink.IsVisible)ink.Hide();if(IsVisible)Hide();Refresh();}
  internal bool ObservationExitUnconfirmed{get{return !controller.CanBegin||activeVideo!=null||videoRetiring||videoExitUnknown;}}
  internal bool ShutdownObservation(){if(ObservationExitUnconfirmed)return false;closingForHost=true;Close();return true;}
  bool OwnerAllowsCapture(){return ownerCaptureSafe==null||ownerCaptureSafe();}
  bool CanCapture(){return safe&&installed&&IsVisible&&OwnerAllowsCapture()&&Native.IsExcluded(new WindowInteropHelper(this).Handle)&&ink!=null&&ink.Safe&&Native.IsExcluded(new WindowInteropHelper(ink).Handle);}
  void Refresh(){Stats s;var state=controller.Snapshot(out s);bool busy=state==CaptureState.Picking||state==CaptureState.Selected||state==CaptureState.Active||state==CaptureState.Revoking;
   heading.Text=videoExitUnknown?"视频退出未确认 · 已锁定":videoRetiring?"视频撤销中":state==CaptureState.Active?"窗口观察中":state==CaptureState.Picking?"等待 Windows 选择":state==CaptureState.Selected?"等待协调者确认":state==CaptureState.Revoking?"撤销中":state==CaptureState.ExitUnknown?"退出未确认 · 已锁定":state==CaptureState.Faulted?"异常 · 已确认退出":state==CaptureState.Expired?"授权已到期":"捕获关闭";
   detail.Text=!installed?"正式签名及受信宿主核验尚未完成；当前候选禁止真实捕获。":!safe?"无法确认自捕获排除，功能关闭。":state==CaptureState.ExitUnknown?"无法确认两个子进程均已退出。关闭程序；禁止再次启动。":s!=null?(s.Width+" × "+s.Height+"   /   "+s.Frames+" 个稀疏样本 · "+s.Changes+" 次变化"):"不传输、不保留画面。请选择非敏感窗口；整屏选择将涉及整屏。";
   bool allowed=CanCapture();if(installed&&safe&&!allowed&&IsVisible&&state!=CaptureState.ExitUnknown)detail.Text="无法确认所有相关窗口的捕捉排除；观察功能已关闭。";
   if(activeVideo!=null&&(!busy||state==CaptureState.Revoking||controller.RemainingMilliseconds<=0))ClearVideo();if(videoExitUnknown)detail.Text="原视频读取退出未确认。保留原会话，禁止再次捕获。";else if(videoRetiring)detail.Text="视频已撤销；等待读取退出确认。";else if(activeVideo!=null){var v=activeVideo.Snapshot();detail.Text+="\n视频 · seq "+v.Sequence+" · changed "+v.Changed+" · drops "+(v.Dropped+v.LocalDrops);}
   if(busy&&!videoRetiring&&!videoExitUnknown)detail.Text+="\n授权剩余 "+((controller.RemainingMilliseconds+999)/1000)+" 秒；到期需重新勾选并选择来源。";bool mayBegin=allowed&&!busy&&controller.CanBegin&&activeVideo==null&&!videoRetiring&&!videoExitUnknown;consent.IsEnabled=mayBegin;videoConsent.IsEnabled=mayBegin;start.IsEnabled=mayBegin&&consent.IsChecked==true;stop.IsEnabled=busy||videoRetiring;
   if(ink!=null){ink.Update(state==CaptureState.ExitUnknown?"!  退出未确认 · 禁止授权":state==CaptureState.Revoking?"○  撤销中":state==CaptureState.Active?"●  正在观察 · 动作关闭":state==CaptureState.Picking?"○  等待明确授权":"○  捕获关闭");}
  }
 }
 static class App {
  // The observation companion and a future authorised installer/owner must use
  // the SAME protected package/real signer/native host verifier. The probe is
  // not enrollment, a reusable launch token, or authority for worker/model/
  // input, and it must only be invoked from an independently trusted image.
  internal static VerifiedInstallLifetime VerifyCurrentObservationHost(string root){
   VerifiedInstallLifetime verified=null;
   try{
    using(var self=Process.GetCurrentProcess())verified=VerifiedInstallLifetime.VerifyProtectedPackage(root,self.MainModule.FileName);
    verified.RequireProductHost();return verified;
   }catch{if(verified!=null)verified.Dispose();throw;}
  }
  static int VerifyObservationHost(){
   try{
    string root=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,".."));
    using(var verified=VerifyCurrentObservationHost(root))verified.RequireProductHost();
    return 0; // only observation installation/host verified at this instant
   }catch{return 4;}
  }
  static int VerifyAutonomousHost(){
   // No screen, owner startup or capability. This new versioned inventory has
   // no registered production host and must not fall back to the old profile.
   try{string root=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,".."));
    using(var self=Process.GetCurrentProcess())using(var verified=VerifiedInstallLifetime.VerifyProtectedAutonomousPackage(root,self.MainModule.FileName))verified.RequireProductHost();return 0;
   }catch{return 4;}
  }
  [STAThread]internal static int Main(string[] args){
   // Strict no-screen, no-input, no coordinator/worker/UI path. No root/path,
   // signer, fixture, environment or override may be supplied by the caller.
   if(args.Length==1&&String.Equals(args[0],"--verify-observation-host",StringComparison.Ordinal))return VerifyObservationHost();
   if(args.Length==1&&String.Equals(args[0],"--verify-autonomous-host",StringComparison.Ordinal))return VerifyAutonomousHost();
   if(args.Length!=0)return 2;var app=new Application();app.ShutdownMode=ShutdownMode.OnMainWindowClose;return app.Run(new AgentBar());
  }
 }
}

