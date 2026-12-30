using System;
using System.Diagnostics;
using System.Linq;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

namespace OrcaLiveProduct {
  // Standalone consented toy review. No production provider is registered or called for an action.
  // No SendInput, desktop switching, screenshots, clipboard or other application's content.
  static class CurrentDesktopToyMouseKeyReview {
    [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]static extern IntPtr GetFocus();
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsChild(IntPtr parent,IntPtr child);
    [DllImport("user32.dll")]static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]static extern IntPtr GetCapture();
    [DllImport("user32.dll")]static extern bool ReleaseCapture();
    [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int size);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool GetUserObjectInformation(IntPtr h,int kind,StringBuilder b,uint size,out uint needed);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr SendMessageTimeout(
      IntPtr h,uint msg,UIntPtr wParam,IntPtr lParam,uint flags,uint timeout,out UIntPtr result);
    const uint WM_LBUTTONDOWN=0x0201,WM_LBUTTONUP=0x0202,WM_CHAR=0x0102,SMTO_BLOCK=1,SMTO_ABORTIFHUNG=2;
    static void Check(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
    static string DesktopName(){
      uint needed;var b=new StringBuilder(256);
      Check(GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,b,512,out needed),"own desktop name missing");
      return b.ToString();
    }
    static WindowPermit OwnPermit(Form form,Process self){
      int pid;uint thread=GetWindowThreadProcessId(form.Handle,out pid);var b=new StringBuilder(256);
      Check(pid==self.Id&&thread==GetCurrentThreadId()&&GetClassName(form.Handle,b,256)>0,"not own toy form");
      return new WindowPermit{Window=form.Handle,Pid=pid,ThreadId=thread,ProcessCreationFileTime=self.StartTime.ToUniversalTime().ToFileTimeUtc(),
        Session=self.SessionId,ClassName=b.ToString(),Desktop=DesktopName()};
    }
    static void Guard(WindowPermit permit,Process self,IntPtr child){
      int actual;uint thread=GetWindowThreadProcessId(child,out actual);
      Check(!ForegroundFence.EscapeDown()&&ForegroundFence.Matches(permit,self)&&GetForegroundWindow()==permit.Window&&
        child!=IntPtr.Zero&&IsChild(permit.Window,child)&&IsWindow(child)&&IsWindowVisible(child)&&IsWindowEnabled(child)&&
        actual==self.Id&&actual==permit.Pid&&thread==permit.ThreadId,"own toy stopped being the exact foreground target");
    }
    static void Message(WindowPermit permit,Process self,IntPtr child,uint message,UIntPtr w,IntPtr l){
      Guard(permit,self,child);
      UIntPtr result;
      Check(SendMessageTimeout(child,message,w,l,SMTO_BLOCK|SMTO_ABORTIFHUNG,250,out result)!=IntPtr.Zero,"own toy message failed");
    }
    static Exception UiAction(WindowPermit permit,Process self,IntPtr child,ControlType expected,Action<AutomationElement> apply){
      Exception failure=null;var done=new ManualResetEvent(false);
      var thread=new Thread(()=>{
        try{
          Guard(permit,self,child);
          var element=AutomationElement.FromHandle(child);
          Check(element.Current.ProcessId==self.Id&&element.Current.NativeWindowHandle==child.ToInt64()&&
            element.Current.ControlType==expected&&element.Current.IsEnabled&&!element.Current.IsPassword&&
            element.Current.HasKeyboardFocus,"own UIA target changed");
          Guard(permit,self,child);
          apply(element);
        }catch(Exception error){failure=error;}
        finally{done.Set();}
      }){IsBackground=true};
      thread.SetApartmentState(ApartmentState.MTA);thread.Start();
      long start=NativeClock.Now();
      while(!done.WaitOne(15)&&NativeClock.Now()-start<4000){
        Application.DoEvents();
        if(GetForegroundWindow()!=permit.Window)return new InvalidOperationException("foreground lost; no further test action");
      }
      if(!done.WaitOne(0))return new TimeoutException("toy UIA response unknown; no retry");
      done.Dispose();Application.DoEvents();return failure;
    }
    static void Latency(string kind,params double[] values){
      Check(values.Length>0&&values.All(v=>v>=0&&!Double.IsNaN(v)&&!Double.IsInfinity(v)),"invalid latency sample");
      var sorted=values.OrderBy(v=>v).ToArray();
      double p95=sorted[(int)Math.Ceiling(sorted.Length*.95)-1];
      Console.WriteLine(String.Format(CultureInfo.InvariantCulture,
        "latency {0} n={1} mean_ms={2:F3} p95_ms={3:F3} max_ms={4:F3}",kind,values.Length,values.Average(),p95,values.Max()));
    }
    static double Ms(long start,long end){Check(start>0&&end>=start,"monotonic state callback missing");return (end-start)*1000.0/Stopwatch.Frequency;}
    [STAThread]static int Main(){
      if(Environment.GetCommandLineArgs().Length!=1)return 2;
      using(var self=Process.GetCurrentProcess())
      using(var form=new Form{Text="OrcaLive temporary local toy - close to cancel",Width=420,Height=260,ShowInTaskbar=false,
        StartPosition=FormStartPosition.CenterScreen,TopMost=false})
      using(var uiaButton=new Button{Text="UIA Toy",Name="UiaToy",Left=16,Top=12,Width=150})
      using(var uiaEdit=new TextBox{Text="initial",Name="UiaDraft",Left=16,Top=55,Width=250})
      using(var mouseButton=new Button{Text="Mouse Toy",Name="MouseToy",Left=16,Top=99,Width=150})
      using(var keyEdit=new TextBox{Text="",Name="KeyToy",Left=16,Top=142,Width=250}){
        int uiaClicks=0,mouseClicks=0,keyChanges=0;
        long uiaStart=0,uiaClickAt=0,uiaEditStart=0,uiaEditAt=0,mouseStart=0,mouseAt=0;
        var keyStarts=new List<long>();var keyAt=new List<long>();
        uiaButton.Click+=delegate{uiaClicks++;uiaButton.Text="UIA clicked";uiaClickAt=Stopwatch.GetTimestamp();};
        uiaEdit.TextChanged+=delegate{if(uiaEdit.Text=="uia-toy-value")uiaEditAt=Stopwatch.GetTimestamp();};
        mouseButton.Click+=delegate{mouseClicks++;mouseButton.Text="Mouse clicked";mouseAt=Stopwatch.GetTimestamp();};
        keyEdit.TextChanged+=delegate{keyChanges++;keyAt.Add(Stopwatch.GetTimestamp());};
        form.Controls.AddRange(new Control[]{uiaButton,uiaEdit,mouseButton,keyEdit});
        try{
          bool bound=false;try{WindowActionProvider.Bind(AppDomain.CurrentDomain.BaseDirectory,CompiledPin.NodePath,null);bound=true;}catch(InvalidOperationException){}
          Check(!bound,"unsigned production Bind unexpectedly enabled");
          form.Show();Application.DoEvents();
          var permit=OwnPermit(form,self);
          IntPtr uiaBtn=uiaButton.Handle,uiaBox=uiaEdit.Handle,mouseBtn=mouseButton.Handle,keyBox=keyEdit.Handle;
          if(GetForegroundWindow()!=form.Handle){SetForegroundWindow(form.Handle);Application.DoEvents();}
          Guard(permit,self,mouseBtn);
          Console.WriteLine("owned toy foreground, own HWND/PID/thread/session/desktop verified; production Bind refused");

          // Targeted, real system messages go to the exact approved own control handle, never global input.
          mouseButton.Focus();Application.DoEvents();Guard(permit,self,mouseBtn);
          var at=new IntPtr((12<<16)|12);
          mouseStart=Stopwatch.GetTimestamp();
          Message(permit,self,mouseBtn,WM_LBUTTONDOWN,new UIntPtr(1),at);
          Message(permit,self,mouseBtn,WM_LBUTTONUP,UIntPtr.Zero,at);
          if(GetCapture()==mouseBtn)ReleaseCapture();
          Application.DoEvents();Guard(permit,self,keyBox);
          keyEdit.Focus();Application.DoEvents();Guard(permit,self,keyBox);
          Check(GetFocus()==keyBox,"own toy edit not focused");
          const string desired="key-toy-42";
          foreach(char ch in desired){
            Guard(permit,self,keyBox);Check(GetFocus()==keyBox,"toy focus changed");
            keyStarts.Add(Stopwatch.GetTimestamp());
            Message(permit,self,keyBox,WM_CHAR,new UIntPtr(ch),new IntPtr(1));
          }
          Application.DoEvents();Guard(permit,self,keyBox);
          Check(mouseClicks==1&&mouseButton.Text=="Mouse clicked"&&keyEdit.Text==desired&&keyChanges==desired.Length&&
            keyStarts.Count==keyAt.Count,"own targeted mouse/keyboard messages did not change actual toy state");
          Console.WriteLine("actual targeted Win32 mouse down/up count=1 click; keyboard WM_CHAR count="+keyChanges+"; actual own textbox matched exactly");
          Latency("targeted Win32 mouse click",Ms(mouseStart,mouseAt));
          Latency("targeted Win32 keyboard character",keyStarts.Select((start,i)=>Ms(start,keyAt[i])).ToArray());

          // Separate approved UIA toy actions, no retry on failure/unknown and no fallback on same target.
          uiaButton.Focus();Application.DoEvents();Guard(permit,self,uiaBtn);
          var clickFailure=UiAction(permit,self,uiaBtn,ControlType.Button,e=>{
            var pattern=(InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern);
            Guard(permit,self,uiaBtn);uiaStart=Stopwatch.GetTimestamp();pattern.Invoke();
          });
          if(clickFailure!=null){Console.WriteLine("toy UIA click blocked/unknown: "+clickFailure.GetType().Name+" "+clickFailure.Message+" actualCount="+uiaClicks);return 5;}
          Guard(permit,self,uiaBtn);
          Check(uiaClicks==1&&uiaButton.Text=="UIA clicked","UIA button actual postcondition absent");
          Latency("UIA semantic Invoke",Ms(uiaStart,uiaClickAt));
          uiaEdit.Focus();Application.DoEvents();Guard(permit,self,uiaBox);
          var editFailure=UiAction(permit,self,uiaBox,ControlType.Edit,e=>{
            var pattern=(ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern);
            Check(!pattern.Current.IsReadOnly,"toy edit read-only");
            Guard(permit,self,uiaBox);uiaEditStart=Stopwatch.GetTimestamp();pattern.SetValue("uia-toy-value");
          });
          if(editFailure!=null){Console.WriteLine("toy UIA edit blocked/unknown: "+editFailure.GetType().Name+" "+editFailure.Message+" actualMatch="+(uiaEdit.Text=="uia-toy-value"));return 5;}
          Guard(permit,self,uiaBox);
          Check(uiaEdit.Text=="uia-toy-value","UIA own edit actual postcondition absent");
          Latency("UIA semantic SetValue",Ms(uiaEditStart,uiaEditAt));
          Console.WriteLine("toy UIA buttonCount="+uiaClicks+" editMatches=true");
          Console.WriteLine("no physical global SendInput; no other app read, operated, captured or exported; formal provider disabled");
          return 0;
        }catch(Exception e){
          Console.WriteLine("blocked/failure: "+e.GetType().Name+" "+e.Message+" toyMouseCount="+mouseClicks+" toyKeyChanges="+keyChanges);return 5;
        }finally{
          if(GetCapture()==mouseButton.Handle)ReleaseCapture();
          form.Close();
        }
      }
    }
  }
}
