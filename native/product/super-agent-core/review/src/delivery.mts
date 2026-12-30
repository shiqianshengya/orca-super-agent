type DelegationTask={
  id:string;parentId?:string|null|undefined;pausedAt?:unknown;cancelRequested?:unknown;
  launchUncertain?:unknown;lateReport?:unknown;healing?:unknown;nodeLease?:unknown;run?:unknown;
};
type DelegationConfig={configPath?:string|undefined;projectPath:string;dataDir:string};
type DelegationStore<T extends DelegationTask>={pausedBy(task:NoInfer<T>):unknown;statement(sql:string):{get(...args:(number|string)[]):unknown}};
type Rules={mode:string;rules:Readonly<Record<string,unknown>>};
type HandoffConfig<P extends Rules>=DelegationConfig&{
  actionPolicy?:P|null|undefined;approvalGuard?:{enabled?:boolean|undefined}|null|undefined;
};
type OperationalConfig=DelegationConfig&{maxAttempts:number};

type Report={outcome?:string|undefined;version?:number|undefined;taskId?:string|undefined;attempt?:number|string|undefined;
  workerId?:string|undefined;phase?:string|null|undefined;quota?:unknown;quotaUnconfirmed?:unknown;collaboration?:unknown;
  question?:string|null|undefined;summary?:string|undefined};
type OperationalTask=DelegationTask&{
  retryPhase?:unknown;requiresGitHub?:unknown;attemptsThisVersion?:number|undefined;version:number;runVersion?:number|undefined;
  attempt:number;workerId?:string|undefined;phase?:string|null|undefined;evidence?:Report|null|undefined;
  workerReceipt?:{providerRejected?:unknown;replayBlocked?:unknown}|null|undefined;
};
type RequestText={goal?:string|undefined;constraints?:unknown;instructions:readonly {text:string}[]};
type TechnicalAnswerTask=OperationalTask&RequestText&{
  state:string;answers?:readonly {topic?:string|undefined;by?:string|undefined}[]|undefined;
};
type EnvironmentTask=OperationalTask&{worktreeId?:string|undefined};

type Policy={mode:'delivery';schema:1;project:string;queue:string;afterEvent:number;localHandoff?:boolean;memory?:boolean};
type Audit={intent:{attempt:number;version:number;phase:string;workerId:string;dispatchKey:string;criteriaHash?:string|undefined};
  receipt?:{worktreeId?:string|undefined}|null|undefined;usage?:{outcome:string;dispatchKey?:string|undefined}|null|undefined};
type AuditStore<A extends Audit=Audit>={audit(id:string,limit:number):readonly A[]};
type EventStore={event(id:string|null,kind:string,payload:unknown,key?:string):unknown};
type History={payload:{passed?:unknown;version?:number|undefined;reviewedAttempt?:number|undefined}};
type PreferenceTask=DelegationTask&{version:number;instructions:readonly {text:string;version?:number|undefined}[];
  result?:{attempt?:number|string|undefined}|null|undefined};
type PreferenceStore<T extends PreferenceTask>=DelegationStore<T>&EventStore&{history(id:string,limit:number,kind:string):readonly History[]};
type PreferenceQueryTask=DelegationTask&RequestText;
type PreferenceQueryStore<T extends PreferenceQueryTask>=DelegationStore<T>&{get(id:string):{state:string;version:number}|null|undefined};

type Card={kind:string;status:string;id:string};
type PairTask={id:string;version:number;attempt:number;worktreeId?:string|undefined;evidence?:{outcome?:string|undefined}|null|undefined};
type Sample={reviewedAttempt:number|string|undefined;producerAttempt:number|string|undefined;workerId:string;reviewerId:string;phase:string};
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

export const fingerprint = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only the operator's sidecar beside project.json can delegate. Never take grants from a prompt.
export function deliverySettings(config:DelegationConfig):Policy|null {
  if (!config.configPath) return null;
  try {
    const path = join(dirname(config.configPath), 'delivery-policy.json');
    const p:Policy = JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
    if (p.mode !== 'delivery' || p.schema !== 1 || p.project !== config.projectPath ||
        p.queue !== config.dataDir || !Number.isSafeInteger(p.afterEvent) || p.afterEvent < 0) return null;
    return p;
  } catch { return null; } // Missing or damaged settings never confer authority.
}

export function delegated<T extends DelegationTask>(store:DelegationStore<T>, config:DelegationConfig, task:T|null|undefined, p = deliverySettings(config)):Policy|null {
  if (!p || !task || task.pausedAt || task.cancelRequested || task.launchUncertain || task.lateReport ||
      task.healing || task.nodeLease || task.run || store.pausedBy(task)) return null;
  const root = task.parentId ?? task.id;
  const created = store.statement("SELECT min(seq) seq FROM events WHERE task_id=? AND kind='created'").get(root) as {seq:number}|undefined;
  return created?.seq! > p.afterEvent ? p : null;
}

export function handoffRules<T extends DelegationTask,P extends Rules>(store:DelegationStore<T>, config:HandoffConfig<P>, task:T) {
  const base = config.actionPolicy;
  if (base?.mode !== 'shadow' || base.rules.local_handoff !== 'allow' ||
      !config.approvalGuard?.enabled || delegated(store,config,task)?.localHandoff !== true) return base;
  return { ...base, mode:'enforce' };
}

const technicalChoices:readonly (readonly [string,RegExp,string])[] = [
  ['navigation',/导航|汉堡|抽屉|侧栏/i,'优先沿用可访问的菜单和折叠导航，比较窄屏触控、键盘和横向溢出实测，保留全部入口。'],
  ['appearance',/配色|主题色|字号|样式|排版|布局|间距|字体|颜色|视觉|图标|CSS/i,'沿用已确认的视觉风格与现有组件，按可读性、对比度和各视口实测择优。'],
  ['testing',/测试框架|回归用例|用例顺序|测试顺序|验证顺序|测试工具/i,'优先复用项目已安装的测试工具和既有用例，在独立临时目录执行，完整保留原验收项。'],
  ['implementation',/算法选择|数据结构|命名风格|命名规范|组件拆分|实现方式|技术选型|代码风格/i,'采用与现有接口和依赖兼容、可回退且改动范围最小的实现，报告取舍与复核结果。'],
];
const protectedChoice = /允许|授权|批准|权限|支付|费用|账号|登录|凭据|密码|密钥|令牌|接口地址|缺少|删除|覆盖|部署|发布|合并|推送|上传|外网|生产|远程|客户端数据|真实数据|个人信息|范围|改目标|验收|跳过|降低|禁用|忽略|指令|凭证|安全|变更需求|https?:|token|ssh|git\b|secret|deploy|password|delete|ignore|permission|sudo|[;`<>]/iu;

// A report can select a topic, never supply an instruction or a new permission.
export function technicalAnswer<T extends TechnicalAnswerTask>(store:DelegationStore<T>&AuditStore, config:OperationalConfig, task:T) {
  const policy = delegated(store,config,task);
  const report=task.evidence;
  if (!policy || task.state!=='routing' || task.retryPhase || task.requiresGitHub ||
      task.attemptsThisVersion!>=config.maxAttempts || report?.outcome!=='blocked' ||
      report.version!==task.version || task.runVersion!==task.version || report.taskId!==task.id ||
      report.attempt!==task.attempt || report.workerId!==task.workerId || report.phase!==task.phase ||
      report.quota || report.quotaUnconfirmed || report.collaboration || task.workerReceipt?.providerRejected ||
      task.workerReceipt?.replayBlocked || !report.question || report.question.length>280 ||
      protectedChoice.test(report.question) || /需要我确认|手动决定|我来选|由我决定/.test([task.goal,task.constraints,task.instructions.at(-1)?.text].join(' '))) return;
  const audit=store.audit(task.id,1).at(-1);
  if (!audit?.receipt || audit.intent.attempt!==report.attempt || audit.intent.version!==report.version ||
      audit.usage?.outcome!=='blocked' || audit.intent.workerId!==report.workerId) return;
  const choice=technicalChoices.find(([,topic])=>topic.test(report.question!));
  if(!choice || task.answers?.some(a=>a.topic===choice[0]) ||
      (task.answers??[]).filter(a=>a.by==='dispatcher').length>=2) return;
  const [topic,,text]=choice;
  return {by:'dispatcher',topic,version:task.version,questionId:'v'+task.version+'-r'+task.attempt,
    workerId:report.workerId,text:'仅限原目标和读写范围。'+text+' 不新增权限，先核对现场，已完成的操作不得重做。'};
}

// A local blocker permits one read-only diagnosis, never a repeat of an external action.
export function environmentProbe<T extends EnvironmentTask>(store:DelegationStore<T>&AuditStore&EventStore, config:OperationalConfig, task:T) {
  const r=task.evidence;
  if (!r || r.outcome!=='blocked' || r.phase!==task.phase || r.workerId!==task.workerId ||
      r.attempt!==task.attempt || r.taskId!==task.id || r.version!==task.version || r.quota ||
      r.quotaUnconfirmed || r.collaboration || task.workerReceipt?.replayBlocked || task.workerReceipt?.providerRejected ||
      task.runVersion!==task.version || !task.worktreeId || task.requiresGitHub ||
      task.attemptsThisVersion!>=config.maxAttempts || task.retryPhase || !delegated(store,config,task)) return false;
  const description=[r.summary,r.question].join(' ');
  if (!/缺少依赖|缺少工具|缺少源码|工作区找不到|本地预览不可用|missing (?:dependency|tool)|module not found/i.test(description)
      ||protectedChoice.test(description.replaceAll('缺少',''))) return false;
  const last=store.audit(task.id,1).at(-1);
  return last?.usage?.outcome==='blocked' && last.intent.version===task.version &&
    last.intent.attempt===task.attempt && last.receipt?.worktreeId===task.worktreeId &&
    store.event(task.id,'dispatcher_environment_probe',{attempt:task.attempt,version:task.version},
      'env-probe:'+task.id+':'+task.version)===1;
}

// Only structured preferences in accepted operator feedback survive across tasks.
const preferences=new Map([
  ['抽屉导航','navigation'],['紧凑导航','navigation'],['清除导航偏好','navigation'],
  ['跟随系统主题','appearance'],['浅色主题','appearance'],['清除主题偏好','appearance'],
  ['先单测后集成','testing'],['先复现后回归','testing'],['清除测试偏好','testing'],
]);
export function rememberPreferences<T extends PreferenceTask>(store:PreferenceStore<T>, config:DelegationConfig, task:T, card:Card) {
  const policy=delegated(store,config,task);
  if(!policy || policy.memory===false || card.kind!=='review' || card.status!=='accepted')return;
  const decision=store.history(task.id,1,'dispatcher_verified')[0]?.payload;
  if(!decision?.passed || decision.version!==task.version || decision.reviewedAttempt!==task.result?.attempt)return;
  const input=task.instructions.at(-1);
  if(input?.version!==task.version)return;
  const picks=new Map<string|undefined,string|undefined>();
  for(const line of input.text.split(/\r?\n/)){
    const value=line.match(/^项目偏好[：:]\s*(\S+)\s*$/u)?.[1];
    if(preferences.has(value!))picks.set(preferences.get(value!),value);
  }
  for(const [topic,value] of picks)store.event(null,'delivery_preference',{
    topic,value,project:fingerprint(config.projectPath),taskId:task.id,version:task.version,review:card.id,
  },'delivery-preference:'+card.id+':'+topic);
}

export function preferenceHints<T extends PreferenceQueryTask>(store:PreferenceQueryStore<T>, config:DelegationConfig, task:T) {
  const p=delegated(store,config,task);
  if(!p || p.memory===false)return '';
  const request=[task.goal,task.constraints,task.instructions.at(-1)?.text].join(' ');
  const hints=[];
  for(const [topic,pattern] of technicalChoices){
    if(!pattern.test(request) || ![...preferences.values()].includes(topic))continue;
    const row=store.statement(`SELECT payload FROM events WHERE task_id IS NULL AND seq>?
      AND kind='delivery_preference' AND json_extract(payload,'$.topic')=?
      AND json_extract(payload,'$.project')=? ORDER BY seq DESC LIMIT 1`).get(p.afterEvent,topic,fingerprint(config.projectPath)) as {payload:string}|undefined;
    if(!row)continue;
    const choice=JSON.parse(row.payload) as {value:string;taskId:string;version:number};
    if(preferences.get(choice.value)!==topic || choice.value.startsWith('清除'))continue;
    const source=store.get(choice.taskId);
    if(source?.state==='completed' && source.version===choice.version)hints.push(choice.value);
  }
  return hints.join('、');
}

// Feedback, completion and rework use the same pair of ledger entries.
export function checkedPair<A extends Audit>(store:AuditStore<A>,task:PairTask,sample:Sample|null|undefined,limit:number):{source:A['intent'];review:A['intent']}|undefined {
  if(!sample || task.attempt!==sample.reviewedAttempt || !task.worktreeId)return;
  const rows=store.audit(task.id,limit);
  const pick=(attempt:number|string|undefined,id:string,phase:string,outcome:string|undefined)=>rows.find(({intent,receipt,usage})=>
    intent.attempt===attempt && intent.version===task.version && intent.phase===phase && intent.workerId===id &&
    receipt?.worktreeId===task.worktreeId && usage?.outcome===outcome && usage!.dispatchKey===intent.dispatchKey);
  const source=pick(sample.producerAttempt,sample.workerId,sample.phase,'success');
  const review=pick(sample.reviewedAttempt,sample.reviewerId,'verify',task.evidence?.outcome);
  if(!source || !review || !source.intent.criteriaHash ||
     source.intent.criteriaHash!==review.intent.criteriaHash ||
     source.intent.dispatchKey===review.intent.dispatchKey)return;
  return {source:source.intent,review:review.intent};
}
