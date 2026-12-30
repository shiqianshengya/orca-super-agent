using System;
using System.IO;
namespace OrcaLiveProduct {
 static class InstalledWindowBindReview {
  sealed class RejectingTestAuthority:IWindowActionAuthority {
   internal int Calls;
   WindowPermit Fail(){Calls++;throw new InvalidOperationException("unregistered fixture authority must not run");}
   public WindowPermit Current(string operation,string scope,string fingerprint){return Fail();}
   public bool CurrentTeamLeaseAndIntegrity(WindowPermit p){Fail();return false;}
   public bool ReserveOnce(WindowPermit p){Fail();return false;}
   public bool RecordVerifiedResult(WindowPermit p,string sha){Fail();return false;}
   public string ReadOriginal(string operation,string scope,string fingerprint){Fail();return null;}
  }
  static void Reject(string name,string pkg,string node,IWindowActionAuthority authority){bool denied=false;try{var p=WindowActionProvider.Bind(pkg,node,authority);p.Close();}
   catch(InvalidOperationException){denied=true;}catch(IOException){denied=true;}catch(UnauthorizedAccessException){denied=true;}
   if(!denied)throw new InvalidOperationException("unauthorized binding accepted: "+name);
   Console.WriteLine("PASS no production bind "+name);
  }
  static int Main(){var package=AppDomain.CurrentDomain.BaseDirectory;var a=new RejectingTestAuthority();
   Reject("missing owner",package,Path.Combine(package,"runtime","node.exe"),null);
   Reject("unregistered unsigned self/manifest",package,Path.Combine(package,"runtime","node.exe"),a);
   Reject("caller substituted runtime (also unsigned test package)",package,Path.Combine(package,"wrong-node.exe"),a);
   if(a.Calls!=0)throw new InvalidOperationException("authority callbacks invoked without actual enrollment");
   Console.WriteLine("No physical input, worker or formal enrollment; wrong runtime positive manifest gate not qualified by unsigned fixture.");return 0;
  }
 }
}