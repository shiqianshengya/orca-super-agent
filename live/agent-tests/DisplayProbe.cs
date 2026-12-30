using System;
using System.Windows.Forms;
namespace OrcaLiveProduct {
  static class DisplayProbe {
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr window,out int pid);
    static void Refuse(bool granted,string reason) {
      if(granted)throw new InvalidOperationException("Unexpected permission "+reason);
      Console.WriteLine("refused="+reason);
    }
    [STAThread] static int Main() {return PrivateDisplay.Run(Probe);}
    static int Probe() {
      using(var form=new Form{Text="OrcaLive disposable target",ShowInTaskbar=false,Width=280,Height=160})
      using(var box=new TextBox{Text="initial",Name="Draft"})
      using(var second=new Form{Text="OrcaLive disposable focus test",ShowInTaskbar=false,Width=220,Height=120}) {
        form.Controls.Add(box);
        if(!PrivateDisplay.IsPrivate())return 4;
        form.Show();
        Application.DoEvents();
        int pid;
        uint thread=GetWindowThreadProcessId(form.Handle,out pid);
        bool foreground=PrivateDisplay.GetForegroundWindow()==form.Handle;
        if(!foreground)Refuse(ForegroundFence.Selected(form.Handle,pid,thread),"non-foreground");
        Refuse(ForegroundFence.Selected(form.Handle,pid+1,thread),"wrong-pid");
        Refuse(ForegroundFence.Selected(form.Handle,pid,thread+1),"wrong-thread");
        bool bound=false;
        try {WindowActionProvider.Bind(AppDomain.CurrentDomain.BaseDirectory,CompiledPin.NodePath,null);bound=true;}
        catch(InvalidOperationException){}
        Refuse(bound,"unsigned-provider");
        Console.WriteLine("firstForeground="+foreground+" active="+(Form.ActiveForm==form)+" focused="+box.Focused);
        if(!PrivateDisplay.IsPrivate()) return 4;
        second.Show();
        Application.DoEvents();
        bool changed=PrivateDisplay.GetForegroundWindow()==second.Handle;
        Console.WriteLine("secondForeground="+changed+" active="+(Form.ActiveForm==second));
        Refuse(ForegroundFence.Selected(form.Handle,pid,thread),"first-target-not-current");
        if(box.Text!="initial")throw new InvalidOperationException("unexpected input");
        Console.WriteLine("unchanged=true physicalPositive="+(foreground&&changed));
        second.Close();
        form.Close();
        return foreground && changed ? 0:5;
      }
    }
  }
}
