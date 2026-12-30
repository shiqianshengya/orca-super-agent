type Criterion={id:string;text:string};
type Proposal={criterionId?:string|undefined;taskId?:string|undefined;reason:string};
type Report={collaboration?:{criterionId?:unknown;taskId?:unknown;reason?:unknown}|null;question?:unknown;outcome?:unknown};
type DependencyTask={id:string;parentId?:string|null|undefined;childIds?:string[]|undefined;dependencies?:string[]|undefined;acceptance?:Criterion[]|undefined;replans?:number|undefined;state:string;detail?:string|undefined;cancelRequested?:unknown;assists?:string|undefined;criterion?:string|undefined;constraints?:string|undefined;intensity?:string|undefined;retryPhase?:string|null|undefined;phase?:string|null|undefined;version:number;attempt:number};
type DependencyStore<T extends DependencyTask>={get(id:string):T;find(id:string):unknown;event(id:string,kind:string,payload:unknown):unknown;insertTask(text:string,worker:boolean,options:unknown):unknown;put(task:T,kind:string,payload:unknown):unknown};
export function dependencyProposal(report:Report):Proposal|null {
  const value = report.collaboration;
  if (typeof report.question === 'string' && report.question.trim()) return null;
  if (report.outcome === 'blocked' && typeof value?.criterionId === 'string' && /^C[1-6]$/.test(value.criterionId) &&
      typeof value.reason === 'string' && value.reason.trim()) return {criterionId:value.criterionId, reason:value.reason.trim().slice(0,500)};
  if (report.outcome !== 'blocked' || !value || typeof value.taskId !== 'string' ||
      !/^A-\d+\.\d+$/i.test(value.taskId) || typeof value.reason !== 'string' || !value.reason.trim()) return null;
  return { taskId: value.taskId.toUpperCase(), reason: value.reason.trim().slice(0, 500) };
}

export function siblings<T extends {id:string;parentId?:string|null|undefined;childIds?:string[]|undefined}>(store:{get(id:string):T}, task:T):T[] {
  if (!task.parentId) return [];
  return store.get(task.parentId).childIds!.filter((id) => id !== task.id).map((id) => store.get(id));
}

// The same reverse closure drives rework and cycle rejection, including out-of-order legacy plans.
export function dependents<T extends {id:string;dependencies?:string[]|undefined}>(children:readonly T[], roots:Iterable<string>):Set<string> {
  const affected = new Set(roots);
  for (const id of affected) {
    for (const child of children) if (child.dependencies?.includes(id)) affected.add(child.id);
  }
  return affected;
}

// The controller calls this within the transaction that saves the current Worker report.
export function applyDependency<T extends DependencyTask>(store:DependencyStore<T>, task:T, proposal:Proposal, settings:{enabled?:boolean|undefined}|null|undefined) {
  const parent = (task.parentId && store.get(task.parentId)) as T|null|undefined;
  const revisions = parent?.replans ?? 0;
  const reject = (detail:string) => {
    task.state = 'needs_input';
    task.detail = detail;
    store.event(task.id,'dependency_rejected',{...proposal,rejection:detail});
  };
  if (settings?.enabled && revisions >= 2) return reject('自动调整已达两轮，请核对阻塞原因。');
  if (proposal.criterionId) {
    const check = task.acceptance?.find(item => item.id === proposal.criterionId);
    if (!settings?.enabled || !parent || parent.cancelRequested || !check || task.assists ||
        parent.childIds!.length >= 6 || parent.childIds!.some(id => {
          const child = store.get(id);
          return child.assists === task.id && child.criterion === check.id;
        })) return reject('无法在原范围内增加只读协作任务。');
    const id = parent.id + '.' + (parent.childIds!.length + 1);
    if (store.find(id)) return reject('子任务编号已占用。');
    // No free-form Worker text becomes authority or an executable instruction.
    store.insertTask('只读取证，核对原条件 ' + check.text, true, {id,group:{
      assists:task.id, criterion:check.id, parentId:parent.id, constraints:task.constraints,
      intensity:task.intensity, acceptance:[check], dependencies:[...task.dependencies!]
    }});
    parent.childIds!.push(id);
    store.put(parent,'team_extended',{id,source:task.id,criterion:check.id});
    proposal = {...proposal,taskId:id};
  }
  const peers = siblings(store, task);
  const target = peers.find((child) => child.id === proposal.taskId);
  let rejection;
  if (!target) rejection = '请求的前置任务不属于当前任务组。';
  else if (target.cancelRequested || target.state === 'cancelled') rejection = '请求的前置任务已取消。';
  else if (task.dependencies?.includes(target.id)) rejection = '此前已登记该依赖，请核对已有成果。';
  else if (dependents(peers, [task.id]).has(target.id)) rejection = '该依赖会造成循环等待。';
  if (rejection) {
    task.state = 'needs_input';
    task.detail = `协作请求未通过。${rejection}`;
  } else {
    if (parent && settings?.enabled) {
      parent.replans = revisions + 1;
      store.put(parent,'team_replanned',{revision:parent.replans,task:task.id,dependency:target!.id});
    }
    task.dependencies = [...(task.dependencies ?? []), target!.id];
    task.retryPhase = task.phase;
    task.state = 'queued';
    task.detail = `已登记协作依赖 ${target!.id}，沿用当前版本与验收条件。`;
  }
  store.event(task.id, rejection ? 'dependency_rejected' : 'dependency_added', {
    ...proposal, version: task.version, attempt: task.attempt, ...(rejection && { rejection }),
  });
}
