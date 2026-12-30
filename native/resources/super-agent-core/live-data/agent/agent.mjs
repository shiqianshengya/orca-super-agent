import { EventEmitter } from 'node:events';
import ports from './ports.cjs';
import { Registry, canonical, canonicalHash, plain, positive, redact, requireThat, safeId } from './scope.mjs';
import { Store, terminal } from './store.mjs';
import { Supervisor } from './supervisor.mjs';
import { deliver, makePacket, requestFor } from './delivery.mjs';
import { inspectSource, researchPlan, sourceLabel, terms, toolFor } from './research.mjs';
import { FocusLost, ScopedDesktop } from './windows.mjs';
const prohibited = /(?:密码|口令|凭据|账号|支付|发信|发邮件|发消息给用户|外发|安装|卸载|系统设置|合并|推送|发布|删除|强杀|重派|接管|关机|切换账户|私聊|编写脚本|执行命令|credential|password|sudo|install|publish|push|merge|delete|remove|payment|send\s+(?:mail|email)|kill\b|reassign|reboot)/iu;
const checkPoint = (row) => JSON.parse(row.plan);
const sourceName = { user: '用户', worker: 'Worker', super: 'Super-Agent', supervisor: 'OrcaLive' };
function transmission(row) {
    if (row.effect)
        return row.effect;
    if (row.kind === 'window')
        return 'control';
    if (row.kind === 'ask' || row.kind === 'advise')
        return 'message.send';
    if (row.kind === 'model' && row.plan === '[]')
        return 'model.route';
    return row.result && row.source === 'worker' ? 'message.send' : '';
}
function resources(row, link) {
    const kind = transmission(row);
    const b = link.grant.binding;
    if (kind === 'control')
        return [
            { key: 'desktop-input', mode: 'write' }, { key: 'window/' + b.windowId, mode: 'write' },
            { key: 'control/' + b.windowId + '/' + row.target, mode: 'write' }
        ];
    if (kind === 'message.send')
        return [{ key: 'mail/' + b.runtimeId + '/' + b.workerId, mode: 'write' },
            { key: 'outbox/' + (link.grant.mailboxResource ?? canonicalHash([b.runtimeId, b.receiverId])), mode: 'write' }];
    if (kind === 'model.route')
        return [{ key: 'model/' + b.runtimeId + '/' + b.sessionId, mode: 'write' }];
    if (row.kind === 'preference')
        return [{ key: 'preference/' + b.userId, mode: 'write' }];
    const step = checkPoint(row)[row.cursor];
    const doc = link.grant.documents.find(d => d.id === step?.id);
    return doc ? [{ key: 'document/' + doc.sha256, mode: 'read' }] : [];
}
function safeStep(id) {
    return { id, state: 'next', evidence: '', proof: '' };
}
export class LiveAgent {
    db;
    #registry;
    #supervisor;
    #events = new EventEmitter();
    #running = new Map();
    #max;
    #receivers;
    #windows;
    #formalHost;
    #timer;
    #closing = false;
    #scheduled = false;
    #stalled = false;
    constructor(path, owner, options = {}) {
        this.#max = options.maxParallel ?? 4;
        requireThat(positive(this.#max) && this.#max <= 8, 'parallelism limit');
        this.db = new Store(path, options.now);
        this.#registry = new Registry(owner, options.now, this.db);
        this.#supervisor = new Supervisor(this.db);
        this.#receivers = options.receivers;
        this.#formalHost = options.formalHost;
        this.#windows = options.windows ? new ScopedDesktop(options.windows) : undefined;
        if (options.auto !== false) {
            this.#timer = setInterval(() => this.wake(), 150);
            this.#timer.unref();
        }
    }
    get identity() {
        return { agentId: this.db.id, sessionId: this.db.session, model: 'bounded-research-v1',
            lifecycle: this.#closing ? 'stopping' : this.#stalled ? 'faulted' : this.db.paused ? 'paused' : 'ready',
            active: this.#running.size };
    }
    register(binding, source) {
        requireThat(!this.#closing && ['worker', 'user', 'super'].includes(source), 'invalid role');
        const link = this.#registry.attach(binding, source);
        if (source === 'worker') {
            try {
                this.#registry.attach(binding, 'supervisor');
            }
            catch (e) {
                this.#registry.detach(link);
                throw e;
            }
        }
        this.wake();
        return link;
    }
    disconnect(link) {
        const own = this.#registry.resolve(link.scope, link.source);
        this.#registry.detach(link);
        if (own && own !== link)
            return;
        const companion = link.source === 'worker' ? this.#registry.resolve(link.scope, 'supervisor') : undefined;
        if (companion)
            this.#registry.detach(companion);
        for (const task of this.#running.values())
            if (task.link === link || task.link === companion)
                task.abort.abort();
    }
    submit(link, input) {
        this.#registry.check(link);
        const result = this.db.receive(input, link);
        this.wake();
        return result;
    }
    hold(id, goal) {
        const receipt = this.db.receive({ id, goal, priority: 1, kind: 'assist' }, null);
        this.wake();
        return receipt;
    }
    bindHeld(link, id, expectedGoal) {
        this.#registry.check(link);
        const db = this.db;
        db.transaction(() => {
            const row = db.get(id);
            requireThat(link.source === 'user' && row?.state === 'unbound' && row.goal === plain(expectedGoal) &&
                row.deadline > db.now(), 'unbound question changed');
            const digest = canonicalHash({ goal: row.goal, id, scope: link.scope, actor: link.actor, priority: row.priority,
                source: 'user', kind: row.kind, target: row.target, parent: row.parent });
            const paused = db.scopePaused(link.scope) ? 1 : 0;
            db.run("UPDATE jobs SET scope=?,actor=?,grant_id=?,revision=?,digest=?,deadline=?,state=?,paused=?,updated=? WHERE id=?", link.scope, link.actor, link.grant.binding.grantSHA256, link.grant.revision, digest, Math.min(link.grant.expires, db.now() + link.grant.maxMs), paused ? 'paused' : 'queued', paused, db.now(), id);
            db.note(id, { tool: 'Owner Main', action: '绑定当前任务', target: link.grant.binding.taskId,
                evidence: '授权版本 ' + link.grant.revision, next: '检查目标范围', trust: 'verified' });
        });
        this.wake();
    }
    observe(worker, event) {
        this.#registry.check(worker);
        const advisor = this.#registry.resolve(worker.scope, 'supervisor');
        requireThat(advisor, 'advisor not registered');
        const result = this.#supervisor.observe(worker, advisor, event);
        this.wake();
        return result;
    }
    acknowledge(worker, id, reason) {
        this.#registry.check(worker);
        const result = this.#supervisor.acknowledge(worker, id, reason);
        this.wake();
        return result;
    }
    remember(link, domain) {
        this.#registry.check(link);
        requireThat(domain !== 'preference' || link.source === 'user', 'user only');
        return this.db.recall(link, domain);
    }
    forget(link, domain) {
        this.#registry.check(link);
        return this.db.forget(link, domain);
    }
    subscribe(link, after, receive) {
        this.#registry.check(link);
        requireThat(Number.isSafeInteger(after) && after >= 0, 'event cursor');
        let cursor = after;
        const update = () => {
            if (!link.validity()) {
                this.#events.off('changed', update);
                return;
            }
            const events = this.db.all(`SELECT t.*,j.goal,j.kind,j.source FROM timeline t
        JOIN jobs j ON j.id=t.job WHERE j.scope=? AND (j.source=? OR j.source='supervisor') AND t.seq>?
        ORDER BY t.seq LIMIT 128`, link.scope, link.source, cursor);
            for (const e of events) {
                if (!link.validity())
                    return;
                try {
                    receive(e);
                }
                catch {
                    this.#events.off('changed', update);
                    return;
                }
                cursor = e.seq;
            }
            if (events.length === 128)
                this.wake();
        };
        this.#events.on('changed', update);
        update();
        return () => { this.#events.off('changed', update); };
    }
    // Trusted embedding only: ordinary UI/Worker IPC does not expose these methods.
    inspectOriginalNativeMail(link, id) {
        this.#registry.check(link);
        const row = this.db.get(id), b = link.grant.binding;
        if (this.#formalHost && row?.scope === link.scope && row.source === link.source && row.effect === 'message.send') {
            const original = ports.originalOperation(this.db, 'message.send', canonicalHash([b.dispatchKey, b.dispatchId, id, 'message.send']));
            if (original)
                return this.#formalHost.observeMail(link, original);
        }
        return { state: 'unknown', source: 'native-original-receipt-diagnostic/v1', nativeState: 'unavailable' };
    }
    // The client owns its actual routing decision/billing protocol; no conversion
    // to Live's separate document-selection response and no automatic dispatch.
    routeRegisteredClientModel(link) {
        this.#registry.check(link);
        requireThat(this.#formalHost && (link.source === 'user' || link.source === 'super'), 'authenticated model host required');
        return this.#formalHost.routeExistingClientModel(link);
    }
    reconcileRegisteredClientModel(link) {
        this.#registry.check(link);
        requireThat(this.#formalHost && (link.source === 'user' || link.source === 'super'), 'authenticated model host required');
        return this.#formalHost.reconcileExistingClientModel(link);
    }
    jobs(link) {
        this.#registry.check(link);
        return this.db.all('SELECT id,state,goal,result FROM jobs WHERE scope=? AND source=? ORDER BY created DESC LIMIT 100', link.scope, link.source);
    }
    control(action, id, link) {
        const db = this.db;
        requireThat(['pause', 'resume', 'stop'].includes(action), 'invalid control');
        if (link) {
            this.#registry.check(link);
            const row = id ? db.get(id) : undefined;
            requireThat(row && row.scope === link.scope && row.source === link.source, 'foreign control');
        }
        this.controlRows(action, id, undefined, link);
    }
    currentUserLease(link) {
        try {
            this.#registry.check(link);
            return link.source === 'user';
        }
        catch {
            return false;
        }
    }
    controlScope(action, link, receiptId) {
        requireThat(['pause', 'resume', 'stop'].includes(action), 'invalid control');
        if (link) {
            this.#registry.check(link);
            requireThat(link.source === 'user', 'user scope required');
        }
        requireThat(receiptId === undefined || safeId(receiptId), 'control receipt id');
        const receipt = receiptId === undefined ? undefined : { id: receiptId, scope: link?.scope ?? '', actor: link?.actor ?? '',
            grant_id: link?.grant.binding.grantSHA256 ?? '', revision: link?.grant.revision ?? 0, action, at: this.db.now() };
        this.controlRows(action, undefined, link?.scope ?? '', link ?? undefined, receipt);
    }
    originalControl(id, link) {
        requireThat(safeId(id), 'control receipt id');
        if (link) {
            this.#registry.check(link);
            requireThat(link.source === 'user', 'user scope required');
        }
        const saved = this.db.one('SELECT * FROM ui_control_receipts WHERE id=?', id);
        return saved && saved.scope === (link?.scope ?? '') && saved.actor === (link?.actor ?? '') &&
            saved.grant_id === (link?.grant.binding.grantSHA256 ?? '') && saved.revision === (link?.grant.revision ?? 0) ? saved : null;
    }
    controlRows(action, id, scope, link, receipt) {
        const db = this.db;
        const targets = db.transaction(() => {
            if (link)
                this.#registry.check(link);
            if (receipt) {
                const existing = db.one('SELECT * FROM ui_control_receipts WHERE id=?', receipt.id);
                if (existing) {
                    requireThat(existing.scope === receipt.scope && existing.actor === receipt.actor && existing.grant_id === receipt.grant_id &&
                        existing.revision === receipt.revision && existing.action === receipt.action, 'conflicting original UI control');
                    return [];
                }
            }
            if (!id) {
                if (scope === undefined)
                    db.run("UPDATE meta SET v=? WHERE k='paused'", action === 'resume' ? '0' : '1');
                else
                    db.setScopePause(scope, action !== 'resume');
            }
            const rows = id ? [db.get(id)].filter((r) => !!r) : scope === undefined ?
                db.all("SELECT * FROM jobs WHERE state NOT IN ('cancelled','failed','expired','done')") :
                db.all("SELECT * FROM jobs WHERE scope=? AND state NOT IN ('cancelled','failed','expired','done')", scope);
            for (const row of rows) {
                if (terminal(row.state))
                    continue;
                const cancel = action === 'stop' ? 1 : row.cancelled;
                const pause = action === 'pause' ? 1 : 0;
                const state = row.effect ? 'checking' : cancel ? 'cancelled' : row.scope === '' ? 'unbound' :
                    row.state === 'approval' ? 'approval' : pause ? 'paused' : 'queued';
                if (action === 'resume' && (!row.paused || (scope === undefined && db.scopePaused(row.scope))))
                    continue;
                db.run('UPDATE jobs SET state=?,cancelled=?,paused=?,updated=?,ready=0 WHERE id=?', state, cancel, pause, db.now(), row.id);
                if (!row.effect && !this.#running.has(row.id))
                    db.release(row.id);
                db.note(row.id, { tool: 'OrcaLive', action: action === 'pause' ? '暂停' : action === 'stop' ? '停止新动作' : '恢复队列',
                    target: row.id.slice(0, 12), evidence: row.effect ? '先前动作结果未知' : '已记录本机控制',
                    next: row.effect ? '仅核对原操作' : state === 'queued' ? '重新核验授权' : '不执行新动作', trust: row.effect ? 'unknown' : 'verified' });
            }
            if (receipt)
                db.run('INSERT INTO ui_control_receipts(id,scope,actor,grant_id,revision,action,at) VALUES(?,?,?,?,?,?,?)', receipt.id, receipt.scope, receipt.actor, receipt.grant_id, receipt.revision, receipt.action, receipt.at);
            return rows.map(r => r.id);
        });
        if (action !== 'resume')
            for (const target of targets)
                this.#running.get(target)?.abort.abort();
        this.wake();
    }
    wake() {
        if (this.#closing || this.#scheduled || this.#stalled)
            return;
        this.#scheduled = true;
        setImmediate(() => {
            this.#scheduled = false;
            if (this.#closing)
                return;
            try {
                this.#events.emit('changed');
                if (this.#timer)
                    this.pump();
            }
            catch {
                this.#stalled = true;
                for (const task of this.#running.values())
                    task.abort.abort();
            }
        });
    }
    pump() {
        const db = this.db;
        if (this.#closing || this.#stalled || db.paused)
            return;
        const now = db.now();
        for (const task of this.#running.values())
            if (!task.link.validity())
                task.abort.abort();
        const expired = db.all(`SELECT * FROM jobs WHERE deadline<=? AND effect='' AND state IN
      ('queued','paused','unbound','approval')`, now);
        for (const row of expired)
            this.finish(row.id, 'expired', '授权或任务时间已到');
        const ready = db.all(`SELECT * FROM jobs WHERE state IN ('queued','checking') AND paused=0 AND ready<=?
      ORDER BY (state='checking') DESC, (priority+MIN(4,(?-created)/15000)) DESC,created,rowid LIMIT 500`, now, now);
        for (const row of ready) {
            if (this.#running.size >= this.#max)
                break;
            if (this.#running.has(row.id) || db.scopePaused(row.scope))
                continue;
            const link = this.#registry.resolve(row.scope, row.source);
            if (!link || link.actor !== row.actor || link.grant.binding.grantSHA256 !== row.grant_id ||
                link.grant.revision !== row.revision)
                continue;
            if (row.state === 'queued' && (!row.scope || row.cancelled || row.effect || now >= row.deadline))
                continue;
            const claimed = db.transaction(() => {
                if (!link.validity() || db.paused || db.scopePaused(row.scope) || !db.acquire(row.id, resources(row, link)))
                    return false;
                requireThat(db.run(`UPDATE jobs SET state='running',updated=?,started=CASE WHEN started=0 THEN ? ELSE started END
          WHERE id=? AND state=?`, now, now, row.id, row.state) === 1, 'claim conflict');
                db.note(row.id, { tool: 'OrcaLive', action: row.effect ? '查询原操作' : '核对任务范围', target: link.grant.binding.taskId,
                    evidence: sourceName[row.source] + ' · 第 ' + link.grant.binding.attempt + ' 次任务',
                    next: row.effect ? '只读核对回执' : '运行授权步骤', trust: 'verified' });
                return true;
            });
            if (!claimed)
                continue;
            const abort = new AbortController();
            const done = Promise.resolve().then(() => this.execute(row, link, abort)).catch(() => {
                this.#stalled = true;
                for (const task of this.#running.values())
                    task.abort.abort();
            }).finally(() => {
                this.#running.delete(row.id);
                this.wake();
            });
            this.#running.set(row.id, { abort, done, link });
            this.wake();
        }
    }
    async step() {
        this.pump();
        await Promise.all([...this.#running.values()].map(task => task.done));
    }
    async close() {
        this.#closing = true;
        clearInterval(this.#timer);
        this.#registry.clear();
        this.#events.removeAllListeners();
        for (const task of this.#running.values())
            task.abort.abort();
        await Promise.all([...this.#running.values()].map(task => task.done));
        this.db.close();
    }
    finish(id, state, result, note, link) {
        const db = this.db;
        db.transaction(() => {
            const row = db.get(id);
            requireThat(row && !row.effect, 'awaiting original receipt');
            if (terminal(row.state)) {
                db.release(id);
                return;
            }
            const summary = redact(result, 400);
            db.run('UPDATE jobs SET state=?,updated=?,result=? WHERE id=?', state, db.now(), summary, id);
            db.release(id);
            if (state === 'approval')
                db.run('INSERT OR REPLACE INTO approvals VALUES(?,?,?,?)', id, db.now(), summary, row.revision);
            if (link?.validity() && state === 'done' && link.grant.actions.includes('memory')) {
                if (row.kind === 'preference')
                    db.remember(link, 'preference', row.goal, row.id);
                else {
                    db.remember(link, 'task', summary, row.id);
                    const verified = checkPoint(row).find(p => p.state === 'verified');
                    if (verified)
                        db.remember(link, 'experience', '[' + verified.id + '] 已核对 ' + verified.proof.slice(0, 12), row.id);
                }
            }
            db.note(id, note ?? { tool: 'OrcaLive', action: state === 'approval' ? '等待最终审批' : state === 'done' ? '已核对结果' : '停止执行',
                target: row.id.slice(0, 12), evidence: summary, next: state === 'approval' ? '由 Owner Main 复核' : '查看结果和证据',
                trust: state === 'done' ? 'verified' : state === 'approval' ? 'proposal' : 'unknown' });
        });
        this.wake();
    }
    requeue(row, plan, cursor, result, note) {
        const db = this.db;
        db.transaction(() => {
            requireThat(db.run(`UPDATE jobs SET state='queued',updated=?,plan=?,cursor=?,result=?,ready=0
        WHERE id=? AND state='running' AND effect=''`, db.now(), canonical(plan), cursor, result, row.id) === 1, 'stale checkpoint');
            db.release(row.id);
            db.note(row.id, note);
        });
        this.wake();
    }
    quarantine(row, reason) {
        const db = this.db;
        db.transaction(() => {
            const current = db.get(row.id);
            requireThat(current?.effect, 'unreserved effect');
            const delay = Math.min(60_000, 250 * 2 ** Math.min(8, current.attempts));
            db.run("UPDATE jobs SET state='checking',attempts=attempts+1,updated=?,ready=? WHERE id=?", db.now(), db.now() + delay, row.id);
            db.note(row.id, { tool: current.effect, action: '等待原操作核对', target: row.id.slice(0, 12), evidence: reason,
                next: '仅查询原操作，禁止重复提交', trust: 'unknown' });
        });
        this.wake();
    }
    settled(row, link, proof, plan) {
        const db = this.db;
        db.transaction(() => {
            const current = db.get(row.id);
            requireThat(current?.effect, 'invalid original receipt');
            const state = current.cancelled ? 'cancelled' : plan ? 'queued' : 'done';
            const result = plan ? '' : row.result || (row.kind === 'window' ? '控件状态已回读' : '已写入 Worker 收件箱');
            db.run("UPDATE jobs SET state=?,effect='',updated=?,plan=?,result=?,ready=0,attempts=0 WHERE id=?", state, db.now(), plan ? canonical(plan) : row.plan, result, row.id);
            db.release(row.id);
            if (state === 'done' && link.validity() && link.grant.actions.includes('memory')) {
                db.remember(link, 'task', result, row.id);
                const used = checkPoint(current).find(p => p.state === 'verified');
                if (used)
                    db.remember(link, 'experience', '[' + used.id + '] 已核对 ' + used.proof.slice(0, 12), row.id);
            }
            db.note(row.id, { tool: current.effect, action: '核验原操作记录', target: row.id.slice(0, 12), evidence: proof,
                next: current.cancelled ? '已停止后续动作' : plan ? '读取经授权的资料' : '查看已核验结果', trust: 'verified' });
        });
        this.wake();
    }
    async execute(row, link, controller) {
        const db = this.db, signal = controller.signal;
        const cutoff = row.effect ? Math.min(db.now() + 6000, link.grant.expires) : Math.min(row.deadline, db.now() + 15_000);
        const timer = setTimeout(() => controller.abort(), Math.max(1, cutoff - db.now()));
        const check = () => {
            signal.throwIfAborted();
            const fresh = db.get(row.id);
            requireThat(fresh?.state === 'running' && !db.paused && !db.scopePaused(row.scope) && !fresh.paused && link.validity() &&
                db.now() < cutoff && (!!row.effect || !fresh.cancelled), 'interrupted');
        };
        const guarded = async (fn) => {
            check();
            let cancel = () => { };
            const stopped = new Promise((_, reject) => {
                cancel = () => reject(Error('interrupted'));
                signal.addEventListener('abort', cancel, { once: true });
            });
            try {
                const result = await Promise.race([fn(), stopped]);
                check();
                return result;
            }
            finally {
                signal.removeEventListener('abort', cancel);
            }
        };
        const approve = (reason) => this.finish(row.id, 'approval', reason);
        try {
            check();
            const actions = link.grant.actions;
            if (!row.effect && !['ask', 'advise'].includes(row.kind) && prohibited.test(row.goal))
                return approve('目标涉及高风险操作，未执行');
            if (row.kind === 'preference') {
                if (!actions.includes('memory') || row.source !== 'user')
                    return approve('未授权保存偏好');
                return this.finish(row.id, 'done', '已保存用户偏好', undefined, link);
            }
            const route = transmission(row);
            if (route === 'control') {
                const windows = this.#windows;
                if (!windows || !link.team() || !actions.includes('window') || !link.grant.window)
                    return row.effect ? this.quarantine(row, '原窗口接收端不可用') : approve('缺少独立窗口授权或已登记的执行宿主');
                const proof = await guarded(() => windows.perform(db, row, link, signal, !!row.effect));
                if (!proof)
                    return this.quarantine(row, '未收到可核验的控件回读');
                return this.settled(row, link, '原动作 ' + proof.receiptId.slice(0, 12) + ' · ' + proof.observedSHA256.slice(0, 12));
            }
            if (route === 'model.route' || route === 'message.send') {
                if (!this.#receivers || (route === 'model.route' ? !actions.includes('model') : !actions.includes('message'))) {
                    if (row.effect)
                        return this.quarantine(row, '原接收端未登记');
                    return approve(route === 'model.route' ? '模型路由尚未获授权' : 'Worker 消息接收端未登记');
                }
                const packet = makePacket(row, link, route);
                const port = this.#receivers.original(link.grant.binding, packet, signal);
                if (!port)
                    return row.effect ? this.quarantine(row, '原接收端未连接') : approve('无受信目标接收端');
                const expected = requestFor(row, link, packet);
                const reply = await guarded(() => deliver(db, link, row, packet, port, signal, !!row.effect));
                if (reply.state === 'applied') {
                    requireThat(ports.provenOperation(db, expected, reply.result), 'unproven result');
                    const plan = 'documents' in reply.result ? reply.result.documents.map(safeStep) : undefined;
                    return this.settled(row, link, '回执 ' + reply.proof.receiptId.slice(0, 16) + ' · 版本 ' + reply.proof.revision, plan);
                }
                if (!db.get(row.id)?.effect)
                    return approve('原操作未获接收端授权');
                if (reply.state === 'not-started') {
                    db.transaction(() => {
                        db.run("UPDATE jobs SET effect='' WHERE id=?", row.id);
                        db.release(row.id);
                    });
                    return this.finish(row.id, 'failed', '接收端已确认未执行，保留原编号');
                }
                return this.quarantine(row, reply.state === 'refused' || reply.state === 'conflict' ? '接收端拒绝或记录冲突，保留原操作' : '接收状态未知');
            }
            const plan = checkPoint(row);
            if (plan.length === 0) {
                const experience = db.recall(link, 'experience');
                const next = researchPlan(row, link, experience);
                if (!next.length)
                    return approve('当前授权没有可用的项目资料或网页');
                return this.requeue(row, next, 0, '', { tool: 'OrcaLive', action: '规划检索顺序', target: link.grant.binding.taskId,
                    evidence: '授权资料 ' + next.length + ' 项，已验证经验 ' + experience.length + ' 条', next: '核对 ' + next[0].id, trust: 'verified' });
            }
            const item = plan[row.cursor];
            const doc = link.grant.documents.find(d => d.id === item?.id);
            requireThat(item && doc && item.state === 'next' && plan.length <= link.grant.maxSteps, 'invalid checkpoint');
            const label = sourceLabel(doc), tool = toolFor(doc, row.goal);
            const query = terms(row.goal).join('、');
            db.note(row.id, { tool, action: '查询 ' + (query || '授权资料'), target: label,
                evidence: '第 ' + (row.cursor + 1) + ' / ' + plan.length + ' 项', next: '核对文件摘要与命中行', trust: 'verified' });
            this.wake();
            let result;
            try {
                result = await guarded(() => inspectSource(doc, row.goal, link, signal));
            }
            catch {
                check();
                result = { id: item.id, state: 'unavailable', evidence: '资料不可用或指纹不一致', proof: '' };
            }
            check();
            plan[row.cursor] = result;
            const cursor = row.cursor + 1;
            if (result.state === 'verified') {
                const summary = redact(result.evidence, 240);
                const note = { tool, action: '核对检索结果', target: label, evidence: summary,
                    next: row.source === 'worker' ? '登记并核对 Worker 反馈' : '查看结果', trust: 'verified' };
                if (row.source === 'worker' && actions.includes('message'))
                    return this.requeue(row, plan, cursor, summary, note);
                db.run('UPDATE jobs SET cursor=?,plan=? WHERE id=?', cursor, canonical(plan), row.id);
                return this.finish(row.id, 'done', summary, note, link);
            }
            if (cursor < plan.length)
                return this.requeue(row, plan, cursor, '', { tool, action: '核对资料', target: label,
                    evidence: result.evidence, next: '改查其他已授权资料 ' + plan[cursor].id,
                    trust: result.state === 'miss' ? 'verified' : 'unknown' });
            db.run('UPDATE jobs SET cursor=?,plan=? WHERE id=?', cursor, canonical(plan), row.id);
            return this.finish(row.id, 'failed', '授权资料中未找到可验证结果');
        }
        catch (error) {
            const fresh = db.get(row.id);
            if (fresh?.effect)
                return this.quarantine(row, '原操作可能已经执行');
            if (!fresh)
                throw error;
            if (fresh.state !== 'running') {
                db.transaction(() => db.release(row.id));
                return;
            }
            if (error instanceof FocusLost || !link.validity() || this.#closing) {
                db.transaction(() => {
                    db.run("UPDATE jobs SET state='paused',paused=1,updated=? WHERE id=?", db.now(), row.id);
                    db.release(row.id);
                    db.note(row.id, { tool: 'OrcaLive', action: '暂停步骤', target: row.id.slice(0, 12),
                        evidence: error instanceof FocusLost ? '窗口身份或焦点变化' : '当前授权已失效或会话中断',
                        next: '重新确认授权和目标', trust: 'unknown' });
                });
                return;
            }
            return this.finish(row.id, signal.aborted || db.now() >= cutoff ? 'expired' : 'failed', signal.aborted ? '步骤已超时，未发送新动作' : '身份、契约或执行证据未通过核对');
        }
        finally {
            clearTimeout(timer);
        }
    }
}
