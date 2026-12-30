import { canonicalHash, exact, isHash, localScopeCurrent, plain, positive, redact, requireThat, safeId } from './scope.mjs';
export class Supervisor {
    db;
    constructor(db) { this.db = db; }
    observe(worker, advisor, event) {
        const db = this.db, now = db.now(), scope = worker.scope;
        requireThat(worker.source === 'worker' && advisor.source === 'supervisor' && scope === advisor.scope &&
            worker.validity() && advisor.validity() &&
            exact(event, ['scope', 'seq', 'at', 'phase', 'tool', 'target', 'action', 'outputSHA256', 'milestone',
                'completed', 'retry', 'retryLimit', 'until', 'proof']) && event.scope === scope &&
            positive(event.seq) && positive(event.at) && event.at <= now && now - event.at <= 120_000 &&
            ['working', 'waiting-input', 'long-running', 'retrying', 'silent', 'progress', 'blocked'].includes(event.phase) &&
            [event.completed, event.until, event.retry, event.retryLimit].every(n => Number.isSafeInteger(n) && n >= 0) &&
            event.retryLimit <= 16 && isHash(event.outputSHA256) && safeId(event.milestone) && safeId(event.tool) &&
            typeof event.proof === 'string' && event.proof.length <= 256, 'invalid event');
        const target = plain(event.target, 80), action = plain(event.action, 70);
        const fingerprint = canonicalHash([event.tool, target, action, event.outputSHA256, event.completed, event.milestone]);
        const hash = canonicalHash(event);
        const verified = worker.verify(event);
        // An unverified observation is valid only while both original scopes are
        // still current. The independent event/advisor callbacks can retire
        // either lease. Check both live authorities and THEN both local
        // memberships without another reentrant external callback.
        requireThat(worker.validity() && advisor.validity() && localScopeCurrent(worker) && localScopeCurrent(advisor), 'stale observation authority');
        const observe = () => {
            const last = db.one('SELECT * FROM progress WHERE scope=? ORDER BY seq DESC LIMIT 1', scope);
            if (last && event.seq <= last.seq) {
                const same = db.one('SELECT * FROM progress WHERE scope=? AND seq=?', scope, event.seq);
                requireThat(same?.event_hash === hash, 'event conflict');
                return { status: 'duplicate' };
            }
            requireThat(event.seq === (last?.seq ?? 0) + 1 && event.at >= (last?.at ?? 0), 'missing or reordered progress');
            const legitimate = event.phase === 'progress' || event.phase === 'waiting-input' || event.phase === 'silent' ||
                (event.phase === 'long-running' && event.until > now && event.until <= worker.grant.expires) ||
                (event.phase === 'retrying' && event.retry < event.retryLimit && event.until > now && event.until <= worker.grant.expires);
            const allowed = worker.grant.allowedMilestones;
            const tag = legitimate ? 'expected' : !verified ? 'self' : allowed.length && !allowed.includes(event.milestone) ? 'drift' : 'working';
            db.run('INSERT INTO progress VALUES(?,?,?,?,?,?,?,?,?,?)', scope, event.seq, event.at, tag, fingerprint, event.milestone, redact(event.tool, 40), target, Number(verified), hash);
            const active = db.all("SELECT id FROM jobs WHERE scope=? AND state IN ('running','queued','checking')", scope);
            for (const job of active)
                db.note(job.id, { tool: event.tool, action, target, evidence: 'Worker #' + event.seq + ' · ' + event.outputSHA256.slice(0, 12),
                    next: legitimate ? '等待已声明的检查点' : '跟踪下一条进展', trust: verified ? 'verified' : 'worker' });
            if (legitimate || !verified || !advisor.grant.actions.includes('message'))
                return { status: tag };
            const rows = db.all('SELECT * FROM progress WHERE scope=? ORDER BY seq DESC LIMIT 4', scope);
            const drift = tag === 'drift' && rows.length >= 2 && rows[1]?.tag === 'drift' &&
                rows[1].milestone === event.milestone && event.at - rows[1].at >= 5000;
            const loop = rows.length === 4 && event.at - rows[3].at >= 30_000 &&
                rows.every(r => r.tag === 'working' && r.fingerprint === fingerprint && r.verified === 1);
            if (!drift && !loop)
                return { status: 'observed' };
            const problem = canonicalHash([scope, drift ? 'drift' : 'repeat', drift ? event.milestone : fingerprint]);
            const first = db.one("SELECT * FROM notices WHERE scope=? AND problem=? AND phase='ask'", scope, problem);
            const phase = first ? 'advise' : 'ask';
            if (first && (!first.reply || db.get(first.id)?.state !== 'done'))
                return { status: 'awaiting-reason' };
            if (db.one("SELECT id FROM notices WHERE scope=? AND (reply='' OR created>?)", scope, now - 60_000) ||
                db.one('SELECT id FROM notices WHERE scope=? AND problem=? AND phase=?', scope, problem, phase) ||
                db.one('SELECT count(*) n FROM notices WHERE scope=? AND created>?', scope, now - 600_000).n >= 3)
                return { status: 'limited' };
            const id = 'advice-' + canonicalHash([problem, phase]).slice(0, 32);
            const ref = '#' + (drift ? event.seq - 1 : event.seq - 3) + '–' + event.seq + ' · ' + event.outputSHA256.slice(0, 12);
            const text = (drift ? '里程碑与现有目标不一致' : '相同动作和输出未推进') + '（' + ref + '，' + event.tool + ' ' + target + '）。' +
                (first ? (drift ? '请对照已批准的目标版本和验收项，确认范围后再继续。' : '请先核对上一次执行回执与输入差异，再选择其他已授权的验证方法。') :
                    '请说明是否在等待输入、执行长任务或按计划重试，以及下一检查点。');
            db.run('INSERT INTO notices(id,scope,problem,phase,created,updated,ref) VALUES(?,?,?,?,?,?,?)', id, scope, problem, phase, now, now, ref);
            db.insert({ id, kind: phase, goal: text, priority: 2 }, advisor);
            return { status: phase, id };
        };
        return db.transaction(() => {
            const both = () => localScopeCurrent(worker) && localScopeCurrent(advisor);
            requireThat(both(), 'stale observation authority');
            // Store.insert may consult the independent advisor again AFTER progress
            // and notice writes. A callback can retire either original local lease.
            // A failed final fence throws inside the transaction; all of this
            // observation's rows and advice roll back, not just the final job.
            const result = observe();
            requireThat(both(), 'stale observation authority before commit');
            return result;
        });
    }
    acknowledge(worker, id, reason) {
        requireThat(worker.source === 'worker' && worker.validity() && safeId(id), 'unbound response');
        const db = this.db, reply = plain(reason, 220);
        return db.transaction(() => {
            const notice = db.one('SELECT * FROM notices WHERE id=? AND scope=?', id, worker.scope);
            requireThat(notice && db.get(id)?.state === 'done', 'unverified delivery');
            if (notice.reply) {
                requireThat(notice.reply === reply, 'reply conflict');
                return false;
            }
            db.run("UPDATE notices SET reply=?,updated=? WHERE id=? AND reply=''", reply, db.now(), id);
            db.note(id, { tool: 'Worker', action: '回复原因', target: worker.grant.binding.workerId, evidence: reply,
                next: '继续核对后续进展', trust: 'worker' });
            return true;
        });
    }
}
