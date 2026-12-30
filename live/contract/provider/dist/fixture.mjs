import { DatabaseSync } from "node:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, join, sep, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { receiptId, need, MAX_CALLS, MAX_BODY } from "./contract.mjs";
export const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export function labDb(folder, name, creating) {
    const evidence = realpathSync(join(LAB, "evidence")) + sep, dir = realpathSync(folder);
    need(dir.toLowerCase().startsWith(evidence.toLowerCase()), "not lab evidence descendant");
    const path = join(dir, name);
    if (creating)
        need(!existsSync(path), "do not overwrite existing synthetic DB");
    else
        need(existsSync(path) && realpathSync(path) === path && basename(path) === name, "not exact synthetic DB path");
    return path;
}
export function transaction(db, work) {
    // Same BEGIN IMMEDIATE / COMMIT / ROLLBACK boundary as S4 sqlite-dispatch.mts.
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = work();
        db.exec("COMMIT");
        return result;
    }
    catch (e) {
        db.exec("ROLLBACK");
        throw e;
    }
}
function init(db) { db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF;"); }
export function localDb(path) { const db = new DatabaseSync(path); init(db); return db; }
export class FixtureTransport {
    #db;
    folder;
    #closed = false;
    constructor(folder, creating) {
        this.folder = realpathSync(folder);
        this.#db = localDb(labDb(folder, "receiver.sqlite", creating));
        if (creating)
            this.#db.exec("CREATE TABLE fixture_marker(v INTEGER PRIMARY KEY CHECK(v=1)) STRICT; INSERT INTO fixture_marker VALUES(1); CREATE TABLE calls(op TEXT NOT NULL,attempt INTEGER NOT NULL,provider TEXT NOT NULL,request_hash TEXT NOT NULL,raw TEXT,PRIMARY KEY(op,attempt)) STRICT;");
        else
            need(this.#db.prepare("SELECT v FROM fixture_marker").get()?.v === 1, "not synthetic receiver");
    }
    static create(folder) { return new FixtureTransport(folder, true); }
    static recover(folder) { return new FixtureTransport(folder, false); }
    count() { return Number(this.#db.prepare("SELECT count(*) n FROM calls").get()?.n); }
    // The ONLY dispatch implementation in this lab: synchronous isolated SQLite receiver writes, then a finite simulated response.
    // No network, real URL, key, file contents, model SDK, or environment read.
    issue(a) {
        need(!this.#closed, "closed fixture transport");
        let raw = null, disconnect = false;
        const base = { version: 1, operationId: a.operationId, sessionId: a.sessionId, attempt: a.attempt, providerId: a.providerId, modelId: a.modelId, requestDigest: a.requestDigest };
        let r = { ...base, outcome: "success", usedMicros: Math.min(a.maxMicros, 2), output: "SYNTHETIC fixed fixture answer", error: null };
        if ((a.fixture === "known-quota" || a.fixture === "quota-lost") && a.attempt === 1) {
            if (a.fixture === "quota-lost")
                disconnect = true;
            r = { ...base, outcome: "quota", usedMicros: 0, output: null, error: { code: "insufficient_quota", message: "SYNTHETIC insufficient quota", data: { executionStarted: false, retrySafe: true, operationId: a.operationId, sessionId: a.sessionId } } };
        }
        else if (a.fixture === "unproven-quota") {
            r = { ...base, outcome: "quota", usedMicros: 0, output: null, error: { code: "insufficient_quota", message: "SYNTHETIC quota without execution proof" } };
        }
        else if (a.fixture === "refused" || a.fixture === "mixed-refusal-quota") {
            r = { ...base, outcome: a.fixture === "refused" ? "refusal" : "quota", usedMicros: 0, output: null, error: { code: a.fixture === "refused" ? "content_filter" : "insufficient_quota", message: "SYNTHETIC safety refusal.\n原始拒绝；不改写、不另发。", data: { executionStarted: false, retrySafe: true, operationId: a.operationId, sessionId: a.sessionId, reason: "safety" } } };
        }
        else if (a.fixture === "bad-receipt") {
            r = { ...r, sessionId: "fixture-session-foreign" };
        }
        else if (a.fixture === "over-cap") {
            r = { ...r, usedMicros: a.maxMicros + 1 };
        }
        else if (a.fixture === "timeout" || a.fixture === "no-result") {
            disconnect = true;
        }
        else if (a.fixture === "disconnect") {
            disconnect = true;
        }
        if (a.fixture !== "timeout" && a.fixture !== "no-result")
            raw = JSON.stringify({ ...r, receiptId: receiptId(r) }, null, 2) + "\n";
        need(raw === null || Buffer.byteLength(raw) <= MAX_BODY, "fixture body cap");
        transaction(this.#db, () => {
            need(this.count() < MAX_CALLS, "fixture call limit");
            const changed = this.#db.prepare("INSERT OR IGNORE INTO calls VALUES(?,?,?,?,?)").run(a.operationId, a.attempt, a.providerId, a.requestDigest, raw).changes;
            need(Number(changed) === 1, "receiver duplicate original; no second mutation");
        });
        const saved = raw;
        return new Promise((resolve, reject) => setTimeout(() => { if (disconnect || saved === null)
            reject(Error("SYNTHETIC transport outcome unconfirmed"));
        else
            resolve(saved); }, a.fixture === "late-ok" ? 30 : 1));
    }
    // Read-only SELECT of exact original, never another issue.
    lookup(a) {
        need(!this.#closed, "closed fixture");
        const row = this.#db.prepare("SELECT raw FROM calls WHERE op=? AND attempt=? AND provider=? AND request_hash=?").get(a.operationId, a.attempt, a.providerId, a.requestDigest);
        return typeof row?.raw === "string" ? row.raw : null;
    }
    close() { if (!this.#closed) {
        this.#closed = true;
        this.#db.close();
    } }
}
