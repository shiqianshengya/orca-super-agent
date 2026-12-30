import { randomUUID, createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { refused, retryableProviderLimit } from "./policy-decisions.mjs";
import { dict, need, requestOf, policyOf, policyDigest, makeAdmission, profileFor, receiptOf, MAX_BODY, MAX_AUDIT } from "./contract.mjs";
import { FixtureTransport, labDb, localDb, transaction } from "./fixture.mjs";
const rawHash = (raw) => createHash("sha256").update(raw, "utf8").digest("hex");
const SCHEMA = `
CREATE TABLE session(one INTEGER PRIMARY KEY CHECK(one=1),schema INTEGER NOT NULL CHECK(schema=1),session_id TEXT NOT NULL,policy_hash TEXT NOT NULL,
  policy TEXT NOT NULL,owner_pid INTEGER NOT NULL,owner_token TEXT NOT NULL,epoch INTEGER NOT NULL,granted INTEGER NOT NULL CHECK(granted IN(0,1)),safety_stop INTEGER NOT NULL CHECK(safety_stop IN(0,1))) STRICT;
CREATE TABLE operations(op TEXT PRIMARY KEY,request TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('admitted','settled','not-run','unknown','refused')),last_attempt INTEGER NOT NULL CHECK(last_attempt IN(1,2))) STRICT;
CREATE TABLE attempts(op TEXT NOT NULL REFERENCES operations(op),attempt INTEGER NOT NULL CHECK(attempt IN(1,2)),provider TEXT NOT NULL,admission TEXT NOT NULL,request_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN('admitted','settled','not-run','unknown','refused')),reserve INTEGER NOT NULL CHECK(reserve>=0),charge INTEGER NOT NULL CHECK(charge>=0),send_marker INTEGER NOT NULL CHECK(send_marker IN(0,1)),
  raw TEXT,raw_hash TEXT,reason TEXT NOT NULL,PRIMARY KEY(op,attempt)) STRICT;
CREATE TABLE events(seq INTEGER PRIMARY KEY,kind TEXT NOT NULL,op TEXT,attempt INTEGER,detail TEXT NOT NULL) STRICT;
CREATE TABLE observations(seq INTEGER PRIMARY KEY,op TEXT NOT NULL,attempt INTEGER NOT NULL,kind TEXT NOT NULL,raw TEXT,raw_hash TEXT,reason TEXT NOT NULL,FOREIGN KEY(op,attempt) REFERENCES attempts(op,attempt)) STRICT;
`;
export class ProviderBroker {
    hook;
    #db;
    #policy;
    #transport;
    #owner = randomUUID();
    folder;
    #closed = false;
    #live = false;
    #blocked = true;
    constructor(folder, policyInput, transport, creating, priorPid, hook) {
        this.hook = hook;
        this.folder = realpathSync(folder);
        this.#policy = policyOf(policyInput);
        need(transport instanceof FixtureTransport && transport.folder === this.folder, "only same isolated fixture transport");
        this.#transport = transport;
        this.#db = localDb(labDb(folder, "ledger.sqlite", creating));
        try {
            if (creating) {
                this.#db.exec(SCHEMA);
                transaction(this.#db, () => {
                    this.#db.prepare("INSERT INTO session VALUES(1,1,?,?,?,?,?,0,0,0)").run(this.#policy.sessionId, policyDigest(this.#policy), JSON.stringify(this.#policy), process.pid, this.#owner);
                    this.event("created", null, null, "synthetic-only");
                });
            }
            else {
                transaction(this.#db, () => {
                    const old = this.session();
                    need(old.schema === 1 && old.session_id === this.#policy.sessionId && old.policy_hash === policyDigest(this.#policy) && old.policy === JSON.stringify(this.#policy), "pinned synthetic policy mismatch");
                    // Recovery only after the explicitly identified previous OWNED lab process ended.
                    // No process is ever terminated here; PID uncertainty fails closed.
                    if (old.owner_pid !== 0) {
                        need(Number.isSafeInteger(priorPid) && priorPid === old.owner_pid && priorPid !== process.pid, "prior owned child exit not established");
                        let absent = false;
                        try {
                            process.kill(priorPid, 0);
                        }
                        catch (e) {
                            if (e.code === "ESRCH")
                                absent = true;
                        }
                        need(absent, "prior owned PID still exists or cannot verify");
                    }
                    this.validateRecovery();
                    this.#db.prepare("UPDATE attempts SET state='unknown',reason='restart with unconfirmed original' WHERE state='admitted'").run();
                    this.#db.prepare("UPDATE operations SET status='unknown' WHERE status='admitted'").run();
                    this.#db.prepare("UPDATE session SET owner_pid=?,owner_token=?,epoch=epoch+1,granted=0 WHERE one=1").run(process.pid, this.#owner);
                    this.event("recovered", null, null, "no auto grant or retry");
                });
            }
        }
        catch (e) {
            this.#db.close();
            throw e;
        }
    }
    static create(folder, p, t, hook) { return new ProviderBroker(folder, p, t, true, undefined, hook); }
    static recover(folder, p, t, priorPid) { return new ProviderBroker(folder, p, t, false, priorPid); }
    validateRecovery() {
        // Fail closed on inconsistent local history; no claim of authenticity against a malicious DB rewrite.
        const attempts = this.#db.prepare("SELECT * FROM attempts ORDER BY op,attempt").all(), ops = this.#db.prepare("SELECT * FROM operations").all();
        for (const op of ops) {
            const rows = attempts.filter(a => a.op === op.op);
            need(rows.length === op.last_attempt && rows.length >= 1 && rows.length <= 2 && rows[rows.length - 1].state === op.status, "original recovery state mismatch");
            if (rows.length === 2)
                need(rows[0].state === "not-run" && rows[0].attempt === 1 && rows[1].attempt === 2, "invalid alternate history");
        }
        for (const row of attempts) {
            const a = this.decode(row);
            need(ops.some(op => op.op === a.operationId), "orphan original");
            if (row.raw !== null)
                need(typeof row.raw === "string" && row.raw_hash === rawHash(row.raw), "original raw receipt hash mismatch");
            else
                need(row.raw_hash === null, "missing original raw body");
            if (row.state === "admitted" || row.state === "unknown") {
                need(row.reserve === a.maxMicros && row.charge === 0, "unresolved original reservation mismatch");
                continue;
            }
            need(typeof row.raw === "string" && row.reserve === 0, "settled original missing receipt");
            const r = receiptOf(row.raw, a);
            need(row.charge === r.usedMicros && r.usedMicros <= a.maxMicros, "settled usage mismatch");
            if (row.state === "settled")
                need(r.outcome === "success" && r.output !== null && r.error === null, "invalid settled receipt");
            else if (row.state === "refused")
                need(r.outcome === "refusal" || refused(r.error), "invalid refusal receipt");
            else
                need(row.state === "not-run" && r.outcome === "quota" && r.usedMicros === 0 && r.output === null && !refused(r.error) && retryableProviderLimit({ operationId: a.operationId, sessionId: a.sessionId }, r.error), "unproved original nonexecution");
        }
    }
    session() { const row = this.#db.prepare("SELECT * FROM session WHERE one=1").get(); need(row, "missing synthetic session"); return row; }
    owns() { need(!this.#closed, "closed broker"); const row = this.session(); need(row.owner_pid === process.pid && row.owner_token === this.#owner, "owner changed"); return row; }
    pending() { return !!this.#db.prepare("SELECT 1 FROM operations WHERE status IN ('admitted','unknown') LIMIT 1").get(); }
    authorize() { const row = this.owns(); need(!this.#blocked && row.granted === 1 && row.safety_stop === 0 && !this.pending(), "no authority or original unknown/in flight"); return row; }
    observation(a, kind, raw, reason) {
        need(Number(this.#db.prepare("SELECT count(*) n FROM observations").get()?.n) < MAX_AUDIT, "synthetic receipt history cap");
        this.#db.prepare("INSERT INTO observations(op,attempt,kind,raw,raw_hash,reason) VALUES(?,?,?,?,?,?)").run(a.operationId, a.attempt, kind, raw, raw === null ? null : rawHash(raw), reason);
    }
    event(kind, op, attempt, detail) {
        need(Number(this.#db.prepare("SELECT count(*) n FROM events").get()?.n) < MAX_AUDIT, "synthetic audit capacity reached");
        this.#db.prepare("INSERT INTO events(kind,op,attempt,detail) VALUES(?,?,?,?)").run(kind, op, attempt, detail);
    }
    grant(expectedEpoch) {
        transaction(this.#db, () => { const s = this.owns(); need(Number.isSafeInteger(expectedEpoch) && s.epoch === expectedEpoch, "stale explicit grant ticket"); need(s.safety_stop === 0 && !this.pending(), "safety refusal or unconfirmed original: no grant"); if (s.granted === 0 || this.#blocked) {
            this.#db.prepare("UPDATE session SET granted=1,epoch=epoch+1 WHERE one=1").run();
            this.event("grant", null, null, "explicit synthetic consent");
        } });
        this.#blocked = false;
    }
    revoke() {
        this.#blocked = true; // synchronous independent barrier remains even if the durable write fails
        transaction(this.#db, () => { this.owns(); this.#db.prepare("UPDATE session SET granted=0,epoch=epoch+1 WHERE one=1").run(); this.event("revoke", null, null, "human withdrawal"); });
    }
    account(provider) {
        const row = provider ? this.#db.prepare("SELECT coalesce(sum(reserve),0) reserved,coalesce(sum(charge),0) spent,count(*) calls FROM attempts WHERE provider=?").get(provider)
            : this.#db.prepare("SELECT coalesce(sum(reserve),0) reserved,coalesce(sum(charge),0) spent,count(*) calls FROM attempts").get();
        return { reserved: Number(row?.reserved), spent: Number(row?.spent), calls: Number(row?.calls) };
    }
    attempt(op, n) {
        const row = this.#db.prepare("SELECT * FROM attempts WHERE op=? AND attempt=?").get(op, n);
        need(row, "missing original admission");
        return row;
    }
    operation(op) { return this.#db.prepare("SELECT * FROM operations WHERE op=?").get(op); }
    decode(row) {
        need(typeof row.admission === "string", "missing admission text");
        const x = dict(JSON.parse(row.admission));
        const r = requestOf({ operationId: x.operationId, providerId: x.providerId, capability: x.capability, fixture: x.fixture, maxMicros: x.maxMicros, scope: x.scope });
        need(typeof x.epoch === "number" && Number.isSafeInteger(x.epoch) && x.epoch >= 0 && (x.attempt === 1 || x.attempt === 2), "invalid admitted epoch/ordinal");
        const a = makeAdmission(this.#policy, r, x.epoch, x.attempt);
        need(JSON.stringify(a) === row.admission && row.request_hash === a.requestDigest && row.op === a.operationId && row.provider === a.providerId && row.attempt === a.attempt, "admission digest mismatch");
        return a;
    }
    admission(request, alternate, expectedEpoch) {
        return transaction(this.#db, () => {
            const s = this.authorize(), p = profileFor(this.#policy, request), prior = this.operation(request.operationId);
            need(Number.isSafeInteger(expectedEpoch) && s.epoch === expectedEpoch, "stale request authority epoch");
            let ordinal = 1;
            if (alternate) {
                need(prior?.status === "not-run" && prior.last_attempt === 1, "only original proven not-run permits an explicit alternative");
                const first = this.attempt(request.operationId, 1), a = this.decode(first);
                need(first.state === "not-run" && typeof first.raw === "string" && first.charge === 0 && first.reserve === 0 && first.raw_hash === rawHash(first.raw), "original zero-execution evidence missing");
                const receipt = receiptOf(first.raw, a);
                need(receipt.outcome === "quota" && receipt.usedMicros === 0 && receipt.output === null && !refused(receipt.error) && retryableProviderLimit({ operationId: a.operationId, sessionId: a.sessionId }, receipt.error), "original not-run claim unverified");
                need(this.#policy.alternatives.some(x => x.from === a.providerId && x.to === request.providerId), "alternative provider not expressly allowed");
                need(a.operationId === request.operationId && a.capability === request.capability && a.fixture === request.fixture && a.scope === request.scope && a.maxMicros === request.maxMicros, "alternative may not change original operation/scope");
                ordinal = 2;
            }
            else
                need(!prior, "duplicate original operation id");
            const total = this.account(), local = this.account(p.id);
            need(total.spent + total.reserved + request.maxMicros <= this.#policy.maxMicros && total.calls < this.#policy.maxCalls, "global budget/call limit");
            need(local.spent + local.reserved + request.maxMicros <= p.budgetMicros && local.calls < p.callLimit, "provider budget/call limit");
            const a = makeAdmission(this.#policy, request, Number(s.epoch), ordinal);
            if (ordinal === 1)
                this.#db.prepare("INSERT INTO operations VALUES(?,?,'admitted',1)").run(a.operationId, JSON.stringify(request));
            else
                this.#db.prepare("UPDATE operations SET status='admitted',last_attempt=2 WHERE op=? AND status='not-run' AND last_attempt=1").run(a.operationId);
            this.#db.prepare("INSERT INTO attempts VALUES(?,?,?,?,?,'admitted',?,0,0,NULL,NULL,'original durable admission')").run(a.operationId, a.attempt, a.providerId, JSON.stringify(a), a.requestDigest, a.maxMicros);
            this.event(ordinal === 1 ? "admitted" : "alternate-admitted", a.operationId, a.attempt, a.requestDigest);
            return a;
        });
    }
    markUnknown(a, reason, raw, safety = false) {
        this.#blocked = true;
        return transaction(this.#db, () => {
            this.owns();
            const row = this.attempt(a.operationId, a.attempt);
            need((row.state === "admitted" || row.state === "unknown") && this.decode(row).requestDigest === a.requestDigest, "original admission superseded");
            const bounded = raw !== null && Buffer.byteLength(raw) <= MAX_BODY ? raw : null;
            this.observation(a, "unknown", bounded, reason);
            this.#db.prepare("UPDATE attempts SET state='unknown',raw=coalesce(?,raw),raw_hash=coalesce(?,raw_hash),reason=? WHERE op=? AND attempt=?").run(bounded, bounded === null ? null : rawHash(bounded), reason, a.operationId, a.attempt);
            this.#db.prepare("UPDATE operations SET status='unknown' WHERE op=? AND last_attempt=?").run(a.operationId, a.attempt);
            this.#db.prepare("UPDATE session SET granted=0,epoch=epoch+1,safety_stop=max(safety_stop,?) WHERE one=1").run(safety ? 1 : 0);
            this.event("unknown-frozen", a.operationId, a.attempt, reason);
            return { operationId: a.operationId, attempt: a.attempt, status: "unknown", raw: bounded, reason };
        });
    }
    settle(a, raw) {
        let r;
        try {
            r = receiptOf(raw, a);
        }
        catch {
            return this.markUnknown(a, "invalid original receipt", raw);
        }
        const denied = r.outcome === "refusal" || refused(r.error);
        if (r.usedMicros > a.maxMicros)
            return this.markUnknown(a, "reported usage exceeds admitted cap; no release", raw, denied);
        let state;
        if (denied) {
            state = "refused";
            this.#blocked = true;
        }
        else if (r.outcome === "success" && r.output !== null && r.error === null)
            state = "settled";
        else if (r.outcome === "quota" && r.output === null && r.usedMicros === 0 && retryableProviderLimit({ operationId: a.operationId, sessionId: a.sessionId }, r.error))
            state = "not-run";
        else
            return this.markUnknown(a, "provider result lacks proved outcome", raw);
        const reason = state === "refused" ? "original structured safety refusal; stop" : state === "not-run" ? "explicit zero-usage original nonexecution proof" : "original receipt settled";
        return transaction(this.#db, () => {
            this.owns();
            const row = this.attempt(a.operationId, a.attempt);
            need((row.state === "admitted" || row.state === "unknown") && this.decode(row).requestDigest === a.requestDigest, "receipt is not the unresolved original");
            const current = this.operation(a.operationId);
            need(current?.last_attempt === a.attempt && (current.status === "admitted" || current.status === "unknown"), "operation superseded");
            this.observation(a, state, raw, reason);
            this.#db.prepare("UPDATE attempts SET state=?,reserve=0,charge=?,raw=?,raw_hash=?,reason=? WHERE op=? AND attempt=?").run(state, r.usedMicros, raw, rawHash(raw), reason, a.operationId, a.attempt);
            this.#db.prepare("UPDATE operations SET status=? WHERE op=?").run(state, a.operationId);
            if (state === "refused")
                this.#db.prepare("UPDATE session SET safety_stop=1,granted=0,epoch=epoch+1 WHERE one=1").run();
            this.event(state, a.operationId, a.attempt, rawHash(raw));
            return { operationId: a.operationId, attempt: a.attempt, status: state, raw, reason };
        });
    }
    async run(request, alternate, expectedEpoch) {
        need(!this.#live, "one active synthetic operation at a time");
        // Durable intent commits before the final sender fence; never hold SQLite across await.
        const a = this.admission(request, alternate, expectedEpoch);
        this.#live = true;
        try {
            this.hook?.("after-admission", Object.freeze({ ...a }));
            let pending;
            try {
                pending = transaction(this.#db, () => {
                    const s = this.owns(), row = this.attempt(a.operationId, a.attempt), op = this.operation(a.operationId);
                    need(!this.#blocked && s.granted === 1 && s.safety_stop === 0 && s.epoch === a.epoch && row.state === "admitted" && row.send_marker === 0 && op?.status === "admitted" && op.last_attempt === a.attempt && this.decode(row).requestDigest === a.requestDigest, "final authority/original fence");
                    this.#db.prepare("UPDATE attempts SET send_marker=1 WHERE op=? AND attempt=? AND send_marker=0").run(a.operationId, a.attempt);
                    this.event("send-intent", a.operationId, a.attempt, a.requestDigest);
                    const flight = this.#transport.issue(a);
                    void flight.catch(() => { });
                    return { flight };
                }).flight;
            }
            catch {
                return this.markUnknown(a, "admitted outcome not confirmed at final sender fence", null);
            }
            this.hook?.("after-send", Object.freeze({ ...a }));
            let raw;
            try {
                raw = await pending;
            }
            catch {
                return this.markUnknown(a, "synthetic transport outcome unconfirmed", null);
            }
            return this.settle(a, raw);
        }
        catch (e) {
            // A hook/storage error cannot authorize a second send. Preserve original admission.
            const op = this.operation(a.operationId);
            if (op?.status === "admitted" || op?.status === "unknown")
                return this.markUnknown(a, "original admitted outcome not confirmed", null);
            throw e;
        }
        finally {
            this.#live = false;
        }
    }
    submit(input, expectedEpoch) { return this.run(requestOf(input), false, expectedEpoch); }
    alternate(operationId, providerId, expectedEpoch) {
        const row = this.operation(operationId);
        need(row && typeof row.request === "string", "original operation required");
        const r = requestOf({ ...dict(JSON.parse(row.request)), providerId });
        return this.run(r, true, expectedEpoch);
    }
    reconcile(operationId) {
        need(!this.#live, "original still in flight");
        const a = transaction(this.#db, () => {
            const s = this.owns(), op = this.operation(operationId);
            need(op?.status === "unknown" && s.granted === 0, "only frozen original read-only reconciliation");
            const row = this.attempt(operationId, Number(op.last_attempt));
            need(row.state === "unknown", "not original unknown attempt");
            const a = this.decode(row);
            this.event("reconcile-read", a.operationId, a.attempt, a.requestDigest);
            return a;
        });
        const raw = this.#transport.lookup(a);
        if (raw === null)
            return this.markUnknown(a, "no original receiver receipt; keep reservation", null);
        // Recovery cannot create an implicit grant, regardless of successful read-only settlement.
        return this.settle(a, raw);
    }
    anomalies() {
        // Distinguish a receiver-reported over-cap value from settled usage. No hidden charge or budget release.
        const out = [];
        for (const row of this.#db.prepare("SELECT * FROM attempts WHERE state='unknown' AND raw IS NOT NULL").all()) {
            const a = this.decode(row);
            try {
                const r = receiptOf(String(row.raw), a);
                if (r.usedMicros > a.maxMicros)
                    out.push({ operationId: a.operationId, attempt: a.attempt, admittedMicros: a.maxMicros, reportedUnverifiedMicros: r.usedMicros });
            }
            catch { /* malformed result remains unknown */ }
        }
        return out;
    }
    view() {
        const s = this.owns();
        return { syntheticOnly: true, session: this.#policy.sessionId, policyHash: policyDigest(this.#policy), epoch: s.epoch, granted: !this.#blocked && s.granted === 1, persistedGrant: s.granted === 1, safetyStopped: s.safety_stop === 1,
            frozen: this.pending(), reportedUsageAnomalies: this.anomalies(), global: { ...this.account(), limitMicros: this.#policy.maxMicros, callLimit: this.#policy.maxCalls },
            providers: this.#policy.profiles.map(p => ({ id: p.id, kind: p.kind, modelId: p.modelId, keySlot: p.keySlot, capabilities: p.capabilities, outbound: p.outbound, budgetMicros: p.budgetMicros, callLimit: p.callLimit, ...this.account(p.id) })),
            operations: this.#db.prepare("SELECT * FROM operations ORDER BY rowid").all(), attempts: this.#db.prepare("SELECT * FROM attempts ORDER BY rowid").all(),
            events: this.#db.prepare("SELECT * FROM events ORDER BY seq").all(), observations: this.#db.prepare("SELECT * FROM observations ORDER BY seq").all(), receiverCalls: this.#transport.count() };
    }
    close() {
        if (this.#closed)
            return;
        need(!this.#live, "wait for original in flight before close");
        this.#blocked = true;
        try {
            transaction(this.#db, () => { this.owns(); this.#db.prepare("UPDATE session SET owner_pid=0,owner_token='',granted=0,epoch=epoch+1 WHERE one=1").run(); this.event("closed", null, null, "finite fixture"); });
        }
        finally {
            this.#closed = true;
            try {
                this.#db.close();
            }
            finally {
                this.#transport.close();
            }
        }
    }
}
