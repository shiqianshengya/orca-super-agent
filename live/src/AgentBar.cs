using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using System.Collections.Generic;

namespace OrcaLiveProduct {
  sealed class AgentBar:Window {
    const string Ink="#172937",Muted="#536775",Accent="#06655F",Soft="#E7F4F1",Paper="#FFFFFF";
    readonly AgentChannel channel;
    readonly StackPanel root=new StackPanel(), drawer=new StackPanel(), contents=new StackPanel();
    readonly TextBox input;
    readonly TextBlock hint, goal, action, evidence, next, badge, detail, foot;
    readonly Border status;
    readonly Button send,pause,stop,toggle,capture,takeover;readonly TextBlock takeoverStatus;
    readonly DispatcherTimer deadline,controlDeadline;
    readonly List<Button> tabs=new List<Button>();
    readonly string[] titles={"队列","任务树","记忆","结果","审批","证据"};
    int tab;
    bool ready,excluded,closing,localTakeover,controlUnknown,journalFault,sawBoundScope;long takeoverEpoch,pendingControlEpoch;string pendingControl="",pendingControlAction="",pendingControlScope="";ControlIntentJournal controlJournal;
    string pending="",pendingGoal="";
    AgentView view;
    Companion viewer;readonly AgentVideoObservation videoObservation=new AgentVideoObservation();

    static Brush B(string hex){return (Brush)new BrushConverter().ConvertFromString(hex);}
    static TextBlock Text(string value,double size,string color) {
      return new TextBlock{Text=value,FontSize=size,Foreground=B(color),VerticalAlignment=VerticalAlignment.Center,
        TextTrimming=TextTrimming.CharacterEllipsis,LineHeight=size+5,LineStackingStrategy=LineStackingStrategy.BlockLineHeight};
    }
    static Button Pill(string id,string label,string bg,string fg,double w,double h,string tip) {
      var b=new Button{Name=id,Content=label,FontSize=11.5,Height=h,Width=w,Padding=new Thickness(0),
        Foreground=B(fg),Background=B(bg),BorderThickness=new Thickness(0),Margin=new Thickness(2,0,0,0),
        HorizontalContentAlignment=HorizontalAlignment.Center,VerticalContentAlignment=VerticalAlignment.Center,
        Cursor=Cursors.Hand,ToolTip=tip,Focusable=true};
      AutomationProperties.SetName(b,tip);AutomationProperties.SetAutomationId(b,id);
      var border=new FrameworkElementFactory(typeof(Border));
      border.SetValue(Border.CornerRadiusProperty,new CornerRadius(h/2));
      border.SetBinding(Border.BackgroundProperty,new System.Windows.Data.Binding("Background"){
        RelativeSource=new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent)});
      var cp=new FrameworkElementFactory(typeof(ContentPresenter));
      cp.SetValue(FrameworkElement.HorizontalAlignmentProperty,HorizontalAlignment.Center);
      cp.SetValue(FrameworkElement.VerticalAlignmentProperty,VerticalAlignment.Center);
      border.AppendChild(cp);
      var template=new ControlTemplate(typeof(Button)){VisualTree=border};
      var hover=new Trigger{Property=UIElement.IsMouseOverProperty,Value=true};
      hover.Setters.Add(new Setter(UIElement.OpacityProperty,0.76));
      template.Triggers.Add(hover);
      var disabled=new Trigger{Property=UIElement.IsEnabledProperty,Value=false};
      disabled.Setters.Add(new Setter(UIElement.OpacityProperty,0.45));
      template.Triggers.Add(disabled);
      b.Template=template;return b;
    }
    static Path Shape(string data,string color) {
      return new Path{Data=Geometry.Parse(data),Fill=B(color),Stretch=Stretch.Uniform,
        IsHitTestVisible=false,HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center};
    }
    static void AddRight(DockPanel row,UIElement item){DockPanel.SetDock(item,Dock.Right);row.Children.Add(item);}
    static string NewId(){return Guid.NewGuid().ToString("N");}
    public AgentBar() {
      Title="OrcaLive";Width=413;SizeToContent=SizeToContent.Height;WindowStyle=WindowStyle.None;
      WindowStartupLocation=WindowStartupLocation.CenterScreen;ResizeMode=ResizeMode.NoResize;Topmost=true;
      Background=Brushes.Transparent;AllowsTransparency=true;ShowActivated=false;ShowInTaskbar=true;
      FontFamily=new FontFamily("Segoe UI, Microsoft YaHei UI");UseLayoutRounding=true;SnapsToDevicePixels=true;
      TextOptions.SetTextFormattingMode(this,TextFormattingMode.Display);
      var frame=new Border{Background=B(Paper),CornerRadius=new CornerRadius(22),BorderThickness=new Thickness(1),
        BorderBrush=B("#CCD9DE"),Padding=new Thickness(15,8,15,9),Child=root};
      Content=frame;
      var top=new DockPanel{LastChildFill=true,Background=Brushes.Transparent,Height=25};
      var exit=Pill("CloseBar","×",Paper,Muted,23,23,"关闭 OrcaLive");exit.FontSize=18;
      exit.Click+=delegate{Close();};
      AddRight(top,exit);
      stop=Pill("StopAgent","停止","#FEF0EE","#A53531",40,22,"停止新动作（Esc）");
      stop.Click+=delegate{Control("stop");};
      AddRight(top,stop);
      pause=Pill("PauseAgent","暂停","#F0F4F6",Ink,40,22,"暂停或恢复");
      pause.Click+=delegate{Control(pendingControl.Length>0?pendingControlAction:view!=null&&view.paused?"resume":"pause");};
      AddRight(top,pause);
      capture=Pill("Observe","观察",Soft,Accent,42,22,"打开原有窗口观察并单独授权");
      capture.Click+=delegate{Observe();};AddRight(top,capture);
      toggle=Pill("Details","队列 0",Soft,Accent,56,22,"展开或收起任务详情");
      toggle.Click+=delegate{Expand(drawer.Visibility!=Visibility.Visible);};
      AddRight(top,toggle);
      var mark=Shape("M0,9 C3,1 9,0 16,3 L21,0 Q21,5 18,7 Q19,12 14,15 Q7,19 1,13 Q8,14 11,9 Q6,11 0,9 Z",Accent);
      mark.Width=20;mark.Height=18;mark.Margin=new Thickness(0,0,7,0);top.Children.Add(mark);
      var name=Text("OrcaLive",14,Ink);name.FontWeight=FontWeights.SemiBold;
      name.Margin=new Thickness(0,0,8,0);top.Children.Add(name);
      badge=Text("连接中",10.5,Muted);top.Children.Add(badge);
      top.MouseLeftButtonDown+=delegate(object s,MouseButtonEventArgs e){
        if(e.ButtonState==MouseButtonState.Pressed)try{DragMove();}catch(InvalidOperationException){}
      };
      root.Children.Add(top);
      var editor=new DockPanel();
      send=Pill("Submit","↑",Accent,Paper,30,30,"提交问题（Enter）");
      send.Content=new Path{Data=Geometry.Parse("M0,6 L6,0 L12,6 M6,1 L6,13"),Stroke=Brushes.White,
        StrokeLineJoin=PenLineJoin.Round,StrokeThickness=1.9,StrokeStartLineCap=PenLineCap.Round,StrokeEndLineCap=PenLineCap.Round};
      send.Click+=delegate{Submit();};AddRight(editor,send);
      var editorLayer=new Grid();
      hint=Text("输入目标或向 OrcaLive 提问…",13.5,"#74848F");hint.IsHitTestVisible=false;
      hint.Margin=new Thickness(4,0,0,0);editorLayer.Children.Add(hint);
      input=new TextBox{Name="Goal",FontSize=14,MaxLength=1200,Foreground=B(Ink),Background=Brushes.Transparent,
        BorderThickness=new Thickness(0),Padding=new Thickness(2,0,4,0),VerticalContentAlignment=VerticalAlignment.Center,
        AcceptsReturn=false,IsUndoEnabled=true};
      AutomationProperties.SetName(input,"目标或问题");AutomationProperties.SetAutomationId(input,"Goal");
      input.TextChanged+=delegate{hint.Visibility=input.Text.Length==0?Visibility.Visible:Visibility.Collapsed;Enable();};
      input.PreviewKeyDown+=delegate(object sender,KeyEventArgs e){
        if(e.Key==Key.Enter && Keyboard.Modifiers==ModifierKeys.None){Submit();e.Handled=true;}
      };
      editorLayer.Children.Add(input);editor.Children.Add(editorLayer);
      root.Children.Add(new Border{Child=editor,Background=B("#F5F8F9"),CornerRadius=new CornerRadius(18),
        BorderBrush=B("#E1E9EC"),BorderThickness=new Thickness(1),Padding=new Thickness(8,5,6,5),Margin=new Thickness(0,7,0,4)});
      var lines=new StackPanel();
      goal=Text("等待目标",11.5,Ink);goal.FontWeight=FontWeights.Medium;
      action=Text("正在核验本机队列",11.5,Accent);evidence=Text("",11,Muted);next=Text("",11,Muted);
      evidence.Visibility=next.Visibility=Visibility.Collapsed;
      lines.Children.Add(goal);lines.Children.Add(action);lines.Children.Add(evidence);lines.Children.Add(next);
      status=new Border{Child=lines,Margin=new Thickness(4,0,4,0),Background=Brushes.Transparent,Cursor=Cursors.Hand};
      status.MouseLeftButtonUp+=delegate{Choose(5);Expand(true);};
      root.Children.Add(status);
      var takeoverRow=new DockPanel{Margin=new Thickness(4,4,4,1)};
      takeover=Pill("Takeover","人工接管","#FEF0EE","#A53531",72,23,"立即撤销本机观察和新操作；Worker暂停需要原回执");
      takeover.Click+=delegate{Control("pause");};AddRight(takeoverRow,takeover);
      takeoverStatus=Text("可输入目标；需受信Owner Main才执行",10.5,Muted);takeoverStatus.Name="TakeoverState";takeoverStatus.TextWrapping=TextWrapping.Wrap;takeoverStatus.TextTrimming=TextTrimming.None;takeoverRow.Children.Add(takeoverStatus);root.Children.Add(takeoverRow);
      drawer.Visibility=Visibility.Collapsed;
      drawer.Children.Add(new Border{Height=1,Background=B("#E3EBEE"),Margin=new Thickness(0,10,0,8)});
      detail=Text("",11.5,Muted);drawer.Children.Add(detail);
      var menu=new StackPanel{Orientation=Orientation.Horizontal,Margin=new Thickness(0,8,0,7)};
      for(int i=0;i<titles.Length;i++){
        var n=i;
        var page=Pill("Page"+i,titles[i],Paper,Muted,i==1?62:58,26,"查看"+titles[i]);
        page.Click+=delegate{Choose(n);};menu.Children.Add(page);tabs.Add(page);
      }
      drawer.Children.Add(menu);
      var scroll=new ScrollViewer{Content=contents,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,
        HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled,MaxHeight=250,MinHeight=56,Padding=new Thickness(3,2,4,4)};
      drawer.Children.Add(scroll);
      var bottom=new DockPanel{Margin=new Thickness(0,10,0,0)};
      foot=Text("未连接",10.5,Muted);bottom.Children.Add(foot);
      drawer.Children.Add(bottom);
      root.Children.Add(drawer);
      channel=new AgentChannel(Dispatcher,Update,Disconnected);
      deadline=new DispatcherTimer{Interval=TimeSpan.FromSeconds(4)};
      deadline.Tick+=delegate{deadline.Stop();if(pending.Length>0){action.Text="回执未知 · 仅核对原编号 "+pending.Substring(0,10);Enable();}};
      controlDeadline=new DispatcherTimer{Interval=TimeSpan.FromSeconds(4)};
      controlDeadline.Tick+=delegate{controlDeadline.Stop();if(pendingControl.Length>0){controlUnknown=true;SetTakeoverNotice("原控制回执未知 · 仅核对 "+pendingControl.Substring(0,10));Enable();}};
      try{controlJournal=ControlIntentJournal.OpenReviewProfile();if(controlJournal!=null){takeoverEpoch=controlJournal.Epoch;localTakeover=controlJournal.LocalTakeover;var held=controlJournal.Pending;if(held!=null){pendingControl=held.Id;pendingControlAction=held.Action;pendingControlScope=held.Scope;pendingControlEpoch=held.Epoch;controlUnknown=true;SetTakeoverNotice("重启后原控制未核验 · 仅查询 "+pendingControl.Substring(0,10));}else if(localTakeover)SetTakeoverNotice("已保留人工接管，禁止自动恢复");}}
      catch{journalFault=true;localTakeover=true;controlUnknown=true;SetTakeoverNotice("本机控制记录不可核验，禁止新操作或自动恢复");}
      SourceInitialized+=delegate{
        excluded=Native.Exclude(new WindowInteropHelper(this).Handle);
        capture.IsEnabled=true;
      };
      Loaded+=delegate{
        if(!channel.IsHealthy&&!channel.Start())Disconnected();
        Enable();
      };
      PreviewKeyDown+=delegate(object sender,KeyEventArgs e){
        if(e.Key==Key.Escape){Control("stop");e.Handled=true;}
      };
      Closing+=delegate(object sender,System.ComponentModel.CancelEventArgs e){
        if(pendingControl.Length>0||journalFault){FenceLocalTakeover();e.Cancel=true;SetTakeoverNotice("原控制未核验或记录异常；保留进程和原编号，禁止自动恢复");Enable();return;}
        closing=true;ready=false;deadline.Stop();controlDeadline.Stop();
        if(viewer!=null)viewer.SuspendObservation();
        channel.Dispose();
        if(channel.ExitUnconfirmed||(viewer!=null&&viewer.ObservationExitUnconfirmed)){
          e.Cancel=true;badge.Text="退出未确认";
          action.Text="保留原状态，禁止再次启动";
          Enable();return;
        }
        if(viewer!=null&&!viewer.ShutdownObservation()){e.Cancel=true;Enable();return;}if(controlJournal!=null){controlJournal.Dispose();controlJournal=null;}
      };
      Enable();
    }
    void Enable(){
      if(send==null||input==null)return;
      bool allowed=!closing&&ready&&view!=null&&view.intakeAllowed;
      bool blocked=localTakeover||controlUnknown||journalFault||pendingControl.Length>0||(view!=null&&view.paused);
      send.IsEnabled=allowed&&(pending.Length>0?!deadline.IsEnabled:!blocked&&!String.IsNullOrWhiteSpace(input.Text));
      pause.IsEnabled=allowed&&(pendingControl.Length==0||controlDeadline==null||!controlDeadline.IsEnabled);
      pause.Content=pendingControl.Length>0?"核对":view!=null&&view.paused?"恢复":"暂停";
      stop.IsEnabled=allowed||viewer!=null;if(capture!=null){capture.IsEnabled=!closing&&!blocked;capture.ToolTip=videoObservation.Status()+" · explicit local observation only";}
      if(takeover!=null){takeover.IsEnabled=!closing;takeover.Content=localTakeover?"接管中":"人工接管";}
    }
    void Disconnected(){
      if(closing)return;
      if(ready||sawBoundScope||pendingControl.Length>0||viewer!=null){FenceLocalTakeover();controlUnknown=controlUnknown||pendingControl.Length>0;controlDeadline.Stop();SetTakeoverNotice("本机观察已撤销；Worker状态未核实，禁止自动恢复");}
      ready=false;badge.Text="执行关闭";goal.Text="等待受信连接";
      action.Text=pending.Length>0?"回执未知 · 保留草稿及编号 "+pending.Substring(0,10):"未签名或未登记 · 不会发出任何操作";
      detail.Text="本机执行宿主未登记";foot.Text="生产接收端未连接";
      if(channel.WriteUnconfirmed&&pending.Length==0)action.Text="\u539f\u5199\u5165\u7ed3\u679c\u672a\u6838\u5b9e\uff0c\u7981\u6b62\u65b0\u64cd\u4f5c";
      if(channel.ExitUnconfirmed){badge.Text="退出未确认";action.Text="原进程状态未确认，禁止重新启动";}
      Enable();
    }
    void Submit(){
      if(!ready||!send.IsEnabled)return;
      if(pending.Length>0){
        if(!channel.Post("lookup",pending,""))Disconnected();
        else {deadline.Start();Enable();}
        return;
      }
      if(String.IsNullOrWhiteSpace(input.Text))return;
      pending=NewId();pendingGoal=input.Text;
      if(!channel.Post("submit",pending,pendingGoal)){Disconnected();return;}
      deadline.Start();Enable();
      action.Text="等待本机入列回执";
    }
    void SetTakeoverNotice(string note){if(takeoverStatus!=null){takeoverStatus.Text=note;takeoverStatus.ToolTip=note;}}
    void FenceLocalTakeover(){
      localTakeover=true;if(viewer!=null)viewer.SuspendObservation();
      // Revoke local pixels and new grants before a potentially slow durable client append.
      try{if(controlJournal!=null&&!journalFault)takeoverEpoch=controlJournal.RecordTakeover();else takeoverEpoch++;}catch{journalFault=true;controlUnknown=true;}
    }
    bool RemoteControlAvailable(){return ready&&view!=null&&view.intakeAllowed&&channel.IsHealthy&&controlJournal!=null&&!journalFault&&ControlIntentJournal.ValidScope(view.controlScopeStamp);}
    void Control(string request){
      if(closing)return;
      if(request!="resume"&&(pendingControl.Length==0||request!=pendingControlAction)){FenceLocalTakeover();SetTakeoverNotice("人工接管：本机观察已撤销；Worker状态独立核对");}
      if(pendingControl.Length>0){
        if(RemoteControlAvailable()&&view.controlScopeStamp==pendingControlScope&&!controlDeadline.IsEnabled){if(channel.Post("control_lookup",pendingControl,pendingControlAction)){controlDeadline.Start();SetTakeoverNotice("只查询原控制 "+pendingControl.Substring(0,10));}else Disconnected();}
        else SetTakeoverNotice("已有未核验原控制；禁止重新发送");
        Enable();return;
      }
      if(!RemoteControlAvailable()) {SetTakeoverNotice("本机观察已撤销；受信宿主未连接，Worker状态未知");Enable();return;}
      if(request=="resume"&&(controlUnknown||view==null||!view.paused)){SetTakeoverNotice("暂停状态未核验，禁止恢复");Enable();return;}

            pendingControl=NewId();pendingControlAction=request;pendingControlScope=view.controlScopeStamp;pendingControlEpoch=takeoverEpoch;controlUnknown=false;
      try{controlJournal.Prepare(pendingControl,pendingControlAction,pendingControlScope,pendingControlEpoch);}catch{journalFault=true;controlUnknown=true;localTakeover=true;SetTakeoverNotice("原控制无法持久化，未发送；禁止新操作");Enable();return;}
      if(!channel.Post(request,pendingControl,"")){controlUnknown=true;Disconnected();return;}
      controlDeadline.Start();SetTakeoverNotice("等待原控制回执 "+pendingControl.Substring(0,10));Enable();
    }
    bool CaptureOwnerSafe(){return !closing&&!localTakeover&&!controlUnknown&&!journalFault&&pendingControl.Length==0&&(view==null||!view.paused)&&excluded&&Native.IsExcluded(new WindowInteropHelper(this).Handle);}
    void Observe(){
      if(closing||localTakeover||controlUnknown||journalFault||pendingControl.Length>0||(view!=null&&view.paused))return;
      if(viewer==null)viewer=new Companion(CaptureOwnerSafe,videoObservation.Observe,videoObservation.Clear){Owner=this};
      if(!viewer.IsVisible)viewer.Show();else viewer.Activate();
      Enable();
    }
    void Update(AgentView incoming){
      if(closing||!channel.IsHealthy)return;
      ready=true;
      var message="";
      if(incoming.id==pending && pending.Length>0) {
        deadline.Stop();
        if(incoming.reply=="durable") {
          if(input.Text==pendingGoal)input.Clear();
          pending=pendingGoal="";
        } else if(incoming.reply=="denied") {
          message="\u539f\u7f16\u53f7\u672a\u6838\u5b9e\uff0c\u4fdd\u7559\u8349\u7a3f\uff0c\u7981\u6b62\u91cd\u65b0\u63d0\u4ea4";
        } else message="原结果未知 · 不会重新提交";
      }
      if(pendingControl.Length>0&&incoming.id==pendingControl){
        controlDeadline.Stop();
        bool expectedPaused=pendingControlAction!="resume";
        if(incoming.reply=="controlled"&&incoming.intakeAllowed&&incoming.controlScopeStamp==pendingControlScope&&incoming.paused==expectedPaused&&controlJournal!=null&&!journalFault){
          string done=pendingControlAction;
          try{controlJournal.Confirm(pendingControl,pendingControlAction,pendingControlScope,pendingControlEpoch);pendingControl=pendingControlAction=pendingControlScope="";controlUnknown=false;
            localTakeover=controlJournal.LocalTakeover;SetTakeoverNotice(done=="resume"&&localTakeover?"较早恢复已记录，但更新的人工接管仍有效；请明确要求暂停Worker":localTakeover?"本机队列控制已记录；Worker物理状态仍需权威证明":"恢复已确认；视频需重新明确授权并选择来源");}
          catch{journalFault=true;controlUnknown=true;localTakeover=true;SetTakeoverNotice("原控制确认无法持久化，禁止新操作和恢复");}
        }else{controlUnknown=true;localTakeover=true;SetTakeoverNotice("原控制状态未核验 · 仅查询原编号 "+pendingControl.Substring(0,10));}
      }
            // An observed owner authorization loss or switch retires the local observation even
      // if the viewer was never opened. New registered scope still needs explicit user control.
      if(sawBoundScope&&view!=null&&view.bound&&(!incoming.intakeAllowed||!incoming.bound||incoming.controlScopeStamp!=view.controlScopeStamp)){
        FenceLocalTakeover();SetTakeoverNotice("原授权已失效或切换；本机观察撤销，需明确新授权和控制");
      }
      if(incoming.bound&&incoming.intakeAllowed&&ControlIntentJournal.ValidScope(incoming.controlScopeStamp))sawBoundScope=true;
      if(!incoming.intakeAllowed&&viewer!=null)viewer.SuspendObservation();
      if(incoming.paused&&viewer!=null)viewer.SuspendObservation();view=incoming;
      badge.Text=view.paused?"已暂停":view.profile;
      toggle.Content=drawer.Visibility==Visibility.Visible?"收起":"队列 "+view.count;
      pause.Content=pendingControl.Length>0?"核对":view.paused?"恢复":"暂停";
      goal.Text=view.goal+(view.count>0?"   ·   "+view.progress:"");
      action.Text=message.Length>0?message:view.activity;
      goal.ToolTip=view.goal;action.ToolTip=view.activity;
      evidence.Text="证据  "+view.evidence;next.Text="下一步  "+view.next;
      evidence.ToolTip=view.evidence;next.ToolTip=view.next;
      evidence.Visibility=next.Visibility=view.count>0?Visibility.Visible:Visibility.Collapsed;
      detail.Text=view.context;
      foot.Text=view.model+"  ·  会话 "+view.session;
      foot.ToolTip="Agent "+view.agent+" · "+view.model+" · 会话 "+view.session;
      Enable();
      if(drawer.Visibility==Visibility.Visible)Choose(tab);
    }
    void Expand(bool value) {
      drawer.Visibility=value?Visibility.Visible:Visibility.Collapsed;
      toggle.Content=value?"收起":"队列 "+(view==null?0:view.count);
      if(value)Choose(tab);
      Dispatcher.BeginInvoke(DispatcherPriority.Loaded,new Action(delegate{
        if(!IsLoaded)return;
        var area=SystemParameters.WorkArea;
        if(Top+ActualHeight>area.Bottom)Top=Math.Max(area.Top,area.Bottom-ActualHeight-8);
      }));
    }
    void Paragraph(string text,string color){
      var p=Text(text,12,color);p.TextWrapping=TextWrapping.Wrap;p.TextTrimming=TextTrimming.None;
      p.Margin=new Thickness(2,5,1,5);contents.Children.Add(p);
    }
    void Choose(int index) {
      tab=index;
      for(int i=0;i<tabs.Count;i++){
        tabs[i].Background=B(i==tab?Soft:Paper);tabs[i].Foreground=B(i==tab?Accent:Muted);
      }
      contents.Children.Clear();
      if(view==null){Paragraph("待受信连接建立后显示。",Muted);return;}
      if(tab==0) {
        foreach(var item in view.queue) {
          var key=item.id;
          var row=Pill("Task",item.text,key==view.selected?Soft:"#F5F8F9",Ink,345,31,item.text);
          var label=Text(item.text,11.5,Ink);label.Width=320;row.Content=label;
          row.Margin=new Thickness(0,2,0,2);
          row.Click+=delegate{if(ready)channel.Post("select",key,"");};
          contents.Children.Add(row);
        }
      } else {
        var lines=tab==1?view.tree:tab==2?view.memory:tab==3?view.results:tab==4?view.approvals:view.details;
        if(lines!=null)foreach(var line in lines)Paragraph(line,Ink);
      }
      if(contents.Children.Count==0) {
        var empty=new[]{"暂时没有问题。","还没有任务关系。","当前范围内没有有效记忆。","尚无已记录的结果。","暂无待审批事项。","等待真实工具事件。"};
        Paragraph(empty[tab],Muted);
      }
      if(tab==2&&view.bound&&view.memory.Length>0){
        var row=new StackPanel{Orientation=Orientation.Horizontal};
        string[] domains={"task","preference","experience"};
        string[] labels={"任务记忆","用户偏好","已验证经验"};
        for(int i=0;i<3;i++){
          string domain=domains[i],name=labels[i];
          var clear=Pill("Forget"+i,"清除"+name,"#F0F4F6",Muted,105,25,"清除"+name);
          clear.Click+=delegate{
            if((string)clear.Content!="确认清除"){clear.Content="确认清除";return;}
            channel.Post("forget",NewId(),domain);
          };
          row.Children.Add(clear);
        }
        contents.Children.Add(row);
      }
      if(tab==4)Paragraph("最终审批由 Owner Main 处理。这里不授予新权限。",Muted);
    }
  }
}
