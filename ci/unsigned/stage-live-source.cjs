'use strict';
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process'),c=require('node:crypto'),assert=require('node:assert/strict');
const [source,dest]=process.argv.slice(2).map(x=>p.resolve(x));assert(!fs.existsSync(dest),'fresh live build root required');assert(!dest.toLowerCase().startsWith(source.toLowerCase()+p.sep),'compile outside the source checkout');
const git=(...a)=>cp.execFileSync('git',['--no-optional-locks','-C',source,...a],{maxBuffer:32<<20});assert.equal(git('rev-parse','HEAD').toString().trim(),'711b4d016571859f3cd2be917de1c17c7b63e60b');
const paths=git('ls-tree','-r','-z','--name-only','HEAD','--','live').toString().split('\0').filter(Boolean);let count=0;
for(const n of paths){assert(/^live\//.test(n)&&!n.split('/').includes('..'));const rel=n.slice(5);
 if(/^(?:contract\/(?:core\/)?dist|bin|evidence|work)\//.test(rel))continue; // fresh owned binaries and generated code only
 const f=p.join(source,n),to=p.join(dest,rel);assert(fs.lstatSync(f).isFile());const b=fs.readFileSync(f),oid=c.createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
 assert.equal(oid,git('rev-parse','HEAD:'+n).toString().trim(),'tracked live source byte drift '+n);fs.mkdirSync(p.dirname(to),{recursive:true});fs.writeFileSync(to,b,{flag:'wx'});count++;
}
console.log('Verified/copied '+count+' tracked Live inputs into private clean compiler root; checked-in compiled outputs excluded');
