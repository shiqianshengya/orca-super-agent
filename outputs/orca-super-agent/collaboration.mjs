export function dependencyProposal(report) {
  const value = report.collaboration;
  if (typeof report.question === 'string' && report.question.trim()) return null;
  if (report.outcome !== 'blocked' || !value || typeof value.taskId !== 'string' ||
      !/^A-\d+\.\d+$/i.test(value.taskId) || typeof value.reason !== 'string' || !value.reason.trim()) return null;
  return { taskId: value.taskId.toUpperCase(), reason: value.reason.trim().slice(0, 500) };
}

export function siblings(store, task) {
  if (!task.parentId) return [];
  return store.get(task.parentId).childIds.filter((id) => id !== task.id).map((id) => store.get(id));
}

// The same reverse closure drives rework and cycle rejection, including out-of-order legacy plans.
export function dependents(children, roots) {
  const affected = new Set(roots);
  for (const id of affected) {
    for (const child of children) if (child.dependencies?.includes(id)) affected.add(child.id);
  }
  return affected;
}

// The controller calls this within the transaction that saves the current Worker report.
export function applyDependency(store, task, proposal) {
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
    task.dependencies = [...(task.dependencies ?? []), target.id];
    task.retryPhase = task.phase;
    task.state = 'queued';
    task.detail = `已登记协作依赖 ${target.id}，沿用当前版本与验收条件。`;
  }
  store.event(task.id, rejection ? 'dependency_rejected' : 'dependency_added', {
    ...proposal, version: task.version, attempt: task.attempt, ...(rejection && { rejection }),
  });
}
