import {execFileSync,execSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,cpSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'

const dir=resolve(process.argv[2]||join(import.meta.dirname,'..','work'))
mkdirSync(dir,{recursive:true})
const cwd=mkdtempSync(join(dir,'mobile-build-'))
const allowed=['admin/admin.js','admin/index.html','admin/style.css','icon.svg','relay_hosts','package.json','package-lock.json',
  'start.mjs','queue.mjs','server.mjs','notify.mjs','Open.cmd','open.mjs','README.md',
  ...['index.html','app.webmanifest','ui.js','style.css','ocean.svg','sw.js','icon-180.png','icon-192.png','icon-512.png'].map(f=>'public/'+f)]
for(const name of allowed)cpSync(join(import.meta.dirname,name),join(cwd,name))
execSync('npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline',{cwd,windowsHide:true,stdio:'inherit'})
const target=join(dir,'Orca-Mobile-2.0.0-Windows.zip')
execFileSync('tar.exe',['-a','-cf',target,'.'],{cwd,windowsHide:true})
console.log(target,createHash('sha256').update(readFileSync(target)).digest('hex'))
