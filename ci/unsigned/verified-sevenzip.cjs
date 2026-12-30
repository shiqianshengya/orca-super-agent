'use strict';
// Fixed upstream standalone 7zr for Windows editions whose inbox libarchive lacks LZMA.
// 7zr is upstream SHA-pinned, not Authenticode-signed. Never execute files extracted from archives.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),a=require('node:assert/strict'),z=require('node:zlib');
const pin='62eaefc9b69b9e9946438f552ba465521988c10611ed5e703e6bbb15747f2beb';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function tool(){
  const f=p.resolve(process.env.PROOF_SEVENZIP||'missing-pinned-7zr.exe');
  a(fs.lstatSync(f).isFile()&&!fs.lstatSync(f).isSymbolicLink(),'must be a real standalone 7zr file');
  a.equal(fs.statSync(f).size,601600,'fixed standalone 7zr length');a.equal(sha(fs.readFileSync(f)),pin,'standalone 7zr executable hash');return f;
}
function safe(raw){
 a(typeof raw==='string'&&raw.length>0&&raw.length<=1024&&!/[\x00-\x1f\x7f<>:"|?*]/.test(raw),'unsafe archive member character');
 const parts=raw.replace(/\\/g,'/').split('/');
 for(const name of parts){
  a(name&&name!=='.'&&name!=='..'&&!/[. ]$/.test(name),'unsafe member path component');
  a(!/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name),'Windows device name is not an archive file');
 }
 return parts.join('/');
}
const fold=n=>n.normalize('NFC').toLocaleLowerCase('en-US');
function parseListing(stdout){
 const lines=stdout.split(/\r?\n/);
 const start=lines.indexOf('----------');a(start>=0&&lines.lastIndexOf('----------')===start,'expected one technical listing separator');
 const body=lines.slice(start+1).join('\n').replace(/^\n+|\n+$/g,'');a(body.length>0,'empty 7z inventory');
 const records=new Map(),caseNames=new Set();
 for(const block of body.split(/\n\n+/)){
  const fields=Object.create(null);
  for(const line of block.split('\n')){
   const m=/^([A-Za-z][A-Za-z ]*) = (.*)$/.exec(line);a(m,'unexpected technical-listing line');a(!(m[1] in fields),'duplicate listing field');fields[m[1]]=m[2];
  }
  a(typeof fields.Path==='string'&&typeof fields.Size==='string'&&typeof fields.Attributes==='string'&&fields.Encrypted==='-','missing or encrypted listing member');
  a(/^(0|[1-9][0-9]*)$/.test(fields.Size)&&Number.isSafeInteger(Number(fields.Size)),'unsupported entry size');
  a(fields.Attributes==='A'||fields.Attributes==='D','unsupported attributes, possible link/reparse member');
  const directory=fields.Attributes==='D';a(!directory||fields.Size==='0','unexpected directory byte length');
  const name=safe(fields.Path),key=fold(name);a(!caseNames.has(key),'duplicate/case-alias archive path');caseNames.add(key);
  records.set(name,{name,raw:fields.Path,bytes:Number(fields.Size),directory});
 }
 const filesFold=new Set([...records.values()].filter(r=>!r.directory).map(r=>fold(r.name)));
 for(const r of records.values()){
  const parts=r.name.split('/');parts.pop();
  while(parts.length){a(!filesFold.has(fold(parts.join('/'))),'file member aliases a directory');parts.pop();}
 }
 return records;
}
function list(archive){
 const res=cp.spawnSync(tool(),['l','-slt','-sccUTF-8',archive],{encoding:'utf8',windowsHide:true,maxBuffer:48<<20,timeout:300000});
 if(res.error)throw res.error;
 if(res.status!==0)return null;
 return parseListing(res.stdout);
}
function verifyTree(root,entries){
 const expected=new Map(entries.filter(e=>!e.directory).map(e=>[e.name,e]));
 const dirs=new Set(entries.filter(e=>e.directory).map(e=>e.name));
 for(const r of entries){const parts=r.name.split('/');parts.pop();while(parts.length){dirs.add(parts.join('/'));parts.pop()}}
 const seen=new Set();
 function walk(dir){
  for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
   const file=p.join(dir,ent.name),st=fs.lstatSync(file);
   a(!st.isSymbolicLink()&&!ent.isSymbolicLink(),'extraction contains link');
   const name=safe(p.relative(root,file).split(p.sep).join('/'));
   if(ent.isDirectory()){a(dirs.has(name),'unexpected extracted directory '+name);walk(file);continue}
   const rec=expected.get(name);a(rec&&st.isFile()&&!seen.has(name),'unexpected or duplicate extracted file '+name);a.equal(st.size,rec.bytes,'extracted length differs '+name);seen.add(name);
  }
 }
 walk(root);a.equal(seen.size,expected.size,'extracted member inventory incomplete');return seen;
}
function extract(archive,dest,records,selected=null){
 a(records instanceof Map&&records.size>0);
 a(fs.lstatSync(dest).isDirectory()&&!fs.lstatSync(dest).isSymbolicLink()&&fs.readdirSync(dest).length===0,'fresh real destination required');
 const list=selected===null?[...records.values()]:selected.map(name=>{const n=safe(name),e=records.get(n);a(e&&!e.directory,'missing selected regular member '+n);return e});
 a(new Set(list.map(x=>x.name)).size===list.length,'duplicate selection');
 const args=['x','-y','-bd','-bso0','-bsp0','-spd','-sccUTF-8','-o'+dest,archive];
 if(selected!==null)args.push('--',...list.map(x=>x.raw));
 cp.execFileSync(tool(),args,{stdio:'inherit',windowsHide:true,timeout:600000});
 return verifyTree(dest,list);
}
function valid7z(raw,at){
 if(at<0||at+32>raw.length)return null;
 if(z.crc32(raw.subarray(at+12,at+32))!==raw.readUInt32LE(at+8))return null;
 const next=BigInt(at+32)+raw.readBigUInt64LE(at+12),end=next+raw.readBigUInt64LE(at+20);
 if(end>BigInt(raw.length)||end<=next)return null;
 if(z.crc32(raw.subarray(Number(next),Number(end)))!==raw.readUInt32LE(at+28))return null;
 return Number(end);
}
module.exports={parseListing,safe,list,extract,verifyTree,valid7z,pin};
