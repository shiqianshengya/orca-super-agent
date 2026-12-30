import {createRequire,isBuiltin} from 'node:module'
import {createHash} from 'node:crypto'
import {readFileSync,readdirSync,lstatSync,realpathSync} from 'node:fs'
import {join,resolve,relative,isAbsolute,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const require=createRequire(import.meta.url)
const sha=b=>createHash('sha256').update(b).digest('hex')

// The declared roots below are the real existing modules to be composed by
// some future independently enrolled host. They are NOT a formal startup
// entrypoint, signed manifest, registration, data grant or model authorization.
const candidateRoots=['agent.mjs','transport/original-owned-pipe.mjs','presentation.mjs','worker-link.mjs','formal-host.mjs','windows.mjs'].sort()
const localRoots=['intake.mjs','worker-client.mjs','local-mailbox.mjs'].sort()
const buildRoots=['native-policy.cjs','handshake.cjs'].sort()

export function inspect(root,live,parser,groups={candidateRoots,localRoots,buildRoots}){
 const ts=require(parser)
 if(typeof ts.createSourceFile!=='function')throw Error('actual TypeScript AST parser unavailable')
 const base=resolve(root)
 if(realpathSync.native(base)!==base||!lstatSync(base).isDirectory())throw Error('isolated emitted root required')
 const names=readdirSync(base).filter(n=>/\.(?:mjs|cjs)$/u.test(n)).sort()
 if(live){
   const directory=join(base,'transport')
   if(!lstatSync(directory).isDirectory()||realpathSync.native(directory)!==directory)throw Error('transport must be a real directory')
   for(const file of readdirSync(directory))names.push('transport/'+file)
   names.sort()
 }
 const files=new Map(),missing=[],allBare=new Set(),dynamic=[]
 const within=p=>{const r=relative(base,p);return !!r&&!isAbsolute(r)&&!r.startsWith('..')}
 for(const name of names){
   const path=join(base,name),meta=lstatSync(path)
   if(!meta.isFile()||meta.isSymbolicLink()||realpathSync.native(path)!==path)throw Error('non-regular module '+name)
   const bytes=readFileSync(path),source=ts.createSourceFile(name,bytes.toString('utf8'),ts.ScriptTarget.ESNext,true,ts.ScriptKind.JS)
   if(source.parseDiagnostics.length)throw Error('invalid generated JavaScript '+name)
   const edges=new Set(),builtins=new Set(),bare=new Set(),loaders=new Set()
   const add=(literal,node)=>{
     if(!literal||!(ts.isStringLiteral(literal)||ts.isNoSubstitutionTemplateLiteral(literal))){
       loaders.add('dynamic import/require at '+source.getLineAndCharacterOfPosition(node.getStart(source)).line);return
     }
     const spec=literal.text
     if(isBuiltin(spec)){builtins.add(spec);return}
     if(spec.startsWith('./')||spec.startsWith('../')){
       const dep=resolve(dirname(path),spec)
       if(!within(dep)||!names.includes(relative(base,dep).replaceAll('\\','/'))){missing.push({module:name,spec});return}
       edges.add(relative(base,dep).replaceAll('\\','/'));return
     }
     if(isAbsolute(spec)||spec.startsWith('file:')||spec.startsWith('data:')||spec.startsWith('http:')||spec.startsWith('https:')){
       missing.push({module:name,spec});return
     }
     bare.add(spec);allBare.add(spec)
   }
   const walk=node=>{
     if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)){
       if(node.moduleSpecifier)add(node.moduleSpecifier,node)
     }else if(ts.isCallExpression(node)){
       const expression=node.expression
       if(expression.kind===ts.SyntaxKind.ImportKeyword||
         (ts.isIdentifier(expression)&&['require','__require','requireFromMain'].includes(expression.text))){
         add(node.arguments[0],node)
       }else if(ts.isPropertyAccessExpression(expression)&&['createRequire','dlopen'].includes(expression.name.text)){
         loaders.add(expression.name.text+' at '+source.getLineAndCharacterOfPosition(node.getStart(source)).line)
       }else if(ts.isIdentifier(expression)&&['createRequire','installSiblingRequire'].includes(expression.text)){
         loaders.add(expression.text+' at '+source.getLineAndCharacterOfPosition(node.getStart(source)).line)
       }else if(ts.isParenthesizedExpression(expression)&&/\bcreateRequire\b/u.test(expression.getText(source))){
         loaders.add('createRequire at '+source.getLineAndCharacterOfPosition(node.getStart(source)).line)
       }
     }
     ts.forEachChild(node,walk)
   }
   walk(source)
   const d=[...loaders].sort();if(d.length)dynamic.push({module:name,loaders:d})
   files.set(name,{name,bytes:bytes.length,sha256:sha(bytes),relative:[...edges].sort(),builtins:[...builtins].sort(),external:[...bare].sort(),dynamicLoaders:d})
 }
 const closure=roots=>{
   const seen=new Set(),unresolved=[],external=new Set(),dynamicHere=[]
   const visit=name=>{
     if(seen.has(name))return
     seen.add(name)
     const f=files.get(name)
     if(!f){unresolved.push(name);return}
     for(const dep of f.relative)visit(dep)
     for(const spec of f.external)external.add(spec)
     if(f.dynamicLoaders.length)dynamicHere.push({module:name,loaders:f.dynamicLoaders})
   }
   for(const name of roots)visit(name)
   return {roots,reachable:[...seen].sort(),unresolved,external:[...external].sort(),dynamic:dynamicHere}
 }
 const checked=Object.fromEntries(Object.entries(groups).map(([key,roots])=>[key,closure(roots)]))
 let formal=null
 if(live){
   const verifier=readFileSync(join(live,'src','InstallVerification.cs'),'utf8')
   const required=verifier.match(/internal static readonly string\[\] Required=\{([\s\S]*?)\};/u)
   if(!required)throw Error('observation verifier scope missing')
   const inventory=[...required[1].matchAll(/"([^"]+)"/gu)].map(m=>m[1])
   const intake=readFileSync(join(base,'intake.mjs'),'utf8')
   const channel=readFileSync(join(live,'src','AgentChannel.cs'),'utf8')
   formal={
     oldObservationInventory:inventory,
     oldInventoryContainsAgent:inventory.some(n=>n.startsWith('agent/')||names.includes(n)),
     stockIntakeOwnerMissing:/current:\s*\(\)\s*=>\s*null/u.test(intake)&&/teamAllowsComputerUse:\s*\(\)\s*=>\s*false/u.test(intake)&&/verifyEvent:\s*\(\)\s*=>\s*false/u.test(intake),
     stockProductionAgentChannelDisabled:/#else\s*\/\/ A release must bind a verified host and a current owner[^\n]*\s*return false;/u.test(channel),
     formalStartupEntrypointPresent:false,formalManifestVerified:false,qualifiedRegistrar:false,releaseAllowed:false
   }
 }
 return {parserVersion:ts.version,emittedModules:names.length,files:[...files.values()],missing,external:[...allBare].sort(),dynamic,groups:checked,formal,
   limitation:'Static literal import/require closure and known dynamic loaders only. Does not certify runtime dynamic module resolution, external dependencies, signed complete product, independent host/role grant, network permission or real receiver.'}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [root,live,parser]=process.argv.slice(2)
 if(!root||!live||!parser)throw Error('explicit emitted root, actual Live source and existing parser required')
 console.log(JSON.stringify(inspect(root,live,parser),null,2))
}