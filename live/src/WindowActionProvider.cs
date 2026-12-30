using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

namespace OrcaLiveProduct {
  // This object is materialized by the trusted owner from its immutable action grant, never from UI text.
  internal sealed class WindowPermit {
    public string Operation {get;set;}
    public string Scope {get;set;}
    public string Fingerprint {get;set;}
    public IntPtr Window {get;set;}
    public int Pid {get;set;}
    public uint ThreadId {get;set;}
    public long ProcessCreationFileTime {get;set;}
    public int Session {get;set;}
    public string ExecutableSHA256 {get;set;}
    public string ClassName {get;set;}
    public string Desktop {get;set;}
    public string Element {get;set;}
    public int[] RuntimeId {get;set;}
    public string Tool {get;set;}
    public string Value {get;set;}
    public string VerifyElement {get;set;}
    public int[] VerifyRuntimeId {get;set;}
    public string ExpectedSHA256 {get;set;}
    public long UntilTick {get;set;}
    public long UntilUtcMs {get;set;}
    internal bool Same(WindowPermit other) {
      return other!=null&&Operation==other.Operation&&Scope==other.Scope&&Fingerprint==other.Fingerprint&&
        Window==other.Window&&Pid==other.Pid&&ThreadId==other.ThreadId&&ProcessCreationFileTime==other.ProcessCreationFileTime&&
        Session==other.Session&&ExecutableSHA256==other.ExecutableSHA256&&ClassName==other.ClassName&&Desktop==other.Desktop&&
        Element==other.Element&&RuntimeId!=null&&other.RuntimeId!=null&&RuntimeId.SequenceEqual(other.RuntimeId)&&
        Tool==other.Tool&&Value==other.Value&&VerifyElement==other.VerifyElement&&VerifyRuntimeId!=null&&
        other.VerifyRuntimeId!=null&&VerifyRuntimeId.SequenceEqual(other.VerifyRuntimeId)&&
        ExpectedSHA256==other.ExpectedSHA256&&UntilTick==other.UntilTick&&UntilUtcMs==other.UntilUtcMs;
    }
    public WindowPermit Snapshot() {
      var p=(WindowPermit)MemberwiseClone();
      p.RuntimeId=(int[])RuntimeId.Clone();p.VerifyRuntimeId=(int[])VerifyRuntimeId.Clone();
      return p;
    }
  }
  internal interface IWindowActionAuthority {
    // Both admission and readback are durably keyed by the original operation and grant.
    WindowPermit Current(string operation,string scope,string fingerprint);
    bool CurrentTeamLeaseAndIntegrity(WindowPermit p);
    // The authoritative receiver must atomically reserve this exact original operation and exclusive
    // desktop scope durably; unknown execution keeps that reservation. A process mutex is not a receipt.
    bool ReserveOnce(WindowPermit p);
    bool RecordVerifiedResult(WindowPermit p,string observedSHA256);
    string ReadOriginal(string operation,string scope,string fingerprint);
  }

  internal static class ForegroundFence {
    [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]static extern short GetAsyncKeyState(int key);
    internal static bool EscapeDown(){return (GetAsyncKeyState(0x1B)&0x8000)!=0;}
    [DllImport("user32.dll")]static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")]static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")]static extern IntPtr GetAncestor(IntPtr h,uint mode);
    [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int size);
    [DllImport("user32.dll")]static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll")]static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll")]static extern bool CloseDesktop(IntPtr handle);
    [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr h,int index,StringBuilder b,uint size,out uint needed);
    static string DesktopName(IntPtr h) {
      uint n;var text=new StringBuilder(256);
      return h!=IntPtr.Zero&&GetUserObjectInformation(h,2,text,512,out n)?text.ToString():null;
    }
    internal static bool Selected(IntPtr hwnd,int pid,uint thread) {
      int actual;
      return hwnd!=IntPtr.Zero && pid>0 && thread>0 && IsWindow(hwnd) && GetAncestor(hwnd,2)==hwnd &&
        IsWindowVisible(hwnd)&&IsWindowEnabled(hwnd)&&!IsIconic(hwnd)&&
        GetWindowThreadProcessId(hwnd,out actual)==thread&&actual==pid&&GetForegroundWindow()==hwnd;
    }
    internal static bool Matches(WindowPermit p,Process process) {
      if(!Selected(p.Window,p.Pid,p.ThreadId)||process.HasExited||process.Id!=p.Pid||
         process.StartTime.ToUniversalTime().ToFileTimeUtc()!=p.ProcessCreationFileTime||
         p.Session<=0||process.SessionId!=p.Session||String.IsNullOrEmpty(p.Desktop))return false;
      using(var self=Process.GetCurrentProcess())if(self.SessionId!=p.Session)return false;
      var name=new StringBuilder(256);
      if(GetClassName(p.Window,name,256)<=0||name.ToString()!=p.ClassName)return false;
      var input=OpenInputDesktop(0,false,1);
      if(input==IntPtr.Zero)return false;
      try {
        return DesktopName(input)==p.Desktop && DesktopName(GetThreadDesktop(p.ThreadId))==p.Desktop &&
          DesktopName(GetThreadDesktop(GetCurrentThreadId()))==p.Desktop && GetForegroundWindow()==p.Window;
      } finally {CloseDesktop(input);}
    }
  }

  // Same Windows session/desktop, across independent local provider processes. Only the authoritative
  // durable reservation can resolve an old operation; contention or an abandoned owner grants no effect.
  // Compatibility review of the previous synthetic desktop-key lock. Actual
  // production WindowActionProvider now uses the shared current-desktop arbiter.
  internal sealed class WindowInputLease:IDisposable {
    readonly Mutex mutex;
    WindowInputLease(Mutex owned){mutex=owned;}
    internal static WindowInputLease TryEnter(int session,string desktop) {
      if(session<=0||String.IsNullOrEmpty(desktop))return null;
      string digest;
      using(var sha=SHA256.Create())digest=BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(
        session.ToString(System.Globalization.CultureInfo.InvariantCulture)+"\0"+desktop))).Replace("-","").ToLowerInvariant();
      Mutex m=null;bool owned=false;
      try {
        m=new Mutex(false,@"Local\OrcaLive.WindowAction.v1."+digest);
        try{owned=m.WaitOne(0);}catch(AbandonedMutexException){m.ReleaseMutex();m.Dispose();return null;}
        if(!owned){m.Dispose();return null;}
        var lease=new WindowInputLease(m);m=null;return lease;
      }catch{
        if(m!=null){if(owned)try{m.ReleaseMutex();}catch{}m.Dispose();}
        return null;
      }
    }
    public void Dispose(){try{mutex.ReleaseMutex();}finally{mutex.Dispose();}}
  }

// ORCA_SHARED_INPUT_ARBITER_BEGIN
// Same session-local kernel mutex already used by OrcaLive. This serializes
// cooperating native input providers, not authorization or durable receipts.
public sealed class OrcaDesktopInputLease : IDisposable {
    [ThreadStatic] static OrcaDesktopInputLease active;
    static int abandonmentObserved;
    readonly System.Threading.Mutex mutex;
    readonly int session;
    readonly string desktop;
    readonly uint thread;
    bool retired, disposed;

    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr item, int index, System.Text.StringBuilder text, uint size, out uint needed);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);

    OrcaDesktopInputLease(System.Threading.Mutex m, int s, string d, uint t) {
        mutex = m; session = s; desktop = d; thread = t;
    }
    static string DesktopName(IntPtr handle) {
        uint needed;
        var text = new System.Text.StringBuilder(256);
        return handle != IntPtr.Zero && GetUserObjectInformation(handle, 2, text, 512, out needed) ? text.ToString() : null;
    }
    static bool CurrentDesktop(out int session, out string desktop, out uint thread) {
        session = 0; desktop = null; thread = GetCurrentThreadId();
        try {
            using (var self = System.Diagnostics.Process.GetCurrentProcess()) session = self.SessionId;
            if (session <= 0 || thread == 0) return false;
            var local = DesktopName(GetThreadDesktop(thread));
            var input = OpenInputDesktop(0, false, 1);
            if (input == IntPtr.Zero) return false;
            try {
                var current = DesktopName(input);
                if (String.IsNullOrEmpty(local) || !String.Equals(local, current, StringComparison.Ordinal)) return false;
                desktop = local;
                return true;
            } finally { CloseDesktop(input); }
        } catch { return false; }
    }
    static string MutexName(int s, string d) {
        using (var sha = System.Security.Cryptography.SHA256.Create()) {
            return @"Local\OrcaLive.WindowAction.v1." + BitConverter.ToString(sha.ComputeHash(
                System.Text.Encoding.UTF8.GetBytes(s.ToString(System.Globalization.CultureInfo.InvariantCulture) + "\0" + d))).Replace("-", "").ToLowerInvariant();
        }
    }
    static OrcaDesktopInputLease Acquire(int s, string d, uint t) {
        if (active != null || System.Threading.Volatile.Read(ref abandonmentObserved) != 0) return null;
        System.Threading.Mutex m = null;
        bool owned = false;
        try {
            m = new System.Threading.Mutex(false, MutexName(s, d));
            try { owned = m.WaitOne(0); }
            catch (System.Threading.AbandonedMutexException) {
                // Unknown old action. Refuse this provider until independent
                // reconciliation; a restarted process still needs durable authority.
                System.Threading.Interlocked.Exchange(ref abandonmentObserved, 1);
                m.ReleaseMutex();
                m.Dispose();
                return null;
            }
            if (!owned) { m.Dispose(); return null; }
            var lease = new OrcaDesktopInputLease(m, s, d, t);
            active = lease;
            m = null;
            if (!lease.IsCurrent()) { lease.Dispose(); return null; }
            return lease;
        } catch {
            if (m != null) {
                if (owned) try { m.ReleaseMutex(); } catch {}
                m.Dispose();
            }
            return null;
        }
    }
    public static OrcaDesktopInputLease TryEnterCurrent() {
        int s; string d; uint t;
        return CurrentDesktop(out s, out d, out t) ? Acquire(s, d, t) : null;
    }
    public static OrcaDesktopInputLease TryEnterActual(int expectedSession, string expectedDesktop) {
        int s; string d; uint t;
        if (!CurrentDesktop(out s, out d, out t) || s != expectedSession ||
            !String.Equals(d, expectedDesktop, StringComparison.Ordinal)) return null;
        return Acquire(s, d, t);
    }
    public bool IsCurrent() {
        if (retired || disposed || !ReferenceEquals(active, this)) return false;
        int s; string d; uint t;
        if (!CurrentDesktop(out s, out d, out t) || thread != t || session != s ||
            !String.Equals(desktop, d, StringComparison.Ordinal) ||
            (GetAsyncKeyState(0x1B) & 0x8000) != 0) {
            retired = true;
            return false;
        }
        return true;
    }
    public static bool IsCurrentThreadEffectAllowed() {
        return active != null && active.IsCurrent();
    }
    public static void RetireCurrent() { if (active != null) active.retired = true; }
    public static void AssertCurrentForEffect() {
        if (!IsCurrentThreadEffectAllowed()) throw new InvalidOperationException(
            "desktop_input_authority_lost: original desktop reservation no longer current; prior effect if any remains unknown, do not replay");
    }
    public void Dispose() {
        if (disposed) return;
        retired = true;
        if (GetCurrentThreadId() != thread || !ReferenceEquals(active, this)) {
            System.Threading.Interlocked.Exchange(ref abandonmentObserved, 1);
            throw new InvalidOperationException("original input mutex owner thread lost; retirement unconfirmed");
        }
        disposed = true;
        active = null;
        try { mutex.ReleaseMutex(); } finally { mutex.Dispose(); }
    }
}
// ORCA_SHARED_INPUT_ARBITER_END

  internal sealed class WindowActionProvider {
    readonly IWindowActionAuthority authority;
    readonly VerifiedInstallLifetime lifetime;
    readonly object gate=new object();
    WindowActionProvider(IWindowActionAuthority authority,VerifiedInstallLifetime lifetime) {
      this.authority=authority;this.lifetime=lifetime;
    }
    internal static WindowActionProvider Bind(string package,string node,IWindowActionAuthority authority) {
      if(authority==null)throw new InvalidOperationException("owner registration missing");
      VerifiedInstallLifetime verified=null;
      try {
        using(var self=Process.GetCurrentProcess())verified=VerifiedInstallLifetime.VerifyProtectedPackage(package,self.MainModule.FileName);
        verified.RequireProductHost();
        var runtime=verified.Artifact("runtime/node.exe");
        // Caller cannot substitute a dev/runtime executable; exact signed manifest owns the path and digest.
        verified.RequireProductionArtifact("runtime/node.exe",node,runtime.Hash);
        return new WindowActionProvider(authority,verified);
      } catch {if(verified!=null)verified.Dispose();throw;}
    }
    internal void Close(){lock(gate){lifetime.Dispose();}}
    internal string Status(string operation,string scope,string fingerprint) {
      Need(ValidHash(scope)&&ValidHash(fingerprint)&&ValidId(operation));
      return authority.ReadOriginal(operation,scope,fingerprint);
    }
    static bool ValidHash(string hash){return hash!=null&&Regex.IsMatch(hash,@"\A[0-9a-f]{64}\z");}
    static bool ValidId(string id){
      return id!=null&&Regex.IsMatch(id,@"\A[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}\z")&&
        !Regex.IsMatch(id,"password|credential|auth|login|account|send|post|publish|install|pay|delete|token|secret|chat|terminal|shell",RegexOptions.IgnoreCase);
    }
    static string Hash(byte[] bytes) {
      using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
    }
    static void Need(bool ok){if(!ok)throw new InvalidOperationException("window authority unavailable");}
    static bool Fresh(WindowPermit p,CancellationToken stop) {
      long now=NativeClock.Now();
      return !stop.IsCancellationRequested&&!ForegroundFence.EscapeDown()&&now<p.UntilTick&&p.UntilTick-now<=60000&&
        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()<p.UntilUtcMs;
    }
    bool Current(WindowPermit p,Process process,CancellationToken stop) {
      if(!Fresh(p,stop)||!p.Same(authority.Current(p.Operation,p.Scope,p.Fingerprint))||
        !authority.CurrentTeamLeaseAndIntegrity(p.Snapshot()))return false;
      // Re-read the exact grant after the authority callback; final clock, foreground and process identity
      // are checked afterwards, not inferred from a previous window or a cached registration.
      return p.Same(authority.Current(p.Operation,p.Scope,p.Fingerprint))&&Fresh(p,stop)&&ForegroundFence.Matches(p,process);
    }
    // Enumerate actual element references only, then require ownership of the
    // entire subtree before reading any target-specific control properties.
    // Do not issue an AutomationId predicate across unverified foreign PIDs.
    static AutomationElement[] OwnedDescendants(AutomationElement root,int pid) {
      Need(root!=null&&root.Current.ProcessId==pid);
      var items=root.FindAll(TreeScope.Descendants,Condition.TrueCondition);
      var owned=new AutomationElement[items.Count];
      for(int i=0;i<owned.Length;i++){
        var e=items[i];Need(e!=null&&e.Current.ProcessId==pid);owned[i]=e;
      }
      return owned;
    }
    static bool ExactControl(WindowPermit p,AutomationElement element,string id,int[] runtime) {
      return element!=null&&element.Current.ProcessId==p.Pid&&!element.Current.IsPassword&&
        element.Current.IsEnabled&&!element.Current.IsOffscreen&&element.Current.AutomationId==id&&
        element.GetRuntimeId().SequenceEqual(runtime);
    }
    static AutomationElement Find(WindowPermit p,string id,int[] runtime) {
      Need(ValidId(id)&&runtime!=null&&runtime.Length>0&&runtime.Length<=32);
      var root=AutomationElement.FromHandle(p.Window);
      Need(root!=null&&root.Current.ProcessId==p.Pid&&root.Current.NativeWindowHandle==p.Window.ToInt64());
      var owned=OwnedDescendants(root,p.Pid);AutomationElement element=null;int matches=0;
      foreach(var candidate in owned){
        Need(candidate.Current.ProcessId==p.Pid);
        if(candidate.Current.AutomationId==id){element=candidate;matches++;}
      }
      Need(matches==1&&ExactControl(p,element,id,runtime));
      return element;
    }
    static AutomationElement ResolveAfterCurrent(WindowPermit p,Func<bool> current) {
      // The independent authority callback may block, revoke or replace a
      // control. Never retain the UIA element/pattern obtained before it.
      Need(current());
      return Find(p,p.Element,p.RuntimeId);
    }
    static bool FinalControlCurrent(WindowPermit p,AutomationElement fresh,Process process,CancellationToken stop) {
      // Do not introduce another potentially reentrant authority callback
      // between the last exact re-resolution/pattern and the actual effect.
      // Recheck original control/focus plus real process/desktop and monotonic
      // expiry after UIA calls. Separate-process UIA is not an atomic CAS with
      // external input/authority revocation; observed doubt stays unknown.
      return Fresh(p,stop)&&ForegroundFence.Matches(p,process)&&
        ExactControl(p,fresh,p.Element,p.RuntimeId)&&fresh.Current.HasKeyboardFocus&&
        Fresh(p,stop)&&ForegroundFence.Matches(p,process);
    }
    static Action Prepare(WindowPermit p,AutomationElement element) {
      Need(element.Current.HasKeyboardFocus);
      if(p.Tool=="click"&&p.Value==null&&element.Current.ControlType==ControlType.Button) {
        var invoke=(InvokePattern)element.GetCurrentPattern(InvokePattern.Pattern);
        return invoke.Invoke;
      }
      if(p.Tool=="set_value"&&element.Current.ControlType==ControlType.Edit) {
        Need(!String.IsNullOrWhiteSpace(p.Value)&&p.Value.Length<=160&&!p.Value.Any(Char.IsControl));
        var pattern=(ValuePattern)element.GetCurrentPattern(ValuePattern.Pattern);
        Need(!pattern.Current.IsReadOnly);
        return delegate{pattern.SetValue(p.Value);};
      }
      throw new InvalidOperationException("unsupported semantic action");
    }
    internal string Execute(string operation,string scope,string fingerprint,CancellationToken stop) {
      Need(Thread.CurrentThread.GetApartmentState()==ApartmentState.MTA);
      Need(ValidHash(scope)&&ValidHash(fingerprint)&&ValidId(operation));
      lock(gate) {
        using(var hold=lifetime.RetainForChild("bin/OrcaLive.exe")) {
          var grant=authority.Current(operation,scope,fingerprint);
          Need(grant!=null);
          var p=grant.Snapshot();
          Need(p.Operation==operation&&p.Scope==scope&&p.Fingerprint==fingerprint&&ValidHash(p.ExecutableSHA256)&&
            ValidHash(p.ExpectedSHA256)&&ValidId(p.Element)&&ValidId(p.VerifyElement));
          using(var process=Process.GetProcessById(p.Pid)) {
            Need(Current(p,process,stop));
            using(var input=OrcaDesktopInputLease.TryEnterActual(p.Session,p.Desktop)) {
              if(input==null)return "unknown";
              Need(Current(p,process,stop)&&input.IsCurrent());
              using(var file=new PinnedFile(process.MainModule.FileName,p.ExecutableSHA256,false)) {
                // Preflight only; deliberately discard the action capturing this first UIA object.
                Prepare(p,Find(p,p.Element,p.RuntimeId));
                Need(Current(p,process,stop)&&input.IsCurrent());
                // The reserve call itself can become ambiguous. No duplicate/fallback execution if it fails.
                try {
                  if(!input.IsCurrent()||!authority.ReserveOnce(p.Snapshot())||!input.IsCurrent())return "unknown";
                  var before=Find(p,p.Element,p.RuntimeId);
                  Need(Current(p,process,stop));
                  // Discard this pattern before the last independent authority
                  // callback; the actual effect uses the exact original UIA
                  // object freshly located after that callback.
                  Prepare(p,before);
                  var fresh=ResolveAfterCurrent(p,()=>Current(p,process,stop));
                  var apply=Prepare(p,fresh);
                  Need(FinalControlCurrent(p,fresh,process,stop)&&input.IsCurrent());
                  apply();
                  Need(Current(p,process,stop)&&input.IsCurrent());
                  var check=Find(p,p.VerifyElement,p.VerifyRuntimeId);
                  string value;
                  if(check.Current.ControlType==ControlType.Edit){
                    Need(!check.Current.IsPassword);
                    value=((ValuePattern)check.GetCurrentPattern(ValuePattern.Pattern)).Current.Value;
                  } else if(check.Current.ControlType==ControlType.Text) value=check.Current.Name;
                  else return "unknown";
                  Need(value!=null&&value.Length<=512);
                  var observed=Hash(Encoding.UTF8.GetBytes(value));
                  Need(observed==p.ExpectedSHA256&&Current(p,process,stop)&&input.IsCurrent());
                  if(!input.IsCurrent()||!authority.RecordVerifiedResult(p.Snapshot(),observed)||!input.IsCurrent())return "unknown";
                  return Status(operation,scope,fingerprint);
                } catch {return "unknown";}
              }
            }
          }
        }
      }
    }
  }
}
