export function dependencyProposal(report) {
    const value = report.collaboration;
    if (typeof report.question === 'string' && report.question.trim())
        return null;
    if (report.outcome === 'blocked' && typeof value?.criterionId === 'string' && /^C[1-6]$/.test(value.criterionId) &&
        typeof value.reason === 'string' && value.reason.trim())
        return { criterionId: value.criterionId, reason: value.reason.trim().slice(0, 500) };
    if (report.outcome !== 'blocked' || !value || typeof value.taskId !== 'string' ||
        !/^A-\d+\.\d+$/i.test(value.taskId) || typeof value.reason !== 'string' || !value.reason.trim())
        return null;
    return { taskId: value.taskId.toUpperCase(), reason: value.reason.trim().slice(0, 500) };
}
export function siblings(store, task) {
    if (!task.parentId)
        return [];
    return store.get(task.parentId).childIds.filter((id) => id !== task.id).map((id) => store.get(id));
}
// The same reverse closure drives rework and cycle rejection, including out-of-order legacy plans.
export function dependents(children, roots) {
    const affected = new Set(roots);
    for (const id of affected) {
        for (const child of children)
            if (child.dependencies?.includes(id))
                affected.add(child.id);
    }
    return affected;
}
// The controller calls this within the transaction that saves the current Worker report.
export function applyDependency(store, task, proposal, settings) {
    const parent = (task.parentId && store.get(task.parentId));
    const revisions = parent?.replans ?? 0;
    const reject = (detail) => {
        task.state = 'needs_input';
        task.detail = detail;
        store.event(task.id, 'dependency_rejected', { ...proposal, rejection: detail });
    };
    if (settings?.enabled && revisions >= 2)
        return reject('自动调整已达两轮，请核对阻塞原因。');
    if (proposal.criterionId) {
        const check = task.acceptance?.find(item => item.id === proposal.criterionId);
        if (!settings?.enabled || !parent || parent.cancelRequested || !check || task.assists ||
            parent.childIds.length >= 6 || parent.childIds.some(id => {
            const child = store.get(id);
            return child.assists === task.id && child.criterion === check.id;
        }))
            return reject('无法在原范围内增加只读协作任务。');
        const id = parent.id + '.' + (parent.childIds.length + 1);
        if (store.find(id))
            return reject('子任务编号已占用。');
        // No free-form Worker text becomes authority or an executable instruction.
        store.insertTask('只读取证，核对原条件 ' + check.text, true, { id, group: {
                assists: task.id, criterion: check.id, parentId: parent.id, constraints: task.constraints,
                intensity: task.intensity, acceptance: [check], dependencies: [...task.dependencies]
            } });
        parent.childIds.push(id);
        store.put(parent, 'team_extended', { id, source: task.id, criterion: check.id });
        proposal = { ...proposal, taskId: id };
    }
    const peers = siblings(store, task);
    const target = peers.find((child) => child.id === proposal.taskId);
    let rejection;
    if (!target)
        rejection = '请求的前置任务不属于当前任务组。';
    else if (target.cancelRequested || target.state === 'cancelled')
        rejection = '请求的前置任务已取消。';
    else if (task.dependencies?.includes(target.id))
        rejection = '此前已登记该依赖，请核对已有成果。';
    else if (dependents(peers, [task.id]).has(target.id))
        rejection = '该依赖会造成循环等待。';
    if (rejection) {
        task.state = 'needs_input';
        task.detail = `协作请求未通过。${rejection}`;
    }
    else {
        if (parent && settings?.enabled) {
            parent.replans = revisions + 1;
            store.put(parent, 'team_replanned', { revision: parent.replans, task: task.id, dependency: target.id });
        }
        task.dependencies = [...(task.dependencies ?? []), target.id];
        task.retryPhase = task.phase;
        task.state = 'queued';
        task.detail = `已登记协作依赖 ${target.id}，沿用当前版本与验收条件。`;
    }
    store.event(task.id, rejection ? 'dependency_rejected' : 'dependency_added', {
        ...proposal, version: task.version, attempt: task.attempt, ...(rejection && { rejection }),
    });
}
