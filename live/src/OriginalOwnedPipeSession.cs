using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
namespace OrcaLiveProduct {
 // Original process and original private parent-side pipe continuity ONLY.
 // This never supplies independently signed owner/transport grant or role.
 // Caller must be a trusted embedding, already own the original process,
 // and independently bind current authorization to these exact scope/epoch.
 sealed class OriginalOwnedPipeSession:IDisposable {
  const string Protocol="orca-live-owned-pipe/1";
  const int MaxPayload=32768,MaxFrame=45000,HandshakeMs=5000,ExchangeMs=3000;
  static readonly object EnrollmentGate=new object();
  static readonly ConditionalWeakTable<OwnedProcess,object> Claimed=new ConditionalWeakTable<OwnedProcess,object>();
  readonly object gate=new object();
  readonly OwnedProcess child;readonly OriginalOwnedProcessIdentity identity;
  readonly StreamReader reader;readonly StreamWriter writer;readonly Func<bool> independentCurrent;
  readonly string scope,epoch,origin,pid,parentNonce;
  byte[] key;string childNonce,session;uint sequence;bool retired,busy,observing;
  static string Hex(byte[] data){return BitConverter.ToString(data).Replace("-","").ToLowerInvariant();}
  static bool HashValid(string value){if(value==null||value.Length!=64)return false;foreach(char c in value){if(!(c>='0'&&c<='9')&&!(c>='a'&&c<='f'))return false;}return true;}
  static byte[] Random32(){byte[] b=new byte[32];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(b);return b;}
  static string Hash(string text){using(var h=SHA256.Create())return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(text)));}
  static bool Equal(string a,string b){if(!HashValid(a)||!HashValid(b))return false;int diff=0;for(int i=0;i<a.Length;i++)diff|=a[i]^b[i];return diff==0;}
  static long Timestamp(){return Stopwatch.GetTimestamp();}
  static long Until(int ms){return checked(Timestamp()+Stopwatch.Frequency*ms/1000);}
  static int Remaining(long end){long remaining=end-Timestamp();return remaining<=0?0:Math.Max(1,(int)Math.Min(5000,(remaining*1000+Stopwatch.Frequency-1)/Stopwatch.Frequency));}
  OriginalOwnedPipeSession(OwnedProcess p,OriginalOwnedProcessIdentity id,string scopeHash,string epochHash,Func<bool> current){
   child=p;identity=id;reader=p.Output;writer=p.Input;independentCurrent=current;scope=scopeHash;epoch=epochHash;
   pid=id.Pid.ToString(CultureInfo.InvariantCulture);key=Random32();parentNonce=Hex(Random32());
   // Digest the original immutable kernel identity facts; no secret from an OS
   // process identifier. Child proves possession of the pair and this transcript.
   origin=Hash(String.Join("|",new[]{Protocol,pid,id.SessionId.ToString(CultureInfo.InvariantCulture),id.CreationFileTime.ToString(CultureInfo.InvariantCulture),id.ImageSHA256,id.FileIdentity,id.ConnectionId}));
  }
  bool CurrentLocked(){
   if(observing){RetireLocked();return false;}
   if(retired||key==null||!Object.ReferenceEquals(reader,child.Output)||!Object.ReferenceEquals(writer,child.Input)||!child.IsOriginalIdentityCurrent(identity))return false;
   observing=true;try{return independentCurrent()&&!retired&&child.IsOriginalIdentityCurrent(identity)&&Object.ReferenceEquals(reader,child.Output)&&Object.ReferenceEquals(writer,child.Input);}catch{return false;}finally{observing=false;}
  }
  string Mac(params string[] fields){using(var h=new HMACSHA256(key))return Hex(h.ComputeHash(Encoding.ASCII.GetBytes(String.Join("|",fields))));}
  string Transcript(string role){return Mac(Protocol,role,scope,epoch,origin,pid,parentNonce,childNonce);}
  void RetireLocked(){if(retired)return;retired=true;if(key!=null){Array.Clear(key,0,key.Length);key=null;}session=null;}
  bool WriteLocked(string line,long end){
   if(!CurrentLocked()||line.Length>=MaxFrame||Remaining(end)==0)return false;
   // A timed out/failed write is unknown, not safe to replay. One attempted
   // async write, no caller-side resend, and session irrevocably retired.
   var task=writer.WriteAsync(line+"\n");if(!task.Wait(Remaining(end)))return false;
   var flush=writer.FlushAsync();if(!flush.Wait(Remaining(end)))return false;
   return Remaining(end)>0&&CurrentLocked();
  }
  string ReadLocked(long end){
   if(!CurrentLocked())return null;var b=new StringBuilder();var single=new char[1];
   for(;;){
    if(Remaining(end)==0)return null;
    Task<int> task=reader.ReadAsync(single,0,1);if(!task.Wait(Remaining(end))||task.Result!=1)return null;
    char c=single[0];if(c=='\n')return CurrentLocked()&&Remaining(end)>0?b.ToString():null;
    if(c<32||c>126||b.Length>=MaxFrame-1)return null;b.Append(c);
   }
  }
  static OriginalOwnedPipeSession OpenInternal(OwnedProcess child,string scope,string epoch,Func<bool> independentCurrent){
   if(child==null||!HashValid(scope)||!HashValid(epoch)||independentCurrent==null)return null;
   // A failed or closed session can never rebind this original physical child.
   lock(EnrollmentGate){object used;if(Claimed.TryGetValue(child,out used))return null;Claimed.Add(child,new object());}
   OriginalOwnedPipeSession link=null;
   try{
    var witness=child.CurrentOriginalIdentity();if(witness==null||!independentCurrent()||!child.IsOriginalIdentityCurrent(witness))return null;
    link=new OriginalOwnedPipeSession(child,witness,scope,epoch,independentCurrent);
    lock(link.gate){
     long end=Until(HandshakeMs);
     if(!link.WriteLocked(String.Join("|",new[]{Protocol,"hello",link.scope,link.epoch,link.origin,link.pid,link.parentNonce,Hex(link.key)}),end)){link.RetireLocked();return null;}
     string line=link.ReadLocked(end);var f=line==null?new string[0]:line.Split('|');
     if(f.Length!=4||f[0]!=Protocol||f[1]!="challenge"||!HashValid(f[2])){link.RetireLocked();return null;}
     link.childNonce=f[2];
     if(!Equal(f[3],link.Transcript("child-challenge"))||!link.WriteLocked(Protocol+"|ack|"+link.Transcript("parent-ack"),end)){link.RetireLocked();return null;}
     line=link.ReadLocked(end);f=line==null?new string[0]:line.Split('|');
     if(f.Length!=3||f[0]!=Protocol||f[1]!="ready"||!Equal(f[2],link.Transcript("child-ready"))||!link.CurrentLocked()){link.RetireLocked();return null;}
     link.session=link.Transcript("session");return link;
    }
   }catch{if(link!=null)link.Dispose();return null;}
  }
  internal static OriginalOwnedPipeSession Open(OwnedProcess child,string scope,string epoch,Func<bool> independentlyCurrent){return OpenInternal(child,scope,epoch,independentlyCurrent);}
  // Original opaque payload over exact authenticated request sequence. The
  // receiver itself must authorize and commit. Null = unknown, no retransmit.
  internal byte[] Exchange(byte[] original){
   lock(gate){
    if(busy||original==null||original.Length==0||original.Length>MaxPayload||sequence==UInt32.MaxValue||session==null){RetireLocked();return null;}
    busy=true;try{byte[] snapshot=(byte[])original.Clone();if(!CurrentLocked()){RetireLocked();return null;}
     long end=Until(ExchangeMs);string seq=(++sequence).ToString(CultureInfo.InvariantCulture),body=Convert.ToBase64String(snapshot);
     if(!WriteLocked(Protocol+"|req|"+seq+"|"+body+"|"+Mac(Protocol,session,"req",seq,body),end)){RetireLocked();return null;}
     string line=ReadLocked(end);var f=line==null?new string[0]:line.Split('|');
     if(f.Length!=5||f[0]!=Protocol||f[1]!="res"||f[2]!=seq||f[3].Length>((MaxPayload+2)/3)*4||!Equal(f[4],Mac(Protocol,session,"res",seq,f[3]))){RetireLocked();return null;}
     byte[] result=Convert.FromBase64String(f[3]);if(result.Length==0||result.Length>MaxPayload||Convert.ToBase64String(result)!=f[3]||!CurrentLocked()){RetireLocked();return null;}
     return result;
    }catch{RetireLocked();return null;}finally{busy=false;}
   }
  }
  internal bool IsCurrent{get{lock(gate){if(session==null||!CurrentLocked()){RetireLocked();return false;}return true;}}}
  public void Dispose(){lock(gate){RetireLocked();}}
 }
}
