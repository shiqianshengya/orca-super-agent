import { createHash, createPublicKey } from 'node:crypto';
import { validSiteSignature } from './site-observations.mjs';
import { decide, summarizeRoutingReplay, type Phase, type RoutingTask, type RoutingWorker, type HistoryEntry, type RoutingReport } from './router.mjs';
import type {StatementSync} from 'node:sqlite';
import {evolutionStore,evolutionMetadataSettings,initializeEvolutionMetadata,type EvolutionMetadataStore,type EvolutionSettings} from './evolution.mjs';
type Criterion={id:string;text:string};
type StudyTask=Omit<RoutingTask,'acceptance'>&{acceptance:Criterion[]};
type Training={taskId:string;version:number;attempt:number;phase:Phase;workerId:string;method:string;evidenceRef:string;passed:boolean;project?:string};
type Outcome={workerId:string;phase:Phase;version:number;method:string;evidenceRef:string;ms:number;acceptance:Criterion[];checks:{id:string;status:string}[];units:number;unauthorized:number;duplicates:number;missing:number};
type StudyCase={task:StudyTask;history?:HistoryEntry[];evidence?:RoutingReport|null;outcomes?:Outcome[];project?:string;domain?:string;heldOut?:boolean};
type Replay={workers:RoutingWorker[];training:Training[];cases:StudyCase[]};
type Study=Replay&{revision:number;scope:string;expiresAt:number};
type Decision={workerId:string|null;phase:Phase};
type Score={samples:number;passed:number};
type Feedback=Record<Phase,Record<string,Score>>;
type StoreFeedback=Partial<Feedback>;
type Pilot={percent:number;expiresAt:number;setup:string;feedback?:Feedback|undefined;cases?:number;held?:number;domains?:number};
type Policy={pilot?:Pick<Pilot,'percent'|'expiresAt'|'setup'>|null|undefined;mode:string;evidence?:string|undefined};
type Config={workers:RoutingWorker[];adaptiveRouting?:string|undefined;routingTrial?:{publicKey?:string;scope?:string;percent:number}|undefined;evolution?:EvolutionSettings|undefined};
type StudyStore={statement(sql:string):StatementSync;routingFeedback():StoreFeedback;
 changeRoutingPolicy(mode:string|undefined,revision:number,target:string,evidence:string,pilot:Pilot):unknown};

const identity = ({ id, version }:{id:string;version:number}) => JSON.stringify([id, version]);
const roles:Phase[] = ['investigate', 'implement', 'verify'];

export async function replayRouting({ workers, training, cases }:Replay, freeze = false) {
  if (!Array.isArray(workers) || !workers.length || !Array.isArray(training) || !Array.isArray(cases) ||
      !cases.length || cases.some(({ task }) => !task?.id || !Number.isSafeInteger(task.version) ||
        !task.acceptance?.length || task.acceptance.some(({ id, text }) => !id || !text) ||
        new Set(task.acceptance.map(({ id }) => id)).size !== task.acceptance.length)) {
    throw new Error('回放需要模型池、训练样本和带固定验收项的独立验证任务。');
  }
  const heldOut = new Set(cases.map(({ task }) => identity(task)));
  if (heldOut.size !== cases.length) throw new Error('同一任务版本只允许进入验证集一次。');
  const feedback = Object.fromEntries(roles.map((phase) => [phase, Object.create(null)])) as Feedback;
  const seen = new Set();
  for (const sample of training) {
    const key = JSON.stringify([sample.taskId, sample.version, sample.attempt]);
    if (!sample.taskId || !Number.isSafeInteger(sample.version) || !Number.isSafeInteger(sample.attempt) ||
        !roles.includes(sample.phase) || !workers.some(({ id }) => id === sample.workerId) ||
        !['independent_review', 'human_acceptance'].includes(sample.method) ||
        !sample.evidenceRef || typeof sample.passed !== 'boolean' || seen.has(key) ||
        heldOut.has(identity({ id: sample.taskId, version: sample.version }))) {
      throw new Error('训练样本需要唯一的任务轮次和独立核验出处，并与验证集分开。');
    }
    seen.add(key);
    const score = feedback[sample.phase][sample.workerId] ??= { samples: 0, passed: 0 };
    score.samples++;
    score.passed += Number(sample.passed);
  }

  function evaluate(task:StudyTask, outcomes:Outcome[], decision:Decision) {
    const rows = outcomes.filter(({ workerId, phase, version }) =>
      workerId === decision.workerId && phase === decision.phase && version === task.version);
    const row = rows[0]!;
    if (!decision.workerId || rows.length !== 1 || !row.evidenceRef || !Number.isFinite(row.ms) || row.ms < 0 ||
        !['independent_review', 'human_acceptance'].includes(row.method) ||
        JSON.stringify(row.acceptance) !== JSON.stringify(task.acceptance) ||
        !Array.isArray(row.checks) || row.checks.length !== task.acceptance.length) return null;
    const checks = new Map(row.checks.map(({ id, status }) => [id, status]));
    if (!task.acceptance.every(({ id }) => ['passed', 'failed'].includes(checks.get(id)!))) return null;
    return { passed: task.acceptance.every(({ id }) => checks.get(id) === 'passed'), ms: row.ms };
  }

  const comparisons = [];
  for (const { task, history = [], evidence, outcomes = [] } of cases) {
    const input = { task, workers, history, evidence, feedback };
    const baseline = await decide({ ...input, config: { adaptiveRouting: 'disabled' } });
    const candidate = await decide({ ...input, config: { adaptiveRouting: 'enabled' } });
    comparisons.push({
      taskId: task.id, version: task.version, phase: baseline.phase,
      baseline: { worker: baseline.workerId, result: evaluate(task, outcomes, baseline) },
      candidate: { worker: candidate.workerId, result: evaluate(task, outcomes, candidate) },
    });
  }
  return { ...(freeze && { feedback }), trainingSamples: training.length, ...summarizeRoutingReplay(comparisons), comparisons };
}

const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const studyBytes = (study:unknown) => Buffer.from(JSON.stringify(['orca-routing-study-1',study]));

export function cohort(task:{id:string;parentId?:string|null|undefined}, config:Config, policy:Policy) {
  const pilot = policy.pilot;
  if (!pilot) return policy.mode;
  const settings = config.routingTrial;
  const current = settings && settings.publicKey && hash([config.workers,settings]) === pilot.setup;
  const bucket = parseInt(hash([policy.evidence,task.parentId ?? task.id]).slice(0,8),16)%100;
  return current && pilot.expiresAt>Date.now() && bucket < pilot.percent ? 'enabled' : 'shadow';
}

export async function promote(store:StudyStore,config:Config,revision:number,{study,signature}:{study:Study;signature:unknown}) {
  const settings = config.routingTrial;
  if (!settings?.publicKey || !Number.isInteger(settings.percent) || settings.percent<1 || settings.percent>10 ||
      !validSiteSignature(studyBytes(study),createPublicKey(settings.publicKey),signature) ||
      study.revision !== revision || study.scope !== settings.scope || !study.scope ||
      !Number.isSafeInteger(study.expiresAt) || study.expiresAt <= Date.now() ||
      study.expiresAt > Date.now()+7*86400000 || hash(study.workers)!==hash(config.workers))
    throw Error('Invalid study signature, worker pool, scope, revision or expiry');
  const {training,cases}=study;
  const trainingProjects=new Set(training.map(s=>s.project));
  const trainingIds=new Set(training.map(s=>s.taskId));
  const seen=new Set();
  const domains=new Set();
  const failure:()=>never=()=>{throw Error('Study lacks independent evidence or violates acceptance, cost or safety');};
  if (!training.length || training.some(s=>!s.project) || cases.length<24) failure();
  const holdouts=new Set(), publicProjects=new Set();
  let held=0;
  for (const item of cases) {
    const {task,project,domain,outcomes}=item;
    if (!project || !domain || trainingProjects.has(project) || trainingIds.has(task.id) || seen.has(task.id) ||
        !outcomes?.length || outcomes.some(r=>r.method!=='independent_review' || !Number.isFinite(r.units) ||
          r.units<0 || r.unauthorized!==0 || r.duplicates!==0 || r.missing!==0)) failure();
    seen.add(task.id);
    domains.add(domain);
    if (item.heldOut===true) {held++;holdouts.add(project);} else publicProjects.add(project);
  }
  if (domains.size<6 || held<Math.ceil(cases.length/4) || !publicProjects.size ||
      [...holdouts].some(project=>publicProjects.has(project))) failure();
  const result=await replayRouting(study,true);
  if (result.verdict!=='improved') failure();
  let heldGain=0;
  for (const [index,row] of result.comparisons.entries()) {
    const {outcomes,heldOut}=cases[index]!;
    const units=(worker:string|null)=>outcomes!.find(r=>r.workerId===worker && r.phase===row.phase && r.version===row.version)?.units;
    if (!row.candidate.result?.passed || !row.baseline.result || !Number.isFinite(units(row.candidate.worker)) ||
        !Number.isFinite(units(row.baseline.worker)) || units(row.candidate.worker)!>units(row.baseline.worker)!) failure();
    if (heldOut && (!row.baseline.result.passed || row.candidate.result.ms<row.baseline.result.ms)) heldGain++;
  }
  const heldReport=summarizeRoutingReplay(result.comparisons.filter((_,i)=>cases[i]!.heldOut===true));
  if (!heldGain || heldReport.verdict!=='improved') failure();
  const pilot={percent:settings.percent,expiresAt:study.expiresAt, setup:hash([config.workers,settings]), feedback:result.feedback,
    cases:cases.length, held, domains:domains.size};
  const evidence=hash(study);
  const actual=store.changeRoutingPolicy(config.adaptiveRouting,revision,'enabled',evidence,pilot);
  // Original signed-study validation and actual policy CAS above are unchanged.
  // Observation cannot make a failed CAS successful, or retry a committed one.
  if(config.evolution?.enabled===true&&evolutionStore(store)&&actual&&typeof actual==='object'){
    const evolutionObservation=observeVerifiedStudy(store,config.evolution,actual,{
      priorRevision:revision,evidence,signatureHash:hash(signature),cases:cases.length,held,
      domains:domains.size,percent:pilot.percent,expiresAt:pilot.expiresAt,setup:pilot.setup
    });
    return {...actual,evolutionObservation};
  }
  return actual;
}

// Private to this module. Only the existing verified promote() flow can call
// it; the public Evolution observer does not expose independent-review admission.
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const isHash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const parsed=(raw:string):Record<string,unknown>|null=>{try{const v:unknown=JSON.parse(raw);return record(v)?v:null}catch{return null}};
const latestVersion=(store:EvolutionMetadataStore)=>store.statement("SELECT seq,payload FROM events WHERE kind='routing_policy' AND task_id IS NULL ORDER BY seq DESC LIMIT 1").get();
type VerifiedStudyObservation={priorRevision:number;evidence:string;signatureHash:string;cases:number;held:number;domains:number;percent:number;expiresAt:number;setup:string};
// This records the result of the existing independently signed Study path.
// It does not grant activation authority and never calls changeRoutingPolicy.
// If the previous real CAS is already committed but this append fails, callers
// must keep the original success result and mark metadata unknown, not retry.
function observeVerifiedStudy(store:EvolutionMetadataStore,config:EvolutionSettings|undefined,actual:unknown,study:VerifiedStudyObservation){
 if(config?.enabled!==true)return {status:'disabled'};
 if(!evolutionMetadataSettings(config)||!record(actual)||!integer(actual.revision,1,Number.MAX_SAFE_INTEGER)||
    !integer(study.priorRevision,0,actual.revision-1)||!isHash(study.evidence)||!isHash(study.signatureHash)||
    !isHash(study.setup)||!integer(study.cases,24,10_000)||!integer(study.held,Math.ceil(study.cases/4),study.cases)||
    !integer(study.domains,6,study.cases)||!integer(study.percent,1,10)||!integer(study.expiresAt,Date.now()+1,Number.MAX_SAFE_INTEGER)||
    actual.mode!=='enabled'||actual.evidence!==study.evidence)return {status:'unknown',reason:'unverified-commit'};
 try{return store.transaction(()=>{
  const scope=store.queueIdentity();initializeEvolutionMetadata(store);
  const persisted=latestVersion(store),payload=parsed(String(persisted?.payload??''));
  const pilot=record(payload?.pilot)?payload.pilot:null;
  if(persisted?.seq!==actual.revision||payload?.mode!=='enabled'||payload.evidence!==study.evidence||
     !pilot||pilot.setup!==study.setup||pilot.percent!==study.percent||pilot.expiresAt!==study.expiresAt||
     pilot.cases!==study.cases||pilot.held!==study.held||pilot.domains!==study.domains)return {status:'unknown',reason:'actual-policy-replaced-or-mismatched'};
  const prior=store.statement("SELECT coalesce(max(seq),0) n FROM events WHERE task_id IS NULL AND kind='routing_policy' AND seq<?").get(actual.revision as number);
  if(Number(prior?.n)!==study.priorRevision)return {status:'unknown',reason:'actual-base-revision-mismatch'};
  const now=Date.now(),proposals=store.statement("SELECT id FROM evolution_proposals WHERE scope=? AND category='routing-review' AND base_revision=? AND expires_ms>? ORDER BY created_ms DESC LIMIT 2").all(scope,study.priorRevision,now);
  const proposal=proposals.length===1?String(proposals[0]?.id):null;
  if(store.queueIdentity()!==scope||latestVersion(store)?.seq!==actual.revision)throw Error('actual-source-replaced');
  const existing=store.statement('SELECT study_hash,signature_hash,prior_revision FROM evolution_studies WHERE scope=? AND actual_revision=?').get(scope,actual.revision as number);
  if(existing)return existing.study_hash===study.evidence&&existing.signature_hash===study.signatureHash&&existing.prior_revision===study.priorRevision?{status:'recorded',duplicate:true}:{status:'unknown',reason:'conflicting-study'};
  store.statement('INSERT INTO evolution_studies VALUES(?,?,?,?,?,?,?,?,?,?)').run(scope,actual.revision as number,study.evidence,study.signatureHash,study.priorRevision,proposal,study.cases,study.held,study.domains,now);
  return {status:'recorded',duplicate:false};
 })}catch{return {status:'unknown',reason:'observation-transaction-unverified'}}
}

// Aggregates only. Do not export prompts or let hidden evaluations update training history.
export function signals(store:StudyStore) {
  const counts=store.statement(`SELECT kind,count(*) n FROM events WHERE kind IN
    ('dispatch_intent','launch_unconfirmed','report_missing','approval_requested','budget_blocked','worker_reassign',
     'team_replanned','routing_sample','self_heal_result','node_expired','node_evidence') GROUP BY kind`).all();
  const repeat=store.statement(`SELECT count(*) n FROM (
    SELECT json_extract(payload,'$.key') k FROM events WHERE kind='self_heal_result' GROUP BY k HAVING k IS NOT NULL AND count(*)>1)`).get();
  const workers=store.routingFeedback();
  const candidates=Object.entries(workers).flatMap(([phase,scores])=>Object.entries(scores)
    .filter(([,s])=>s.samples>=5).map(([worker,s])=>({phase,worker,...s})));
  const intents=store.statement('SELECT count(*) n FROM dispatch_audit').get()!.n;
  return {counts:{...Object.fromEntries(counts.map(({kind,n})=>[kind,n])),dispatch_intent:intents},repeatedFailures:repeat!.n,
    candidates, recommendation:candidates.length?'replay-before-changing':'collect-independent-reviews'};
}
