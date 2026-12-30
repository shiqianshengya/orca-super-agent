import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { canonicalHash, requireThat } from './scope.mjs';
const schema = `
PRAGMA busy_timeout=3000;
PRAGMA synchronous=FULL;
PRAGMA journal_mode=DELETE;
PRAGMA foreign_keys=ON;
PRAGMA trusted_schema=OFF;
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS authority(
 grant_id TEXT PRIMARY KEY,scope TEXT NOT NULL UNIQUE,grant_digest TEXT NOT NULL,registered_at INTEGER NOT NULL,
 provider_seen INTEGER NOT NULL DEFAULT 0 CHECK(provider_seen IN(0,1)),
 retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN(0,1)),retired_at INTEGER,
 owner_retired INTEGER NOT NULL DEFAULT 0 CHECK(owner_retired IN(0,1)),
 CHECK((retired=0 AND retired_at IS NULL) OR (retired=1 AND retired_at IS NOT NULL)),
 CHECK(owner_retired<=retired)
) STRICT;
CREATE TABLE IF NOT EXISTS pending(
 id TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES authority(grant_id),kind TEXT NOT NULL CHECK(kind IN('owner','team','provider'))
) STRICT;
CREATE TRIGGER IF NOT EXISTS authority_no_replace BEFORE INSERT ON authority
 WHEN EXISTS(SELECT 1 FROM authority WHERE grant_id=NEW.grant_id OR scope=NEW.scope)
 BEGIN SELECT RAISE(ABORT,'window authority already recorded');END;
CREATE TRIGGER IF NOT EXISTS authority_no_delete BEFORE DELETE ON authority
 BEGIN SELECT RAISE(ABORT,'window authority retirement retained');END;
CREATE TRIGGER IF NOT EXISTS authority_monotonic BEFORE UPDATE ON authority
 WHEN NEW.grant_id IS NOT OLD.grant_id OR NEW.scope IS NOT OLD.scope OR NEW.grant_digest IS NOT OLD.grant_digest OR
 NEW.registered_at IS NOT OLD.registered_at OR NEW.provider_seen<OLD.provider_seen OR NEW.retired<OLD.retired OR
 NEW.owner_retired<OLD.owner_retired OR
 (OLD.retired=1 AND (NEW.retired_at IS NOT OLD.retired_at OR NEW.provider_seen IS NOT OLD.provider_seen))
 BEGIN SELECT RAISE(ABORT,'window authority cannot revive');END;
`;
const applicationId = 0x4f4c5741; // OLWA; this isolated schema has not been formally released.
function existingIdentity(db, profile, expected) {
    const foreign = 'foreign or uninitialized window authority ledger';
    requireThat(db.prepare('PRAGMA application_id').get()?.application_id === applicationId, foreign);
    requireThat(db.prepare('PRAGMA journal_mode').get()?.journal_mode === 'delete', foreign);
    const structures = new Set(db.prepare("SELECT type,name FROM sqlite_master WHERE type IN('table','trigger') AND name NOT LIKE 'sqlite_%'").all()
        .map(row => String(row.type) + ':' + String(row.name)));
    const required = ['table:meta', 'table:authority', 'table:pending', 'trigger:authority_no_replace', 'trigger:authority_no_delete', 'trigger:authority_monotonic'];
    requireThat(structures.size === required.length && required.every(x => structures.has(x)), foreign);
    const p = db.prepare("SELECT v FROM meta WHERE k='profile'").get()?.v;
    const id = db.prepare("SELECT v FROM meta WHERE k='id'").get()?.v;
    requireThat(p === profile && typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id) && (!expected || id === expected), 'window authority ledger identity mismatch');
    return id;
}
function identityOf(st) {
    requireThat(st.isFile() && !st.isSymbolicLink() && st.nlink === 1n && st.ino !== 0n, 'unsafe window authority file');
    return { dev: st.dev, ino: st.ino };
}
function unchangedFile(path, expected) {
    // Node 22 on this Windows filesystem reports dev=0 via path-based lstat, but
    // the actual file handle reports the true volume. Compare like-for-like handles.
    // lstat still fences link type, link count and inode before and after the open.
    const before = identityOf(lstatSync(path, { bigint: true }));
    requireThat(before.ino === expected.ino, 'window authority file identity changed');
    const fd = openSync(path, 'r');
    try {
        const st = fstatSync(fd, { bigint: true }), actual = identityOf(st);
        requireThat(actual.dev === expected.dev && actual.ino === expected.ino, 'window authority file identity changed');
        const after = identityOf(lstatSync(path, { bigint: true }));
        requireThat(after.ino === actual.ino, 'window authority file identity changed');
        return st;
    }
    finally {
        closeSync(fd);
    }
}
function claimFresh(path) {
    // Atomic exclusive creation. In particular, never accept a colliding pre-existing file as fresh.
    const fd = openSync(path, 'wx');
    try {
        return identityOf(fstatSync(fd, { bigint: true }));
    }
    finally {
        closeSync(fd);
    }
}
/** Reject an unrecognized file before opening SQLite, avoiding possible foreign journal side effects.
 * Verify identity on a read-only connection, and again on the actual connection. These are local
 * safeguards beneath the profile's owner lock, not a guarantee against an attacker replacing disk contents.
 */
function inspectExisting(path, profile, expected) {
    const fd = openSync(path, 'r');
    let file;
    try {
        file = identityOf(fstatSync(fd, { bigint: true }));
        const header = Buffer.alloc(100);
        requireThat(readSync(fd, header, 0, header.length, 0) === header.length &&
            header.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')) && header.readUInt32BE(68) === applicationId, 'foreign or uninitialized window authority ledger');
    }
    finally {
        closeSync(fd);
    }
    unchangedFile(path, file);
    const readOnly = new DatabaseSync(path, { readOnly: true });
    try {
        const id = existingIdentity(readOnly, profile, expected);
        unchangedFile(path, file);
        return { id, file };
    }
    finally {
        readOnly.close();
    }
}
/** Independent committing authorization ledger, under the existing exclusive profile owner.
 * Never infer outcomes or release action locks from this database.
 */
export class WindowAuthorityLedger {
    now;
    #db;
    id;
    #blocked = new Set();
    constructor(path, profile, expected, legacy, now) {
        this.now = now;
        const existing = existsSync(path);
        requireThat(!expected || existing, 'window authority ledger missing');
        const inspected = existing ? inspectExisting(path, profile, expected) : undefined;
        const claimed = inspected?.file ?? claimFresh(path);
        unchangedFile(path, claimed);
        this.#db = new DatabaseSync(path);
        try {
            unchangedFile(path, claimed);
            if (inspected) {
                // No CREATE or journal-mode change for an existing file, until exact identity has been verified twice.
                requireThat(existingIdentity(this.#db, profile, expected) === inspected.id, 'window authority ledger identity mismatch');
                this.#db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;');
            }
            else {
                requireThat(unchangedFile(path, claimed).size === 0n, 'foreign or uninitialized window authority ledger');
                this.#db.exec(schema);
            }
            this.id = inspected?.id ?? randomUUID();
            this.tx(() => {
                if (!inspected) {
                    this.#db.prepare("INSERT INTO meta VALUES('profile',?),('id',?)").run(profile, this.id);
                    this.#db.exec('PRAGMA application_id=1330403137');
                }
                for (const l of legacy) {
                    const row = this.find(l.scope, l.grant_id);
                    if (row) {
                        requireThat(this.exact(row, l.scope, l.grant_id, l.grant_digest), 'window authority history conflict');
                        // The main projection may lag, but may not contradict the authority.
                        requireThat(!expected || (l.retired <= row.retired && l.provider_seen <= row.provider_seen), 'window authority history rollback');
                    }
                    else {
                        // The old schema cannot prove prior observations had crash-safe retirement.
                        // Retain every historical identity but require independent authorization rather than backfill continuity.
                        requireThat(!expected, 'window authority history missing');
                        this.#db.prepare('INSERT INTO authority(grant_id,scope,grant_digest,registered_at,provider_seen,retired,retired_at,owner_retired) VALUES(?,?,?,?,?,1,?,1)')
                            .run(l.grant_id, l.scope, l.grant_digest, l.registered_at, l.provider_seen, l.retired_at ?? now());
                    }
                }
                // There must never be inherited active authority if the main database lost its ledger anchor.
                // On a true first initialization rows are absent; migrated or unanchored records retire.
                if (!expected)
                    for (const row of this.rows())
                        this.retire(row.grant_id, true);
                const pending = this.#db.prepare('SELECT grant_id,kind FROM pending').all();
                for (const x of pending)
                    this.retire(x.grant_id, x.kind === 'owner');
                this.#db.exec('DELETE FROM pending');
            });
        }
        catch (error) {
            this.#db.close();
            throw error;
        }
    }
    close() { this.#db.close(); }
    tx(fn) {
        this.#db.exec('BEGIN IMMEDIATE');
        try {
            const value = fn();
            this.#db.exec('COMMIT');
            return value;
        }
        catch (error) {
            try {
                this.#db.exec('ROLLBACK');
            }
            catch { }
            ;
            throw error;
        }
    }
    find(scope, grantId) {
        return this.#db.prepare('SELECT * FROM authority WHERE grant_id=? OR scope=?').get(grantId, scope);
    }
    exact(row, scope, id, digest) {
        return !!row && row.scope === scope && row.grant_id === id && row.grant_digest === digest;
    }
    fromGrant(scope, g) {
        const id = g.binding.grantSHA256, digest = canonicalHash(g), row = this.find(scope, id);
        return this.exact(row, scope, id, digest) ? row : undefined;
    }
    rows() { return this.#db.prepare('SELECT * FROM authority').all(); }
    known(scope, id) { return !!this.find(scope, id); }
    register(scope, g) {
        const id = g.binding.grantSHA256, digest = canonicalHash(g), row = this.find(scope, id);
        if (this.#blocked.has(id))
            return false;
        if (row)
            return this.exact(row, scope, id, digest) && row.retired === 0;
        return Number(this.#db.prepare('INSERT INTO authority(grant_id,scope,grant_digest,registered_at) VALUES(?,?,?,?)').run(id, scope, digest, this.now()).changes) === 1;
    }
    active(scope, g) { return this.fromGrant(scope, g)?.retired === 0 && !this.#blocked.has(g.binding.grantSHA256); }
    retire(id, owner) {
        this.#db.prepare('UPDATE authority SET retired=1,retired_at=COALESCE(retired_at,?),owner_retired=MAX(owner_retired,?) WHERE grant_id=?')
            .run(this.now(), owner ? 1 : 0, id);
    }
    /** A crash before the pending row commits cannot occur after invoking the authority:
     * the callback runs strictly after the independent write commits. Failed completion retains the row.
     */
    observe(row, kind, callback) {
        const id = row.grant_id, token = randomUUID();
        if (this.#blocked.has(id) || (kind === 'owner' ? row.owner_retired === 1 : row.retired === 1))
            return false;
        try {
            requireThat(Number(this.#db.prepare('INSERT INTO pending(id,grant_id,kind) VALUES(?,?,?)').run(token, id, kind).changes) === 1, 'window authority precheck failed');
        }
        catch {
            this.#blocked.add(id);
            return false;
        }
        let valid = false;
        try {
            valid = callback() === true;
        }
        catch { }
        try {
            return this.tx(() => {
                const current = this.find(row.scope, id);
                requireThat(this.exact(current, row.scope, id, row.grant_digest), 'window authority changed');
                if (!valid && (kind !== 'provider' || current.provider_seen === 1))
                    this.retire(id, kind === 'owner');
                if (valid && kind === 'provider' && current.retired === 0)
                    this.#db.prepare('UPDATE authority SET provider_seen=1 WHERE grant_id=? AND retired=0').run(id);
                const after = this.find(row.scope, id);
                requireThat(this.exact(after, row.scope, id, row.grant_digest), 'window authority changed');
                requireThat(Number(this.#db.prepare('DELETE FROM pending WHERE id=? AND grant_id=? AND kind=?').run(token, id, kind).changes) === 1, 'window authority check missing');
                return valid && !this.#blocked.has(id) && (kind === 'owner' ? after.owner_retired === 0 : after.retired === 0);
            });
        }
        catch {
            this.#blocked.add(id);
            return false;
        }
    }
    check(scope, g, kind, fn) {
        const row = this.fromGrant(scope, g);
        return !!row && this.observe(row, kind, fn);
    }
    attachment(scope, id, read) {
        const row = this.find(scope, id);
        if (!row || row.scope !== scope || row.grant_id !== id || row.retired === 1)
            return null;
        let value = null;
        const allowed = this.observe(row, 'owner', () => {
            value = read();
            return value !== null && canonicalHash(value) === row.grant_digest;
        });
        return allowed ? value : null;
    }
}
