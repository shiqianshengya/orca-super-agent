using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.Pkcs;
using System.Security.Cryptography.X509Certificates;
using System.Text;
namespace OrcaLiveProduct {
 // Release-format verifier only. No signer is currently enrolled. No certificate is created,
 // imported, fetched or added to an OS trust store; verification uses cache-only policies.
 sealed class ReleaseEntry {
  public readonly string Path,Hash; public readonly long Bytes;
  public ReleaseEntry(string path,string hash,long bytes){Path=path;Hash=hash;Bytes=bytes;}
 }
 // Detached signature and manifest are part of the exact retained installation,
 // not later path lookups. Fixture use only locks bytes; it never authorizes a signer.
 sealed class PinnedReleaseMetadata:IDisposable {
  readonly FileStream manifest,signature;readonly byte[] body,proof;
  internal readonly string PackageRoot,ManifestSHA256,SignatureSHA256;
  PinnedReleaseMetadata(string root,FileStream m,FileStream s,byte[] b,byte[] p){PackageRoot=Path.GetFullPath(root).TrimEnd('\\');manifest=m;signature=s;body=b;proof=p;ManifestSHA256=ReleaseVerification.DigestBytes(b);SignatureSHA256=ReleaseVerification.DigestBytes(p);}
  static byte[] ReadExact(FileStream stream,int limit){
   if(stream.Length<1||stream.Length>limit)throw new InvalidDataException("signature metadata size");
   byte[] bytes=new byte[(int)stream.Length];int offset=0;while(offset<bytes.Length){int n=stream.Read(bytes,offset,bytes.Length-offset);if(n<=0)throw new InvalidDataException("short metadata");offset+=n;}if(stream.ReadByte()!=-1)throw new InvalidDataException("metadata length changed");stream.Position=0;return bytes;
  }
  internal static PinnedReleaseMetadata Open(string root,bool production){
   if(production)InstallTrust.RequireChain(root,true);
   string mf=Path.Combine(root,ReleaseVerification.ManifestName),sig=Path.Combine(root,ReleaseVerification.SignatureName);
   foreach(string path in new[]{root,mf,sig})if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("reparse release metadata");
   if(production){InstallTrust.RequireChain(mf,false);InstallTrust.RequireChain(sig,false);}
   FileStream m=null,s=null;
   try{m=new FileStream(mf,FileMode.Open,FileAccess.Read,FileShare.Read);s=new FileStream(sig,FileMode.Open,FileAccess.Read,FileShare.Read);return new PinnedReleaseMetadata(root,m,s,ReadExact(m,65536),ReadExact(s,262144));}
   catch{if(m!=null)m.Dispose();if(s!=null)s.Dispose();throw;}
  }
  internal byte[] ManifestBytes(){return (byte[])body.Clone();}
  internal byte[] SignatureBytes(){return (byte[])proof.Clone();}
  public void Dispose(){try{manifest.Dispose();}finally{signature.Dispose();}}
 }
 // Proven package identity, not a capture grant or registrar. Creation from actual
 // live WVT verification is internal to the protected production path.
 sealed class VerifiedReleaseIdentity {
  internal readonly string PackageRoot,ManifestSHA256,SignatureSHA256,ProductSignerPin,RuntimeSignerPin;
  internal VerifiedReleaseIdentity(PinnedReleaseMetadata metadata,string product,string runtime){
   PackageRoot=metadata.PackageRoot;ManifestSHA256=metadata.ManifestSHA256;SignatureSHA256=metadata.SignatureSHA256;
   if(!ReleaseVerification.IsSHA256(product)||!ReleaseVerification.IsSHA256(runtime))throw new InvalidDataException("missing verified package signer");
   ProductSignerPin=product;RuntimeSignerPin=runtime;
  }
 }
 sealed class PinnedInventory:IDisposable {
  readonly Dictionary<string,FileStream> files=new Dictionary<string,FileStream>(StringComparer.OrdinalIgnoreCase);
  readonly Dictionary<string,string> verifiedHashes=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
  readonly PinnedReleaseMetadata metadata;VerifiedReleaseIdentity identity;bool disposed;
  internal PinnedInventory(PinnedReleaseMetadata metadata){if(metadata==null)throw new ArgumentNullException("metadata");this.metadata=metadata;}
  internal VerifiedReleaseIdentity Identity{get{return identity;}}
  internal void SealVerifiedIdentity(string productPin,string runtimePin){if(disposed||identity!=null)throw new InvalidOperationException("release identity unavailable or already fixed");identity=new VerifiedReleaseIdentity(metadata,productPin,runtimePin);}
  public FileStream Get(string name){return files[name];}
  internal string VerifiedHash(string name){return verifiedHashes[name];}
  internal void Add(string name,FileStream stream,string verifiedHash){files.Add(name,stream);verifiedHashes.Add(name,verifiedHash);}
  public void Dispose(){if(disposed)return;disposed=true;identity=null;try{foreach(var f in files.Values)f.Dispose();}finally{files.Clear();verifiedHashes.Clear();metadata.Dispose();}}
 }
 sealed class VerifiedArtifact {
  public readonly string Path,Hash;
  internal VerifiedArtifact(string path,string hash){Path=path;Hash=hash;}
 }
 // The verified installation owner can retire, but byte locks must outlive BOTH owned child processes.
 // A process with unconfirmed exit transfers its child lease and original HANDLE to the retained exception.
 sealed class VerifiedInstallLifetime:IDisposable {
  readonly object gate=new object();readonly string root;readonly bool productionVerified,autonomousProfile;PinnedInventory inventory;int children;bool retired;
  // The existing fixture constructor never confers production trust.
  public VerifiedInstallLifetime(string package,PinnedInventory pinned):this(package,pinned,false){}
  private VerifiedInstallLifetime(string package,PinnedInventory pinned,bool verified,bool autonomous=false){root=Path.GetFullPath(package).TrimEnd('\\');inventory=pinned;if(pinned==null)throw new ArgumentNullException("pinned");productionVerified=verified;autonomousProfile=autonomous;if(verified&&(pinned.Identity==null||!String.Equals(root,pinned.Identity.PackageRoot,StringComparison.OrdinalIgnoreCase)))throw new InvalidOperationException("verified release identity absent or package mismatch");}
  internal static VerifiedInstallLifetime VerifyProtectedPackage(string package,string application){
   string root=Path.GetFullPath(package).TrimEnd('\\'),node=Path.Combine(root,"runtime","node.exe");
   InstallTrust.RequireProtectedLayout(root,node,application);
   // Signed exact manifest, cache-only actual PE chain verification, approved
   // product and runtime pins. No compiled development path/digest is trusted.
   var pinned=ReleaseVerification.VerifyProduction(root,node);
   try{return new VerifiedInstallLifetime(root,pinned,true);}catch{pinned.Dispose();throw;}
  }
  // This exact additional profile verifies package identity only. It does not
  // create the missing independent native registrar or activate the Agent.
  internal static VerifiedInstallLifetime VerifyProtectedAutonomousPackage(string package,string application){
   string root=Path.GetFullPath(package).TrimEnd('\\'),node=Path.Combine(root,"runtime","node.exe");
   InstallTrust.RequireProtectedLayout(root,node,application);
   var pinned=ReleaseVerification.VerifyProductionAutonomous(root,node);
   try{return new VerifiedInstallLifetime(root,pinned,true,true);}catch{pinned.Dispose();throw;}
  }
  void RequireLiveLocked(){if(retired||inventory==null)throw new InvalidOperationException("installation lease unavailable");}
  VerifiedArtifact ArtifactLocked(string relative){
   RequireLiveLocked();if(!ReleaseVerification.Relative(relative))throw new InvalidDataException("invalid verified artifact");
   // Digest comes from the exact manifest entry already matched against
   // the retained FileShare.Read bytes, not a mutable path or build pin.
   inventory.Get(relative);return new VerifiedArtifact(Path.GetFullPath(Path.Combine(root,relative.Replace('/',Path.DirectorySeparatorChar))),inventory.VerifiedHash(relative));
  }
  internal VerifiedArtifact Artifact(string relative){lock(gate){return ArtifactLocked(relative);}}
  internal Dictionary<string,string> CoordinatorModules(){
   lock(gate){RequireLiveLocked();var modules=new Dictionary<string,string>(StringComparer.Ordinal);foreach(string name in ReleaseVerification.Required.Where(n=>n.EndsWith(".mjs",StringComparison.Ordinal)))modules.Add(name,ArtifactLocked(name).Hash);return modules;}
  }
  // No dev intake or invented production entry. A future independently enrolled
  // owner can use only this held profile, not a separately copied module map.
  internal Dictionary<string,string> AutonomousModules(){
   lock(gate){if(!autonomousProfile)throw new InvalidOperationException("verified autonomous inventory required");RequireProductHostLocked();
    var modules=new Dictionary<string,string>(StringComparer.Ordinal);foreach(string name in ReleaseVerification.AutonomousPaths().Where(n=>n.StartsWith("agent/",StringComparison.Ordinal)))modules.Add(name,ArtifactLocked(name).Hash);return modules;}
  }
  void RequireProductHostLocked(){
   RequireLiveLocked();if(!productionVerified)throw new InvalidOperationException("independently verified production package required");
   InstallTrust.RequireProtectedLayout(root,ArtifactLocked("runtime/node.exe").Path,ArtifactLocked("bin/OrcaLive.exe").Path);
   InstallTrust.RequireAuthenticatedNativeHost(root,inventory.Identity); // independently required, still unavailable
  }
  internal VerifiedReleaseIdentity RequireReleaseIdentity(){lock(gate){RequireLiveLocked();if(!productionVerified||inventory.Identity==null)throw new InvalidOperationException("independently verified release identity required");return inventory.Identity;}}
  internal void RequireProductHost(){lock(gate){RequireProductHostLocked();}}
  internal void RequireProductionArtifact(string relative,string path,string hash){
   lock(gate){
    RequireProductHostLocked();var expected=ArtifactLocked(relative);
    if(!String.Equals(expected.Path,Path.GetFullPath(path),StringComparison.OrdinalIgnoreCase)||expected.Hash!=hash)throw new InvalidDataException("wrong verified production artifact");
   }
  }
  internal void RequireProductionCoordinator(string package,string entry,Dictionary<string,string> modules){
   lock(gate){
    RequireProductHostLocked();
    if(!String.Equals(root,Path.GetFullPath(package).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)||
       !String.Equals(ArtifactLocked("coordinator.mjs").Path,Path.GetFullPath(entry),StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("wrong verified coordinator");
    var expected=CoordinatorModules();
    if(modules==null||modules.Count!=expected.Count||!expected.All(k=>modules.ContainsKey(k.Key)&&modules[k.Key]==k.Value))throw new InvalidDataException("wrong verified coordinator modules");
   }
  }
  internal bool CanLaunch{get{lock(gate){if(retired||inventory==null)return false;if(productionVerified){try{RequireProductHostLocked();}catch{return false;}}return true;}}}
  // Retirement and the first instruction of a suspended child linearize on
  // the same owner lock. Already launched children retain dependencies until
  // their original kernel HANDLE proves exit; retirement is not an exit receipt.
  internal void CommitChildLaunch(Action launch){lock(gate){RequireLiveLocked();if(productionVerified)RequireProductHostLocked();launch();}}
  public ChildDependencyLease RetainForChild(string executableRelative){
   lock(gate){
    RequireLiveLocked();if(productionVerified)RequireProductHostLocked();
    if(!ReleaseVerification.Relative(executableRelative))throw new InvalidOperationException("installation lease unavailable");
    inventory.Get(executableRelative);children++;
    return new ChildDependencyLease(this,Path.GetFullPath(Path.Combine(root,executableRelative.Replace('/',Path.DirectorySeparatorChar))));
   }
  }
  internal void ReleaseChild(){lock(gate){if(children<=0)throw new InvalidOperationException("installation lease underflow");children--;MaybeRelease();}}
  void MaybeRelease(){if(retired&&children==0&&inventory!=null){inventory.Dispose();inventory=null;}}
  public void Dispose(){lock(gate){retired=true;MaybeRelease();}}
 }
 sealed class ChildDependencyLease:IDisposable {
  readonly object gate=new object();VerifiedInstallLifetime owner;bool claimed,launchEntered;public readonly string ExecutablePath;
  internal ChildDependencyLease(VerifiedInstallLifetime parent,string executablePath){owner=parent;ExecutablePath=executablePath;}
  public bool Active{get{return System.Threading.Volatile.Read(ref owner)!=null;}}
  // Exactly one actual OwnedProcess may claim this retained dependency hold.
  // Refusing a duplicate must not dispose the lease already held by the first process.
  internal bool TryClaim(string exactExecutable){
   lock(gate){if(owner==null||claimed||!owner.CanLaunch||!String.Equals(ExecutablePath,exactExecutable,StringComparison.OrdinalIgnoreCase))return false;claimed=true;return true;}
  }
  internal void DisposeIfUnclaimed(){VerifiedInstallLifetime p=null;lock(gate){if(!claimed)p=System.Threading.Interlocked.Exchange(ref owner,null);}if(p!=null)p.ReleaseChild();}
  internal bool CanLaunch{get{lock(gate){return owner!=null&&claimed&&!launchEntered&&owner.CanLaunch;}}}
  internal void CommitLaunch(Action launch){
   lock(gate){if(owner==null||!claimed||launchEntered)throw new InvalidOperationException("child dependency lease unavailable");launchEntered=true;owner.CommitChildLaunch(launch);}
  }
  public void Dispose(){VerifiedInstallLifetime p;lock(gate){p=System.Threading.Interlocked.Exchange(ref owner,null);}if(p!=null)p.ReleaseChild();}
 }
 static class ReleaseVerification {
  internal const string ManifestName="release.manifest",SignatureName="release.manifest.p7s";
  // OBSERVATION-ONLY payload contract, without dev/test/source/evidence files.
  // Formal autonomous Agent production entry and deployment closure remain undefined.
  // Include bundled exact runtime, never a mutable PATH/system Node installation.
  internal static readonly string[] Required={
   "bin/CaptureHost.exe","bin/OrcaLive.exe","contract/core/dist/policy-decisions.mjs",
   "contract/core/dist/worker-boundary.mjs","contract/core/dist/worker-report.mjs",
   "contract/dist/capture-contract.mjs","coordinator.mjs","runtime/node.exe"
  };
  // New separately versioned autonomous CODE inventory. The unsigned intake.mjs
  // is intentionally excluded: it lacks an owner, model and receiver authority.
  // 8 observation paths + 19 actual compiled agent modules + 2 provenance files.
  // No formal launch entry or enrollment is supplied by this inventory alone.
  internal const string AutonomousHeader="ORCA-INSTALL-AUTONOMOUS/2";
  static readonly string[] AutonomousRequired={
    "agent/agent.mjs",
    "agent/common-epoch.mjs",
    "agent/delivery.mjs",
    "agent/formal-host.mjs",
    "agent/formal-inputs.json",
    "agent/formal-model-authorization.mjs",
    "agent/formal-ports.cjs",
    "agent/handshake.cjs",
    "agent/inputs.json",
    "agent/local-mailbox.mjs",
    "agent/native-policy.cjs",
    "agent/ports.cjs",
    "agent/presentation.mjs",
    "agent/research.mjs",
    "agent/scope.mjs",
    "agent/store.mjs",
    "agent/supervisor.mjs",
    "agent/transport/original-owned-pipe.mjs",
    "agent/window-authority.mjs",
    "agent/windows.mjs",
    "agent/worker-client.mjs",
    "agent/worker-link.mjs",
    "bin/CaptureHost.exe",
    "bin/OrcaLive.exe",
    "contract/core/dist/policy-decisions.mjs",
    "contract/core/dist/worker-boundary.mjs",
    "contract/core/dist/worker-report.mjs",
    "contract/dist/capture-contract.mjs",
    "coordinator.mjs",
    "runtime/node.exe"
  };
  internal static string[] AutonomousPaths(){return (string[])AutonomousRequired.Clone();}
  // Empty until separately approved vendor/product certificate identity and signing ceremony.
  static string[] ProductSignerPins=new string[0],RuntimeSignerPins=new string[0];
  static readonly object SignerGate=new object();
  internal static int ProductSignerCount{get{lock(SignerGate){return ProductSignerPins.Length;}}}
  internal static int RuntimeSignerCount{get{lock(SignerGate){return RuntimeSignerPins.Length;}}}
  internal static void ConfigureApprovedSigners(string[] productPins,string[] runtimePins){
   if(productPins==null||runtimePins==null)throw new ArgumentNullException("signer pins");
   var p=productPins.Where(IsSHA256).Distinct(StringComparer.Ordinal).ToArray();
   var r=runtimePins.Where(IsSHA256).Distinct(StringComparer.Ordinal).ToArray();
   if(p.Length!=productPins.Length||r.Length!=runtimePins.Length)throw new InvalidDataException("invalid signer pin format");
   lock(SignerGate){ProductSignerPins=p;RuntimeSignerPins=r;}
  }
  static void Need(bool yes,string why){if(!yes)throw new InvalidDataException(why);}
  internal static bool IsSHA256(string s){return s!=null&&s.Length==64&&s.All(c=>c>='0'&&c<='9'||c>='a'&&c<='f');}
  static bool Hex(string s){return IsSHA256(s);}
  static bool Segment(string s){return s.Length>0&&s!="."&&s!=".."&&!s.EndsWith(".")&&s.All(c=>c>='a'&&c<='z'||c>='A'&&c<='Z'||c>='0'&&c<='9'||c=='.'||c=='-'||c=='_');}
  internal static bool Relative(string path){return path!=null&&path.Length<=200&&path.Split('/').All(Segment);}
  internal static string Digest(Stream stream){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
  internal static string DigestBytes(byte[] bytes){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
  internal static List<ReleaseEntry> Parse(byte[] bytes,string[] expected){return ParseProfile(bytes,expected,"ORCA-INSTALL/1",false);}
  internal static List<ReleaseEntry> ParseAutonomous(byte[] bytes){return ParseProfile(bytes,AutonomousRequired,AutonomousHeader,true);}
  static List<ReleaseEntry> ParseProfile(byte[] bytes,string[] expected,string header,bool exactCase){
   Need(bytes!=null&&bytes.Length>=15&&bytes.Length<=65536,"manifest size");
   var text=new UTF8Encoding(false,true).GetString(bytes);Need(text.StartsWith(header+"\n",StringComparison.Ordinal)&&text.EndsWith("\n")&&!text.Contains("\r")&&!text.Contains("\0"),"manifest framing");
   var lines=text.Split('\n');Need(lines.Length>=3&&lines.Length<=258&&lines[0]==header,"manifest line count");
   var found=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var list=new List<ReleaseEntry>();string last=null;
   foreach(var line in lines.Skip(1).Take(lines.Length-2)){
    var a=line.Split('\t');long n;
    Need(a.Length==3&&Relative(a[0])&&Hex(a[1]),"manifest fields");Need(Int64.TryParse(a[2],NumberStyles.None,CultureInfo.InvariantCulture,out n)&&n>0&&n<=512L*1024*1024&&n.ToString(CultureInfo.InvariantCulture)==a[2],"manifest bytes");
    Need((last==null||StringComparer.Ordinal.Compare(last,a[0])<0)&&found.Add(a[0]),"noncanonical order or duplicate");last=a[0];list.Add(new ReleaseEntry(a[0],a[1],n));
   }
   Need(found.SetEquals(expected)&&found.Count==expected.Length,"exact deployment closure not present");
   if(exactCase)Need(new HashSet<string>(list.Select(e=>e.Path),StringComparer.Ordinal).SetEquals(expected),"noncanonical autonomous path case");return list;
  }
  static void Enumerate(string root,string dir,int depth,List<string> result,ref int budget){
   Need(depth<=12,"package depth");Need((File.GetAttributes(dir)&FileAttributes.ReparsePoint)==0,"reparse directory");
   foreach(var path in Directory.EnumerateFileSystemEntries(dir)){Need(--budget>=0,"package entries bound");
    if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("reparse package file");
    if(Directory.Exists(path)){Enumerate(root,path,depth+1,result,ref budget);continue;}
    Need(result.Count<258,"file count");result.Add(path.Substring(root.Length+1).Replace('\\','/'));
   }
  }
  internal static PinnedInventory VerifyInventory(string folder,List<ReleaseEntry> entries,bool production){
   string root=Path.GetFullPath(folder).TrimEnd('\\');var metadata=PinnedReleaseMetadata.Open(root,production);
   try{var pinned=VerifyInventoryHeld(root,entries,production,metadata);metadata=null;return pinned;}finally{if(metadata!=null)metadata.Dispose();}
  }
  // Actual unsigned held inventory test seam, never a signer or host enrollment.
  internal static PinnedInventory VerifyAutonomousInventoryReview(string folder,List<ReleaseEntry> entries){
   string root=Path.GetFullPath(folder).TrimEnd('\\');var metadata=PinnedReleaseMetadata.Open(root,false);
   try{var pinned=VerifyInventoryHeld(root,entries,false,metadata,true);metadata=null;return pinned;}finally{if(metadata!=null)metadata.Dispose();}
  }
  static PinnedInventory VerifyInventoryHeld(string root,List<ReleaseEntry> entries,bool production,PinnedReleaseMetadata metadata,bool autonomous=false){
   if(production)InstallTrust.RequireChain(root,true);
   Need(entries!=null&&metadata!=null,"missing original held manifest");
   var heldEntries=autonomous?ParseAutonomous(metadata.ManifestBytes()):Parse(metadata.ManifestBytes(),entries.Select(e=>e.Path).ToArray());
   Need(heldEntries.Count==entries.Count&&heldEntries.Select((e,i)=>e.Path==entries[i].Path&&e.Hash==entries[i].Hash&&e.Bytes==entries[i].Bytes).All(x=>x),"held manifest disagrees with parsed entries");
   var expected=new HashSet<string>(entries.Select(e=>e.Path),autonomous?StringComparer.Ordinal:StringComparer.OrdinalIgnoreCase);expected.Add(ManifestName);expected.Add(SignatureName);
   var actual=new List<string>();int budget=512;Enumerate(root,root,0,actual,ref budget);Need(actual.Count==expected.Count&&expected.SetEquals(actual),"undeclared or absent deployment file");
   var pinned=new PinnedInventory(metadata);
   try{
    foreach(var entry in entries){
     Need(Relative(entry.Path),"invalid relative");string path=Path.GetFullPath(Path.Combine(root,entry.Path.Replace('/','\\')));
     Need(path.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase),"file outside install");
     if(production)InstallTrust.RequireChain(path,false);
     var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
     try{Need(stream.Length==entry.Bytes&&Digest(stream)==entry.Hash,"file length or hash mismatch");stream.Position=0;pinned.Add(entry.Path,stream,entry.Hash);}
     catch{stream.Dispose();throw;}
    }
    return pinned;
   }catch{pinned.Dispose();throw;}
  }
  static string ValidateSigner(X509Certificate2 cert,string[] pins){
   Need(cert!=null&&pins.Contains(DigestBytes(cert.RawData),StringComparer.Ordinal),"signer not authorized");
   Need(cert.NotBefore.ToUniversalTime()<=DateTime.UtcNow&&cert.NotAfter.ToUniversalTime()>=DateTime.UtcNow,"signer validity period");
   var eku=cert.Extensions.OfType<X509EnhancedKeyUsageExtension>().ToArray();
   Need(eku.Length==1&&eku[0].EnhancedKeyUsages.Cast<Oid>().Any(o=>o.Value=="1.3.6.1.5.5.7.3.3"),"signer not code signing");
   return DigestBytes(cert.RawData);
  }
  static bool StrongDigest(string oid){return oid=="2.16.840.1.101.3.4.2.1"||oid=="2.16.840.1.101.3.4.2.2"||oid=="2.16.840.1.101.3.4.2.3";}
  static bool StrongSignature(string oid){return new[]{"1.2.840.113549.1.1.1","1.2.840.113549.1.1.11","1.2.840.113549.1.1.12","1.2.840.113549.1.1.13","1.2.840.10045.4.3.2","1.2.840.10045.4.3.3","1.2.840.10045.4.3.4"}.Contains(oid,StringComparer.Ordinal);}
  static bool StrongKey(X509Certificate2 cert){
   using(var rsa=cert.GetRSAPublicKey()){if(rsa!=null)return rsa.KeySize>=2048;}
   using(var ec=cert.GetECDsaPublicKey()){return ec!=null&&ec.KeySize>=256;}
  }
  // Pure policy over evidence obtained only from the SAME live successful WinVerifyTrust state.
  internal sealed class SelectedTrustFacts {
   public bool HasState,HasChain,ExtraSigner,TestCertificate,StrongPublicKey;
   public uint VerifiedIndex,SecondarySignatures,CounterSigners,UnsignedAttributes,SignerError,ChainError,CertificateError,RevokedReason;
   public string SelectedSignerPin,DigestOid,SignatureOid;
  }
  internal static void VerifySelectedFacts(SelectedTrustFacts f,string[] pins){
   Need(f!=null&&f.HasState&&f.HasChain&&!f.ExtraSigner&&f.VerifiedIndex==0&&f.SecondarySignatures==0,"missing/ambiguous actual trust state");
   // Strict initial policy: single primary signer, current-valid cert, no timestamp/countersign or nested unsigned attribute.
   // A real timestamp/multisign/RSA-PSS policy must be implemented and separately verified before supporting those.
   Need(f.CounterSigners==0&&f.UnsignedAttributes==0,"timestamp or nested/multiple signature policy not established");
   Need(f.SignerError==0&&f.ChainError==0&&f.CertificateError==0&&f.RevokedReason==0&&!f.TestCertificate,"actual chain/revocation status not trusted");
   Need(pins!=null&&pins.Length>0&&pins.Contains(f.SelectedSignerPin,StringComparer.Ordinal),"actual selected signer not pinned");
   Need(f.StrongPublicKey&&StrongDigest(f.DigestOid)&&StrongSignature(f.SignatureOid),"signature algorithm or key not approved");
  }
  internal static string VerifyDetachedManifest(byte[] manifest,byte[] signature,string[] pins){
   Need(pins!=null&&pins.Length>0&&pins.All(Hex),"no approved product signer");
   Need(signature!=null&&signature.Length>0&&signature.Length<=262144,"missing or oversized signature");
   var cms=new SignedCms(new ContentInfo(manifest),true);cms.Decode(signature);
   Need(cms.SignerInfos.Count==1,"ambiguous signature");var signerInfo=cms.SignerInfos[0];Need(signerInfo.CounterSignerInfos.Count==0&&signerInfo.UnsignedAttributes.Count==0&&StrongDigest(signerInfo.DigestAlgorithm.Value),"manifest algorithm/timestamp unsupported");var signatureProperty=signerInfo.GetType().GetProperty("SignatureAlgorithm");var sigOid=signatureProperty==null?null:signatureProperty.GetValue(signerInfo,null) as Oid;Need(sigOid!=null&&StrongSignature(sigOid.Value),"manifest signature algorithm unavailable or unsupported");cms.CheckSignature(true);
   // Signature bytes and exact signer only here. That same product signer MUST also validate via
   // the cache-only Authenticode policy below: do not invoke chain.Build which might fetch AIA.
   using(var cert=cms.SignerInfos[0].Certificate){string pin=ValidateSigner(cert,pins);Need(StrongKey(cert),"weak manifest key");return pin;}
  }
  [StructLayout(LayoutKind.Sequential)]struct FileInfoTrust {public uint Size;public IntPtr Path,Handle,KnownSubject;}
  [StructLayout(LayoutKind.Sequential)]struct TrustData {public uint Size;public IntPtr Policy,Client;public uint Ui,Revocation,Choice;public IntPtr File;public uint Action;public IntPtr State,Url;public uint Flags,Context;public IntPtr SignatureSettings;}
  [StructLayout(LayoutKind.Sequential)]struct TrustSignatureSettings {public uint Size,Index,Flags,SecondarySignatures,VerifiedIndex;public IntPtr StrongPolicy;}
  [StructLayout(LayoutKind.Sequential)]struct TrustFileTime {public uint Low,High;}
  [StructLayout(LayoutKind.Sequential)]struct ProvSigner {public uint Size;public TrustFileTime VerifyAsOf;public uint ChainCount;public IntPtr Chain;public uint Type;public IntPtr Signer;public uint Error,CounterCount;public IntPtr Counters,ChainContext;}
  [StructLayout(LayoutKind.Sequential)]struct ProvCertPrefix {public uint Size;public IntPtr Cert;public int Commercial,TrustedRoot,SelfSigned,TestCert;public uint RevokedReason,Confidence,Error;}
  [StructLayout(LayoutKind.Sequential)]struct ChainPrefix {public uint Size,Error,Info,Count;public IntPtr Chains;}
  [StructLayout(LayoutKind.Sequential)]struct Blob {public uint Size;public IntPtr Data;}
  [StructLayout(LayoutKind.Sequential)]struct Algorithm {public IntPtr Oid;public Blob Parameters;}
  [StructLayout(LayoutKind.Sequential)]struct Attributes {public uint Count;public IntPtr Items;}
  [StructLayout(LayoutKind.Sequential)]struct MessageSigner {public uint Version;public Blob Issuer,Serial;public Algorithm Digest,Signature;public Blob EncryptedHash;public Attributes Auth,Unauth;}
  [DllImport("wintrust.dll",ExactSpelling=true)]static extern int WinVerifyTrust(IntPtr window,ref Guid action,ref TrustData data);
  [DllImport("wintrust.dll",ExactSpelling=true)]static extern IntPtr WTHelperProvDataFromStateData(IntPtr state);
  [DllImport("wintrust.dll",ExactSpelling=true)]static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr provider,uint index,[MarshalAs(UnmanagedType.Bool)]bool counter,uint counterIndex);
  [DllImport("wintrust.dll",ExactSpelling=true)]static extern IntPtr WTHelperGetProvCertFromChain(IntPtr signer,uint index);
  static T ReadStruct<T>(IntPtr p) where T:struct {Need(p!=IntPtr.Zero,"missing trust state structure");return (T)Marshal.PtrToStructure(p,typeof(T));}
  static SelectedTrustFacts ReadSelectedFacts(IntPtr state,TrustSignatureSettings selected,string[] pins){
   Need(state!=IntPtr.Zero,"WinVerifyTrust returned no state");
   IntPtr provider=WTHelperProvDataFromStateData(state);Need(provider!=IntPtr.Zero,"missing actual provider trust state");
   IntPtr signerPointer=WTHelperGetProvSignerFromChain(provider,0,false,0);var signer=ReadStruct<ProvSigner>(signerPointer);
   Need(signer.Size>=Marshal.SizeOf(typeof(ProvSigner))&&signer.ChainCount>0&&signer.ChainCount<=16&&signer.ChainContext!=IntPtr.Zero&&signer.Signer!=IntPtr.Zero,"actual signer/chain unavailable");
   var chain=ReadStruct<ChainPrefix>(signer.ChainContext);Need(chain.Size>=Marshal.SizeOf(typeof(ChainPrefix))&&chain.Count>0&&chain.Count<=16,"actual chain invalid");
   var msg=ReadStruct<MessageSigner>(signer.Signer);
   var facts=new SelectedTrustFacts{HasState=true,HasChain=true,VerifiedIndex=selected.VerifiedIndex,SecondarySignatures=selected.SecondarySignatures,
    ExtraSigner=WTHelperGetProvSignerFromChain(provider,1,false,0)!=IntPtr.Zero||(signer.Type&0x10)!=0,CounterSigners=signer.CounterCount,UnsignedAttributes=msg.Unauth.Count,
    SignerError=signer.Error,ChainError=chain.Error,DigestOid=Marshal.PtrToStringAnsi(msg.Digest.Oid),SignatureOid=Marshal.PtrToStringAnsi(msg.Signature.Oid)};
   for(uint j=0;j<signer.ChainCount;j++){
    var entry=ReadStruct<ProvCertPrefix>(WTHelperGetProvCertFromChain(signerPointer,j));Need(entry.Size>=Marshal.SizeOf(typeof(ProvCertPrefix))&&entry.Cert!=IntPtr.Zero,"actual chain element missing");
    facts.CertificateError|=entry.Error;facts.RevokedReason|=entry.RevokedReason;facts.TestCertificate|=entry.TestCert!=0;
    if(j==0){using(var cert=new X509Certificate2(entry.Cert)){facts.SelectedSignerPin=ValidateSigner(cert,pins);facts.StrongPublicKey=StrongKey(cert);}}
   }
   return facts;
  }
  static string VerifyAuthenticode(string path,FileStream file,string[] pins){
   Need(pins.Length>0,"no approved executable signer");var action=new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
   IntPtr pathPtr=Marshal.StringToCoTaskMemUni(path),info=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(FileInfoTrust))),settings=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TrustSignatureSettings)));
   var f=new FileInfoTrust{Size=(uint)Marshal.SizeOf(typeof(FileInfoTrust)),Path=pathPtr,Handle=file.SafeFileHandle.DangerousGetHandle()};
   // WSS_VERIFY_SPECIFIC | WSS_GET_SECONDARY_SIG_COUNT; sentinel output fails closed on unsupported API.
   var sig=new TrustSignatureSettings{Size=(uint)Marshal.SizeOf(typeof(TrustSignatureSettings)),Index=0,Flags=3,SecondarySignatures=UInt32.MaxValue,VerifiedIndex=UInt32.MaxValue};
   Marshal.StructureToPtr(f,info,false);Marshal.StructureToPtr(sig,settings,false);
   var d=new TrustData{Size=(uint)Marshal.SizeOf(typeof(TrustData)),Ui=2,Revocation=1,Choice=1,File=info,Action=1,Flags=0x1000|0x80|0x2000,SignatureSettings=settings};
   try{
    Need(WinVerifyTrust(new IntPtr(-1),ref action,ref d)==0,"cached Authenticode trust unavailable or invalid");
    var selected=ReadStruct<TrustSignatureSettings>(settings);
    // No certificate extraction by path. Use signer and verified chain from THIS live trust-state handle.
    var facts=ReadSelectedFacts(d.State,selected,pins);VerifySelectedFacts(facts,pins);return facts.SelectedSignerPin;
   }finally{d.Action=2;WinVerifyTrust(new IntPtr(-1),ref action,ref d);Marshal.FreeHGlobal(settings);Marshal.FreeHGlobal(info);Marshal.FreeCoTaskMem(pathPtr);}
  }
  internal static PinnedInventory VerifyProduction(string folder,string nodePath){return VerifyProductionProfile(folder,nodePath,false);}
  internal static PinnedInventory VerifyProductionAutonomous(string folder,string nodePath){return VerifyProductionProfile(folder,nodePath,true);}
  static PinnedInventory VerifyProductionProfile(string folder,string nodePath,bool autonomous){
   Need(ProductSignerPins.Length>0&&RuntimeSignerPins.Length>0,"no approved release or runtime signer; production disabled");
   string root=Path.GetFullPath(folder);
   Need(String.Equals(Path.GetFullPath(nodePath),Path.Combine(root,"runtime","node.exe"),StringComparison.OrdinalIgnoreCase),"runtime not packaged");
   var metadata=PinnedReleaseMetadata.Open(root,true);
   try{
    byte[] body=metadata.ManifestBytes(),proof=metadata.SignatureBytes();
    var entries=autonomous?ParseAutonomous(body):Parse(body,Required);string manifestSigner=VerifyDetachedManifest(body,proof,ProductSignerPins);
    var inventory=VerifyInventoryHeld(root,entries,true,metadata,autonomous);metadata=null;
    try{string runtimeSigner=null;foreach(var x in new[]{"bin/CaptureHost.exe","bin/OrcaLive.exe","runtime/node.exe"}){
      string actual=VerifyAuthenticode(Path.Combine(root,x.Replace('/','\\')),inventory.Get(x),x=="runtime/node.exe"?RuntimeSignerPins:new[]{manifestSigner});
      if(x=="runtime/node.exe")runtimeSigner=actual;
      else Need(actual==manifestSigner,"product image signer differs from manifest");
     }
     inventory.SealVerifiedIdentity(manifestSigner,runtimeSigner);return inventory;
    }catch{inventory.Dispose();throw;}
   }finally{if(metadata!=null)metadata.Dispose();}
  }
 }
 // Formal unique trusted-host registry for OrcaLive. No stock build populates
 // this registry by default; an authenticated host ceremony must register the
 // exact package root, signer pins, and explicit video/control grants.
 sealed class TrustedHostRegistration {
  internal readonly string PackageRoot,HostFingerprint,ProductSignerPin,RuntimeSignerPin;
  internal readonly bool VideoTransportAuthorized,ControlAuthorized;
  internal TrustedHostRegistration(string packageRoot,string hostFingerprint,string productSignerPin,string runtimeSignerPin,bool videoTransportAuthorized,bool controlAuthorized){
   if(String.IsNullOrEmpty(packageRoot)||!ReleaseVerification.IsSHA256(hostFingerprint)||
      !ReleaseVerification.IsSHA256(productSignerPin)||!ReleaseVerification.IsSHA256(runtimeSignerPin))
    throw new InvalidDataException("invalid trusted host registration");
   PackageRoot=Path.GetFullPath(packageRoot).TrimEnd('\\');
   HostFingerprint=hostFingerprint;
   ProductSignerPin=productSignerPin;
   RuntimeSignerPin=runtimeSignerPin;
   VideoTransportAuthorized=videoTransportAuthorized;
   ControlAuthorized=controlAuthorized;
  }
 }
 static class TrustedHostRegistry {
  static readonly object Gate=new object();
  static TrustedHostRegistration current;
  internal static void Register(TrustedHostRegistration registration){
   if(registration==null)throw new ArgumentNullException("registration");
   lock(Gate){
    if(current!=null&&!String.Equals(current.HostFingerprint,registration.HostFingerprint,StringComparison.Ordinal))
     throw new InvalidOperationException("conflicting trusted host already registered");
    current=registration;
   }
  }
  internal static void Revoke(){lock(Gate){current=null;}}
  internal static TrustedHostRegistration RequireVerifiedHost(string package,VerifiedReleaseIdentity identity){
   if(identity==null)throw new InvalidOperationException("verified release identity unavailable");
   string canonical=Path.GetFullPath(package).TrimEnd('\\');
   if(!String.Equals(canonical,identity.PackageRoot,StringComparison.OrdinalIgnoreCase))
    throw new InvalidOperationException("verified release identity package mismatch");
   TrustedHostRegistration enrolled;
   lock(Gate){enrolled=current;}
   if(enrolled==null)
    throw new InvalidOperationException("unique authenticated production host enrollment unavailable");
   if(!String.Equals(enrolled.PackageRoot,canonical,StringComparison.OrdinalIgnoreCase)||
      !String.Equals(enrolled.ProductSignerPin,identity.ProductSignerPin,StringComparison.Ordinal)||
      !String.Equals(enrolled.RuntimeSignerPin,identity.RuntimeSignerPin,StringComparison.Ordinal))
    throw new InvalidOperationException("trusted host registration does not match verified release identity");
   return enrolled;
  }
  internal static TrustedHostRegistration RequireCapabilities(VerifiedReleaseIdentity identity,bool requireVideo,bool requireControl){
   var enrolled=RequireVerifiedHost(identity.PackageRoot,identity);
   if(requireVideo&&!enrolled.VideoTransportAuthorized)
    throw new InvalidOperationException("video transport not authorized for registered host");
   if(requireControl&&!enrolled.ControlAuthorized)
    throw new InvalidOperationException("control channel not authorized for registered host");
   return enrolled;
  }
 }
}

