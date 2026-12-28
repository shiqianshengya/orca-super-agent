import test from 'node:test';import assert from 'node:assert/strict';import {tmpdir} from 'node:os';
import {Store} from '../../outputs/orca-super-agent/controller.mjs';
import {Approvals} from '../../outputs/orca-super-agent/approvals.mjs';
import {coordinate,computeNode} from '../../outputs/orca-super-agent/nodes.mjs';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const dir=mkdtempSync(join(tmpdir(),'s4-old-conflict-')), emit=v=>console.log(JSON.stringify(v));process.on('exit',()=>rmSync(dir,{recursive:true,force:true,maxRetries:6}));
for(const timing of ['create','approve','execute','clear'])test('S4 Git unresolved legacy card blocks target alternative at '+timing,async()=>{
 const root=join(dir,'git-alternative-'+timing),project=join(root,'project'),workspace=join(root,'workspace'),data=join(root,'queue');mkdirSync(root);mkdirSync(project);writeFileSync(join(root,'empty-git-config'),'');
 process.env.GIT_CONFIG_GLOBAL=join(root,'empty-git-config');process.env.GIT_CONFIG_SYSTEM=join(root,'empty-git-config');process.env.GIT_CONFIG_NOSYSTEM='1';process.env.GIT_TERMINAL_PROMPT='0';
 const git=(cwd,...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(project,'init','-q','-b','main');writeFileSync(join(project,'base.txt'),'base\n');git(project,'add','.');git(project,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','base');git(project,'branch','release');const target=git(project,'rev-parse','release');git(project,'worktree','add','-b','feature',workspace);writeFileSync(join(workspace,'feature.txt'),'feature\n');git(workspace,'add','.');git(workspace,'-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','feature');const source=git(workspace,'rev-parse','HEAD');
 const db=new Store(data),a=new Approvals(db,{projectPath:project,dataDir:data});try{
 const make=goal=>{const t=db.create(goal);db.change(t.id,row=>Object.assign(row,{state:'completed',worktreePath:workspace,result:{version:1,summary:'verified',verifiedCommit:source}}));return t.id};
 const oldTask=make('Old approved merge is unscoped'),newTask=make('Synthetic alternative same target');const old=await a.prepareMerge(oldTask,1,'release');let second,prepareError;
 if(['approve','execute'].includes(timing))second=await a.prepareMerge(newTask,1,'release');
 if(timing==='execute')second=a.decide(second.id,'approve');
 if(timing!=='clear')a.put({...old,scope:undefined,expiresAt:undefined,status:'approved'}); else a.decide(old.id,'reject');
 try{second??=await a.prepareMerge(newTask,1,'release');if(second.status==='pending')second=a.decide(second.id,'approve');await a.execute()}catch(e){prepareError=e.message}
 const head=git(project,'rev-parse','release'),bad=timing==='clear'?head===target:head!==target||Boolean(second&&a.get(second.id).gitClaim);emit({mode:'legacy Git alternative same target before scopeBlocked tick',expected:'new card blocked, unchanged target',actual:{old:a.get(old.id),second:second&&a.get(second.id),head,target,source,prepareError,scopeEvents:db.history(oldTask,10,'approval_scope_unconfirmed').length,appliedEvents:db.history(newTask,10,'approval_applied').length},bad});assert.equal(bad,false);if(timing==='create')assert.equal(second,undefined);if(timing==='approve')assert.equal(a.get(second.id).status,'pending');
 }finally{db.close()}
});
for(const scopedLease of [false,true])test('S4 signed result only applies to persisted lease of same scope '+scopedLease,()=>{
 const root=join(dir,'legacy-node-'+scopedLease);mkdirSync(root);const data=join(root,'queue'),replica=join(root,'replica');mkdirSync(replica);writeFileSync(join(replica,'values.csv'),'ms,value\n1,2\n');const pairDesk=generateKeyPairSync('ed25519'),pairNode=generateKeyPairSync('ed25519');
 const key=(name,pair)=>{const f=join(root,name+'.pem');writeFileSync(f,pair.privateKey.export({type:'pkcs8',format:'pem'}));return f};const trusted={desk:pairDesk.publicKey.export({type:'spki',format:'pem'}),cpu:pairNode.publicKey.export({type:'spki',format:'pem'})};const profiles={audit:{directory:replica,files:['values.csv'],baseline:'f'.repeat(40)}};
 const desk={id:'desk',keyFile:key('desk',pairDesk),trusted,profiles,queueScope:'newscope'},cpu={id:'cpu',coordinator:'desk',keyFile:key('cpu',pairNode),trusted,profiles,queueScope:'newscope'};
 const save=(n,v)=>{const f=join(root,n);writeFileSync(f,JSON.stringify(v));return f};const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
 const db=new Store(data);try{coordinate(db,desk,['heartbeat',save('beat.json',computeNode(cpu,['heartbeat']))]);const task=db.insertTask('check synthetic data',true,{group:{acceptance:[{id:'C1',text:'verify'}]}});const scoped=coordinate(db,desk,['lease',task.id,'audit']);const result=computeNode(cpu,['run',save('scoped-job.json',scoped)]);
 const legacy=structuredClone(scoped.body);if(!scopedLease)delete legacy.queueScope;db.change(task.id,row=>{row.nodeLease=legacy});
 const body={...result.body,lease:digest(legacy)},packet={body,signature:sign(null,Buffer.from(JSON.stringify(['orca-readonly-1',body])),pairNode.privateKey).toString('base64')};let accepted,error;try{accepted=coordinate(db,desk,['receive',save('signed-result.json',packet)])}catch(e){error=e.message}
 const after=db.get(task.id),bad=scopedLease?!after.nodeProof:Boolean(after.nodeProof)||!after.nodeLease;emit({mode:'scoped result against stored unscoped lease',expected:'reject legacy lease',actual:{proof:after.nodeProof,lease:after.nodeLease,accepted,error,evidenceCount:db.history(task.id,10,'node_evidence').length},bad});assert.equal(bad,false);assert.equal(db.history(task.id,10,'node_evidence').length,Number(scopedLease));
 if(scopedLease){assert.equal(after.nodeProof.queueScope,desk.queueScope);assert.equal(coordinate(db,desk,['receive',save('duplicate.json',packet)]).duplicate,true);assert.equal(db.history(task.id,10,'node_evidence').length,1)}
 else{db.change(task.id,row=>{row.nodeLease.until=0});assert.throws(()=>coordinate(db,desk,['lease',task.id,'audit']),/scope/i);assert.ok(db.get(task.id).nodeLease)}
 }finally{db.close()}
});
