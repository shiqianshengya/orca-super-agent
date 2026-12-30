using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

namespace OrcaLiveProduct {
  static class PrivateToyUiaReview {
    [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int size);
    [STAThread]static int Main(){return PrivateDisplay.Run(Run);}
    static void Check(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
    static AutomationElement ToyElement(IntPtr h,int pid,ControlType expected) {
      Check(PrivateDisplay.IsPrivate()&&h!=IntPtr.Zero,"refuse interactive desktop");
      int actual;uint thread=GetWindowThreadProcessId(h,out actual);
      Check(thread!=0&&actual==pid&&pid==Process.GetCurrentProcess().Id,"refuse non-owned toy");
      var e=AutomationElement.FromHandle(h);
      Check(e.Current.ProcessId==pid&&e.Current.NativeWindowHandle==h.ToInt64()&&
        !e.Current.IsPassword&&e.Current.IsEnabled&&e.Current.ControlType==expected,"toy element identity changed");
      return e;
    }
    static int Run(){
      using(var form=new Form{Text="OrcaLive private toy",ShowInTaskbar=false,Width=320,Height=200})
      using(var button=new Button{Text="Toy Button",Name="ToyButton",Top=15,Left=15,Width=120})
      using(var box=new TextBox{Text="initial toy value",Name="ToyDraft",Top=65,Left=15,Width=230})
      using(var result=new Label{Text="not invoked",Name="ToyResult",Top=110,Left=15,Width=230}){
        int clicks=0,changes=0;
        button.Click+=delegate{clicks++;result.Text="toy invoked";};
        box.TextChanged+=delegate{changes++;};
        form.Controls.Add(button);form.Controls.Add(box);form.Controls.Add(result);
        Check(PrivateDisplay.IsPrivate(),"refuse interactive desktop");
        form.Show();Application.DoEvents();
        var btn=button.Handle;var txt=box.Handle;var hwnd=form.Handle;
        int pid;uint thread=GetWindowThreadProcessId(hwnd,out pid);
        using(var proc=Process.GetCurrentProcess()){
          var name=new StringBuilder(256);Check(GetClassName(hwnd,name,256)>0,"toy class missing");
          var permit=new WindowPermit{Window=hwnd,Pid=pid,ThreadId=thread,ProcessCreationFileTime=proc.StartTime.ToUniversalTime().ToFileTimeUtc(),
            Session=proc.SessionId,ClassName=name.ToString(),Desktop=PrivateDisplay.Name};
          bool foreground=ForegroundFence.Matches(permit,proc);
          Check(!foreground,"private non-input desktop unexpectedly passes production gate");
          bool bound=false;try{WindowActionProvider.Bind(AppDomain.CurrentDomain.BaseDirectory,CompiledPin.NodePath,null);bound=true;}catch(InvalidOperationException){}
          Check(!bound,"unsigned production provider bound");
          Console.WriteLine("production foreground gate refused; unsigned production Bind refused");
        }
        // Test-only, directly operate the two exact owned private-window UIA child HWNDs; never call or bypass
        // production WindowActionProvider.Execute, never switch the input desktop or emit physical OS input.
        Exception fail=null;string observed=null,stage="private-thread";var finished=new ManualResetEvent(false);
        var worker=new Thread(()=>{
          try{
            Check(PrivateDisplay.IsPrivate(),"MTA did not inherit private desktop");
            stage="button-identity";var e=ToyElement(btn,pid,ControlType.Button);
            stage="button-pattern";var invoke=(InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern);stage="button-invoke";invoke.Invoke();
            stage="edit-identity";var edit=ToyElement(txt,pid,ControlType.Edit);
            stage="edit-pattern";var value=(ValuePattern)edit.GetCurrentPattern(ValuePattern.Pattern);
            Check(!value.Current.IsReadOnly,"toy textbox read-only");
            stage="edit-set";value.SetValue("approved toy value");
            stage="fresh-read";var fresh=ToyElement(txt,pid,ControlType.Edit);
            observed=((ValuePattern)fresh.GetCurrentPattern(ValuePattern.Pattern)).Current.Value;
          }catch(Exception error){fail=error;}
          finally{finished.Set();}
        }){IsBackground=true};
        worker.SetApartmentState(ApartmentState.MTA);worker.Start();
        long began=NativeClock.Now();
        while(!finished.WaitOne(20)&&NativeClock.Now()-began<10000)Application.DoEvents();
        Application.DoEvents();
        if(!finished.WaitOne(0)){Console.WriteLine("toy UIA timeout; positive semantic action unverified");return 5;}
        finished.Dispose();
        if(fail!=null){Console.WriteLine("toy UIA denied/unavailable stage="+stage+" clicks="+clicks+" changes="+changes+" actualExpectedValue="+(box.Text=="approved toy value"));Console.WriteLine(fail);return 5;}
        Check(PrivateDisplay.IsPrivate(),"lost private desktop");
        Check(clicks==1&&changes==1&&result.Text=="toy invoked"&&box.Text=="approved toy value"&&observed==box.Text,
          "UIA action did not produce exact observed toy changes");
        Console.WriteLine("actual private toy UIA Invoke count=1; ValuePattern SetValue count=1; actual fresh UIA readback matches");
        Console.WriteLine("semantic accessibility actions only; physical mouse/keyboard and formal product provider remain unverified/disabled");
        form.Close();return 0;
      }
    }
  }
}
