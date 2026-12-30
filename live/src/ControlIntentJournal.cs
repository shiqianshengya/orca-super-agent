using System;
using System.Globalization;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
namespace OrcaLiveProduct {
 sealed class PendingControlRecord {
  internal readonly string Id,Action,Scope;internal readonly long Epoch;
  internal PendingControlRecord(string id,string action,string scope,long epoch){Id=id;Action=action;Scope=scope;Epoch=epoch;}
 }
 // Local client intent evidence. This is NOT a receiver result or a new permission.
 // A flushed append precedes Post; only an exact scoped original receiver ACK closes it.
 // The private review profile has its own verified entry path. Production must supply
 // a separately enrolled per-user profile before enabling a channel; never use review paths.
 sealed class ControlIntentJournal:IDisposable {
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);const int Limit=262144;
  readonly FileStream file;readonly string anchor;readonly HashSet<string> originals=new HashSet<string>(StringComparer.Ordinal);internal PendingControlRecord Pending{get;private set;}
  internal long Epoch{get;private set;}long resumedEpoch;internal bool LocalTakeover{get{return Pending!=null||Epoch>resumedEpoch;}}
  internal static bool ValidScope(string value){return value!=null&&Regex.IsMatch(value,"\\A[a-f0-9]{64}\\z");}
  static bool ValidId(string value){return value!=null&&Regex.IsMatch(value,"\\A[a-f0-9]{32}\\z");}
  static bool ValidAction(string value){return value=="pause"||value=="resume"||value=="stop";}
  static bool Present(string path){try{if((File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)throw new IOException("unsafe control ledger path");return true;}catch(FileNotFoundException){return false;}catch(DirectoryNotFoundException){return false;}}
  static void WriteNew(string path,string bytes){using(var stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.Read)){var b=Utf8.GetBytes(bytes);stream.Write(b,0,b.Length);stream.Flush(true);}}
  internal static ControlIntentJournal OpenReviewProfile(){
#if LOCAL_INTAKE
   string root=Path.GetFullPath(ReviewPins.Root).TrimEnd('\\'),entry=Path.GetFullPath(Path.Combine(root,ReviewPins.Entry));
   if(!entry.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)||!String.Equals(Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\'),ReviewPins.Bin,StringComparison.OrdinalIgnoreCase))throw new IOException("review profile not current");
   return new ControlIntentJournal(entry+".control-journal");
#else
   return null;
#endif
  }
  internal ControlIntentJournal(string path){
   string ap=path+".anchor";bool hasAnchor=Present(ap),hasFile=Present(path);
   if(hasAnchor!=hasFile)throw new IOException("incomplete original control journal");
   if(!hasAnchor){anchor=Guid.NewGuid().ToString("N");WriteNew(ap,anchor+"\n");WriteNew(path,"ORCA-UI-CONTROL-1\t"+anchor+"\n");}
   else{if(new FileInfo(ap).Length!=33)throw new IOException("invalid original control journal anchor");anchor=File.ReadAllText(ap,Utf8).TrimEnd('\n');if(!ValidId(anchor))throw new IOException("invalid original control journal anchor");}
   file=new FileStream(path,FileMode.Open,FileAccess.ReadWrite,FileShare.Read);
   try{Load();}catch{file.Dispose();throw;}
  }
  static long ParseEpoch(string text){long n;if(!Int64.TryParse(text,NumberStyles.None,CultureInfo.InvariantCulture,out n)||n<0)throw new IOException("invalid control epoch");return n;}
  static bool Same(PendingControlRecord p,string id,string action,string scope,long epoch){return p!=null&&p.Id==id&&p.Action==action&&p.Scope==scope&&p.Epoch==epoch;}
  void Load(){if(file.Length<1||file.Length>Limit)throw new IOException("original control journal size");file.Position=0;byte[] bytes=new byte[(int)file.Length];int off=0;while(off<bytes.Length){int n=file.Read(bytes,off,bytes.Length-off);if(n==0)throw new IOException("original control journal truncated");off+=n;}
   string text=Utf8.GetString(bytes);if(!text.EndsWith("\n",StringComparison.Ordinal))throw new IOException("partial original control journal");string[] lines=text.Split('\n');if(lines[0]!="ORCA-UI-CONTROL-1\t"+anchor)throw new IOException("original control journal identity");
   for(int i=1;i<lines.Length-1;i++){var a=lines[i].Split('\t');if(a.Length==2&&a[0]=="T"){long n=ParseEpoch(a[1]);if(n!=checked(Epoch+1))throw new IOException("invalid takeover history");Epoch=n;continue;}
    if(a.Length!=5||!ValidId(a[1])||!ValidAction(a[2])||!ValidScope(a[3]))throw new IOException("invalid original control journal record");long ep=ParseEpoch(a[4]);
    if(a[0]=="P"){if(Pending!=null||ep!=Epoch||(a[2]!="resume"&&!LocalTakeover)||!originals.Add(a[1]))throw new IOException("conflicting original control journal");Pending=new PendingControlRecord(a[1],a[2],a[3],ep);}
    else if(a[0]=="C"){if(!Same(Pending,a[1],a[2],a[3],ep))throw new IOException("unmatched original control receipt");if(a[2]=="resume")resumedEpoch=ep;Pending=null;}
    else throw new IOException("invalid original control journal record");
   }
  }
  void Append(string record){byte[] bytes=Utf8.GetBytes(record+"\n");if(file.Length+bytes.Length>Limit)throw new IOException("original control journal full; no automatic truncation");file.Seek(0,SeekOrigin.End);file.Write(bytes,0,bytes.Length);file.Flush(true);}
  internal long RecordTakeover(){long next=checked(Epoch+1);Append("T\t"+next.ToString(CultureInfo.InvariantCulture));Epoch=next;return next;}
  internal void Prepare(string id,string action,string scope,long epoch){if(Pending!=null||!ValidId(id)||originals.Contains(id)||!ValidAction(action)||!ValidScope(scope)||epoch!=Epoch||(action!="resume"&&!LocalTakeover))throw new IOException("control already pending or invalid");Append("P\t"+id+"\t"+action+"\t"+scope+"\t"+epoch.ToString(CultureInfo.InvariantCulture));originals.Add(id);Pending=new PendingControlRecord(id,action,scope,epoch);}
  internal void Confirm(string id,string action,string scope,long epoch){if(!Same(Pending,id,action,scope,epoch))throw new IOException("unmatched original control receipt");Append("C\t"+id+"\t"+action+"\t"+scope+"\t"+epoch.ToString(CultureInfo.InvariantCulture));if(action=="resume")resumedEpoch=epoch;Pending=null;}
  public void Dispose(){file.Dispose();}
 }
}
