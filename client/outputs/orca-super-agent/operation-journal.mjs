import { CONTRACT, canonical, canonicalHash, capability, classify, matchingReadback, validIntent, identifier, isHash, rejection } from './contract-v2.mjs';
const known = (d) => d?.state === 'not-started' || d?.state === 'applied' ? d : null;
function validKnown(d, i) {
    if (!identifier(d.requestId) || [i.operationId, i.dispatchKey, i.launchToken].includes(d.requestId) || !Number.isSafeInteger(d.revision) || d.revision < 1)
        return false;
    return d.state === 'not-started' ? Object.keys(d).length === 3 :
        Object.keys(d).length === 5 && identifier(d.receiptId) && isHash(d.resultSHA256) &&
            ![i.operationId, i.dispatchKey, i.launchToken, d.requestId].includes(d.receiptId);
}
// A stored positive ACK cannot switch receipts. A confirmed no-effect claim
// may become applied only at a later revision after the original key's retry.
function coherent(a, b, retried) {
    if (!a)
        return true;
    if (a.requestId !== b.requestId || b.revision < a.revision)
        return false;
    if (a.state === 'applied')
        return b.state === 'applied' && a.receiptId === b.receiptId && a.resultSHA256 === b.resultSHA256;
    return b.state === 'not-started' || (retried && b.revision > a.revision);
}
function bound(row) {
    if (!row)
        return null;
    return row.identity && (!row.high || row.identity.revision >= row.high.revision) ? row.identity : row.high;
}
// Identity observations never serve as execution, result or usage proof.
function identityOf(i, wire, at) {
    const d = known(classify(i, wire, at?.requestId, at?.revision));
    return d ? { requestId: d.requestId, revision: d.revision, proofSHA256: canonicalHash(wire) } : undefined;
}
const blocked = (reason) => ({ state: 'unknown', reason });
const fail = () => { throw Error('版本化原操作账或授权已变化，停止新请求。'); };
const idFor = (i) => canonicalHash([i.kind, i.dispatchKey]);
const stateAllowed = {
    'prepared': ['admitted'], 'admitted': ['applied', 'unknown', 'not-started', 'refused', 'conflict'],
    'not-started': ['retry-admitted', 'refused', 'conflict'], 'retry-admitted': ['applied', 'unknown', 'refused', 'conflict'],
    'unknown': ['unknown', 'applied', 'conflict', 'refused'], 'refused': [], 'conflict': ['conflict', 'refused'], 'applied': ['applied', 'refused', 'conflict']
};
const family = (i) => ['agent.launch', 'worker.start'].includes(i.kind) ? 'native-launch' :
    ['worker.stop', 'terminal.close'].includes(i.kind) ? 'native-stop' : i.kind;
function sameResource(a, b) {
    return a.resourceSHA256 === b.resourceSHA256 || a.targetSHA256 === b.targetSHA256 ||
        a.taskId === b.taskId || a.operationId === b.operationId || a.dispatchKey === b.dispatchKey;
}
const tag = 'receiver_operation_v2', watermark = 'receiver_watermark_v2';
const dedupe = (id, index) => 'receiver-operation-v2:' + id + ':' + index;
// Validate the chain and the first admission separately. Neither an absent
// transport reply nor an unparseable record is permission for a fresh key.
function extended(id, e, prior) {
    const repeated = prior?.last.step === e.step && (e.step === 'applied' || e.step === 'unknown');
    const stamp = known(e.decision), observation = e.observed ?? null, oldBound = bound(prior), idFloor = e.identityFloor;
    if (e.floorChecked !== undefined && (e.floorChecked !== true || e.step !== 'conflict'))
        return fail();
    if (idFloor !== undefined && (!idFloor || !e.floorChecked || !identifier(idFloor.requestId) ||
        [e.intent.operationId, e.intent.dispatchKey, e.intent.launchToken].includes(idFloor.requestId) || !Number.isSafeInteger(idFloor.revision) || idFloor.revision < 1 ||
        !isHash(idFloor.proofSHA256) || (oldBound && (idFloor.requestId !== oldBound.requestId || idFloor.revision < oldBound.revision))))
        return fail();
    if (prior?.last.step === 'conflict' && e.step === 'conflict' && (!prior.last.floorChecked || !idFloor || (oldBound && idFloor.revision <= oldBound.revision)))
        return fail();
    // Old terminal refusals remain stopped; new refusals retain their exact
    // authenticated request/revision and digests without storing credentials.
    if (e.origin !== undefined) {
        const o = e.origin;
        if (e.step !== 'refused' || !o || !identifier(o.requestId) || [e.intent.operationId, e.intent.dispatchKey, e.intent.launchToken].includes(o.requestId) ||
            !Number.isSafeInteger(o.revision) || o.revision < 1 || !isHash(o.proofSHA256) || (o.resultSHA256 !== undefined && !isHash(o.resultSHA256)) ||
            (oldBound && (oldBound.requestId !== o.requestId || o.revision < oldBound.revision)))
            return fail();
    }
    if (e.observed !== undefined && (!observation || !known(observation) || !validKnown(observation, e.intent)))
        return fail();
    if (stamp && !validKnown(stamp, e.intent))
        return fail();
    const high = observation ?? stamp ?? prior?.high ?? null, retried = !!prior?.retried || e.step === 'retry-admitted';
    if (prior?.high && high && !coherent(prior.high, high, retried))
        return fail();
    if (observation && stamp && !coherent(stamp, observation, retried))
        return fail();
    if (repeated && (!high || (prior?.high && high.revision <= prior.high.revision)))
        return fail();
    if (prior?.last.step === 'applied' && e.step === 'applied' && canonical(e.decision) !== canonical(prior.last.decision))
        return fail();
    return { id, first: prior?.first ?? e, last: e, count: (prior?.count ?? 0) + 1, high, retried, identity: idFloor ?? prior?.identity ?? null };
}
function histories(db) {
    const all = new Map();
    const query = "SELECT task_id,kind,dedupe,payload FROM events WHERE kind IN (?,?) OR dedupe GLOB 'receiver-operation-v2:*' OR dedupe GLOB 'receiver-watermark-v2:*' ORDER BY seq";
    const statement = db.statement(query);
    // Node 22's native iterator does not retain its originating statement.
    // Keep that handle live through iteration, even under forced collection.
    for (const row of statement.iterate(tag, watermark)) {
        if (row.kind === watermark) {
            if (typeof row.payload !== 'string')
                return fail();
            const w = JSON.parse(row.payload);
            if (!validIntent(w.intent) || !known(w.proof) || !validKnown(w.proof, w.intent))
                return fail();
            const id = idFor(w.intent), p = all.get(id);
            if (!p || p.last.step === 'prepared' || p.last.step === 'refused' || p.last.step === 'conflict' || row.task_id !== w.intent.taskId ||
                canonical(w.intent) !== canonical(p.first.intent) || w.entry !== canonicalHash(p.last) ||
                w.previous !== (p.high ? canonicalHash(p.high) : null) || !coherent(p.high, w.proof, p.retried) ||
                (p.high && w.proof.revision <= p.high.revision) || row.dedupe !== 'receiver-watermark-v2:' + id + ':' + w.proof.revision)
                return fail();
            all.set(id, { ...p, high: w.proof });
            continue;
        }
        if (row.kind !== tag || typeof row.payload !== 'string')
            return fail();
        const e = JSON.parse(row.payload);
        if (!validIntent(e.intent) || row.task_id !== e.intent.taskId || !Object.hasOwn(stateAllowed, e.step))
            return fail();
        const id = idFor(e.intent), prior = all.get(id);
        if (row.dedupe !== dedupe(id, prior?.count ?? 0))
            return fail();
        if (!prior) {
            if (e.step !== 'prepared' || e.prior !== null || e.decision !== null)
                return fail();
        }
        else if (e.prior !== canonicalHash(prior.last) || !stateAllowed[prior.last.step].includes(e.step) ||
            canonical(e.intent) !== canonical(prior.first.intent))
            return fail();
        if (e.step === 'applied' && (e.decision?.state !== 'applied' || !identifier(e.decision.receiptId)))
            return fail();
        all.set(id, extended(id, e, prior));
    }
    if (statement.sourceSQL !== query)
        return fail();
    return all;
}
function append(db, i, prior, step, reason = '', decision = null, observed, origin, identityFloor) {
    const id = idFor(i);
    if (prior ? !stateAllowed[prior.last.step].includes(step) : step !== 'prepared')
        return fail();
    const e = { intent: i, step, prior: prior ? canonicalHash(prior.last) : null, reason, decision, ...(observed ? { observed } : {}), ...(origin ? { origin } : {}), ...(step === 'conflict' ? { floorChecked: true } : {}), ...(identityFloor ? { identityFloor } : {}) };
    const next = extended(id, e, prior);
    if (Number(db.event(i.taskId, tag, e, dedupe(id, prior?.count ?? 0))) !== 1)
        return fail();
    return next;
}
function original(db, i, want) {
    const row = histories(db).get(idFor(i));
    if (!row || canonical(row.first.intent) !== canonical(i) || (want && (canonical(row.last) !== canonical(want.last) || canonical(row.high) !== canonical(want.high))))
        return fail();
    return row;
}
// A previously frozen record without the new attribution marker stays frozen.
function frozen(db, i, row, reason, wire) {
    if (row.last.step === 'refused' || (row.last.step === 'conflict' && !row.last.floorChecked))
        return row;
    const floor = bound(row), obs = identityOf(i, wire, floor);
    if (row.last.step === 'conflict' && (!obs || (floor && obs.revision <= floor.revision)))
        return row;
    return append(db, i, row, 'conflict', row.last.step === 'conflict' ? row.last.reason : reason, null, undefined, undefined, obs);
}
function pendingOf(all) {
    return Array.from(all.values()).filter(r => r.last.step !== 'applied').map(({ last: e }) => ({
        taskId: e.intent.taskId, kind: e.intent.kind, operationId: e.intent.operationId, dispatchKey: e.intent.dispatchKey,
        receiverId: e.intent.receiverId, runtimeId: e.intent.runtimeId, queueScope: e.intent.queueScope,
        targetSHA256: e.intent.targetSHA256, requestSHA256: e.intent.requestSHA256, state: e.step, reason: e.reason,
        next: 'read-only operation history'
    }));
}
// A durable reservation can survive a crash before journal preparation, or
// after authenticated readback but before the local settlement transaction. Neither
// interval may disappear from the read-only pending-effects view.
export function pendingOperations(db) { return pendingOf(histories(db)); }
export function unresolvedEffects(db, scope) {
    // Both production callers hold one SQLite read snapshot. Validate the
    // entire raw ledger exactly once and never cache beyond this invocation.
    const all = histories(db);
    const pending = pendingOf(all);
    const keys = new Map();
    const seen = (key, taskId) => {
        const other = keys.get(key);
        if (other !== undefined && other !== taskId)
            return fail();
        if (other !== undefined)
            return true;
        keys.set(key, taskId);
        return false;
    };
    for (const o of pending)
        seen(canonical([o.kind, o.operationId]), o.taskId);
    const query = "SELECT id,json_extract(data,'$.routerIntent') AS pin,'model.route' AS operation FROM tasks WHERE json_extract(data,'$.routerIntent.contract')=? UNION ALL SELECT id,json_extract(data,'$.repositoryIntent'),'repository.create' FROM tasks WHERE json_extract(data,'$.repositoryIntent.contract')=? ORDER BY id";
    const statement = db.statement(query), rows = statement.iterate(CONTRACT, CONTRACT);
    for (const row of rows) {
        const kind = row.operation === 'model.route' ? 'model.route' : 'repository.create';
        const p = JSON.parse(String(row.pin));
        const binding = kind === 'model.route' ? p.target : p.binding;
        if (!identifier(p.key) || binding?.operationId !== p.key || binding.taskId !== row.id || binding.queueScope !== scope ||
            !identifier(binding.runtimeId) || !identifier(binding.receiverId))
            return fail();
        const i = all.get(canonicalHash([kind, p.key]))?.first.intent;
        if (i && (i.queueScope !== scope || i.taskId !== row.id || i.targetSHA256 !== canonicalHash(binding) ||
            i.contentSHA256 !== p.contentSHA256 || i.budgetSHA256 !== p.budgetSHA256))
            return fail();
        const key = canonical([kind, p.key]);
        if (seen(key, binding.taskId))
            continue;
        pending.push({ taskId: binding.taskId, kind, operationId: p.key, dispatchKey: p.key,
            receiverId: binding.receiverId, runtimeId: binding.runtimeId, queueScope: scope,
            targetSHA256: canonicalHash(binding), requestSHA256: i?.requestSHA256 ?? null,
            state: i ? 'unsettled' : 'reserved', reason: kind === 'model.route' ? 'pending-provider-usage' : 'pending-repository-proof', next: 'read-only operation history' });
    }
    if (statement.sourceSQL !== query)
        return fail();
    return pending;
}
// Read-only attribution. A correlation value alone never permits a transmission.
export function operationRecord(db, i) {
    const row = original(db, i), stamp = bound(row);
    return { step: row.last.step, reason: row.last.reason,
        requestId: row.last.origin?.requestId ?? stamp?.requestId,
        revision: row.last.origin?.revision ?? stamp?.revision };
}
export function provenOperation(db, i, result) {
    try {
        const row = original(db, i).last;
        return row.step === 'applied' && row.decision?.state === 'applied' && row.decision.resultSHA256 === canonicalHash(result);
    }
    catch {
        return false;
    }
}
const pinned = (port, i) => port.principal.queueScope === i.queueScope &&
    port.principal.receiverId === i.receiverId && port.principal.runtimeId === i.runtimeId;
async function read(p, i) {
    try {
        if (pinned(p, i))
            return await p.status(i);
    }
    catch { /* read-only proof unavailable */ }
    return null;
}
// A refusal can be part of the signed result rather than the envelope.
// Accept its text only if it is tied to this exact paid request.
function modelVeto(i, d, value) {
    if (i.kind !== 'model.route' || d.state !== 'applied' || value === undefined)
        return;
    try {
        if (canonicalHash(value) === d.resultSHA256)
            return rejection(value);
    }
    catch { /* invalid result cannot authorize */ }
}
// Only the typed proof may authorize nonexecution. No sibling field or
// unbound diagnostic can make that proof stronger or override a replay veto.
function negativeMode(i, p, ack, history, requestId) {
    try {
        const bare = (x) => canonical(x) === canonical({ proof: x.proof });
        if (bare(ack) && bare(history))
            return 'retry';
        if (i.kind !== 'worker.start' || !p.coordinator || !identifier(p.coordinator.runId) || !identifier(p.coordinator.handle))
            return 'conflict';
        for (const code of ['coordinator_not_bound', 'terminal_handle_stale']) {
            const bindingFailure = { code, requestId, requestSHA256: i.requestSHA256,
                runId: p.coordinator.runId, coordinator: p.coordinator.handle };
            if ([ack, history].every(x => canonical(x) === canonical({ proof: x.proof, bindingFailure })))
                return 'binding-rejected';
        }
    }
    catch { /* noncanonical diagnostics cannot authorize replay */ }
    return 'conflict';
}
function checkReply(i, p, response, ack, floor, retried, at) {
    if (!response)
        return blocked('original-history-unavailable');
    const proof = classify(i, response.proof, at?.requestId, at?.revision);
    if (proof.state === 'refused')
        return { state: 'refused', reason: proof.detail };
    const veto = modelVeto(i, proof, response.result);
    if (veto)
        return { state: 'refused', reason: veto };
    if (proof.state === 'unknown' && ['identity', 'request-or-revision'].includes(proof.reason))
        return { state: 'conflict', reason: 'history-identity-changed' };
    const observation = known(proof);
    if (observation && !coherent(floor, observation, retried))
        return { state: 'conflict', reason: 'contradictory-original-history' };
    if (proof.state !== 'applied' || response.result === undefined)
        return blocked('original-result-unconfirmed');
    if ([response, ...(ack ? [ack] : [])].some(x => canonical(x) !== canonical({ proof: x.proof, result: x.result })))
        return { state: 'conflict', reason: 'unexpected-receipt-fields' };
    if (ack) {
        const check = matchingReadback(i, ack.proof, response.proof, response.result);
        if (check.state !== 'applied' || ack.result === undefined || canonicalHash(ack.result) !== check.resultSHA256)
            return { state: 'conflict', reason: 'ack-history-mismatch' };
    }
    if (canonicalHash(response.result) !== proof.resultSHA256 || !p.validate(response.result, proof))
        return { state: 'conflict', reason: 'result-identity' };
    return { state: 'applied', result: response.result, proof };
}
export async function operate(db, input, port, policy, onlyRead = false) {
    if (!validIntent(input))
        return blocked('invalid-intent');
    const i = Object.freeze({ ...input });
    if (!pinned(port, i))
        return { state: 'read-only', reason: 'receiver-pin-mismatch' };
    const canRead = () => pinned(port, i) && policy.observer() === true;
    const canSend = () => canRead() && policy.current() === true;
    const ready = async () => {
        try {
            return canSend() && capability(i, await port.capability(i)).state === 'authorized';
        }
        catch {
            return false;
        }
    };
    // Do not strand an unsent cancellation on an obsolete lease if capability
    // discovery fails. Commit its first two journal entries and the task's
    // admission together, after discovery. Existing admissions need reads only.
    const atomicStop = !onlyRead && family(i) === 'native-stop' && !!policy.onAdmission;
    const freshStop = atomicStop && db.transaction(() => canRead() && !histories(db).has(idFor(i)));
    if (freshStop && !await ready())
        return { state: 'read-only', reason: 'unverified-capability' };
    let admittedHere = false;
    const previous = db.transaction(() => {
        if (!canRead())
            return fail();
        const all = histories(db), own = all.get(idFor(i));
        if (own && canonical(i) !== canonical(own.first.intent))
            return fail();
        // Adjacent operations on the same resource may be pending (for example a
        // terminal was created, and its Run binding response was lost). That must
        // block a new mutation, not a read-only query of the already registered key.
        if (!onlyRead && (!own || own.last.step === 'prepared')) {
            for (const other of all.values()) {
                if (other.id === idFor(i))
                    continue;
                const prior = other.first.intent;
                if (other.last.step !== 'applied' && sameResource(prior, i))
                    return fail();
                // A second request ID cannot stop the same launch again.
                if (family(i) === 'native-stop' && family(prior) === 'native-stop' && prior.resourceSHA256 === i.resourceSHA256)
                    return fail();
            }
        }
        if (own || onlyRead)
            return own;
        if (!canSend())
            return fail();
        const prepared = append(db, i, undefined, 'prepared');
        if (!freshStop)
            return prepared;
        policy.onAdmission(i, undefined);
        admittedHere = true;
        return append(db, i, prepared, 'admitted');
    });
    if (!previous)
        return blocked('absent-original-admission');
    let row = previous;
    const record = (step, reason, decision = null, wire) => {
        row = db.transaction(() => {
            if (!canRead())
                return fail();
            const latest = original(db, i);
            // A delayed ACK or failed read cannot overwrite or hide a committed
            // terminal decision. A revoked observer still cannot read it.
            if (latest.last.step === 'refused')
                return latest;
            if (step === 'conflict' || latest.last.step === 'conflict')
                return frozen(db, i, latest, reason, wire);
            return append(db, i, original(db, i, row), step, reason, decision);
        });
        const observed = row.last.step;
        if (observed !== 'refused' && observed !== 'conflict' && observed !== 'unknown' && observed !== 'not-started')
            return fail();
        return { state: observed, reason: row.last.reason };
    };
    // Linearize every observed conclusion with the latest durable facts. There
    // is no transport or await under this writer transaction. A competing
    // reader cannot erase an already committed veto, nor a newer revision.
    const settle = (response, ack, supplied = null) => db.transaction(() => {
        if (!canRead())
            return fail();
        row = original(db, i);
        if (row.last.step === 'refused')
            return { state: 'refused', reason: row.last.reason };
        const conflicted = row.last.step === 'conflict';
        const mark = (step, reason, decision = null, observed, origin) => {
            row = append(db, i, row, step, reason, decision, observed, origin);
        };
        const freeze = (reason) => { row = frozen(db, i, row, reason, response?.proof); return { state: 'conflict', reason: row.last.reason }; };
        if (conflicted && !row.last.floorChecked)
            return { state: 'conflict', reason: row.last.reason };
        let floor = row.high;
        let ackClash = false;
        // The ACK may be older than an independently observed revision while
        // status() was pending. Never reduce the durable floor.
        if (supplied && floor) {
            if (supplied.requestId !== floor.requestId)
                return conflicted ? { state: 'conflict', reason: row.last.reason } : freeze('ack-request-changed');
            ackClash = supplied.revision >= floor.revision && !coherent(floor, supplied, row.retried);
        }
        if (supplied && (!floor || supplied.revision > floor.revision))
            floor = supplied;
        let at = bound(row);
        if (floor && (!at || floor.revision > at.revision))
            at = floor;
        let outcome;
        try {
            outcome = checkReply(i, policy, response, ack, floor, row.retried, at);
        }
        catch {
            outcome = { state: 'conflict', reason: 'malformed-result' };
        }
        if (outcome.state === 'refused' && (!conflicted || at)) {
            if (!response)
                return fail();
            const wire = response.proof;
            const origin = { requestId: wire.requestId, revision: wire.revision, proofSHA256: canonicalHash(response.proof) };
            const checked = classify(i, response.proof, at?.requestId, at?.revision);
            if (checked.state === 'applied')
                origin.resultSHA256 = checked.resultSHA256;
            mark('refused', outcome.reason, { state: 'refused', detail: outcome.reason }, undefined, origin);
            return outcome;
        }
        if (conflicted)
            return freeze(row.last.reason);
        if (ackClash)
            return freeze('ack-history-changed');
        if (outcome.state === 'conflict')
            return freeze(outcome.reason);
        const stamp = known(classify(i, response?.proof, floor?.requestId, floor?.revision));
        if (row.last.step === 'not-started') {
            if (stamp?.state === 'not-started') {
                if (!row.high || stamp.revision > row.high.revision) {
                    const w = { intent: i, proof: stamp, entry: canonicalHash(row.last), previous: row.high ? canonicalHash(row.high) : null };
                    if (Number(db.event(i.taskId, watermark, w, 'receiver-watermark-v2:' + row.id + ':' + stamp.revision)) !== 1)
                        return fail();
                }
                return { state: 'not-started', reason: row.last.reason };
            }
            return blocked('original-nonexecution-unconfirmed');
        }
        if (outcome.state === 'applied') {
            if (row.last.step === 'applied') {
                const old = row.last.decision;
                if (old?.state !== 'applied')
                    return fail();
                if (!row.high || outcome.proof.revision > row.high.revision)
                    mark('applied', 'advanced-original-history', old, outcome.proof);
                return { ...outcome, proof: old };
            }
            mark('applied', '', outcome.proof);
            return outcome;
        }
        // Retain the highest authenticated normal observation even when no
        // result body is yet available. It never grants another transmission.
        const high = stamp ?? floor;
        if (row.last.step === 'applied') {
            if (high && (!row.high || high.revision > row.high.revision))
                mark('applied', 'advanced-original-history', row.last.decision, high);
        }
        else if (row.last.step !== 'unknown' || high && (!row.high || high.revision > row.high.revision))
            mark('unknown', outcome.reason, high);
        return outcome;
    });
    const last = row.last;
    if (last.step === 'refused')
        return { state: 'refused', reason: last.reason };
    if (last.step === 'conflict' || last.step === 'not-started') {
        // Never re-admit a frozen operation. Explicit reconciliation may only
        // tighten it to a bound current refusal, or advance its no-effect floor.
        if (onlyRead && bound(row) && (last.step !== 'conflict' || last.floorChecked))
            return settle(await read(port, i), null);
        return { state: last.step, reason: last.reason };
    }
    if (!admittedHere && last.step !== 'prepared')
        return settle(await read(port, i), null);
    if (onlyRead)
        return blocked('prepared-not-sent');
    if (!admittedHere && !await ready())
        return { state: 'read-only', reason: 'unverified-capability' };
    const resultIfTerminal = (state) => state.last.step === 'refused' || state.last.step === 'conflict' ? { state: state.last.step, reason: state.last.reason } : undefined;
    const send = async (proof) => {
        // Commit the admission *before* entering the transport. The second lock
        // protects synchronous handoff only. No promise is awaited under it.
        const admission = admittedHere && !proof ? { row } : db.transaction(() => {
            if (!canRead())
                return fail();
            const latest = original(db, i);
            const terminal = resultIfTerminal(latest);
            if (terminal)
                return { terminal, row: latest };
            if (!canSend())
                return fail();
            const current = original(db, i, row);
            if (proof ? (current.last.step !== 'not-started' || canonical(current.last.decision) !== canonical(proof)) : current.last.step !== 'prepared')
                return fail();
            policy.onAdmission?.(i, proof?.requestId);
            return { row: append(db, i, current, proof ? 'retry-admitted' : 'admitted', '', proof ?? null) };
        });
        row = admission.row;
        if (admission.terminal)
            return { ack: null, terminal: admission.terminal };
        try {
            const sent = db.transaction(() => {
                original(db, i, row);
                if (!canSend())
                    return fail();
                return { pending: port.mutate(i, proof?.requestId) };
            });
            return { ack: await sent.pending };
        }
        catch {
            return { ack: null };
        }
    };
    let transmission = await send();
    if (transmission.terminal)
        return transmission.terminal;
    let ack = transmission.ack;
    for (let count = 0; count < 2; count++) {
        if (!canRead())
            return blocked('observer-revoked');
        if (!ack)
            return record('unknown', 'lost-receipt', row.last.decision);
        const floor = row.high;
        const receipt = classify(i, ack.proof, floor?.requestId, floor?.revision);
        if (receipt.state === 'refused')
            return settle(ack, null);
        const veto = modelVeto(i, receipt, ack.result);
        if (veto)
            return settle(ack, null);
        if (receipt.state === 'unknown') {
            const conflict = receipt.reason === 'identity' || receipt.reason === 'request-or-revision';
            return record(conflict ? 'conflict' : 'unknown', receipt.reason, row.last.decision);
        }
        if (!coherent(floor, receipt, row.retried))
            return record('conflict', 'contradictory-ack', null, ack.proof);
        // Durably learn an authenticated ACK before the asynchronous status call.
        // This separate evidence kind does not alter the public lifecycle event
        // sequence. Retries and recovery consult the same validated history.
        const pre = db.transaction(() => {
            if (!canRead())
                return fail();
            row = original(db, i);
            if (row.last.step === 'refused')
                return { state: 'refused', reason: row.last.reason };
            if (row.last.step === 'conflict') {
                row = frozen(db, i, row, row.last.reason, ack?.proof);
                return { state: 'conflict', reason: row.last.reason };
            }
            if (row.high && receipt.revision < row.high.revision && receipt.requestId === row.high.requestId)
                return blocked('stale-revision');
            if (!coherent(row.high, receipt, row.retried)) {
                row = frozen(db, i, row, 'contradictory-ack', ack?.proof);
                return { state: 'conflict', reason: 'contradictory-ack' };
            }
            if (!row.high || receipt.revision > row.high.revision) {
                const w = { intent: i, proof: receipt, entry: canonicalHash(row.last), previous: row.high ? canonicalHash(row.high) : null };
                if (Number(db.event(i.taskId, watermark, w, 'receiver-watermark-v2:' + row.id + ':' + receipt.revision)) !== 1)
                    return fail();
                row = { ...row, high: receipt };
            }
            return null;
        });
        if (pre)
            return pre;
        const history = await read(port, i);
        if (receipt.state === 'applied')
            return settle(history, ack, receipt);
        const h = classify(i, history?.proof, receipt.requestId, receipt.revision);
        if (h.state === 'refused' || modelVeto(i, h, history?.result))
            return settle(history, null, receipt);
        if (count > 0 || h.state !== 'not-started' || h.revision < receipt.revision || ack.result !== undefined || history?.result !== undefined) {
            return record('conflict', 'nonexecution-not-confirmed', null, history?.proof);
        }
        const mode = negativeMode(i, policy, ack, history, h.requestId);
        if (mode === 'conflict')
            return record('conflict', 'conflicting-nonexecution-envelope', null, history?.proof);
        const saved = record('not-started', mode === 'binding-rejected' ? 'coordinator-binding-rejected' : 'original-nonexecution', h);
        if (saved.state !== 'not-started' || !policy.allowRetry || mode !== 'retry')
            return saved;
        let eligible = await ready();
        if (eligible && policy.beforeRetry) {
            try {
                eligible = await policy.beforeRetry() === true;
            }
            catch {
                eligible = false;
            }
        }
        if (!canRead())
            return blocked('observer-revoked');
        const latest = db.transaction(() => { if (!canRead())
            return fail(); return original(db, i); });
        const terminal = resultIfTerminal(latest);
        if (terminal)
            return terminal;
        if (!eligible)
            return saved;
        transmission = await send(h);
        if (transmission.terminal)
            return transmission.terminal;
        ack = transmission.ack;
    }
    return blocked('retry-limit');
}
// A delayed IPC frame must still refer to the exact admitted transmission.
export function admittedTransmission(db, i, retryId) {
    const { last } = original(db, i);
    return retryId === undefined ? last.step === 'admitted' :
        last.step === 'retry-admitted' && last.decision?.state === 'not-started' && last.decision.requestId === retryId;
}
export function originalOperation(db, kind, dispatchKey) {
    const row = histories(db).get(canonicalHash([kind, dispatchKey]));
    return row ? Object.freeze({ ...row.first.intent }) : null;
}
export function matchingOperation(db, i, result, proof) {
    try {
        const row = original(db, i).last;
        return row.step === 'applied' && row.decision?.state === 'applied' && row.decision.resultSHA256 === canonicalHash(result) && canonical(row.decision) === canonical(proof);
    }
    catch {
        return false;
    }
}
export function hasLaunchIntent(db, taskId, version, attempt) {
    for (const row of histories(db).values()) {
        const i = row.first.intent;
        if (family(i) === 'native-launch' && i.taskId === taskId && i.runVersion === version && i.attempt === attempt)
            return true;
    }
    return false;
}
