using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;
namespace OrcaLiveProduct {
 static class FormalWindowOwnershipReview {
  [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CreateWindowEx(uint ex,string cls,string name,uint style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr module,IntPtr parameter);
  [DllImport("user32.dll",SetLastError=true)]static extern bool DestroyWindow(IntPtr h);
  [DllImport("user32.dll",SetLastError=true)]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern IntPtr GetModuleHandle(string s);
  [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")]static extern IntPtr GetThreadDesktop(uint tid);
  [DllImport("user32.dll",SetLastError=true)]static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
  [DllImport("user32.dll",SetLastError=true)]static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool GetUserObjectInformation(IntPtr h,int index,StringBuilder info,uint size,out uint needed);
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct Startup {
   public int Size;public string Reserved,Desktop,Title;public int X,Y,W,H,XCount,YCount,Fill;public uint Flags;public short Show,Reserved2;public IntPtr Bytes,In,Out,Err;
  }
  [StructLayout(LayoutKind.Sequential)]struct Child {public IntPtr Process,Thread;public uint PID,TID;}
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup si,out Child child);
  [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint ms);
  [DllImport("kernel32.dll")]static extern bool GetExitCodeProcess(IntPtr h,out uint code);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
  static void Need(bool ok,string why){if(!ok)throw new InvalidOperationException(why);}
  static string Desktop(IntPtr h){var b=new StringBuilder(256);uint n;Need(h!=IntPtr.Zero&&GetUserObjectInformation(h,2,b,512,out n),"desktop unavailable");return b.ToString();}
  static int Self{get{using(var p=Process.GetCurrentProcess())return p.Id;}}
  static string Exe{get{using(var p=Process.GetCurrentProcess())return p.MainModule.FileName;}}
  static string Marker(string nonce,string kind){Need(Regex.IsMatch(nonce,@"\A[0-9a-f]{32}\z"),"fixture nonce");return Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"formal-private-"+nonce+"."+kind);}
  static bool PrivateName(string name){
   if(!Regex.IsMatch(name,@"\AOrcaLiveLab_[0-9a-f]{32}\z")||Desktop(GetThreadDesktop(GetCurrentThreadId()))!=name)return false;
   var input=OpenInputDesktop(0,false,1);try{return input!=IntPtr.Zero&&Desktop(input)!=name;}finally{if(input!=IntPtr.Zero)CloseDesktop(input);}
  }
  static IntPtr Edit(IntPtr parent,int id,int y){
   var hwnd=CreateWindowEx(0,"EDIT","",0x50010000,12,y,200,28,parent,new IntPtr(id),GetModuleHandle(null),IntPtr.Zero);
   Need(hwnd!=IntPtr.Zero,"own fixture edit creation failed");return hwnd;
  }
  static int OtherProcess(string[] args){
   Need(args.Length==5&&PrivateName(args[1]),"foreign fixture refuses input desktop");
   var parent=new IntPtr(Int64.Parse(args[2]));int expected=Int32.Parse(args[3]);int actual;
   uint thread=GetWindowThreadProcessId(parent,out actual);
   Need(actual==expected&&actual!=Self&&thread!=0&&Desktop(GetThreadDesktop(thread))==args[1],"foreign fixture parent changed");
   using(var owner=Process.GetProcessById(expected))Need(String.Equals(owner.MainModule.FileName,Exe,StringComparison.OrdinalIgnoreCase),"foreign fixture not own test image");
   var ready=Marker(args[4],"ready");var stop=Marker(args[4],"stop");Need(!File.Exists(ready)&&!File.Exists(stop),"fixture path exists");
   var edit=Edit(parent,4242,55);
   try{
    File.WriteAllText(ready,edit.ToInt64().ToString());
    long start=NativeClock.Now();while(!File.Exists(stop)&&NativeClock.Now()-start<15000){Need(PrivateName(args[1]),"private fixture desktop lost");Application.DoEvents();Thread.Sleep(10);}
    return File.Exists(stop)?0:5;
   }finally{DestroyWindow(edit);}
  }
  static AutomationElement Locate(WindowPermit p,string id,int[] runtime){
   var m=typeof(WindowActionProvider).GetMethod("Find",BindingFlags.Static|BindingFlags.NonPublic);
   Need(m!=null,"actual provider locator missing");
   return (AutomationElement)m.Invoke(null,new object[]{p,id,runtime});
  }
  static bool Rejected(Action action){try{action();return false;}catch(TargetInvocationException ex){return ex.InnerException is InvalidOperationException||ex.InnerException is ElementNotAvailableException;}}
  static int Review(){
   Need(PrivateDisplay.IsPrivate(),"actual private inactive desktop only");
   using(var form=new Form{Text="Own formal UIA fixture",Width=320,Height=180,ShowInTaskbar=false}){
    form.Show();Application.DoEvents();
    var own=Edit(form.Handle,4241,12);var p=new WindowPermit{Window=form.Handle,Pid=Self};
    var e=AutomationElement.FromHandle(own);Need(e.Current.ProcessId==Self,"own UIA PID");string id=e.Current.AutomationId;var runtime=e.GetRuntimeId();
    Need(Regex.IsMatch(id,@"\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}\z")&&runtime.Length>0,"actual native fixture ID unavailable");
    p.Element=id;p.RuntimeId=runtime;
    Need(Locate(p,id,runtime).Current.ProcessId==Self,"same-PID target not found");
    Console.WriteLine("actual same-PID private native UIA control locates uniquely");
    int invalid=0;
    foreach(int wrongPid in new[]{Self+1,Self+2}){
     var wrong=new WindowPermit{Window=form.Handle,Pid=wrongPid,Element=id,RuntimeId=runtime};
     Need(Rejected(()=>Locate(wrong,id,runtime)),"actual original PID mismatch accepted");invalid++;
    }
    string wrongId="MissingPrivateFixture";
    Need(Rejected(()=>Locate(p,wrongId,runtime)),"actual wrong AutomationId accepted");invalid++;
    for(int i=0;i<runtime.Length;i++){
     var changed=(int[])runtime.Clone();changed[i]^=1;
     Need(Rejected(()=>Locate(p,id,changed)),"actual individual RuntimeId mutation accepted");invalid++;
     Need(Rejected(()=>Locate(p,wrongId,changed)),"actual pairwise AutomationId+RuntimeId mutation accepted");invalid++;
    }
    var wrongRoot=new WindowPermit{Window=own,Pid=Self,Element=id,RuntimeId=runtime};
    Need(Rejected(()=>Locate(wrongRoot,id,runtime)),"actual replacement root accepted");invalid++;
    Need(Locate(p,id,runtime).Current.ProcessId==Self,"exact original locator changed");
    Console.WriteLine("actual same-PID private UIA finite identity mutation combinations="+invalid+" all refused");
    var nonce=Guid.NewGuid().ToString("N");var ready=Marker(nonce,"ready");var stop=Marker(nonce,"stop");var si=new Startup{Size=Marshal.SizeOf(typeof(Startup)),Desktop=PrivateDisplay.Name};
    var command=new StringBuilder("\""+Exe+"\" --foreign-fixture "+PrivateDisplay.Name+" "+form.Handle.ToInt64()+" "+Self+" "+nonce);
    Child child;Need(CreateProcess(Exe,command,IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,Path.GetDirectoryName(Exe),ref si,out child),"own foreign fixture failed");
    bool foreignDenied=false;
    try{
     long began=NativeClock.Now();while(!File.Exists(ready)&&WaitForSingleObject(child.Process,0)==0x102&&NativeClock.Now()-began<8000){Application.DoEvents();Thread.Sleep(10);}
     Need(File.Exists(ready),"own child did not create actual foreign control");
     var foreignHwnd=new IntPtr(Int64.Parse(File.ReadAllText(ready)));int foreignPid;
     Need(GetWindowThreadProcessId(foreignHwnd,out foreignPid)!=0&&foreignPid==(int)child.PID&&foreignPid!=Self,"actual distinct child process control");
     var root=AutomationElement.FromHandle(form.Handle);var all=root.FindAll(TreeScope.Descendants,Condition.TrueCondition);int foreignCount=0;
     foreach(AutomationElement item in all)if(item.Current.ProcessId==foreignPid)foreignCount++;
     Need(foreignCount>0,"real UIA tree did not expose foreign child; no proof");
     foreignDenied=Rejected(()=>Locate(p,id,runtime));
     Console.WriteLine("actual foreign child exposed in private UIA tree count="+foreignCount+" same-PID query denied="+foreignDenied);
    }finally{
     File.WriteAllText(stop,"stop");
     // A cross-process child destroy sends parent window notifications. Keep
     // this own private parent pumping until the original child handle exits.
     long until=NativeClock.Now()+10000;
     while(WaitForSingleObject(child.Process,0)==0x102&&NativeClock.Now()<until){Application.DoEvents();Thread.Sleep(10);}
     uint code=UInt32.MaxValue;bool exited=WaitForSingleObject(child.Process,0)==0&&GetExitCodeProcess(child.Process,out code);
     Console.WriteLine("original foreign fixture exit known="+exited+" code="+code);
     CloseHandle(child.Process);CloseHandle(child.Thread);Need(exited&&code==0,"own foreign fixture exit not confirmed clean");
    }
    Application.DoEvents();
    Need(Locate(p,id,runtime).Current.ProcessId==Self,"original same-PID control after foreign exit");
    // Actual old provider is not valid for a private non-input desktop. This
    // test invokes only the actual locator and (when present) the new post-
    // authority locator, never production Execute/Trust or a physical action.
    var method=typeof(WindowActionProvider).GetMethod("ResolveAfterCurrent",BindingFlags.Static|BindingFlags.NonPublic);
    bool replacementDenied=false;
    if(method!=null){
     Func<bool> authorityCallback=delegate{
      Need(PrivateDisplay.IsPrivate(),"refuse input desktop");
      var alternate=Edit(form.Handle,4241,12);
      Need(DestroyWindow(own),"own original control destroy");
      var replacement=AutomationElement.FromHandle(alternate);
      Need(replacement.Current.ProcessId==Self&&!replacement.GetRuntimeId().SequenceEqual(runtime),"fixture replacement identity did not change");
      return true;
     };
     replacementDenied=Rejected(()=>method.Invoke(null,new object[]{p,authorityCallback}));
    }
    Console.WriteLine("actual same-ID replacement during authority callback rejected="+replacementDenied+" (no action applied)");
    form.Close();
    return foreignDenied&&replacementDenied?0:4;
   }
  }
  [STAThread]static int Main(string[] args){
   try{if(args.Length>0&&args[0]=="--foreign-fixture")return OtherProcess(args);return PrivateDisplay.Run(Review);}
   catch(Exception e){Console.WriteLine(e);return 6;}
  }
 }
}