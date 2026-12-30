using System;
using System.IO;
namespace OrcaLiveProduct {
 static class ControlIntentJournalReview {
  static void Check(bool b,string why){if(!b)throw new InvalidOperationException(why);}
  static void Reject(Action a,string why){bool denied=false;try{a();}catch(IOException){denied=true;}Check(denied,why);}
  static int Main(){string root=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"journal-review-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(root);string path=Path.Combine(root,"intent"),a=new string('a',64),b=new string('b',64),pause=new string('1',32),resume=new string('2',32);long epoch;
   using(var j=new ControlIntentJournal(path)){epoch=j.RecordTakeover();j.Prepare(pause,"pause",a,epoch);Reject(()=>j.Confirm(pause,"stop",a,epoch),"wrong action cleared");Reject(()=>j.Confirm(pause,"pause",b,epoch),"wrong scope cleared");Check(j.Pending.Id==pause&&j.LocalTakeover,"original missing");}
   using(var j=new ControlIntentJournal(path)){Check(j.Pending.Id==pause&&j.Pending.Epoch==epoch,"reopen lost identity");j.Confirm(pause,"pause",a,epoch);Check(j.LocalTakeover,"pause ACK unlocked");Reject(()=>j.Prepare(pause,"pause",a,epoch),"old original reused");j.Prepare(resume,"resume",a,epoch);j.RecordTakeover();j.Confirm(resume,"resume",a,epoch);Check(j.LocalTakeover,"old resume ACK revived after newer takeover");}
   using(var j=new ControlIntentJournal(path)){Check(j.LocalTakeover&&j.Pending==null&&j.Epoch==epoch+1,"restart lost newer takeover");}
   string missing=Path.Combine(root,"missing");using(var j=new ControlIntentJournal(missing)){long n=j.RecordTakeover();j.Prepare(pause,"pause",a,n);}File.Delete(missing);Reject(()=>{using(var j=new ControlIntentJournal(missing)){}},"missing journal with anchor implied confirmed");
   string partial=Path.Combine(root,"partial");using(var j=new ControlIntentJournal(partial)){long n=j.RecordTakeover();j.Prepare(pause,"pause",a,n);}File.AppendAllText(partial,"C\tpartial");Reject(()=>{using(var j=new ControlIntentJournal(partial)){}},"partial confirmation accepted");
   Console.WriteLine("PASS actual journal exact action/scope/epoch identity, original ID reuse denied, newer takeover survives older resume and reopen, anchor without journal and partial append fail closed. No receiver or real desktop operations.");return 0;
  }
 }
}
