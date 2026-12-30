// A model routing call is a separate paid effect. The application may inject
// a trusted provider gateway. No endpoint URL or API key creates a gateway.
import { randomUUID } from 'node:crypto';
import { CONTRACT, ENVELOPE, bytesHash, canonical, canonicalHash, identifier, rejection } from './contract-v2.mjs';
import { conditional, statusOnly } from './native-v2.mjs';
import { authorized, versionedFailure } from './execution-fence.mjs';
import { originalOperation, provenOperation, pendingOperations } from './operation-journal.mjs';
import { digest } from './policy-decisions.mjs';
const number = (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const whole = (n) => number(n) && n > 0;
function exact(x, keys) {
    return !!x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype &&
        Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}
const criteria = (t) => digest([t.id, t.version, t.attempt, t.goal, t.constraints, t.acceptance, t.instructions, t.worktreeId, t.worktreePath]);
const terms = (t) => canonicalHash([t.accountId, t.authorizationId, t.authorizationExpiresAt, t.provider, t.model,
    t.modelVersion, t.endpointSHA256, t.retention, t.maxCalls, t.maxCostMicros, t.receiverId, t.queueScope]);
// Count the entire authorization, including sibling and unrelated tasks. An
// unresolved charge holds the account, even under a different authorization.
// The authoritative service must also enforce the same caps across queues.
function totals(db, id, t) {
    const query = "SELECT task_id,kind,payload FROM events WHERE kind IN ('router_intent','router_usage_v2') ORDER BY seq";
    const statement = db.statement(query), rows = statement.iterate();
    const sent = new Set(), paid = new Set(), open = new Map();
    let spent = 0;
    for (const row of rows) {
        const e = JSON.parse(String(row.payload));
        if (e.contract !== CONTRACT) {
            if (row.task_id === id)
                return versionedFailure('unmetered-router-history');
            continue;
        }
        if (!identifier(e.key))
            return versionedFailure('missing-paid-operation');
        if (row.kind === 'router_intent') {
            const target = e.target;
            if (!target || target.taskId !== row.task_id || target.operationId !== e.key ||
                !identifier(target.accountId) || !identifier(target.authorizationId))
                return versionedFailure('unbound-router-history');
            if (target.authorizationId === t.authorizationId) {
                if (terms(target) !== terms(t) || sent.has(e.key) || target.call !== sent.size + 1 ||
                    target.remainingMicros !== t.maxCostMicros - spent || sent.size !== paid.size)
                    return versionedFailure('changed-billing-authorization');
                sent.add(e.key);
            }
            if (target.accountId === t.accountId || row.task_id === id) {
                if (open.has(e.key))
                    return versionedFailure('duplicate-router-operation');
                open.set(e.key, target);
            }
        }
        else {
            const target = open.get(e.key);
            if (!target) {
                if (e.accountId === t.accountId || e.authorizationId === t.authorizationId || row.task_id === id)
                    return versionedFailure('unmatched-charge');
                continue;
            }
            if (target.taskId !== row.task_id || e.accountId !== target.accountId || e.authorizationId !== target.authorizationId ||
                e.termsSHA256 !== terms(target) || !number(e.usage?.costMicros) || e.usage.costMicros > target.remainingMicros ||
                e.meterSHA256 !== canonicalHash([e.requestSHA256, e.receiptSHA256, e.providerRequestId, e.usage]))
                return versionedFailure('conflicting-usage');
            open.delete(e.key);
            if (target.authorizationId === t.authorizationId) {
                if (!sent.has(e.key) || paid.has(e.key))
                    return versionedFailure('duplicate-usage');
                paid.add(e.key);
                spent += e.usage.costMicros;
            }
        }
    }
    if (statement.sourceSQL !== query)
        return versionedFailure('unbound-router-history');
    if (!number(spent))
        return versionedFailure('cost-overflow');
    return { sent, paid, spent, open };
}
function plan(router, task, key, g, db) {
    const { provider, model, modelVersion, endpoint, retention, maxCalls, maxCostMicros, accountId, authorizationId, authorizationExpiresAt } = router;
    const p = g.pin;
    if (router.contract !== CONTRACT || !identifier(provider) || !identifier(model) || !identifier(modelVersion) ||
        !identifier(accountId) || !identifier(authorizationId) || !whole(authorizationExpiresAt) ||
        authorizationExpiresAt <= Date.now() || authorizationExpiresAt > 8640000000000000 ||
        typeof endpoint !== 'string' || !identifier(retention) || !whole(maxCalls) || !whole(maxCostMicros) ||
        ![p.receiverId, p.runtimeId, p.queueScope].every(identifier) || p.queueScope !== db.queueIdentity() ||
        canonical(p) !== canonical(g.peer.principal))
        return versionedFailure('missing-provider-capability');
    const url = new URL(endpoint);
    if (url.username || url.password || url.search || url.hash || url.href !== endpoint ||
        (url.protocol !== 'https:' && !(url.hostname === '127.0.0.1' && url.protocol === 'http:')))
        return versionedFailure('unapproved-endpoint');
    const grant = { accountId, authorizationId, authorizationExpiresAt, provider, model, modelVersion, endpointSHA256: bytesHash(endpoint),
        retention, maxCalls, maxCostMicros, receiverId: p.receiverId, queueScope: p.queueScope };
    const { sent, paid, spent, open } = totals(db, task.id, grant);
    if (open.size || sent.size !== paid.size || sent.size >= maxCalls || spent >= maxCostMicros)
        return versionedFailure('provider-limit');
    return { ...grant, call: sent.size + 1, remainingMicros: maxCostMicros - spent, taskId: task.id, version: task.version,
        operationId: key, runtimeId: p.runtimeId };
}
function valid(p, r, d) {
    try {
        const target = p.target;
        return exact(r, ['protocol', 'source', 'target', 'contentSHA256', 'budgetSHA256', 'receiverRequestId', 'providerRequestId', 'usage', 'decision']) &&
            r.protocol === ENVELOPE && r.source === 'provider-operation-history' && canonical(r.target) === canonical(target) &&
            r.contentSHA256 === p.contentSHA256 && r.budgetSHA256 === p.budgetSHA256 && r.receiverRequestId === d.requestId &&
            identifier(r.providerRequestId) && r.providerRequestId !== p.key && r.providerRequestId !== d.requestId &&
            exact(r.usage, ['inputTokens', 'outputTokens', 'costMicros']) && number(r.usage.inputTokens) &&
            number(r.usage.outputTokens) && number(r.usage.costMicros) && r.usage.costMicros <= target.remainingMicros &&
            exact(r.decision, ['action', 'phase', 'workerId', 'reason', 'instructions']) &&
            ['dispatch', 'review', 'needs_input'].includes(String(r.decision.action)) &&
            ['investigate', 'implement', 'verify'].includes(String(r.decision.phase)) &&
            typeof r.decision.reason === 'string' && !!r.decision.reason.trim() && typeof r.decision.instructions === 'string' &&
            (r.decision.action === 'needs_input' ? r.decision.workerId === null : identifier(r.decision.workerId)) && !rejection(r);
    }
    catch {
        return false;
    }
}
function reservation(db, p) {
    const id = p.target.taskId;
    const rows = db.statement("SELECT kind,payload FROM events WHERE task_id=? AND ((kind='budget_reserved' AND json_extract(payload,'$.operationId')=?) OR (kind='router_intent' AND json_extract(payload,'$.key')=?)) ORDER BY seq").all(id, p.key, p.key);
    if (rows.length !== 2 || rows[0]?.kind !== 'budget_reserved' || rows[1]?.kind !== 'router_intent')
        return false;
    const counts = totals(db, id, p.target);
    if (counts.open.size !== 1 || !counts.open.has(p.key))
        return false;
    return canonicalHash(JSON.parse(String(rows[0].payload))) === p.budgetSHA256 &&
        canonical(JSON.parse(String(rows[1].payload))) === canonical(p) && counts.sent.size === p.target.call &&
        counts.paid.size === p.target.call - 1 && counts.spent === p.target.maxCostMicros - p.target.remainingMicros;
}
function proofOfCharge(db, p, r) {
    const original = originalOperation(db, 'model.route', p.key);
    if (!original || original.taskId !== p.target.taskId || original.runVersion !== p.version ||
        original.targetSHA256 !== canonicalHash(p.target) || original.contentSHA256 !== p.contentSHA256 ||
        original.budgetSHA256 !== p.budgetSHA256 || original.queueScope !== db.queueIdentity() || !provenOperation(db, original, r))
        return versionedFailure('unproven-model-usage');
    const receiptSHA256 = canonicalHash(r);
    return { contract: CONTRACT, key: p.key, accountId: p.target.accountId, authorizationId: p.target.authorizationId,
        termsSHA256: terms(p.target), meterSHA256: canonicalHash([original.requestSHA256, receiptSHA256, r.providerRequestId, r.usage]),
        provider: p.target.provider, model: p.target.model, modelVersion: p.target.modelVersion,
        endpointSHA256: p.target.endpointSHA256, providerRequestId: r.providerRequestId, receiverRequestId: r.receiverRequestId,
        requestSHA256: original.requestSHA256, receiptSHA256, usage: r.usage };
}
export function settleModel(db, task, p, r) {
    if (canonical(task.routerIntent) !== canonical(p) || task.id !== p.target.taskId || !reservation(db, p))
        return versionedFailure('reservation-lost');
    const charge = proofOfCharge(db, p, r);
    const dedupe = 'router-usage-v2:' + canonicalHash([charge.provider, charge.endpointSHA256, charge.providerRequestId]);
    if (Number(db.event(task.id, 'router_usage_v2', charge, dedupe)) !== 1)
        return versionedFailure('provider-request-reused');
    return charge;
}
export async function routeModel(c) {
    const { db, owner, gateway: g, task, router } = c;
    if (!g)
        return versionedFailure('authenticated-model-receiver-required');
    const key = randomUUID(), requestContext = c.policyHash(), expected = criteria(task);
    const content = Buffer.from(JSON.stringify({ system: c.system, input: c.input }), 'utf8');
    const contentSHA256 = bytesHash(content);
    let prepared;
    const registered = db.change(task.id, row => {
        if (!authorized(db, owner) || row.state !== 'routing' || row.routerIntent || db.pausedBy(row) ||
            criteria(row) !== expected || pendingOperations(db).some(x => x.taskId === task.id))
            return false;
        const quote = c.quote();
        if (!quote || quote.blocked !== false || quote.wouldBlock !== false || !whole(quote.units))
            return false;
        const target = plan(router, row, key, g, db);
        const budget = { ...quote, workerId: 'router', version: row.version, operationId: key };
        const p = { contract: CONTRACT, key, version: row.version, criteria: expected, target, requestContext, contentSHA256,
            budgetSHA256: canonicalHash(budget) };
        if (Number(db.event(row.id, 'budget_reserved', budget, 'router-budget-v2:' + key)) !== 1 ||
            Number(db.event(row.id, 'router_intent', p, 'router-intent-v2:' + key)) !== 1)
            return versionedFailure('reservation-conflict');
        row.routerIntent = p;
        prepared = p;
    });
    const p = prepared;
    if (!registered || !p)
        return versionedFailure('missing-router-reservation');
    const eligible = () => {
        const row = db.get(task.id);
        return p.target.authorizationExpiresAt > Date.now() && row.state === 'routing' && !db.pausedBy(row) && criteria(row) === expected && c.policyHash() === requestContext &&
            canonical(row.routerIntent) === canonical(p) && reservation(db, p);
    };
    const r = await conditional({ db, owner, peer: g.peer, pin: g.pin, kind: 'model.route', key, target: p.target, resource: ['routing', task.id],
        argv: ['model', 'route', p.target.provider, p.target.model, p.target.modelVersion], content, budgetSHA256: p.budgetSHA256,
        subject: { taskId: task.id, runVersion: task.version, attempt: task.attempt + 1, launchToken: key }, eligible,
        validate: (value, d) => valid(p, value, d) });
    if (!eligible() || !authorized(db, owner))
        return versionedFailure('routing-authority-changed');
    return { pin: p, result: r, eligible };
}
// The successor obtains only usage/receipt evidence, never a command to dispatch
// the old decision. A new user action is required after a lost paid response.
export async function reconcileModel(db, owner, g, task) {
    const p = task.routerIntent;
    if (!p || !g || p.contract !== CONTRACT || task.state !== 'needs_input' || task.run || !authorized(db, owner))
        return false;
    if (p.target?.taskId !== task.id || p.target.operationId !== p.key || p.target.receiverId !== g.pin.receiverId ||
        p.target.runtimeId !== g.pin.runtimeId || p.target.queueScope !== g.pin.queueScope ||
        canonical(g.pin) !== canonical(g.peer.principal) || !reservation(db, p))
        return false;
    const result = await statusOnly(db, owner, g.peer, 'model.route', p.key, (r, d) => valid(p, r, d));
    if (!result) {
        const veto = pendingOperations(db).find(o => o.kind === 'model.route' && o.operationId === p.key && o.state === 'refused');
        if (veto && veto.reason && veto.reason !== task.detail)
            db.change(task.id, row => {
                if (!authorized(db, owner) || row.state !== 'needs_input' || row.run || canonical(row.routerIntent) !== canonical(p))
                    return false;
                row.detail = veto.reason;
            });
        return false;
    }
    return !!db.change(task.id, row => {
        if (!authorized(db, owner) || row.state !== 'needs_input' || row.run || canonical(row.routerIntent) !== canonical(p))
            return false;
        const charge = settleModel(db, row, p, result);
        db.event(task.id, 'router_reconciled', charge, 'router-reconciled-v2:' + p.key);
        delete row.routerIntent;
        row.detail = '原模型请求及用量已核对，未重发或执行原建议。请确认后续操作。';
    });
}
