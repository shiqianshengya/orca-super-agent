import { createHash } from 'node:crypto';
import { controllerAlive, stateIn, activeStates, taskState } from './controller-read.mjs';
import { fact, acceptsPlan, sameVersion, hasStartedDependent, revise, pendingQuota } from './controller-state.mjs';
import { initializeStore, unplannedRoots, readPendingEffects, queueIdentity, transaction, verifyScope, find, get, pausedBy, pendingReceiverOperations, coordinatorCheckpoint, coordinatorRecovery, setCoordinatorRecovery, queryTasks, list, candidates, dispatchCandidates, observationCandidates, activeRuns, watchSettled, put, event, audit, history, routingFeedback, readTask, now } from './controller-persistence.mjs';
import * as ledger from './sqlite-dispatch.mjs';
import { providerUsage } from './quota.mjs';
import { parseTaskPlan, inferTaskPlan, independentChecks } from './task-plan.mjs';
import { taskQuestion } from './worker-report.mjs';
import { siblings, dependents } from './collaboration.mjs';
const endStates = ['completed', 'cancelled'];
const planFor = (goal) => parseTaskPlan(goal) ?? inferTaskPlan(goal);
export class Store {
    #statements = new Map();
    statement(sql) {
        let statement = this.#statements.get(sql);
        if (!statement) {
            statement = this.db.prepare(sql);
            this.#statements.set(sql, statement);
        }
        return statement;
    }
    static async using(config, run) {
        const store = new Store(config.dataDir);
        try {
            store.verifyScope(config.projectPath, config.mode);
            return await run(store);
        }
        finally {
            store.close();
        }
    }
    // Read the existing ledger without ever opening a writable handle,
    // initializing a queue, replaying a task or executing an adapter.
    static readPendingEffects(config) { return readPendingEffects(config, reader => Store.prototype.queueIdentity.call(reader)); }
    static openExistingMobile(config, verifyBinding) {
        if (typeof verifyBinding !== 'function')
            throw Error('原队列绑定不能核实。');
        return new Store(config.dataDir, { existingMobile: { projectPath: config.projectPath, mode: config.mode, verifyBinding } });
    }
    constructor(directory, { existingMobile } = {}) { initializeStore.call(this, directory, { existingMobile }); }
    // A desktop queue is an existing database, not merely its directory name.
    // The identity is used for new intents only. Never add it to legacy records.
    queueIdentity() { return queueIdentity.call(this); }
    transaction(run, { deferred = false } = {}) { return transaction.call(this, run, { deferred }); }
    #taskTransaction(id, apply) {
        return this.transaction(() => apply(this.get(id)));
    }
    #children(task) {
        return task.childIds?.map((id) => this.get(id)) ?? [task];
    }
    verifyScope(projectPath, mode, { existingOnly = false } = {}) { return verifyScope.call(this, projectPath, mode, { existingOnly }); }
    find(id) { return find.call(this, id); }
    get(id) { return get.call(this, id); }
    pausedBy(task) { return pausedBy.call(this, task); }
    pendingReceiverOperations() { return pendingReceiverOperations.call(this); }
    coordinatorCheckpoint(runId) { return coordinatorCheckpoint.call(this, runId); }
    coordinatorRecovery(runId) { return coordinatorRecovery.call(this, runId); }
    setCoordinatorRecovery(runId, pending) { return setCoordinatorRecovery.call(this, runId, pending); }
    queryTasks(sql, ...params) { return queryTasks.call(this, sql, ...params); }
    list({ recentRoots = false, states = [], groups = false, requestingApproval = false } = {}) { return list.call(this, { recentRoots, states, groups, requestingApproval }); }
    candidates(states, index, extra) { return candidates.call(this, states, index, extra); }
    dispatchCandidates(states = ['queued', ...activeStates]) { return dispatchCandidates.call(this, states); }
    *queued() {
        for (const row of this.statement(`SELECT data FROM tasks WHERE ${taskState} = 'queued' ORDER BY rowid`).iterate())
            yield readTask(row);
    }
    observationCandidates() { return observationCandidates.call(this); }
    activeRuns() { return activeRuns.call(this); }
    watchSettled(notify) { return watchSettled.call(this, notify); }
    put(task, kind, payload) { return put.call(this, task, kind, payload); }
    event(id, kind, payload = {}, dedupe = null) { return event.call(this, id, kind, payload, dedupe); }
    // Keep legacy event sequence numbers stable across upgrades and rollbacks.
    audit(id, limit = 40) { return audit.call(this, id, limit); }
    linkReceipt(task, run) {
        return ledger.linkReceipt(this, task, run);
    }
    settleDispatch(task, outcome, usage) {
        return ledger.settleDispatch(this, task, outcome, usage, providerUsage);
    }
    history(id, limit = 40, kind) { return history.call(this, id, limit, kind); }
    routingFeedback() { return routingFeedback.call(this); }
    routingPolicy(fallback = 'disabled') {
        const entry = this.history(null, 1, 'routing_policy')[0];
        return entry ? { revision: entry.seq, ...entry.payload } : { revision: 0, mode: fallback };
    }
    previousRoutingPolicy(current) {
        if (!current.previous || current.previous === current.mode)
            return null;
        const row = this.statement("SELECT seq, payload FROM events WHERE kind = 'routing_policy' AND task_id IS NULL AND seq < ? ORDER BY seq DESC LIMIT 1").get(current.revision);
        const previous = row ? { revision: row.seq, ...JSON.parse(row.payload) } : { revision: 0, mode: current.previous };
        if (previous.mode !== current.previous || previous.pilot)
            return null;
        if (previous.mode === 'enabled' && !/^[a-f0-9]{64}$/.test(previous.evidence ?? ''))
            return null;
        return previous;
    }
    recordRoutingReplay(config, revision, sample) {
        return this.transaction(() => {
            const policy = this.routingPolicy(config.adaptiveRouting);
            const settings = config.routingAutoRollback;
            const receipt = { policy, verdict: sample.verdict, recorded: false };
            if ((!settings?.enabled && !policy.pilot) || policy.mode === 'disabled')
                return receipt;
            if (policy.revision !== revision)
                throw new Error('Replay policy revision is stale.');
            const recorded = this.event(null, 'routing_replay', { revision, ...sample }, `routing-replay:${revision}:${sample.hash}`);
            if (!recorded)
                return receipt;
            receipt.recorded = true;
            if (['improved', 'verified'].includes(sample.verdict))
                return receipt;
            const threshold = policy.pilot && sample.verdict === 'regressed' ? 1 : (settings?.threshold ?? 3);
            const rows = this.statement(`
        SELECT at, payload FROM events
        WHERE task_id IS NULL AND kind = 'routing_replay' AND json_extract(payload, '$.revision') = ?
        ORDER BY seq DESC LIMIT ?
      `).all(revision, threshold);
            const samples = rows.map(({ at, payload }) => ({ at, ...JSON.parse(payload) }));
            if (samples.length < threshold || samples.some(({ verdict }) => ['improved', 'verified'].includes(verdict)))
                return receipt;
            // Follow the restored version's history so a second rollback cannot reactivate the failed version.
            const restored = policy.autoRollback && this.statement("SELECT seq, payload FROM events WHERE kind = 'routing_policy' AND task_id IS NULL AND seq = ?").get((policy.lineageRevision ?? policy.restoredRevision));
            const source = policy.autoRollback
                ? restored && { revision: restored.seq, ...JSON.parse(restored.payload) }
                : policy;
            const target = source && this.previousRoutingPolicy(source);
            if (!target)
                return { ...receipt, reason: 'no-known-good-predecessor' };
            this.event(null, 'routing_policy', {
                mode: target.mode, previous: policy.mode, ...(target.evidence && { evidence: target.evidence }),
                rollbackOf: revision, restoredRevision: target.revision, autoRollback: true,
                lineageRevision: target.lineageRevision ?? target.revision,
                samples: samples.reverse().map(({ hash, verdict, at }) => ({ hash, verdict, at })),
            });
            return { ...receipt, policy: this.routingPolicy(config.adaptiveRouting) };
        });
    }
    changeRoutingPolicy(fallback, revision, mode, evidence, pilot) {
        return this.transaction(() => {
            const current = this.routingPolicy(fallback);
            if (current.revision !== revision)
                throw new Error('路由策略已变化，请核对当前版本后再操作。');
            if (pilot && (current.mode !== 'shadow' || mode !== 'enabled'))
                throw Error('Pilot requires shadow baseline');
            const rollback = mode === 'rollback';
            const target = rollback ? this.previousRoutingPolicy(current) : null;
            const next = rollback ? target?.mode : mode;
            if (rollback)
                evidence = target?.evidence;
            if (!['disabled', 'shadow', 'enabled'].includes(next))
                throw new Error('没有可应用的路由策略。');
            if (!rollback && next === 'enabled' && !/^[a-f0-9]{64}$/.test(evidence ?? '')) {
                throw new Error('启用策略需要通过对照回放的证据指纹。');
            }
            if (next === current.mode)
                return current;
            this.event(null, 'routing_policy', { mode: next, previous: current.mode,
                ...(pilot && { pilot }), ...(evidence && { evidence }), ...(rollback && { rollbackOf: current.revision }) });
            return this.routingPolicy(fallback);
        });
    }
    #applyChange(id, apply, kind, payload) {
        const task = this.get(id);
        if (typeof apply === 'function') {
            if (apply(task) === false)
                return null;
        }
        else
            Object.assign(task, apply);
        this.put(task, kind, payload);
        return task;
    }
    change(...args) { return this.transaction(() => this.#applyChange(...args)); }
    // Group only synchronous mutations ready in this turn. No Worker may start until COMMIT.
    #writes = [];
    commitChange(...args) {
        const request = { ...Promise.withResolvers(), args };
        if (this.#writes.push(request) === 1)
            queueMicrotask(() => this.#flush());
        return request.promise;
    }
    #flush() {
        const writes = this.#writes.splice(0);
        try {
            this.transaction(() => {
                for (const write of writes) {
                    this.db.exec('SAVEPOINT mutation');
                    try {
                        write.value = this.#applyChange(...write.args);
                    }
                    catch (error) {
                        this.db.exec('ROLLBACK TO mutation');
                        write.reject(error);
                    }
                    this.db.exec('RELEASE mutation');
                }
            });
            for (const write of writes)
                write.resolve(write.value);
        }
        catch (error) {
            for (const write of writes)
                write.reject(error);
        }
    }
    create(goal, options = {}) {
        if (!goal.trim() || goal.length > 12000)
            throw new Error('任务描述应为 1 到 12000 个字符。');
        const plan = planFor(goal) ?? (!options.requiresGitHub && goal.length <= 5000 ? independentChecks(goal) : null);
        if (plan && options.requiresGitHub)
            throw new Error('GitHub 建仓请作为独立任务提交。');
        const { requestId, requiresGitHub } = options;
        if (requestId !== undefined && (typeof requestId !== 'string' || !/^[A-Za-z0-9:_-]{8,100}$/.test(requestId))) {
            throw new Error('提交标识需为 8 至 100 个字母、数字、冒号、下划线或连字符。');
        }
        const receipt = requestId && `submit:${requestId}`;
        const fingerprint = receipt && createHash('sha256').update(JSON.stringify([goal, Boolean(options.requiresGitHub)])).digest('hex');
        return this.transaction(() => {
            const stored = receipt && this.statement('SELECT task_id, payload FROM events WHERE dedupe = ?').get(receipt);
            if (stored) {
                if (JSON.parse(stored.payload).fingerprint !== fingerprint)
                    throw new Error('此提交标识已有不同内容。');
                return this.get(stored.task_id);
            }
            const parent = this.insertTask(plan?.goal ?? goal, false, { requiresGitHub });
            if (receipt)
                this.event(parent.id, 'submission_received', { fingerprint }, receipt);
            return plan ? this.writePlan(parent, plan) : parent;
        });
    }
    writePlan(parent, plan) {
        const ids = new Map(plan.tasks.map(({ key }, index) => [key, `${parent.id}.${index + 1}`]));
        const { goal, constraints } = plan;
        const childIds = [...ids.values()];
        Object.assign(parent, { goal, childIds, constraints, state: 'group_active' });
        this.put(parent);
        for (const { key, goal, readOnly, intensity, acceptance, dependsOn, workspaceFrom } of plan.tasks) {
            const dependencies = dependsOn.map((dependency) => ids.get(dependency));
            const task = this.insertTask(goal, readOnly, {
                id: ids.get(key),
                group: {
                    parentId: parent.id, constraints, intensity, acceptance, dependencies, workspaceFrom: ids.get(workspaceFrom),
                },
            });
            this.event(task.id, 'subtask_planned', { parentId: parent.id, dependencies, acceptance });
        }
        this.event(parent.id, 'task_plan', { childIds, constraints });
        return parent;
    }
    expandPendingPlans(owns = () => true) {
        // Plans created through the current queue are expanded at submission. Old queued roots may need migration.
        const candidates = this.queryTasks(`SELECT data FROM tasks INDEXED BY pending_plans WHERE ${unplannedRoots} ORDER BY rowid`);
        const plans = [];
        for (const task of candidates) {
            if (!acceptsPlan(task))
                continue;
            try {
                const plan = planFor(task.goal);
                if (plan)
                    plans.push({ task, plan });
            }
            catch (error) {
                plans.push({ task, detail: fact(error) });
            }
        }
        if (!plans.length)
            return;
        this.transaction(() => {
            if (!owns())
                return;
            for (const { task, plan, detail } of plans) {
                const current = this.get(task.id);
                if (!sameVersion(current, task.version, 'queued') || current.goal !== task.goal || !acceptsPlan(current))
                    continue;
                if (plan)
                    this.writePlan(current, plan);
                else
                    this.put({ ...current, state: 'needs_input', detail });
            }
        });
    }
    insertTask(goal, readOnly = false, { requiresGitHub = false, id, group } = {}) {
        const sequence = id ? null : this.statement(`SELECT coalesce(max(CAST(substr(id,3) AS INTEGER)),0) + 1 AS number
      FROM tasks WHERE instr(id, '.') = 0`).get().number;
        const task = {
            id: id ?? `A-${String(sequence).padStart(3, '0')}`, goal, instructions: [], version: 1, readOnly, requiresGitHub, ...group,
            state: 'queued', phase: null, attempt: 0, evidence: null, createdAt: now(),
        };
        this.put(task, 'created', { goal, version: 1, readOnly });
        return task;
    }
    update(id, instruction, { requiresGitHub, expected } = {}) {
        if (!instruction.trim() || instruction.length > 12000)
            throw new Error('补充指令应为 1 到 12000 个字符。');
        return this.#taskTransaction(id, (task) => {
            if (expected && !sameVersion(task, expected.version, expected.state)) {
                throw new Error('任务状态已变，请刷新后重试。');
            }
            if (expected?.withoutQuestion && taskQuestion(task))
                throw new Error('请刷新验收卡并回答当前问题。');
            if (task.childIds)
                throw new Error('请指定要更新的子任务编号。各子任务的验收条件独立保留。');
            if (task.state === 'awaiting_approval')
                throw new Error('请先在验收卡处理当前审批。');
            if (task.parentId && siblings(this, task).some((peer) => peer.dependencies?.includes(task.id) && hasStartedDependent(peer))) {
                throw new Error('依赖此结果的子任务已开始，当前结果不能直接替换。请为修订提交新任务。');
            }
            if (['cancel_pending', 'cancelled'].includes(task.state))
                throw new Error('该任务正在取消或已取消。');
            const parent = (task.parentId && this.get(task.parentId));
            if (parent?.state === 'completed') {
                this.put({ ...parent, version: parent.version + 1, state: 'group_active', result: null,
                    detail: `${task.id} 已收到新要求，等待新版成果。` }, 'group_reopened', { childId: task.id });
            }
            const resuming = task.state === 'needs_input';
            revise(task, instruction, requiresGitHub);
            if (resuming)
                task.detail = pendingQuota(task.run) ? '已收到补充要求，原额度停止仍待核对，保留原派工。' : '已收到补充要求，等待重新派工。';
            // Persist the actual post-revise version and the instruction in the same SQLite transaction.
            this.put(task, 'instruction', { instruction, version: task.version });
            return task;
        });
    }
    answer(id, { version, questionId, text }) {
        text = typeof text === 'string' ? text.trim() : '';
        if (!text || text.length > 1200)
            throw new Error('请提供 1 至 1200 个字符的补充内容。');
        return this.#taskTransaction(id, (task) => {
            if (task.version !== version)
                throw new Error('任务版本已变化，请刷新并核对当前问题。');
            const receipt = { id: task.id, version, questionId };
            const previous = task.answers?.find((answer) => answer.questionId === questionId);
            if (previous) {
                if (previous.text !== text)
                    throw new Error('此问题已有不同的答复。若要变更要求，请修改任务。');
                return { ...receipt, duplicate: true };
            }
            const question = taskQuestion(task);
            if (!question || question.id !== questionId)
                throw new Error('此问题已变化或回执待核对，请刷新。');
            const answer = { questionId, question: question.text, text: text, workerId: task.evidence.workerId };
            (task.answers ??= []).push(answer);
            task.retryPhase = question.phase;
            task.state = 'queued';
            task.detail = '已记录答复，沿用本版本的工作区和验收条件继续。';
            this.put(task, 'worker_question_answered', { ...receipt, ...answer });
            return { ...receipt, duplicate: false };
        });
    }
    rework(id, version, instruction, { childId, all = false, isAccepted }) {
        if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 1200) {
            throw new Error('请填写 1 至 1200 个字符的返工要求。');
        }
        return this.#taskTransaction(id, (parent) => {
            if (!sameVersion(parent, version, 'completed') || parent.result?.version !== version ||
                isAccepted(parent.id, version))
                throw new Error('验收状态已变化，请刷新后重试。');
            if (typeof all !== 'boolean' || (all && (!parent.childIds || childId !== undefined))) {
                throw new Error('全部返工只适用于总任务，不能同时指定单个子任务。');
            }
            if (parent.childIds && !all && !parent.childIds.includes(childId))
                throw new Error('请先选择需要返工的子任务。');
            if (!parent.childIds && childId !== undefined)
                throw new Error('此任务没有子任务。');
            const targetId = childId ?? parent.id;
            const children = this.#children(parent);
            const batch = all ? { all: true } : {};
            const selectedInstruction = all
                ? `总任务的共同返工原因如下。请只处理与本子任务目标相关的部分，并保留本子任务的验收条件。\n${instruction}`
                : instruction;
            const affected = dependents(children, all ? parent.childIds : [targetId]);
            for (const item of children.filter((child) => affected.has(child.id))) {
                if (item.state !== 'completed' || item.run || item.launchUncertain) {
                    throw new Error(`子任务 ${item.id} 状态已变化，请刷新后重试。`);
                }
                const selected = all || item.id === targetId;
                revise(item, selected ? selectedInstruction : '前置任务已返工。等待新版本成果后，沿用本子任务原有目标和验收条件重新核验。');
                item.detail = selected ? '已收到返工要求，等待重新派工。' : '等待前置任务重新验收。';
                this.put(item, selected ? 'rework_requested' : 'dependency_rework', {
                    version: item.version, targetId, ...batch, ...(selected && { instruction }),
                });
            }
            const waiting = all ? children.filter((child) => child.dependencies?.length).map(({ id }) => id) :
                [...affected].filter((item) => item !== targetId);
            if (parent.childIds) {
                parent.version++;
                Object.assign(parent, { state: 'group_active', result: null });
                parent.detail = all ? `全部 ${affected.size} 个子任务已重新排队，按原依赖执行。` :
                    `${targetId} 已重新排队${waiting.length ? `，${waiting.join('、')} 等待新版成果` : ''}。`;
                this.put(parent, 'group_rework_requested', {
                    targetId, waiting, version: parent.version, ...batch, ...(all && { instruction }),
                });
            }
            return { id: targetId, waiting, ...(all && { reopened: [...affected] }) };
        });
    }
    cancel(id) {
        return this.#taskTransaction(id, root => ledger.cancelInTransaction(this, root, t => this.#children(t)));
    }
    setPaused(id, paused, expected) {
        return this.#taskTransaction(id, (task) => {
            if (expected && (task.version !== expected.version || task.pausedAt !== expected.pausedAt)) {
                throw new Error('暂停状态已变化，请刷新后重试。');
            }
            if (task.cancelRequested || ['cancel_pending', 'cancelled'].includes(task.state) || (paused && task.state === 'completed')) {
                throw new Error('该任务已经结束或正在取消。');
            }
            if (Boolean(task.pausedAt) === paused)
                return task;
            task.pausedAt = paused ? now() : null;
            this.put(task, paused ? 'task_paused' : 'task_resumed');
            if (paused)
                return task;
            for (const child of this.#children(task)) {
                if (this.pausedBy(child) || child.run || child.launchUncertain || child.state !== 'attention')
                    continue;
                const latest = this.history(child.id, 4).find(({ kind }) => !['task_paused', 'task_resumed'].includes(kind));
                if (latest?.kind !== 'launch_rejection_confirmed')
                    continue;
                Object.assign(child, { state: 'queued', detail: '已恢复任务，等待派工。' });
                this.put(child, 'requeue_after_rejection');
            }
            return task;
        });
    }
    settleGroups(owns = () => true) {
        if (!this.statement('SELECT 1 FROM dirty_task_groups LIMIT 1').get())
            return;
        return this.transaction(() => {
            if (!owns())
                return;
            for (const parent of this.queryTasks('SELECT tasks.data FROM dirty_task_groups JOIN tasks USING (id) ORDER BY tasks.rowid')) {
                if (!Array.isArray(parent.childIds))
                    continue;
                const children = this.#children(parent);
                const byId = new Map(children.map((task) => [task.id, task]));
                const finished = [];
                let busy = false, ready = false, blocked = false;
                const lines = children.map((child) => {
                    const wait = child.dependencies.filter((id) => byId.get(id)?.state !== 'completed');
                    const paused = !endStates.includes(child.state) && (parent.pausedAt || child.pausedAt);
                    const active = activeStates.includes(child.state);
                    if (child.state === 'completed')
                        finished.push(child);
                    busy ||= active;
                    blocked ||= ['needs_input', 'attention', 'cancelled'].includes(child.state);
                    ready ||= child.state === 'queued' && !paused && !wait.length;
                    const status = paused ? (active ? '已暂停后续派工，当前轮仍在处理' : '已暂停')
                        : child.state === 'queued' && wait.length ? `等待 ${wait.join('、')}` : child.state;
                    const worker = child.workerId ? `｜${child.workerId}${child.effort ? ' ' + child.effort : ''}` : '';
                    return `${child.id} ${status} ${child.goal.slice(0, 80)}${worker}`;
                });
                const state = parent.cancelRequested ? (busy ? 'group_active' : 'cancelled')
                    : finished.length === children.length ? 'completed' : !busy && !ready && blocked ? 'needs_input' : 'group_active';
                const detail = [`${finished.length}/${children.length} 个子任务已验收`, ...lines].join('\n');
                if (parent.state === state && parent.detail === detail)
                    continue;
                Object.assign(parent, { state, detail });
                parent.result = state === 'completed' ? { version: parent.version, children: finished.map((child) => ({
                        id: child.id, summary: child.result?.summary ?? child.detail, worktreePath: child.worktreePath,
                    })) } : null;
                this.put(parent, 'group_progress', { state, detail });
            }
            this.db.exec('DELETE FROM dirty_task_groups');
        });
    }
    bind(id, thread) {
        if (!thread || thread.length > 256)
            throw new Error('讨论串标识应为 1 到 256 个字符。');
        this.#taskTransaction(id, ({ id }) => {
            const previousId = this.#boundTask(thread);
            if (previousId !== null && previousId !== id)
                throw new Error(`讨论串已关联 ${previousId}`);
            this.statement('INSERT OR IGNORE INTO subscriptions VALUES (?, ?)').run(thread, id);
        });
    }
    #boundTask(thread) {
        return (this.statement('SELECT task_id FROM subscriptions WHERE thread = ?').get(thread)?.task_id ?? null);
    }
    signal({ id, thread, text, source }, { autoReview = false } = {}) {
        if (![id, thread, text, source].every((value) => typeof value === 'string' && value.trim()) ||
            id.length > 256 || thread.length > 256 || source.length > 80 || text.length > 12000) {
            throw new Error('事件需要合法的 id、thread、source 和 text。');
        }
        return this.transaction(() => {
            const taskId = this.#boundTask(thread);
            const payload = { id, thread, text, source };
            const inserted = Boolean(this.event(taskId, 'signal', payload, JSON.stringify([source, id])));
            if (inserted && taskId) {
                const task = this.get(taskId);
                // An environment event is evidence. Only an explicit user instruction changes the goal.
                task.lastSignal = { source, text, at: now() };
                this.put(task);
            }
            if (taskId || !autoReview || source !== 'local-git')
                return { inserted, taskId };
            if (inserted) {
                this.statement('INSERT INTO pending_reviews VALUES (?, ?) ON CONFLICT(thread) DO UPDATE SET payload = excluded.payload')
                    .run(thread, JSON.stringify(payload));
            }
            return { inserted, taskId: this.admitReview(thread) };
        });
    }
    admitReview(thread) {
        const pending = this.statement('SELECT payload FROM pending_reviews WHERE thread = ?').get(thread);
        if (!pending || this.statement(`SELECT 1 FROM tasks WHERE json_extract(data, '$.autoReviewThread') = ?
      AND (${stateIn(endStates)}) IS NOT TRUE LIMIT 1`).get(thread, ...endStates))
            return null;
        const { id, source, text } = JSON.parse(pending.payload);
        const task = this.insertTask(`只读审查以下指定提交的变更，指出能从证据核实的问题和测试缺口。\n${text}`, true);
        task.autoReviewThread = thread;
        task.lastSignal = { source, text, at: now() };
        this.put(task, 'signal_assigned', { id, thread, source });
        this.statement('DELETE FROM pending_reviews WHERE thread = ?').run(thread);
        return task.id;
    }
    // A second shortcut, CLI or interactive login can point at this same queue.
    // Only process death or explicit release permits a new supervisor to claim it.
    claimWatchdog(owner) {
        return ledger.claimWatchdog(this, owner, controllerAlive);
    }
    renewWatchdog(owner) {
        return this.statement('UPDATE watchdog_owner SET heartbeat=? WHERE owner=? AND pid=?')
            .run(now(), owner, process.pid).changes === 1;
    }
    releaseWatchdog(owner) {
        this.statement('DELETE FROM watchdog_owner WHERE owner=? AND pid=?').run(owner, process.pid);
    }
    acquire(owner, ticket) {
        return ledger.acquire(this, owner, ticket, controllerAlive);
    }
    heartbeat(owner) {
        return ledger.heartbeat(this, owner);
    }
    controller() { return this.statement('SELECT owner, pid, heartbeat FROM controller').get(); }
    pauseQuota(provider, until) {
        if (!provider)
            return;
        this.statement('INSERT INTO quota_pauses VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET until_ms = MAX(until_ms, excluded.until_ms)')
            .run(provider, until);
    }
    quotaUntil(provider) {
        return this.statement('SELECT until_ms FROM quota_pauses WHERE provider = ?').get(provider ?? '')?.until_ms ?? 0;
    }
    quotaPaused(provider) { return this.quotaUntil(provider) > Date.now(); }
    release(owner) {
        this.statement('DELETE FROM controller WHERE owner = ?').run(owner);
        if (this.acquiredOwner === owner)
            this.acquiredOwner = undefined;
    }
    close() { this.db.close(); }
}
