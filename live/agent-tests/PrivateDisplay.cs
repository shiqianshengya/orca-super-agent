using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace OrcaLiveProduct {
  internal static class PrivateDisplay {
    const uint ReadObjects=0x0001, CreateWindow=0x0002, CreateMenu=0x0004, Enumerate=0x0040, WriteObjects=0x0080;
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,IntPtr security);
    [DllImport("user32.dll",SetLastError=true)] static extern bool CloseDesktop(IntPtr handle);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder info,uint size,out uint needed);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    public static string Name {get;private set;}
    static string GetName(IntPtr handle) {
      var b=new StringBuilder(256);
      uint n;
      if(handle==IntPtr.Zero || !GetUserObjectInformation(handle,2,b,512,out n))throw new Win32Exception(Marshal.GetLastWin32Error());
      return b.ToString();
    }
    public static bool IsPrivate() {
      if(String.IsNullOrEmpty(Name)||GetName(GetThreadDesktop(GetCurrentThreadId()))!=Name)return false;
      IntPtr desktop=OpenInputDesktop(0,false,ReadObjects);
      try {return GetName(desktop)!=Name;}
      finally {if(desktop!=IntPtr.Zero)CloseDesktop(desktop);}
    }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Startup {
      public int Size; public string Reserved,Desktop,Title; public int X,Y,W,H,XCount,YCount,Fill;
      public uint Flags; public short Show,Reserved2;public IntPtr Bytes,In,Out,Err;
    }
    [StructLayout(LayoutKind.Sequential)]struct Child {public IntPtr Process,Thread;public uint PID,TID;}
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,
      IntPtr env,string cwd,ref Startup si,out Child child);
    [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
    [DllImport("kernel32.dll")]static extern bool GetExitCodeProcess(IntPtr handle,out uint code);
    [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
    static int Inner(Func<int> action) {
      if(!IsPrivate())throw new InvalidOperationException("Refuse interactive desktop");
      Console.WriteLine("isolatedDesktop=true switchDesktop=false globalInput=false");
      return action();
    }
    public static int Run(Func<int> action) {
      var args=Environment.GetCommandLineArgs();
      string exe=System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
      if(args.Length==3 && args[1]=="--private-review") {
        Name=args[2];
        if(!System.Text.RegularExpressions.Regex.IsMatch(Name,"^OrcaLiveLab_[0-9a-f]{32}$"))return 2;
        using(var output=new System.IO.StreamWriter(exe+"."+Name+".log",false,new UTF8Encoding(false))) {
          output.AutoFlush=true;
          Console.SetOut(output);Console.SetError(output);
          try {return Inner(action);}catch(Exception ex){Console.WriteLine(ex);return 3;}
        }
      }
      if(args.Length!=1)return 2;
      Name="OrcaLiveLab_"+Guid.NewGuid().ToString("N");
      var desktop=CreateDesktop(Name,IntPtr.Zero,IntPtr.Zero,0,ReadObjects|CreateWindow|CreateMenu|Enumerate|WriteObjects,IntPtr.Zero);
      if(desktop==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
      try {
        var startup=new Startup{Size=Marshal.SizeOf(typeof(Startup)),Desktop=Name};
        var command=new StringBuilder("\""+exe+"\" --private-review "+Name);
        Child child;
        if(!CreateProcess(exe,command,IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,
            System.IO.Path.GetDirectoryName(exe),ref startup,out child))throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
          uint code;
          if(WaitForSingleObject(child.Process,45000)!=0 || !GetExitCodeProcess(child.Process,out code))return 6;
          string file=exe+"."+Name+".log";
          if(System.IO.File.Exists(file))Console.Write(System.IO.File.ReadAllText(file));
          return (int)code;
        } finally {CloseHandle(child.Process);CloseHandle(child.Thread);}
      } finally {CloseDesktop(desktop);}
    }
  }
}
