using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
namespace OrcaLiveProduct {
 static class NativeClock {
  [DllImport("kernel32.dll")]static extern ulong GetTickCount64();
  internal static long Now(){return checked((long)GetTickCount64());}
 }
 // Runtime package is not installable from a writable checkout. Production calls only this.
 // A signed/privileged installer must place it under this protected root, with no writable parent/file ACL
 // for non-administrators. Tests use the separate internal process seam; no command-line bypass.
 static class InstallTrust {
  static readonly string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"OrcaLive");
  static readonly HashSet<string> Owners=new HashSet<string>{ "S-1-5-18","S-1-5-32-544","S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464" };
  internal static void RequireProtectedLayout(string package,string node,string application) {
   string canonical=Path.GetFullPath(package).TrimEnd('\\');
   if(!String.Equals(canonical,Path.GetFullPath(Root).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("protected Orca Live installation required");
   if(!String.Equals(Path.GetFullPath(node),Path.Combine(canonical,"runtime","node.exe"),StringComparison.OrdinalIgnoreCase)||
      !String.Equals(Path.GetFullPath(application),Path.Combine(canonical,"bin","OrcaLive.exe"),StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("exact packaged application and bundled runtime required");
   RequireChain(canonical,true);RequireChain(application,false);RequireChain(node,false);
  }
  // Legacy internal preflight (including the original writable-directory test):
  // it grants no retained authority. The real application takes and retains
  // VerifyProtectedPackage with its actual own process image instead.
  internal static void Require(string package,string node){
   string root=Path.GetFullPath(package).TrimEnd('\\'),application=Path.Combine(root,"bin","OrcaLive.exe");
   RequireProtectedLayout(root,node,application);
   using(var verified=VerifiedInstallLifetime.VerifyProtectedPackage(root,application))verified.RequireProductHost();
  }
  // Separate from package authenticity: requires an explicitly registered
  // unique production host whose package root and signer pins match the live
  // VerifiedReleaseIdentity. Fails closed when unregistered.
  internal static void RequireAuthenticatedNativeHost(string package,VerifiedReleaseIdentity identity){
   TrustedHostRegistry.RequireVerifiedHost(package,identity);
  }
  internal static void RequireChain(string path,bool directory){
   string p=Path.GetFullPath(path);for(;;){
    if((File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("reparse point in application path");
    FileSystemSecurity acl=directory?(FileSystemSecurity)new DirectoryInfo(p).GetAccessControl():new FileInfo(p).GetAccessControl();
    var owner=(SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier));if(!Owners.Contains(owner.Value))throw new InvalidDataException("untrusted file owner");
    foreach(FileSystemAccessRule r in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
     if(r.AccessControlType!=AccessControlType.Allow||(r.PropagationFlags&PropagationFlags.InheritOnly)!=0)continue;
     FileSystemRights write=FileSystemRights.WriteData|FileSystemRights.AppendData|FileSystemRights.WriteAttributes|FileSystemRights.WriteExtendedAttributes|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership;
     if(Directory.GetParent(p)==null)write=FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership; if((r.FileSystemRights&write)!=0&&!Owners.Contains(r.IdentityReference.Value))throw new InvalidDataException("writable by non-administrator");
    }
    var par=Directory.GetParent(p);if(par==null)break;p=par.FullName;directory=true;
   }
  }
 }
 // Exact file is held open with FileShare.Read from verification until child exit.
 // In production, directory/file ACL and absence of reparse points are also checked.
 sealed class PinnedFile:IDisposable {
  public readonly string Path;internal readonly string VerifiedSHA256;readonly FileStream stream;
  public PinnedFile(string path,string expected,bool protectedInstall){
   Path=System.IO.Path.GetFullPath(path);if(protectedInstall)InstallTrust.RequireChain(Path,false);
   stream=new FileStream(Path,FileMode.Open,FileAccess.Read,FileShare.Read);
   try{using(var h=SHA256.Create()){if(BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=expected)throw new InvalidDataException("file digest mismatch");}}
   catch{stream.Dispose();throw;}
   VerifiedSHA256=expected;
  }
  internal string CurrentFileIdentity(){return OriginalImageFileIdentity.Read(stream);}
  public void Dispose(){stream.Dispose();}
 }
 // Immutable in-process evidence of one *owned* child. This is not an independently
 // authenticated role, signer, capture authorization, or proof of remote delivery.
 // The opaque correlation labels the exact retained parent pipe pair; it is not a
 // secret or a claim that an inherited endpoint cannot be forwarded by a child.
 sealed class OriginalOwnedProcessIdentity {
  internal readonly uint Pid,SessionId;
  internal readonly long CreationFileTime;
  internal readonly string ImagePath,ImageSHA256,FileIdentity,ConnectionId;
  internal OriginalOwnedProcessIdentity(uint pid,uint session,long born,string image,string sha,string file,string connection){
   Pid=pid;SessionId=session;CreationFileTime=born;ImagePath=image;ImageSHA256=sha;FileIdentity=file;ConnectionId=connection;
  }
  internal bool SameFacts(OriginalOwnedProcessIdentity other){
   return other!=null&&Pid==other.Pid&&SessionId==other.SessionId&&CreationFileTime==other.CreationFileTime&&
    String.Equals(ImagePath,other.ImagePath,StringComparison.OrdinalIgnoreCase)&&ImageSHA256==other.ImageSHA256&&FileIdentity==other.FileIdentity&&ConnectionId==other.ConnectionId;
  }
 }
 // FILE_ID_INFO compares the entire 128-bit disk file identifier, not a PID,
 // filename, 64-bit truncated ReFS ID or hash of a different mutable name.
 static class OriginalImageFileIdentity {
  [StructLayout(LayoutKind.Sequential)]struct FileIdInfo {public ulong Volume,Low,High;}
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,out FileIdInfo info,uint bytes);
  internal static string Read(FileStream file){
   if(file==null)return null;var h=file.SafeFileHandle;FileIdInfo id;
   if(h.IsClosed||h.IsInvalid||!GetFileInformationByHandleEx(h,0x12,out id,(uint)Marshal.SizeOf(typeof(FileIdInfo)))||(id.Low==0&&id.High==0))return null;
   return id.Volume.ToString("x16")+id.High.ToString("x16")+id.Low.ToString("x16");
  }
 }
 sealed class UnconfirmedExitException:IOException{public readonly SafeWaitHandle ProcessWait;public readonly ChildDependencyLease DependencyHold;public UnconfirmedExitException(SafeWaitHandle h=null,ChildDependencyLease dependency=null):base("owned process exit unconfirmed"){ProcessWait=h;DependencyHold=dependency;} }
 sealed class OwnedProcess:IDisposable {
  const uint CREATE_SUSPENDED=4,CREATE_UNICODE_ENVIRONMENT=0x400,EXTENDED_STARTUPINFO_PRESENT=0x80000,CREATE_NO_WINDOW=0x08000000;
  const uint STARTF_USESTDHANDLES=0x100, HANDLE_FLAG_INHERIT=1;
  static readonly IntPtr HANDLE_LIST=new IntPtr(0x20002),JOB_LIST=new IntPtr(0x2000D);
  [StructLayout(LayoutKind.Sequential)]struct Security {public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct Startup {public int Size;public string Reserved,Desktop,Title;public int X,Y,W,H,XCount,YCount,Fill;public uint Flags;public short Show,Reserved2;public IntPtr Bytes,In,Out,Err;}
  [StructLayout(LayoutKind.Sequential)]struct StartupEx {public Startup Info;public IntPtr Attributes;}
  [StructLayout(LayoutKind.Sequential)]struct Pi {public IntPtr Process,Thread;public uint PID,TID;}
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool CreatePipe(out SafeFileHandle r,out SafeFileHandle w,ref Security s,uint size);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetHandleInformation(SafeFileHandle h,uint mask,uint flags);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr key,IntPtr val,IntPtr bytes,IntPtr previous,IntPtr ret);
  [DllImport("kernel32.dll")]static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inheritable,uint flags,IntPtr env,string cwd,ref StartupEx s,out Pi pi);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string name,uint access,uint share,ref Security sa,uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool IsProcessInJob(IntPtr p,IntPtr job,out bool result);
  [DllImport("kernel32.dll",SetLastError=true)]static extern uint ResumeThread(IntPtr h);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateProcess(IntPtr h,uint code);
  [DllImport("kernel32.dll",SetLastError=true)]static extern uint WaitForSingleObject(IntPtr h,uint ms);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")]static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool DuplicateHandle(IntPtr sourceProcess,IntPtr source,IntPtr targetProcess,out SafeWaitHandle target,uint access,bool inherit,uint options);
  [DllImport("kernel32.dll",SetLastError=true)]static extern uint GetProcessId(SafeWaitHandle process);
  [DllImport("kernel32.dll")]static extern uint GetCurrentProcessId();
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(SafeWaitHandle process,out long creation,out long exit,out long kernel,out long user);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool ProcessIdToSessionId(uint pid,out uint session);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageName(SafeWaitHandle process,uint flags,StringBuilder path,ref int size);
  [DllImport("kernel32.dll",SetLastError=true)]static extern uint GetFileType(SafeFileHandle handle);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetHandleInformation(SafeFileHandle handle,out uint flags);
  public StreamReader Output{get;private set;}public StreamWriter Input{get;private set;}public Stream VideoOutput{get;private set;}
    internal Stream TakeVideoOutput(){var pipe=VideoOutput;if(pipe==null)throw new InvalidOperationException("video pipe already owned");VideoOutput=null;return pipe;}
  IntPtr process,job;readonly PinnedFile executable;ChildDependencyLease dependencies;bool disposed;
  readonly object evidenceGate=new object();SafeWaitHandle evidenceProcess;FileStream evidenceIn,evidenceOut;SafeFileHandle evidenceInputHandle,evidenceOutputHandle;
  string evidenceConnection,evidenceFailure;OriginalOwnedProcessIdentity originalIdentity;bool evidenceRetired;
  static void Need(bool ok){if(!ok)throw new InvalidOperationException("isolated process creation failed: "+Marshal.GetLastWin32Error());}
  static string Quote(string s){if(s.IndexOfAny(new[]{'\0','"','\r','\n'})>=0)throw new ArgumentException("invalid argument");return "\"" + s + "\"";}
  public OwnedProcess(PinnedFile exe,string[] args,string cwd,SafeWaitHandle guard=null,ChildDependencyLease deps=null,bool videoFrames=false) {
   executable=exe;
   if(deps!=null&&!deps.TryClaim(exe.Path)){deps.DisposeIfUnclaimed();exe.Dispose();throw new InvalidOperationException("executable not in current unconsumed verified dependency lease");}
   dependencies=deps;
   var sa=new Security{Length=Marshal.SizeOf(typeof(Security)),Inherit=true};
   SafeFileHandle childIn=null,parentIn=null,parentOut=null,childOut=null,nul=null,videoRead=null,videoWrite=null;
   IntPtr attrs=IntPtr.Zero,list=IntPtr.Zero,jp=IntPtr.Zero,env=IntPtr.Zero;bool attrInit=false;Pi pi=new Pi();
   try{
    Need(CreatePipe(out childIn,out parentIn,ref sa,4096));Need(CreatePipe(out parentOut,out childOut,ref sa,4096));
    Need(SetHandleInformation(parentIn,HANDLE_FLAG_INHERIT,0)&&SetHandleInformation(parentOut,HANDLE_FLAG_INHERIT,0));
    if(videoFrames){Need(CreatePipe(out videoRead,out videoWrite,ref sa,65536));Need(SetHandleInformation(videoRead,HANDLE_FLAG_INHERIT,0));}
    nul=CreateFile("NUL",0x40000000,3,ref sa,3,0,IntPtr.Zero);Need(!nul.IsInvalid);
    var childError=videoFrames?videoWrite:nul;
    job=OwnedJob.Create();
    IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);Need(size!=IntPtr.Zero);attrs=Marshal.AllocHGlobal(size);
    Need(InitializeProcThreadAttributeList(attrs,2,0,ref size));attrInit=true;
    int handleCount=guard==null?3:4;if(guard!=null&&(guard.IsInvalid||guard.IsClosed))throw new InvalidOperationException("invalid lifetime guard");list=Marshal.AllocHGlobal(handleCount*IntPtr.Size);Marshal.WriteIntPtr(list,0,childIn.DangerousGetHandle());Marshal.WriteIntPtr(list,IntPtr.Size,childOut.DangerousGetHandle());Marshal.WriteIntPtr(list,2*IntPtr.Size,childError.DangerousGetHandle());if(guard!=null)Marshal.WriteIntPtr(list,3*IntPtr.Size,guard.DangerousGetHandle());
    jp=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jp,job);
    Need(UpdateProcThreadAttribute(attrs,0,HANDLE_LIST,list,new IntPtr(handleCount*IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
    Need(UpdateProcThreadAttribute(attrs,0,JOB_LIST,jp,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
    var sys=Environment.GetEnvironmentVariable("SystemRoot");Need(!String.IsNullOrEmpty(sys));
    string environment="SystemRoot="+sys+"\0WINDIR="+sys+"\0\0";
    env=Marshal.StringToHGlobalUni(environment);
    var command=new StringBuilder(Quote(exe.Path));foreach(var a in args){command.Append(' ');command.Append(Quote(a));}
    var s=new StartupEx{Attributes=attrs,Info=new Startup{Size=Marshal.SizeOf(typeof(StartupEx)),Flags=STARTF_USESTDHANDLES,In=childIn.DangerousGetHandle(),Out=childOut.DangerousGetHandle(),Err=childError.DangerousGetHandle()}};
    if(dependencies!=null&&!dependencies.CanLaunch)throw new InvalidOperationException("installation retired before process creation");
    Need(CreateProcess(exe.Path,command,IntPtr.Zero,IntPtr.Zero,true,CREATE_SUSPENDED|CREATE_UNICODE_ENVIRONMENT|EXTENDED_STARTUPINFO_PRESENT|CREATE_NO_WINDOW,env,cwd,ref s,out pi));
    process=pi.Process;bool assigned;Need(IsProcessInJob(process,job,out assigned)&&assigned);
    Output=new StreamReader(new FileStream(parentOut,FileAccess.Read,1024,false),new UTF8Encoding(false,true),false,1024);evidenceOutputHandle=parentOut;parentOut=null;
    Input=new StreamWriter(new FileStream(parentIn,FileAccess.Write,1024,false),new UTF8Encoding(false,true),1024);evidenceInputHandle=parentIn;parentIn=null;Input.AutoFlush=true;
    if(videoFrames){VideoOutput=new FileStream(videoRead,FileAccess.Read,65536,false);videoRead=null;}
    // The supplementary evidence is obtained from the ORIGINAL kernel process
    // before any executable instruction, never by reopening a PID.
    CaptureOriginalIdentity(pi.PID);
    // Only now can any executable instruction run. Job assigned atomically at process creation.
    if(dependencies==null)Need(ResumeThread(pi.Thread)==1);
    else dependencies.CommitLaunch(()=>Need(ResumeThread(pi.Thread)==1));
   }catch{
    SafeWaitHandle unresolved=null;ChildDependencyLease retained=null;if(process!=IntPtr.Zero){OwnedJob.Close(job);job=IntPtr.Zero;TerminateProcess(process,2);if(WaitForSingleObject(process,1000)!=0){unresolved=new SafeWaitHandle(process,true);process=IntPtr.Zero;retained=dependencies;dependencies=null;}}try{Dispose();}catch(Exception cleanup){if(unresolved!=null)throw new AggregateException(new UnconfirmedExitException(unresolved,retained),cleanup);throw;}if(unresolved!=null)throw new UnconfirmedExitException(unresolved,retained);throw;
   }finally{
    if(pi.Thread!=IntPtr.Zero)CloseHandle(pi.Thread);if(attrInit)DeleteProcThreadAttributeList(attrs);
    foreach(var h in new[]{attrs,list,jp,env})if(h!=IntPtr.Zero)Marshal.FreeHGlobal(h);
    foreach(var h in new[]{childIn,parentIn,childOut,parentOut,nul,videoRead,videoWrite})if(h!=null)h.Dispose();
   }
  }
  // These independent retained observations intentionally do not confer role
  // authorization. Existing code keeps the old launch semantics when this extra
  // evidence is unavailable; any future formal registrar must require it.
  void CaptureOriginalIdentity(uint piPid){
   lock(evidenceGate){
    try{
     evidenceFailure="duplicate-original-handle";
     if(!DuplicateHandle(GetCurrentProcess(),process,GetCurrentProcess(),out evidenceProcess,0x00101400,false,0)||evidenceProcess==null||evidenceProcess.IsClosed||evidenceProcess.IsInvalid)throw new IOException("original identity handle unavailable");
     evidenceFailure="original-pipe-references";
     evidenceIn=Input.BaseStream as FileStream;evidenceOut=Output.BaseStream as FileStream;
     byte[] correlation=new byte[32];using(var random=RandomNumberGenerator.Create())random.GetBytes(correlation);
     evidenceConnection=BitConverter.ToString(correlation).Replace("-","").ToLowerInvariant();
     originalIdentity=ReadOriginalIdentityLocked();
     if(originalIdentity==null)RetireIdentityLocked();
     else if(originalIdentity.Pid!=piPid){evidenceFailure="created-pid-mismatch";RetireIdentityLocked();}
     else evidenceFailure=null;
    }catch{RetireIdentityLocked();}
   }
  }
  static bool OriginalPipe(FileStream stream,Stream current,SafeFileHandle h){
   if(stream==null||h==null||!ReferenceEquals(stream,current))return false;
   uint flags;
   return !h.IsInvalid&&!h.IsClosed&&GetFileType(h)==3&&GetHandleInformation(h,out flags)&&(flags&HANDLE_FLAG_INHERIT)==0;
  }
  static string PipeDiagnostic(FileStream stream,Stream current,SafeFileHandle handle){
   if(stream==null||handle==null)return "missing";if(!ReferenceEquals(stream,current))return "reference";
   if(handle.IsInvalid||handle.IsClosed)return "closed";
   if(GetFileType(handle)!=3)return "type";
   uint flags;if(!GetHandleInformation(handle,out flags))return "info";
   if((flags&HANDLE_FLAG_INHERIT)!=0)return "inheritable";return "unknown";
  }
  OriginalOwnedProcessIdentity ReadOriginalIdentityLocked(){
   evidenceFailure="original-retained-handle";
   if(evidenceRetired||evidenceProcess==null||evidenceProcess.IsInvalid||evidenceProcess.IsClosed||job==IntPtr.Zero)return null;
   evidenceFailure="original-pipe-streams";if(Input==null||Output==null)return null;
   evidenceFailure="original-input-pipe";if(!OriginalPipe(evidenceIn,Input.BaseStream,evidenceInputHandle)){evidenceFailure+="-"+PipeDiagnostic(evidenceIn,Input.BaseStream,evidenceInputHandle);return null;}
   evidenceFailure="original-output-pipe";if(!OriginalPipe(evidenceOut,Output.BaseStream,evidenceOutputHandle)){evidenceFailure+="-"+PipeDiagnostic(evidenceOut,Output.BaseStream,evidenceOutputHandle);return null;}
   IntPtr original=evidenceProcess.DangerousGetHandle();
   evidenceFailure="original-process-exit";if(WaitForSingleObject(original,0)!=0x102)return null;
   bool inJob;uint pid=GetProcessId(evidenceProcess),session,parentSession;long creation,exit,kernel,user;
   evidenceFailure="original-process-job";if(pid==0||!IsProcessInJob(original,job,out inJob)||!inJob)return null;
   evidenceFailure="original-process-birth";if(!GetProcessTimes(evidenceProcess,out creation,out exit,out kernel,out user)||creation<=0)return null;
   evidenceFailure="original-process-session";if(!ProcessIdToSessionId(pid,out session)||!ProcessIdToSessionId(GetCurrentProcessId(),out parentSession)||session!=parentSession)return null;
   evidenceFailure="original-process-image-query";int length=32768;var image=new StringBuilder(length);
   if(!QueryFullProcessImageName(evidenceProcess,0,image,ref length)||length<=0)return null;
   evidenceFailure="original-process-image-path";string path=Path.GetFullPath(image.ToString());
   if(!String.Equals(path,executable.Path,StringComparison.OrdinalIgnoreCase))return null;
   evidenceFailure="original-held-image-file-id";string held=executable.CurrentFileIdentity(),observed;
   if(held==null)return null;
   // Match exactly the file opened by the kernel-reported image pathname when
   // observed, to the originally pinned file handle. Production additionally
   // requires the protected immutable path and actual PE signer; this alone
   // does not measure arbitrary mapped code or establish a process signer.
   evidenceFailure="original-observed-image-file-id";using(var f=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))observed=OriginalImageFileIdentity.Read(f);
   if(observed!=held||WaitForSingleObject(original,0)!=0x102||GetProcessId(evidenceProcess)!=pid||
      !OriginalPipe(evidenceIn,Input.BaseStream,evidenceInputHandle)||!OriginalPipe(evidenceOut,Output.BaseStream,evidenceOutputHandle))return null;
   evidenceFailure=null;return new OriginalOwnedProcessIdentity(pid,session,creation,path,executable.VerifiedSHA256,held,evidenceConnection);
  }
  void RetireIdentityLocked(){
   evidenceRetired=true;originalIdentity=null;evidenceIn=null;evidenceOut=null;evidenceInputHandle=null;evidenceOutputHandle=null;evidenceConnection=null;
   if(evidenceProcess!=null){evidenceProcess.Dispose();evidenceProcess=null;}
  }
  void RetireOriginalIdentity(){lock(evidenceGate){RetireIdentityLocked();}}
  OriginalOwnedProcessIdentity RecheckIdentityLocked(){
   if(evidenceRetired||originalIdentity==null)return null;
   try{if(originalIdentity.SameFacts(ReadOriginalIdentityLocked()))return originalIdentity;}catch{}
   RetireIdentityLocked();return null;
  }
  internal OriginalOwnedProcessIdentity CurrentOriginalIdentity(){lock(evidenceGate){return RecheckIdentityLocked();}}
  // Fixed non-sensitive stage code. No path, token, screen or grant contents.
  internal string OriginalIdentityDiagnostic(){lock(evidenceGate){return evidenceFailure??(evidenceRetired?"retired":"available");}}
  internal bool IsOriginalIdentityCurrent(OriginalOwnedProcessIdentity witness){
   lock(evidenceGate){return witness!=null&&ReferenceEquals(witness,originalIdentity)&&ReferenceEquals(witness,RecheckIdentityLocked());}
  }
  public SafeWaitHandle DuplicateLifetimeGuard(){if(disposed||process==IntPtr.Zero)throw new InvalidOperationException("process guard unavailable");SafeWaitHandle h;Need(DuplicateHandle(GetCurrentProcess(),process,GetCurrentProcess(),out h,0x00100000,true,0));return h;}
  public UnconfirmedExitException UnknownExit(){RetireOriginalIdentity();if(process==IntPtr.Zero)return new UnconfirmedExitException();var h=new SafeWaitHandle(process,true);process=IntPtr.Zero;var retained=dependencies;dependencies=null;return new UnconfirmedExitException(h,retained);}
  public bool IsAlive{get{return !disposed&&process!=IntPtr.Zero&&WaitForSingleObject(process,0)==0x102;}}
  public bool Stop(){
   RetireOriginalIdentity();if(disposed)return false;
   // Drop inherited stdin immediately; do not synchronously write a stop command to a stuck child.
   try{if(Input!=null)Input.BaseStream.Close();}catch{}
   if(process==IntPtr.Zero)return true;
   if(WaitForSingleObject(process,400)==0)return true;
   // Kill job first, and verify via the original kernel process HANDLE, never via a recycled PID.
   OwnedJob.Close(job);job=IntPtr.Zero;
   return WaitForSingleObject(process,1000)==0;
  }
  public void Dispose(){RetireOriginalIdentity();if(disposed)return;disposed=true;OwnedJob.Close(job);job=IntPtr.Zero;try{if(Input!=null)Input.BaseStream.Close();}catch{}try{if(Output!=null)Output.Dispose();}catch{}try{if(VideoOutput!=null)VideoOutput.Dispose();}catch{}UnconfirmedExitException unknown=null;if(process!=IntPtr.Zero){if(WaitForSingleObject(process,1000)!=0)unknown=UnknownExit();else{CloseHandle(process);process=IntPtr.Zero;}}Exception cleanup=null;try{executable.Dispose();}catch(Exception e){cleanup=e;}finally{if(dependencies!=null){try{dependencies.Dispose();}catch(Exception e){if(cleanup==null)cleanup=e;}dependencies=null;}}if(unknown!=null&&cleanup!=null)throw new AggregateException(unknown,cleanup);if(unknown!=null)throw unknown;if(cleanup!=null)throw cleanup;}
 }
}

