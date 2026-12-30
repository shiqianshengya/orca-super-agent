import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import ports from './ports.cjs';
import { bytesHash, canonical, canonicalHash, exact, plain, requireThat, safeId, validBinding } from './scope.mjs';
import { checkDbPath } from './store.mjs';
import { commonEpochCurrent, commonEpochDatabase, originalEpoch, requireCommonEpochTransaction, withCommonEpochTransaction } from './common-epoch.mjs';
/** Local cooperating Worker inbox. It has no bridge to the production Orca database or external delivery. */
export class LocalMailbox {
    #db;
    #binding;
    #active;
    #epoch;
    scope;
    constructor(path, binding, current, epoch) {
        checkDbPath(path);
        requireThat(validBinding(binding) && current(), 'worker not bound');
        this.#binding = Object.freeze({ ...binding });
        this.#active = current;
        this.#epoch = epoch ? originalEpoch(epoch, binding) : undefined;
        this.scope = canonicalHash(binding);
        this.#db = new DatabaseSync(path);
        if (this.#epoch ? !commonEpochCurrent(this.#db, this.#epoch) : commonEpochDatabase(this.#db)) {
            this.#db.close();
            throw Error('common receiver epoch not current');
        }
        this.#db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA trusted_schema=OFF;
      CREATE TABLE IF NOT EXISTS inbox(
        operation TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, request_id TEXT UNIQUE NOT NULL,
        receipt_id TEXT UNIQUE NOT NULL, received INTEGER NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
        reply TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS questions(
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, digest TEXT NOT NULL, sent INTEGER NOT NULL, acknowledged INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS subscription(scope TEXT PRIMARY KEY, cursor INTEGER NOT NULL) STRICT;
    `);
    }
    close() { this.#db.close(); }
    get cursor() {
        return Number(this.#db.prepare('SELECT cursor FROM subscription WHERE scope=?').get(this.scope)?.cursor ?? 0);
    }
    advance(seq) {
        requireThat(Number.isSafeInteger(seq) && seq > 0 && this.#active(), 'invalid cursor');
        this.#db.prepare('INSERT INTO subscription VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET cursor=MAX(cursor,excluded.cursor)')
            .run(this.scope, seq);
    }
    prepareQuestion(id, payload) {
        requireThat(this.#active() && safeId(id), 'unregistered');
        const digest = canonicalHash(payload);
        const n = this.#db.prepare('INSERT OR IGNORE INTO questions VALUES(?,?,?,?,NULL)').run(id, this.scope, digest, Date.now()).changes;
        const saved = this.#db.prepare('SELECT * FROM questions WHERE id=? AND scope=?').get(id, this.scope);
        requireThat(saved?.digest === digest, 'duplicate question with different content');
        return Number(n) === 1 ? 'submit' : 'status';
    }
    acknowledge(id) {
        requireThat(this.#active() && safeId(id), 'invalid question');
        this.#db.prepare('UPDATE questions SET acknowledged=COALESCE(acknowledged,?) WHERE id=? AND scope=?')
            .run(Date.now(), id, this.scope);
    }
    pending() {
        return this.#db.prepare('SELECT id FROM questions WHERE scope=? AND acknowledged IS NULL').all(this.scope)
            .map(r => String(r.id));
    }
    matches(i, p) {
        const b = this.#binding;
        if (!this.#active() || !ports.validIntent(i) || i.kind !== 'message.send' || !exact(p, ['kind', 'body']) ||
            p.kind !== 'message.send' || !exact(p.body, ['to', 'subject', 'type', 'priority', 'body', 'payload', 'run', 'interrupt']))
            return false;
        const m = p.body;
        if (!safeId(i.operationId) || m.interrupt !== false || m.run !== b.runId || m.to !== b.workerId ||
            !['status', 'question'].includes(m.type) || !['normal', 'high'].includes(m.priority) ||
            m.body !== plain(m.body, 500) || m.subject !== plain(m.subject, 80) || ports.parseMessageTaskId(m.payload) !== b.taskId)
            return false;
        const scope = this.scope;
        const identity = { taskId: b.taskId, scope, operationId: i.operationId, runId: b.runId, workerId: b.workerId,
            dispatchId: b.dispatchId, attempt: b.attempt, runVersion: b.runVersion, sessionId: b.sessionId,
            actorId: b.actorId, revision: b.goalRevision };
        const target = { scope, runId: b.runId, dispatchId: b.dispatchId, actorId: b.actorId, sessionId: b.sessionId,
            workerId: b.workerId, windowId: b.windowId, modelId: null };
        return canonical(JSON.parse(m.payload)) === canonical(identity) &&
            i.taskId === b.taskId && i.runVersion === b.runVersion && i.attempt === b.attempt &&
            i.launchToken === b.launchToken && i.grantSHA256 === b.grantSHA256 && i.budgetSHA256 === b.budgetSHA256 &&
            i.receiverId === b.receiverId && i.runtimeId === b.runtimeId && i.queueScope === b.queueScope &&
            i.dispatchKey === canonicalHash([b.dispatchKey, b.dispatchId, i.operationId, p.kind]) &&
            i.targetSHA256 === canonicalHash(target) && i.resourceSHA256 === canonicalHash({ scope, kind: p.kind }) &&
            i.argumentsSHA256 === canonicalHash(p) && i.contentSHA256 === bytesHash(canonical(m));
    }
    receive(op, i, packet) {
        return this.receiveOnce(op, i, packet).value;
    }
    receiveOnce(op, i, packet) {
        requireThat(this.matches(i, packet) && packet.kind === 'message.send', 'unbound mail');
        requireThat(this.#epoch ? commonEpochCurrent(this.#db, this.#epoch) : !commonEpochDatabase(this.#db), 'common epoch retired or missing');
        if (op === 'capability')
            return { inserted: false, value: { protocol: 'orca.contract/v2', runtimeId: i.runtimeId, receiverId: i.receiverId,
                    queueScope: i.queueScope, kind: i.kind, targetSHA256: i.targetSHA256, conditional: true, durableKey: true, operationStatus: true } };
        const read = () => {
            const record = this.#db.prepare('SELECT request,scope,reply FROM inbox WHERE operation=?').get(i.operationId);
            if (!record)
                return null;
            requireThat(record.scope === this.scope && record.request === i.requestSHA256, 'conflicting operation');
            const receipt = JSON.parse(String(record.reply));
            requireThat(ports.classify(i, receipt.proof).state === 'applied' &&
                canonicalHash(receipt.result) === receipt.proof.resultSHA256, 'corrupt receipt');
            return receipt;
        };
        if (op === 'status')
            return { inserted: false, value: read() };
        requireThat(op === 'mutate', 'unsupported request');
        return withCommonEpochTransaction(this.#db, this.#epoch, () => {
            requireThat(this.matches(i, packet), 'mail authority changed');
            if (this.#epoch)
                requireCommonEpochTransaction(this.#db, this.#epoch);
            let reply = read();
            const inserted = !reply;
            if (!reply) {
                const requestId = randomUUID(), receiptId = randomUUID();
                const result = { operationId: i.operationId, scope: this.scope, workerId: this.#binding.workerId, delivered: true };
                reply = { proof: { intent: i, state: 'applied', requestId, revision: 1, receiptId, resultSHA256: canonicalHash(result), effects: 1 }, result };
                this.#db.prepare('INSERT INTO inbox VALUES(?,?,?,?,?,?,?,?,?)').run(i.operationId, i.requestSHA256, this.scope, requestId, receiptId, Date.now(), packet.body.subject, packet.body.body, canonical(reply));
            }
            // withCommonEpochTransaction performs the final SQL check and actual
            // commit on this same connection, after this last mutation.
            return { inserted, value: reply };
        });
    }
}
