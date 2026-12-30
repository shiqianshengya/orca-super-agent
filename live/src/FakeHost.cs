// Test process has no native desktop imports or network. Implements identical stdio contract.
using System;using System.Runtime.InteropServices;using System.Threading;
class FakeHost {
 [DllImport("kernel32.dll")]static extern bool IsProcessInJob(IntPtr p,IntPtr j,out bool result);[DllImport("kernel32.dll")]static extern IntPtr GetCurrentProcess();[DllImport("kernel32.dll")]static extern ulong GetTickCount64();[DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint ticks); static int Main(string[] args){
  bool inJob;if(!IsProcessInJob(GetCurrentProcess(),IntPtr.Zero,out inJob)||!inJob)return 9;if((args.Length!=3&&args.Length!=4)||args[0]!="--pick"||args[1].Length!=32)return 2;
    IntPtr guard=args.Length==4?new IntPtr(Int64.Parse(args[3])):IntPtr.Zero;
  if(guard!=IntPtr.Zero){if(WaitForSingleObject(guard,0)!=0x102)return 10;var w=new Thread(()=>{if(WaitForSingleObject(guard,0xffffffff)==0)Environment.Exit(25);});w.IsBackground=true;w.Start();}
  if(Console.ReadLine()!="START\t"+args[1]+"\t"+args[2])return 3;var p="orca.capture/1\t"+args[1]+"\t";
  Console.WriteLine(p+"1\tpicking\t0\t0\t0\t0\t0");
  Console.WriteLine(p+"2\tselected\t1920\t1080\t0\t0\t0");Console.Out.Flush();var arm=Console.ReadLine();if(arm==null)return 0;if(arm!="ARM\t"+args[1]+"\t"+args[2]||GetTickCount64()>=UInt64.Parse(args[2])||(guard!=IntPtr.Zero&&WaitForSingleObject(guard,0)!=0x102))return 4;Console.WriteLine(p+"3\tactive\t1920\t1080\t0\t0\t0");Console.Out.Flush();
  Console.ReadLine();return 0;
 }
}

