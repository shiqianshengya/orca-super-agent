import { canonicalHash, exact, plain, redact, requireThat, safeId } from './scope.mjs';
const labels = { unbound: '待绑定', queued: '排队中', running: '执行中', paused: '已暂停',
    approval: '待审批', checking: '待核对', done: '已核验', cancelled: '已取消', failed: '未完成', expired: '已超时' };
const origin = { user: '用户', worker: 'Worker', super: 'Super-Agent', supervisor: 'OrcaLive' };
const memoryLabel = { task: '任务', preference: '偏好', experience: '已验证经验' };
const time = (ms) => new Date(ms).toISOString().slice(11, 19) + ' UTC';
const short = (v) => v.slice(0, 10);
const protocol = 'orca-live.ui/1';
export function panel(agent, current, profile, selection = '', allowUnbound = true) {
    const link = current && agent.currentUserLease(current) ? current : null;
    const db = agent.db;
    const anonymous = current === null && allowUnbound;
    const scope = link?.scope ?? (anonymous ? '' : null);
    const rows = db.all(`SELECT * FROM jobs WHERE scope=? ORDER BY
    CASE state WHEN 'running' THEN 0 WHEN 'checking' THEN 1 WHEN 'queued' THEN 2 ELSE 3 END,updated DESC,rowid DESC LIMIT 36`, scope);
    const selected = rows.find(r => r.id === selection) ?? rows[0];
    const events = selected ? db.all('SELECT * FROM timeline WHERE job=? ORDER BY seq DESC LIMIT 24', selected.id) : [];
    const last = events[0];
    const toolEvent = events.find(n => ['PowerShell', 'HTTPS', '项目文件', 'Windows UI Automation', 'model.route', 'message.send'].includes(n.tool));
    const shown = selected?.state === 'done' && toolEvent ? toolEvent : last;
    const steps = selected ? JSON.parse(selected.plan).length : 0;
    const progress = selected ? labels[selected.state] + (steps ?
        selected.state === 'done' ? ' · 已查 ' + selected.cursor + ' 项' :
            ' · 第 ' + Math.min(selected.cursor + 1, steps) + '/' + steps + ' 项' : '') : '待命';
    const title = link ? link.grant.goal : selected?.goal ?? '等待目标';
    const action = shown ? [shown.trust === 'worker' ? 'Worker 自报' : shown.trust === 'proposal' ? '待审批' : '', shown.tool,
        shown.action, shown.target].filter(Boolean).join(' ') : link ? '等待输入' : '等待 Owner Main 绑定任务与会话';
    const queue = rows.map(r => ({ id: r.id, text: time(r.created) + '  ' + labels[r.state] + ' · ' + origin[r.source] + '  ' + redact(r.goal, 80) }));
    const byParent = (key) => rows.filter(r => r.parent === key);
    const tree = [];
    const seen = new Set();
    function show(row, depth) {
        if (seen.has(row.id))
            return;
        seen.add(row.id);
        tree.push('  '.repeat(Math.min(5, depth)) + (depth ? '└ ' : '') + short(row.id) + ' · ' + labels[row.state] + ' · ' + redact(row.goal, 58));
        for (const child of byParent(row.id))
            show(child, depth + 1);
    }
    for (const r of byParent(null))
        show(r, 0);
    for (const r of rows)
        show(r, 0);
    let memory = [];
    try {
        memory = link ? ['task', 'preference', 'experience'].flatMap(d => agent.remember(link, d).slice(0, 8).map(m => memoryLabel[d] + ' · ' + time(m.at) + ' · ' + short(m.source) + '\n' + redact(m.summary, 160) + '\n范围 ' + short(m.scope) +
            ' · 授权 ' + short(m.grant_id) + ' · 有效至 ' + new Date(m.expires).toISOString().slice(0, 10))) : [];
    }
    catch (error) {
        if (link && !agent.currentUserLease(link))
            return panel(agent, null, profile, '', false);
        throw error;
    }
    const results = rows.filter(r => r.result).map(r => short(r.id) + ' · ' + labels[r.state] + '\n' + redact(r.result, 180));
    const approvals = rows.filter(r => r.state === 'approval').map(r => short(r.id) + ' · ' + redact(r.goal, 90) + '\n' + redact(r.result, 110));
    const details = events.map(n => time(n.at) + ' · #' + n.seq + ' · ' + (n.trust === 'worker' ? 'Worker 自报' : n.trust === 'verified' ?
        '已核验' : n.trust === 'unknown' ? '待核对' : n.trust === 'queued' ? '本机记录' : '建议') + '\n' + n.tool + ' ' + n.action +
        ' ' + n.target + '\n' + redact(n.evidence, 150));
    if (link && !agent.currentUserLease(link))
        return panel(agent, null, profile, '', false);
    const identity = agent.identity;
    const controlScopeStamp = link ? canonicalHash(['orca-live.ui-control-scope/1', identity.agentId, link.scope, link.actor, link.grant.binding.grantSHA256, link.grant.revision]) :
        anonymous ? canonicalHash(['orca-live.ui-control-scope/1', identity.agentId, 'unbound']) : '';
    return { protocol, profile, agent: short(identity.agentId), session: short(identity.sessionId),
        controlScopeStamp, model: link?.grant.modelId ?? identity.model, paused: db.paused || (scope !== null && db.scopePaused(scope)), bound: !!link, intakeAllowed: !!link || anonymous, selected: selected?.id ?? '',
        goal: redact(title, 160), activity: redact(!link && !anonymous ? '\u6388\u6743\u5df2\u9000\u5f79\uff0c\u7b49\u5f85\u65b0\u7684\u53d7\u4fe1\u767b\u8bb0' : action, 170), evidence: shown ? redact(shown.evidence, 145) : '未启动任何外部操作',
        next: !link && !anonymous ? '\u4e0d\u5141\u8bb8\u533f\u540d\u56de\u9000' : last?.next ?? (link ? '提交目标' : '可先保存问题，绑定前不会执行'),
        progress,
        queue, tree, memory, results, approvals, details, count: rows.length,
        context: link ? '任务 ' + redact(link.grant.binding.taskId) + ' · ' + redact(link.grant.binding.workerId) +
            ' · 版本 ' + link.grant.revision + ' · 尝试 ' + link.grant.binding.attempt : '未登记 · 执行关闭' };
}
export function serve(agent, current, profile) {
    let pending = '', last = '', selection = '', seq = 0, blocked = false, closed = false;
    // Anonymous intake is a distinct initial channel state, not a fallback from a retired user.
    // A trusted embedding can explicitly provide a newly registered lease; an observed retired
    // lease object never becomes current again in this UI session.
    let sawAuthority = false, prior = null;
    const retired = new WeakSet();
    const drop = () => { if (prior) {
        retired.add(prior);
        prior = null;
    } selection = ''; };
    const authorization = () => {
        let supplied;
        try {
            supplied = current();
        }
        catch {
            sawAuthority = true;
            drop();
            return { link: null, anonymous: false };
        }
        if (supplied === null) {
            if (prior)
                drop();
            return { link: null, anonymous: !sawAuthority };
        }
        sawAuthority = true;
        if (!supplied || typeof supplied !== 'object') {
            drop();
            return { link: null, anonymous: false };
        }
        if (prior && prior !== supplied) {
            if (!agent.currentUserLease(prior))
                drop();
            else {
                prior = null;
                selection = '';
            }
        }
        if (!agent.currentUserLease(supplied) || retired.has(supplied)) {
            retired.add(supplied);
            if (prior === supplied)
                drop();
            return { link: null, anonymous: false };
        }
        prior = supplied;
        return { link: supplied, anonymous: false };
    };
    const send = (reply = '', id = '', expected) => {
        if (closed || (blocked && !reply))
            return;
        const { link, anonymous } = authorization();
        const view = panel(agent, link, profile, selection, anonymous);
        if (link && !view.bound) {
            retired.add(link);
            if (prior === link)
                drop();
        }
        if (expected && (expected.link !== link || expected.anonymous !== anonymous || !view.intakeAllowed))
            reply = 'denied';
        const digest = canonicalHash(view);
        if (!reply && digest === last)
            return;
        last = digest;
        const frame = JSON.stringify({ ...view, seq: ++seq, reply, id }) + '\n';
        if (frame.length > 65536 || process.stdout.writableLength > 262144) {
            void end();
            return;
        }
        blocked = !process.stdout.write(frame);
    };
    const accept = (line) => {
        let id = '';
        try {
            const request = JSON.parse(line);
            requireThat(exact(request, ['protocol', 'action', 'id', 'text']) && request.protocol === protocol &&
                safeId(request.id) && typeof request.text === 'string', 'invalid frame');
            id = request.id;
            const active = authorization(), { link, anonymous } = active;
            requireThat(link !== null || anonymous, 'invalid or revoked UI authority');
            const reply = (status) => send(status, id, active);
            if (request.action === 'submit') {
                const goal = plain(request.text);
                if (link)
                    agent.submit(link, { id, goal, priority: 1, kind: 'assist' });
                else
                    agent.hold(id, goal);
                selection = '';
                reply('durable');
            }
            else if (request.action === 'lookup' || request.action === 'select') {
                const row = agent.db.get(id);
                if (!row || row.scope !== (link?.scope ?? ''))
                    return reply('unknown');
                selection = id;
                reply(request.action === 'lookup' ? 'durable' : 'selected');
            }
            else if (request.action === 'pause' || request.action === 'resume' || request.action === 'stop') {
                requireThat(request.text === '', 'no free form commands');
                agent.controlScope(request.action, link, id);
                reply('controlled');
            }
            else if (request.action === 'control_lookup') {
                requireThat(['pause', 'resume', 'stop'].includes(request.text), 'original control action required');
                const receipt = agent.originalControl(id, link);
                reply(!receipt ? 'unknown' : receipt.action === request.text ? 'controlled' : 'denied');
            }
            else if (request.action === 'forget') {
                requireThat(link && ['preference', 'experience', 'task'].includes(request.text), 'no memory access');
                agent.forget(link, request.text);
                reply('cleared');
            }
            else
                send('denied', id);
        }
        catch {
            send('denied', id);
        }
    };
    const timer = setInterval(() => send(), 75);
    const end = async () => {
        if (closed)
            return;
        closed = true;
        clearInterval(timer);
        process.stdin.destroy();
        await agent.close();
    };
    process.stdout.on('drain', () => { blocked = false; send(); });
    process.stdout.on('error', () => void end());
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (input) => {
        for (const c of input) {
            if (closed)
                return;
            if (c === '\n') {
                accept(pending.trimEnd());
                pending = '';
            }
            else {
                pending += c;
                if (pending.length > 8192) {
                    void end();
                    return;
                }
            }
        }
    });
    process.stdin.on('end', () => void end());
    process.stdin.on('error', () => void end());
    send('ready');
}
