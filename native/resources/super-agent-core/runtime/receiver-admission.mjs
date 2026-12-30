// Receiver-side admission guard for a trusted embedding runtime.
// No CLI/config registration, no synthesized capability or receipt.
// The native owner MUST fence and deduplicate its own actual effects.
import { DatabaseSync } from 'node:sqlite';
import { isAbsolute } from 'node:path';
import { canonical, canonicalHash, bytesHash, validIntent, identifier, capability, classify, rejection, kinds } from './contract-v2.mjs';
import { digest } from './policy-decisions.mjs';
function fail() { throw Error('V2 admission blocked'); }
const own = (o, k) => Object.hasOwn(o, k);
const pin = ['receiverId', 'queueScope', 'runtimeId'];
const family = (k) => ['agent.launch', 'worker.start'].includes(k) ? 'launch' :
    ['worker.stop', 'terminal.close'].includes(k) ? 'stop' : k;
// A transport exception alone is unknown, not a retry authorization and not a
// provider refusal. Preserve explicit veto data from native thrown objects,
// including Error own properties, without following getters or storing text.
function thrownVeto(error) {
    const seen = new Set();
    let budget = 256;
    function data(value, depth) {
        if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number')
            return value;
        if (typeof value !== 'object' || depth > 10 || --budget < 0 || seen.has(value))
            return null;
        seen.add(value);
        const out = {};
        for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
            if (key === 'stack' || !own(d, 'value') || (!d.enumerable && !['message', 'cause', 'code', 'retrySafe', 'refusal', 'blocked', 'noReplay', 'replayVeto', 'replayDenied'].includes(key)))
                continue;
            Object.defineProperty(out, key, { value: data(d.value, depth + 1), enumerable: true });
        }
        seen.delete(value);
        return out;
    }
    try {
        if (typeof error === 'string')
            return !!rejection({ message: error });
        return !!rejection(data(error, 0));
    }
    catch {
        return false;
    }
}
const opKind = (k) => kinds.some(kind => kind === k);
export class ReceiverAdmission {
    principal;
    #db;
    #ports;
    #read;
    #closed = false;
    constructor({ path, principal, ports, read }) {
        if (typeof path !== 'string' || !isAbsolute(path) || !principal ||
            Object.keys(principal).length !== pin.length || !pin.every(k => own(principal, k) && identifier(principal[k])) ||
            !ports || typeof ports !== 'object' || typeof read !== 'function')
            fail();
        this.principal = Object.freeze(Object.fromEntries(pin.map(k => [k, principal[k]])));
        Object.defineProperty(this, 'principal', { writable: false, configurable: false });
        this.#ports = new Map();
        for (const [kind, port] of Object.entries(ports)) {
            if (!opKind(kind) || !port || !['capability', 'admit', 'status'].every(k => typeof port[k] === 'function'))
                fail();
            this.#ports.set(kind, Object.freeze({ capability: port.capability.bind(port), admit: port.admit.bind(port), status: port.status.bind(port), admitSuccessor: typeof port.admitSuccessor === 'function' ? port.admitSuccessor.bind(port) : undefined }));
        }
        Object.defineProperty(this, 'registeredKinds', { value: Object.freeze([...this.#ports.keys()]), enumerable: true });
        this.#read = read;
        this.#db = new DatabaseSync(path);
        try {
            this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS receiver_pin (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS receiver_admission (
          dispatch_key TEXT PRIMARY KEY, operation_id TEXT NOT NULL, intent TEXT NOT NULL,
          family TEXT NOT NULL, task_id TEXT NOT NULL, target TEXT NOT NULL, resource TEXT NOT NULL,
          transmissions INTEGER NOT NULL CHECK(transmissions IN (1,2)),
          state TEXT NOT NULL CHECK(state IN ('pending','not-started','applied','refused','conflict')),
          proof TEXT, request_id TEXT, revision INTEGER
        );`);
            this.#tx(() => {
                this.#db.prepare('INSERT OR IGNORE INTO receiver_pin VALUES(1,?)').run(canonical(this.principal));
                if (this.#db.prepare('SELECT body FROM receiver_pin WHERE id=1').get()?.body !== canonical(this.principal))
                    fail();
            });
        }
        catch (e) {
            this.#db.close();
            throw e;
        }
    }
    #tx(fn) {
        if (this.#closed)
            fail();
        this.#db.exec('BEGIN IMMEDIATE');
        try {
            const out = fn();
            this.#db.exec('COMMIT');
            return out;
        }
        catch (e) {
            this.#db.exec('ROLLBACK');
            throw e;
        }
    }
    #port(i) {
        if (this.#closed || !validIntent(i) || !pin.every(k => i[k] === this.principal[k]))
            fail();
        const p = this.#ports.get(i.kind);
        if (!p)
            fail();
        return p;
    }
    #row(i) {
        const row = this.#db.prepare('SELECT * FROM receiver_admission WHERE dispatch_key=?').get(i.dispatchKey);
        if (row && row.intent !== canonical(i))
            fail();
        return row;
    }
    async capability(i) {
        try {
            const p = this.#port(i);
            i = Object.freeze(JSON.parse(canonical(i)));
            const reply = await p.capability(i);
            this.#port(i);
            if (capability(i, reply).state === 'authorized')
                return JSON.parse(canonical(reply));
        }
        catch { /* unavailable is read-only */ }
        return null;
    }
    #freeze(i) { return this.#tx(() => { const row = this.#row(i); if (row && row.state !== 'refused')
        this.#db.prepare("UPDATE receiver_admission SET state='conflict' WHERE dispatch_key=?").run(i.dispatchKey); return null; }); }
    #observe(i, reply) {
        if (!reply || typeof reply !== 'object')
            return null;
        // Clone the entire wire before inspection, rejecting accessors/ambiguous data.
        let evidence;
        try {
            evidence = canonical(reply);
        }
        catch {
            return this.#freeze(i);
        }
        reply = JSON.parse(evidence);
        const envelope = reply;
        const wire = envelope.proof;
        return this.#tx(() => {
            const row = this.#row(i);
            if (!row || row.state === 'conflict')
                return null;
            const bad = () => { if (row.state !== 'refused')
                this.#db.prepare("UPDATE receiver_admission SET state='conflict' WHERE dispatch_key=?").run(i.dispatchKey); return null; };
            const original = classify(i, wire, row.request_id ?? undefined, row.revision ?? 1);
            if (original.state === 'unknown') {
                return rejection(reply) || ['identity', 'request-or-revision', 'stale-revision'].includes(original.reason) ? bad() : null;
            }
            // A veto anywhere in an identity-bound native response must never be
            // transformed into retry authorization. Return only actual typed proofs,
            // never manufacture a refused envelope from an outer sibling error.
            const outerVeto = !!rejection(reply), refused = original.state === 'refused' || outerVeto;
            const d = refused ? { state: 'refused', detail: '' } : original;
            if (d.state === 'applied' && (!own(envelope, 'result') || canonicalHash(envelope.result) !== d.resultSHA256))
                return bad();
            if (d.state === 'not-started' && own(envelope, 'result'))
                return bad();
            const diagnostic = own(envelope, 'bindingFailure');
            if (d.state === 'not-started') {
                if (Object.keys(envelope).length !== (diagnostic ? 2 : 1) || diagnostic && i.kind !== 'worker.start')
                    return bad();
                if (row.proof && JSON.parse(row.proof).bindingFailureSHA256 &&
                    (!diagnostic || canonicalHash(envelope.bindingFailure) !== JSON.parse(row.proof).bindingFailureSHA256))
                    return bad();
            }
            const stamp = canonical({ state: d.state, requestId: wire.requestId, revision: wire.revision,
                ...(diagnostic ? { bindingFailureSHA256: canonicalHash(envelope.bindingFailure) } : {}), proofSHA256: canonicalHash(wire), replySHA256: canonicalHash(reply), ...(d.state === 'applied' ? { receiptId: d.receiptId, resultSHA256: d.resultSHA256 } : {}) });
            if (row.state === 'refused')
                return original.state === 'refused' && row.proof === stamp ? envelope : null;
            if (d.state === 'refused') {
                this.#db.prepare("UPDATE receiver_admission SET state='refused',proof=?,request_id=?,revision=? WHERE dispatch_key=?")
                    .run(stamp, wire.requestId, wire.revision, i.dispatchKey);
                return original.state === 'refused' ? envelope : null;
            }
            if (row.state === 'applied') {
                const prior = JSON.parse(row.proof);
                if (d.state !== 'applied' || prior.receiptId !== wire.receiptId || prior.resultSHA256 !== wire.resultSHA256)
                    return bad();
            }
            if (row.proof && JSON.parse(row.proof).state === 'not-started' && d.state === 'applied' &&
                (row.transmissions !== 2 || wire.revision <= row.revision))
                return bad();
            this.#db.prepare('UPDATE receiver_admission SET state=?,proof=?,request_id=?,revision=? WHERE dispatch_key=?')
                .run(d.state, stamp, wire.requestId, wire.revision, i.dispatchKey);
            return envelope;
        });
    }
    async status(i) {
        const p = this.#port(i);
        i = Object.freeze(JSON.parse(canonical(i)));
        // Even an applied local snapshot is not a substitute for original history.
        if (!this.#row(i))
            return null;
        let reply;
        try {
            reply = await p.status(i);
        }
        catch (error) {
            if (thrownVeto(error))
                this.#freeze(i);
            return null;
        }
        try {
            return this.#observe(i, reply);
        }
        catch {
            return null;
        }
    }
    async mutate(i, retryId, packet) {
        const p = this.#port(i);
        i = Object.freeze(JSON.parse(canonical(i)));
        // Snapshot only data properties; digest the bytes that actually cross the
        // native boundary, not the caller's potentially exotic serialization.
        if (!packet || Object.getPrototypeOf(packet) !== Object.prototype ||
            Reflect.ownKeys(packet).length !== 3)
            fail();
        const field = (k) => { const x = Object.getOwnPropertyDescriptor(packet, k); if (!x?.enumerable || !own(x, 'value'))
            fail(); return x.value; };
        const argv = JSON.parse(canonical(field('argv'))), content = field('content'), target = JSON.parse(canonical(field('target')));
        if (!Array.isArray(argv) || !argv.every((x) => typeof x === 'string') || !(content instanceof Uint8Array) ||
            Reflect.ownKeys(content).some(k => typeof k !== 'string' || !/^\d+$/.test(k)))
            fail();
        const typed = Object.getPrototypeOf(Uint8Array.prototype);
        const size = Object.getOwnPropertyDescriptor(typed, 'length').get.call(content);
        const bytes = new Uint8Array(size);
        Uint8Array.prototype.set.call(bytes, content);
        if (digest(argv) !== i.argumentsSHA256 || bytesHash(bytes) !== i.contentSHA256 || canonicalHash(target) !== i.targetSHA256)
            fail();
        const exact = { argv, content: bytes, target };
        if (!await this.capability(i))
            fail();
        if (retryId !== undefined) {
            if (!identifier(retryId))
                fail();
            const h = await this.status(i);
            if (classify(i, h?.proof, retryId).state !== 'not-started' || rejection(h) || !h || canonical(h) !== canonical({ proof: h.proof }))
                fail();
        }
        const route = this.#tx(() => {
            const row = this.#row(i);
            if (row && retryId === undefined)
                return { duplicate: true };
            if (row && (row.state !== 'not-started' || row.transmissions !== 1 || row.request_id !== retryId || !row.proof || JSON.parse(row.proof).bindingFailureSHA256))
                fail();
            if (!row && retryId !== undefined)
                fail();
            // Same logical operation can have a new launch attempt, but only when
            // the native owner explicitly supports an atomically fenced successor.
            const isLaunch = ['worker.start', 'agent.launch'].includes(i.kind);
            const prior = this.#db.prepare(`SELECT * FROM receiver_admission WHERE dispatch_key<>? AND
        (operation_id=? OR (?=1 AND family='launch' AND (task_id=? OR target=? OR resource=?)))`)
                .all(i.dispatchKey, i.operationId, isLaunch ? 1 : 0, i.taskId, i.targetSHA256, i.resourceSHA256);
            let predecessors = [];
            if (prior.length) {
                if (!['worker.start', 'agent.launch'].includes(i.kind) || !p.admitSuccessor)
                    fail();
                predecessors = prior.map(r => {
                    const prev = JSON.parse(r.intent);
                    if (r.state !== 'applied' || !validIntent(prev) || !['worker.start', 'agent.launch'].includes(prev.kind) ||
                        (prev.taskId === i.taskId && (prev.runVersion > i.runVersion || prev.runVersion === i.runVersion && prev.attempt >= i.attempt)) ||
                        prev.launchToken === i.launchToken || !pin.every(k => prev[k] === i[k]))
                        fail();
                    return { intent: prev, proof: JSON.parse(r.proof) };
                });
            }
            if (!row) {
                if (family(i.kind) === 'stop' && this.#db.prepare("SELECT 1 FROM receiver_admission WHERE family='stop' AND resource=? LIMIT 1").get(i.resourceSHA256))
                    fail();
                // Adjacent kinds on the same unresolved target/resource/task must not
                // bypass the original admission by another key.
                const conflict = this.#db.prepare(`SELECT 1 FROM receiver_admission WHERE state<>'applied'
          AND (operation_id=? OR task_id=? OR target=? OR resource=?) LIMIT 1`)
                    .get(i.operationId, i.taskId, i.targetSHA256, i.resourceSHA256);
                if (conflict)
                    fail();
                this.#db.prepare(`INSERT INTO receiver_admission
          (dispatch_key,operation_id,intent,family,task_id,target,resource,transmissions,state)
          VALUES(?,?,?,?,?,?,?,1,'pending')`).run(i.dispatchKey, i.operationId, canonical(i), family(i.kind), i.taskId, i.targetSHA256, i.resourceSHA256);
            }
            else {
                this.#db.prepare("UPDATE receiver_admission SET state='pending',transmissions=2 WHERE dispatch_key=?").run(i.dispatchKey);
            }
            return { duplicate: false, predecessors };
        });
        if (route.duplicate)
            return this.status(i);
        // The actual native owner is responsible for atomic authorization, the
        // existing original receiver's termination proof, and physical dedupe.
        // Never infer a successor is safe just because an earlier launch applied.
        let result;
        try {
            result = route.predecessors.length
                ? await p.admitSuccessor(i, retryId, exact, route.predecessors)
                : await p.admit(i, retryId, exact);
        }
        catch (error) {
            if (thrownVeto(error))
                this.#freeze(i);
            throw error;
        }
        return this.#observe(i, result);
    }
    async read(query) {
        if (this.#closed)
            fail();
        // The native owner must implement authorized, revision-bound reads.
        return this.#read(JSON.parse(canonical(query)));
    }
    close() { if (!this.#closed) {
        this.#closed = true;
        this.#db.close();
    } }
}
