// Generated runtime. Edit review/src/worker-report.mts, then run npm --prefix review run build.
const marker = /(?:^|\r?\n)SUPER_AGENT_REPORT[ \t]*(?:\r?\n|(?=\{))/g;
export type Run = Readonly<{taskId:string;version:number;attempt:number}>;
type Phase = 'investigate'|'implement'|'verify';
type Outcome = 'success'|'blocked'|'failed';
type Report = Record<string,unknown> & { taskId:string; version:number; attempt:number|string;
  summary:string; outcome:Outcome; question?:string|null|undefined };
type QuestionTask = {
  id:string; state:string; version:number; attempt:number; run?:unknown; launchUncertain?:boolean|undefined;
  lateReport?:unknown; evidence?:Record<string,unknown>&{taskId?:string|undefined;version?:number|undefined;attempt?:number|string|undefined;question?:string|null|undefined;phase?:Phase|null|undefined;summary?:string|undefined;outcome?:Outcome|undefined}|null|undefined;
  answers?:ReadonlyArray<{questionId:string}>|undefined;
};

export function hasReportMarker(text:unknown):boolean {
  return typeof text === 'string' && text.search(marker) !== -1;
}
export function taskQuestion(task:QuestionTask) {
  const r=task.evidence;
  if(task.state!=='needs_input'||task.run||task.launchUncertain||task.lateReport||
     !r||r.taskId!==task.id||r.version!==task.version||r.attempt!==task.attempt||
     typeof r.question!=='string'||!r.question.trim()||!r.phase||
     !['investigate','implement','verify'].includes(r.phase))return null;
  const id='v'+r.version+'-r'+r.attempt;
  return task.answers?.some(answer=>answer.questionId===id)?null:{id,text:r.question,phase:r.phase};
}

function record(value:unknown):value is Record<string,unknown>{
  return !!value && typeof value==='object' && !Array.isArray(value);
}
export function matchesWorkerReport(r:unknown, run:Run, legacy=false):r is Report {
  return record(r) && r.taskId===run.taskId && r.version===run.version &&
    typeof r.summary==='string' && !!r.summary.trim() &&
    (r.outcome==='success'||r.outcome==='blocked'||r.outcome==='failed') &&
    (r.question==null||typeof r.question==='string') &&
    (r.attempt===run.attempt || (legacy && r.attempt===String(run.attempt)));
}

export function parseWorkerReport(text:string, run:Run, {legacy=false,limit=20_000}:{legacy?:boolean;limit?:number}={}):Report|undefined {
  let last:RegExpExecArray|undefined;
  for(const match of text.matchAll(marker))last=match;
  if(!last)return;
  const json=text.slice(last.index+last[0].length).trim();
  if(json.length>limit)return;
  try{
    const r:unknown=JSON.parse(json);
    if(record(r)&&r.outcome==='succeeded')r.outcome='success';
    if(matchesWorkerReport(r,run,legacy))return r;
  }catch{ /* A malformed final envelope cannot fall back to an older success. */ }
}
