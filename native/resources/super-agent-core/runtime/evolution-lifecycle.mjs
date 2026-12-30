// Local metadata only: no repair execution, merge, approval or release.
import { createHash } from 'node:crypto';
import { authorized } from './execution-fence.mjs';
const H = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const hex = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const commit = (v) => typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
const int = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const table = 'evolution_repair_candidates';
const schema = [
    'CREATE TABLE IF NOT EXISTS ' + table + '(scope TEXT NOT NULL,source_seq INTEGER NOT NULL,source_hash TEXT NOT NULL,candidate_id TEXT NOT NULL,proposal_id TEXT,base_revision INTEGER NOT NULL,base_commit TEXT,candidate_tree TEXT,patch_hash TEXT,baseline_hash TEXT,review_hash TEXT,targeted_hash TEXT,regression_hash TEXT,property_hash TEXT,counterexample_hash TEXT,profile_hash TEXT,repair_family_hash TEXT,review_family_hash TEXT,state TEXT NOT NULL,observed_ms INTEGER NOT NULL,PRIMARY KEY(scope,source_seq),UNIQUE(scope,candidate_id)) WITHOUT ROWID',
    'CREATE TRIGGER IF NOT EXISTS evolution_repair_no_replace BEFORE INSERT ON ' + table + " WHEN EXISTS(SELECT 1 FROM " + table + " WHERE scope=NEW.scope AND (source_seq=NEW.source_seq OR candidate_id=NEW.candidate_id)) BEGIN SELECT RAISE(ABORT,'retain repair candidate'); END",
    'CREATE TRIGGER IF NOT EXISTS evolution_repair_no_update BEFORE UPDATE ON ' + table + " BEGIN SELECT RAISE(ABORT,'immutable repair candidate'); END",
    'CREATE TRIGGER IF NOT EXISTS evolution_repair_no_delete BEFORE DELETE ON ' + table + " BEGIN SELECT RAISE(ABORT,'retain repair candidate'); END"
];
function validProof(v, r) {
    if (!object(v) || Object.keys(v).length !== 12 || !commit(v.base) || !commit(v.tree) || v.base !== r.base || v.patchHash !== r.patchHash)
        return false;
    return ['patchHash', 'baselineHash', 'reviewHash', 'targetedHash', 'regressionHash', 'profileHash', 'repairFamilyHash', 'reviewFamilyHash'].every(k => hex(v[k]))
        && v.repairFamilyHash !== v.reviewFamilyHash
        && ((v.propertyHash === null && v.counterexampleHash === null) || (hex(v.propertyHash) && hex(v.counterexampleHash)));
}
function enabled(config) { return config?.enabled === true && config.repairLifecycle === true; }
/** Invoked by the actual Controller only after the original self-heal event was
 * committed. Scope, exact event bytes and original grant must still agree.
 * Adapter review evidence is an observation, not independently enrolled trust. */
export function recordEvolutionRepair(store, owner, config, sourceSeq, key, result, originalFailureRef) {
    if (!enabled(config) || !int(sourceSeq) || !hex(key) || !hex(originalFailureRef) || !authorized(store, owner))
        return { state: 'blocked', authority: 'none' };
    try {
        return store.transaction(() => {
            if (!authorized(store, owner))
                throw Error('owner lost');
            const scope = store.queueIdentity(), now = Date.now();
            const event = store.statement("SELECT seq,task_id,at,payload FROM events WHERE seq=? AND kind='self_heal_result'").get(sourceSeq);
            if (!event || event.payload !== JSON.stringify({ ...result, key, originalFailureRef }))
                return { state: 'blocked', authority: 'none' };
            for (const ddl of schema)
                store.statement(ddl).run();
            const decision = store.statement("SELECT coalesce(max(seq),0) n FROM events WHERE kind='routing_policy' AND task_id IS NULL").get();
            const revision = Number(decision?.n ?? 0);
            const proof = validProof(result.validation, result) && result.status === 'pending' && !result.cleanupRequired ? result.validation : null;
            // Only proposals with exact prior same-failure + same-base source observations can be associated.
            // A generic category is not identity proof; ambiguous/no match remains unlinked.
            let proposal = null;
            if (proof && store.statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evolution_proposals'").get()) {
                const matches = store.statement("SELECT DISTINCT p.id FROM evolution_proposals p JOIN evolution_facts f ON f.scope=p.scope AND f.source_seq BETWEEN p.first_seq AND p.last_seq JOIN events e ON e.seq=f.source_seq WHERE p.scope=? AND p.category='repair-review' AND p.base_revision=? AND p.expires_ms>? AND p.last_seq<? AND e.kind='self_heal_result' AND json_extract(e.payload,'$.key')=? AND json_extract(e.payload,'$.base')=? AND length(json_extract(e.payload,'$.originalFailureRef'))=64 LIMIT 2").all(scope, revision, now, sourceSeq, key, proof.base);
                if (matches.length === 1 && hex(matches[0]?.id))
                    proposal = String(matches[0].id);
            }
            const candidate = proof ? H([scope, key, proof.base, proof.tree, proof.patchHash, proof.profileHash]) : H([scope, key, sourceSeq, 'blocked-observation']);
            const sourceHash = H([event.seq, event.task_id, event.at, event.payload]);
            const prior = store.statement('SELECT source_seq,source_hash,candidate_id FROM ' + table + ' WHERE scope=? AND (source_seq=? OR candidate_id=?)').all(scope, sourceSeq, candidate);
            if (prior.length)
                return { state: 'already-observed', authority: 'none' };
            if (Number(store.statement('SELECT count(*) n FROM ' + table + ' WHERE scope=?').get(scope)?.n ?? 0) >= 4096)
                return { state: 'limited', authority: 'none' };
            const state = proof ? (proof.counterexampleHash ? 'property-validated-awaiting-owner' : 'tests-validated-awaiting-owner') : 'blocked-observation';
            if (store.queueIdentity() !== scope || !authorized(store, owner))
                throw Error('scope or grant changed');
            store.statement('INSERT INTO ' + table + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(scope, sourceSeq, sourceHash, candidate, proposal, revision, proof?.base ?? null, proof?.tree ?? null, proof?.patchHash ?? null, proof?.baselineHash ?? null, proof?.reviewHash ?? null, proof?.targetedHash ?? null, proof?.regressionHash ?? null, proof?.propertyHash ?? null, proof?.counterexampleHash ?? null, proof?.profileHash ?? null, proof?.repairFamilyHash ?? null, proof?.reviewFamilyHash ?? null, state, now);
            return { state, authority: 'none' };
        });
    }
    catch {
        return { state: 'blocked', authority: 'none' };
    }
}
export function evolutionRepairStatus(store, config) {
    if (!enabled(config))
        return { state: 'disabled', authority: 'none', canApply: false };
    try {
        const scope = store.queueIdentity();
        if (!store.statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
            return { state: 'not-observed', authority: 'none', canApply: false };
        const records = store.statement('SELECT candidate_id,proposal_id,base_revision,base_commit,candidate_tree,patch_hash,baseline_hash,review_hash,targeted_hash,regression_hash,property_hash,counterexample_hash,state,source_seq,source_hash FROM ' + table + ' WHERE scope=? ORDER BY source_seq DESC LIMIT 16').all(scope);
        // Read back exact source event: a stale/missing original is not validated.
        for (const row of records) {
            const event = store.statement("SELECT seq,task_id,at,payload FROM events WHERE seq=? AND kind='self_heal_result'").get(Number(row.source_seq));
            if (!event || H([event.seq, event.task_id, event.at, event.payload]) !== row.source_hash)
                return { state: 'blocked', authority: 'none', canApply: false };
        }
        const actualRevision = Number(store.statement("SELECT coalesce(max(seq),0) n FROM events WHERE kind='routing_policy' AND task_id IS NULL").get()?.n ?? 0);
        const now = Date.now();
        const projected = records.map(r => {
            let contextState = 'unlinked';
            if (r.base_revision !== actualRevision)
                contextState = 'revision-stale';
            else if (typeof r.proposal_id === 'string') {
                const proposal = store.statement('SELECT base_revision,expires_ms FROM evolution_proposals WHERE scope=? AND id=?').get(scope, r.proposal_id);
                contextState = !proposal || proposal.base_revision !== actualRevision ? 'proposal-unverified' : Number(proposal.expires_ms) <= now ? 'proposal-expired' : 'proposal-review-pending';
            }
            return { ...r, contextState, canApply: false };
        });
        if (store.queueIdentity() !== scope)
            return { state: 'blocked', authority: 'none', canApply: false };
        return { state: 'observing', authority: 'none', canApply: false, reviewTrust: 'local-adapter-observed-not-formally-enrolled', actualRevision, records: projected };
    }
    catch {
        return { state: 'blocked', authority: 'none', canApply: false };
    }
}
