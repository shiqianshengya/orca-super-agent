// An opt-in, local, append-only adaptation observer. It has no executor,
// provider, signer, policy-mutation or filesystem-write authority. Collection
// runs in the existing Controller's exact owned SQLite transaction. Successful
// policy changes continue to belong to the existing signed Study/pilot path.
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { authorized } from './execution-fence.mjs';
import { evolutionRepairStatus } from './evolution-lifecycle.mjs';
const H = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const isHash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const integer = (v, min, max) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const record = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const DAY = 86400000;
const parsed = (raw) => { try {
    const v = JSON.parse(raw);
    return record(v) ? v : null;
}
catch {
    return null;
} };
export const evolutionMetadataSettings = (v) => {
    if (!record(v) || v.enabled !== true)
        return null;
    if (Object.keys(v).some(k => !['enabled', 'batchSize', 'maxFacts', 'minSignals', 'proposalsPerDay', 'maxTickMs', 'repairLifecycle', 'upgrade'].includes(k)) || (v.repairLifecycle !== undefined && typeof v.repairLifecycle !== 'boolean'))
        return null;
    const draft = { batchSize: v.batchSize ?? 32, maxFacts: v.maxFacts ?? 4096, minSignals: v.minSignals ?? 3, proposalsPerDay: v.proposalsPerDay ?? 2, maxTickMs: v.maxTickMs ?? 20 };
    if (!integer(draft.batchSize, 1, 128) || !integer(draft.maxFacts, 1, 16384) || !integer(draft.minSignals, 2, 16) ||
        !integer(draft.proposalsPerDay, 1, 4) || !integer(draft.maxTickMs, 2, 50))
        return null;
    return draft;
};
const DDLS = [
    "CREATE TABLE IF NOT EXISTS evolution_cursor(scope TEXT PRIMARY KEY,source_seq INTEGER NOT NULL,source_hash TEXT NOT NULL,last_clock_ms INTEGER NOT NULL) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS evolution_facts(scope TEXT NOT NULL,source_seq INTEGER NOT NULL,evidence_hash TEXT NOT NULL,task_ref TEXT,signal_ref TEXT NOT NULL,kind TEXT NOT NULL,category TEXT NOT NULL,classification TEXT NOT NULL,detail TEXT NOT NULL,observed_ms INTEGER NOT NULL,PRIMARY KEY(scope,source_seq)) WITHOUT ROWID",
    "CREATE INDEX IF NOT EXISTS evolution_fact_category ON evolution_facts(scope,category,source_seq,signal_ref)",
    "CREATE TABLE IF NOT EXISTS evolution_proposals(scope TEXT NOT NULL,id TEXT NOT NULL,category TEXT NOT NULL,base_revision INTEGER NOT NULL,first_seq INTEGER NOT NULL,last_seq INTEGER NOT NULL,evidence_hash TEXT NOT NULL,created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,PRIMARY KEY(scope,id),UNIQUE(scope,category,last_seq)) WITHOUT ROWID",
    "CREATE INDEX IF NOT EXISTS evolution_proposal_scope ON evolution_proposals(scope,category,last_seq)",
    "CREATE TABLE IF NOT EXISTS evolution_versions(scope TEXT NOT NULL,actual_revision INTEGER NOT NULL,mode TEXT NOT NULL,previous_mode TEXT,rollback_of INTEGER,restored_revision INTEGER,source_hash TEXT NOT NULL,PRIMARY KEY(scope,actual_revision)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS evolution_studies(scope TEXT NOT NULL,actual_revision INTEGER NOT NULL,study_hash TEXT NOT NULL,signature_hash TEXT NOT NULL,prior_revision INTEGER NOT NULL,proposal_id TEXT,cases INTEGER NOT NULL,held INTEGER NOT NULL,domains INTEGER NOT NULL,observed_ms INTEGER NOT NULL,PRIMARY KEY(scope,actual_revision),UNIQUE(scope,study_hash)) WITHOUT ROWID",
    "CREATE TRIGGER IF NOT EXISTS evolution_fact_no_replace BEFORE INSERT ON evolution_facts WHEN EXISTS(SELECT 1 FROM evolution_facts WHERE scope=NEW.scope AND source_seq=NEW.source_seq) BEGIN SELECT RAISE(ABORT,'retain evolution original'); END",
    "CREATE TRIGGER IF NOT EXISTS evolution_proposal_no_replace BEFORE INSERT ON evolution_proposals WHEN EXISTS(SELECT 1 FROM evolution_proposals WHERE scope=NEW.scope AND (id=NEW.id OR (category=NEW.category AND last_seq=NEW.last_seq))) BEGIN SELECT RAISE(ABORT,'retain evolution original'); END",
    "CREATE TRIGGER IF NOT EXISTS evolution_version_no_replace BEFORE INSERT ON evolution_versions WHEN EXISTS(SELECT 1 FROM evolution_versions WHERE scope=NEW.scope AND actual_revision=NEW.actual_revision) BEGIN SELECT RAISE(ABORT,'retain evolution original'); END",
    "CREATE TRIGGER IF NOT EXISTS evolution_study_no_replace BEFORE INSERT ON evolution_studies WHEN EXISTS(SELECT 1 FROM evolution_studies WHERE scope=NEW.scope AND (actual_revision=NEW.actual_revision OR study_hash=NEW.study_hash)) BEGIN SELECT RAISE(ABORT,'retain evolution original'); END",
    ...['evolution_facts', 'evolution_proposals', 'evolution_versions', 'evolution_studies'].flatMap(table => [
        'CREATE TRIGGER IF NOT EXISTS ' + table + '_immutable BEFORE UPDATE ON ' + table + " BEGIN SELECT RAISE(ABORT,'immutable evolution evidence'); END",
        'CREATE TRIGGER IF NOT EXISTS ' + table + '_retained BEFORE DELETE ON ' + table + " BEGIN SELECT RAISE(ABORT,'retain evolution evidence'); END"
    ])
];
export function initializeEvolutionMetadata(store) { for (const sql of DDLS)
    store.statement(sql).run(); }
const rowHash = (row) => H([row.seq, row.task_id, row.kind, row.at, row.payload]);
const latestVersion = (store) => store.statement("SELECT seq,payload FROM events WHERE kind='routing_policy' AND task_id IS NULL ORDER BY seq DESC LIMIT 1").get();
const boundedMode = (v) => v === 'enabled' || v === 'disabled' || v === 'shadow' ? v : null;
function summarize(row) {
    const p = parsed(row.payload);
    // Source event names are a fixed allowlist. Never persist worker instructions,
    // model output, exception text, paths, prompts, tokens, project content or screen data.
    if (row.kind === 'receiver_operation_v2') {
        const step = p?.step;
        const known = ['prepared', 'admitted', 'retry-admitted', 'unknown', 'conflict', 'refused', 'applied', 'not-started'];
        if (typeof step !== 'string' || !known.includes(step))
            return { category: 'receipt-review', classification: 'unverified', detail: 'invalid-observation' };
        // An event or a DB admission is not proof of a real native/provider outcome.
        if (['prepared', 'admitted', 'retry-admitted', 'unknown', 'conflict', 'not-started'].includes(step))
            return { category: 'receipt-review', classification: 'unknown', detail: step };
        return { category: 'receipt-review', classification: 'observed-only', detail: step };
    }
    if (['launch_unconfirmed', 'launch_error', 'stop_unknown', 'model_unconfirmed', 'coordinator_blocked'].includes(row.kind))
        return { category: 'receipt-review', classification: 'unknown', detail: 'unresolved' };
    if (['worker_reassign', 'budget_blocked', 'routing_sample'].includes(row.kind))
        return { category: 'routing-review', classification: 'observed-only', detail: 'review-routing' };
    if (['report_missing', 'approval_preparation_blocked', 'team_replanned', 'node_expired'].includes(row.kind))
        return { category: 'workflow-review', classification: 'observed-only', detail: 'review-workflow' };
    if (row.kind === 'self_heal_result')
        return { category: 'repair-review', classification: 'observed-only', detail: 'review-repair' };
    if (row.kind === 'routing_policy' || row.kind === 'routing_replay')
        return { category: 'policy-observation', classification: 'observed-only', detail: 'existing-policy-event' };
    return null;
}
function version(store, scope, row) {
    if (row.kind !== 'routing_policy' || row.task_id !== null)
        return;
    const p = parsed(row.payload), mode = boundedMode(p?.mode);
    if (!mode)
        return;
    const prior = boundedMode(p?.previous), rollback = integer(p?.rollbackOf, 1, row.seq - 1) ? p.rollbackOf : null;
    const restored = integer(p?.restoredRevision, 0, row.seq - 1) ? p.restoredRevision : null;
    store.statement('INSERT INTO evolution_versions VALUES(?,?,?,?,?,?,?)').run(scope, row.seq, mode, prior, rollback, restored, rowHash(row));
}
// Repeated observations of the same original attempt are one diagnostic
// signal, not artificial evidence of recurring incidents or new permission.
// Fallback is a local digest only; unverifiable payloads remain observations.
function signalRef(scope, row, fact) {
    const p = parsed(row.payload), intent = record(p?.intent) ? p.intent : null;
    if (row.kind === 'self_heal_result' && isHash(p?.originalFailureRef))
        return H([scope, fact.category, p.originalFailureRef]);
    if (row.kind === 'self_heal_result' && isHash(p?.key))
        return H([scope, fact.category, p.key, typeof p.base === 'string' ? p.base : null]);
    const bounded = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : null;
    const operation = bounded(intent?.operationId), dispatch = bounded(intent?.dispatchKey);
    if (operation && dispatch)
        return H([scope, fact.category, operation, dispatch]);
    if (row.task_id)
        return H([scope, fact.category, row.task_id, integer(p?.version, 1, Number.MAX_SAFE_INTEGER) ? p.version : null, integer(p?.attempt, 1, Number.MAX_SAFE_INTEGER) ? p.attempt : null]);
    return H([scope, fact.category, row.kind, H(row.payload)]);
}
function verifyCursor(store, cursor) {
    if (!cursor || cursor.source_seq === 0)
        return true;
    const old = store.statement('SELECT seq, task_id, kind, at, payload FROM events WHERE seq=?').get(cursor.source_seq);
    return !!old && rowHash(old) === cursor.source_hash;
}
function count(store, sql, ...args) { return Number(store.statement(sql).get(...args)?.n ?? 0); }
// Must be called by the actual owned Controller; synchronous/capped, no network,
// model calls, test execution, process launch, merge or update in this observer.
export function collectEvolution(store, owner, config) {
    if (config?.enabled !== true)
        return { status: 'disabled' };
    const cfg = evolutionMetadataSettings(config);
    if (!cfg || !authorized(store, owner))
        return { status: 'blocked', reason: 'invalid-settings-or-owner' };
    const begin = performance.now(), now = Date.now();
    try {
        return store.transaction(() => {
            if (!authorized(store, owner))
                throw Error('owner-lost');
            const scope = store.queueIdentity();
            initializeEvolutionMetadata(store);
            const prior = store.statement('SELECT source_seq,source_hash,last_clock_ms FROM evolution_cursor WHERE scope=?').get(scope);
            if (prior && (!verifyCursor(store, prior) || now < prior.last_clock_ms))
                return { status: 'blocked', reason: 'source-or-clock-changed' };
            let cursor = prior?.source_seq ?? 0, sourceHash = prior?.source_hash ?? H(['evolution-start', scope]), scanned = 0, added = 0, proposals = 0;
            let used = count(store, 'SELECT count(*) n FROM evolution_facts WHERE scope=?', scope), limited = false;
            const rows = store.statement('SELECT seq,task_id,kind,at,payload FROM events WHERE seq>? ORDER BY seq LIMIT ?').all(cursor, cfg.batchSize);
            for (const row of rows) {
                if (performance.now() - begin >= cfg.maxTickMs) {
                    limited = true;
                    break;
                }
                if (!integer(row.seq, cursor + 1, Number.MAX_SAFE_INTEGER) || typeof row.payload !== 'string' || typeof row.kind !== 'string' || typeof row.at !== 'string')
                    throw Error('source-shape');
                const fact = summarize(row);
                if (fact && used >= cfg.maxFacts) {
                    limited = true;
                    break;
                }
                const digest = rowHash(row);
                if (fact) {
                    store.statement('INSERT INTO evolution_facts VALUES(?,?,?,?,?,?,?,?,?,?)').run(scope, row.seq, digest, row.task_id === null ? null : H([scope, row.task_id]), signalRef(scope, row, fact), row.kind, fact.category, fact.classification, fact.detail, now);
                    version(store, scope, row);
                    used++;
                    added++;
                }
                cursor = row.seq;
                sourceHash = digest;
                scanned++;
            }
            // Bounded proposals are recommendations only. No automatic execution or
            // policy mutation is possible from worker-provided text or an observation.
            const today = Math.floor(now / DAY) * DAY;
            let todayCount = Number(store.statement('SELECT count(*) n FROM evolution_proposals WHERE scope=? AND created_ms>=?').get(scope, today)?.n ?? 0);
            const rev = Number(latestVersion(store)?.seq ?? 0);
            for (const category of ['receipt-review', 'routing-review', 'workflow-review', 'repair-review']) {
                if (todayCount >= cfg.proposalsPerDay || performance.now() - begin >= cfg.maxTickMs) {
                    limited = true;
                    break;
                }
                const last = Number(store.statement('SELECT coalesce(max(last_seq),0) n FROM evolution_proposals WHERE scope=? AND category=?').get(scope, category)?.n ?? 0);
                const facts = store.statement("SELECT f.source_seq,f.evidence_hash FROM evolution_facts f JOIN (SELECT min(source_seq) AS chosen FROM evolution_facts WHERE scope=? AND category=? AND source_seq>? AND (category<>'receipt-review' OR detail IN ('unknown','conflict','unresolved','invalid-observation')) AND (category<>'routing-review' OR kind IN ('worker_reassign','budget_blocked')) AND signal_ref NOT IN (SELECT signal_ref FROM evolution_facts WHERE scope=? AND category=? AND source_seq<=? AND (category<>'receipt-review' OR detail IN ('unknown','conflict','unresolved','invalid-observation')) AND (category<>'routing-review' OR kind IN ('worker_reassign','budget_blocked'))) GROUP BY signal_ref ORDER BY chosen LIMIT ?) picks ON picks.chosen=f.source_seq WHERE f.scope=? ORDER BY f.source_seq").all(scope, category, last, scope, category, last, cfg.minSignals, scope);
                if (facts.length < cfg.minSignals)
                    continue;
                const first = Number(facts[0]?.source_seq), end = Number(facts.at(-1)?.source_seq), evidence = H(facts.map(f => [f.source_seq, f.evidence_hash])), id = H([scope, category, rev, first, end, evidence]);
                store.statement('INSERT INTO evolution_proposals VALUES(?,?,?,?,?,?,?,?,?)').run(scope, id, category, rev, first, end, evidence, now, now + 7 * DAY);
                proposals++;
                todayCount++;
            }
            if (store.queueIdentity() !== scope || !authorized(store, owner) || !verifyCursor(store, { source_seq: cursor, source_hash: sourceHash, last_clock_ms: now }))
                throw Error('original-lease-or-source-changed');
            store.statement('INSERT INTO evolution_cursor VALUES(?,?,?,?) ON CONFLICT(scope) DO UPDATE SET source_seq=excluded.source_seq,source_hash=excluded.source_hash,last_clock_ms=excluded.last_clock_ms').run(scope, cursor, sourceHash, now);
            return { status: limited ? 'limited' : 'collected', scanned, facts: added, proposals };
        });
    }
    catch {
        return { status: 'blocked', reason: 'observer-transaction-unverified' };
    }
}
export function evolutionStore(value) {
    return record(value) && typeof value.statement === 'function' && typeof value.transaction === 'function' && typeof value.queueIdentity === 'function';
}
// Read-only projection. Actual policy revision always comes from the existing
// authoritative source; stale learning records cannot be treated as active.
export function evolutionStatus(store, config) {
    if (config?.enabled !== true)
        return { status: 'disabled', authority: 'none' };
    if (!evolutionMetadataSettings(config))
        return { status: 'blocked', authority: 'none', reason: 'invalid-settings' };
    try {
        const scope = store.queueIdentity(), actual = latestVersion(store), p = parsed(String(actual?.payload ?? ''));
        if (!store.statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evolution_cursor'").get())
            return { status: 'not-collected', authority: 'none', actualRevision: Number(actual?.seq ?? 0), actualMode: boundedMode(p?.mode), ...(config.repairLifecycle === true && { repairLifecycle: evolutionRepairStatus(store, config) }) };
        const cursor = store.statement('SELECT source_seq,source_hash,last_clock_ms FROM evolution_cursor WHERE scope=?').get(scope);
        const rows = store.statement('SELECT p.id,p.category,p.base_revision,p.first_seq,p.last_seq,p.evidence_hash,p.expires_ms,s.actual_revision AS study_revision FROM evolution_proposals p LEFT JOIN evolution_studies s ON p.scope=s.scope AND p.id=s.proposal_id WHERE p.scope=? ORDER BY p.created_ms DESC,p.id LIMIT 16').all(scope);
        const proposals = rows.map(r => ({ ...r, state: typeof r.study_revision === 'number' ? (r.study_revision === actual?.seq ? 'active-version-observed' : 'retired-version-observed') : Number(r.expires_ms) <= Date.now() ? 'expired' : 'awaiting-independent-review' }));
        const versions = store.statement('SELECT actual_revision,mode,previous_mode,rollback_of,restored_revision,source_hash FROM evolution_versions WHERE scope=? ORDER BY actual_revision DESC LIMIT 16').all(scope);
        const sourceHigh = Number(store.statement('SELECT coalesce(max(seq),0) n FROM events').get()?.n ?? 0);
        const currentStudy = actual && store.statement('SELECT actual_revision,study_hash,cases,held,domains,proposal_id FROM evolution_studies WHERE scope=? AND actual_revision=? AND study_hash=?').get(scope, Number(actual.seq), typeof p?.evidence === 'string' ? p.evidence : '');
        if (store.queueIdentity() !== scope || !verifyCursor(store, cursor))
            return { status: 'blocked', authority: 'none' };
        return { status: 'observing', authority: 'none', actualRevision: Number(actual?.seq ?? 0), actualMode: boundedMode(p?.mode), facts: count(store, 'SELECT count(*) n FROM evolution_facts WHERE scope=?', scope), cursor: cursor?.source_seq ?? 0,
            lastObservationAt: cursor?.last_clock_ms ?? null, sourceLag: Math.max(0, sourceHigh - (cursor?.source_seq ?? 0)), proposals, versions, signedStudyObservation: currentStudy ?? null, automaticPolicyMutation: false, ...(config.repairLifecycle === true && { repairLifecycle: evolutionRepairStatus(store, config) }) };
    }
    catch {
        return { status: 'blocked', authority: 'none' };
    }
}
