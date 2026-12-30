// Offline, default-disabled review of a future upgrade *plan*. No execution,
// installation, remote fetch, signer provisioning, or policy mutation.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { constants, lstatSync, openSync, fstatSync, readSync, closeSync, opendirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { evaluateActionPolicy } from './action-policy.mjs';
const H = (v) => createHash('sha256').update(v).digest('hex');
const hex = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const commit = (v) => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keys = (v, names) => Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
const int = (v, min, max) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const version = (v) => typeof v === 'string' && /^(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})$/.test(v);
function newer(a, b) { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i])
        return x[i] > y[i];
} return false; }
const MAX_FILE = 16 * 1024 * 1024, MAX_TOTAL = 64 * 1024 * 1024, MAX_FILES = 256;
const rel = (v) => typeof v === 'string' && v.length <= 160 && v.split('/').length <= 8 && /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(v) && !v.split('/').some(part => part.endsWith('.') || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
const regular = (p, d = false) => { const s = lstatSync(p, { bigint: true }); if (s.isSymbolicLink() || !(d ? s.isDirectory() : s.isFile()))
    throw Error('unsafe path'); return s; };
const same = (a, b) => a.ino === b.ino && a.birthtimeNs === b.birthtimeNs && (a.dev === b.dev || a.dev === 0n || b.dev === 0n);
function readExact(p, max, expect) {
    const before = regular(p);
    if (before.size > BigInt(max) || (expect !== undefined && before.size !== BigInt(expect)))
        throw Error('size');
    let fd;
    try {
        fd = openSync(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        const opened = fstatSync(fd, { bigint: true });
        if (!opened.isFile() || !same(before, opened) || opened.size !== before.size)
            throw Error('identity');
        const bytes = Buffer.alloc(Number(before.size));
        let offset = 0;
        while (offset < bytes.length) {
            const n = readSync(fd, bytes, offset, bytes.length - offset, null);
            if (!n)
                throw Error('short');
            offset += n;
        }
        if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0)
            throw Error('growth');
        const end = fstatSync(fd, { bigint: true }), current = regular(p);
        if (!same(opened, end) || !same(opened, current) || end.size !== before.size || current.size !== before.size)
            throw Error('changed');
        return bytes;
    }
    finally {
        if (fd !== undefined)
            closeSync(fd);
    }
}
const manifestKeys = ['protocol', 'repository', 'platform', 'fromVersion', 'toVersion', 'baseCommit', 'candidateCommit', 'candidateTree', 'issuedAt', 'expiresAt', 'policyFingerprint', 'testsHash', 'independentReviewHash', 'files'];
const signature = (v) => typeof v === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(v);
export const upgradePublisherBytes = (m) => Buffer.from(JSON.stringify(['orca-evolution-upgrade-publisher/1', m]));
export const upgradeReviewerBytes = (m, s) => Buffer.from(JSON.stringify(['orca-evolution-upgrade-reviewer/1', H(upgradePublisherBytes(m)), H(Buffer.from(s, 'base64'))]));
function role(pin) {
    if (!obj(pin) || !keys(pin, ['publicKey', 'fingerprint']) || !hex(pin.fingerprint) || typeof pin.publicKey !== 'string' || pin.publicKey.length > 4096 || !pin.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'))
        throw Error('role pin');
    const k = createPublicKey(pin.publicKey);
    if (k.asymmetricKeyType !== 'ed25519' || H(k.export({ type: 'spki', format: 'der' })) !== pin.fingerprint)
        throw Error('role pin');
    return { key: k, fingerprint: pin.fingerprint };
}
function inventory(root, files) {
    const expected = new Set(files.map(f => f.path)), dirs = new Set();
    for (const f of files) {
        const p = f.path.split('/');
        for (let n = 1; n < p.length; n++)
            dirs.add(p.slice(0, n).join('/'));
    }
    const cap = expected.size + dirs.size;
    if (cap > 512)
        throw Error('entry cap');
    let seen = 0;
    function walk(path, prefix, depth) {
        if (depth > 8)
            throw Error('depth');
        const before = regular(path, true), dir = opendirSync(path, { bufferSize: 16 });
        try {
            let entry;
            while ((entry = dir.readSync()) !== null) {
                const r = prefix ? prefix + '/' + entry.name : entry.name;
                if (++seen > cap || !rel(r) || entry.isSymbolicLink())
                    throw Error('unexpected');
                const p = join(path, entry.name);
                if (entry.isDirectory()) {
                    if (!dirs.delete(r))
                        throw Error('unexpected directory');
                    walk(p, r, depth + 1);
                }
                else {
                    if (!expected.delete(r))
                        throw Error('unexpected file');
                    regular(p);
                }
            }
            if (!same(before, regular(path, true)))
                throw Error('dir changed');
        }
        finally {
            dir.closeSync();
        }
    }
    walk(root, '', 0);
    if (expected.size || dirs.size || seen !== cap)
        throw Error('incomplete');
}
function verifyManifest(m, trust, policyFingerprint, now) {
    if (!obj(m) || !keys(m, manifestKeys) || m.protocol !== 'orca-evolution-upgrade/1' || m.repository !== 'shiqianshengya/orca-super-agent' || m.platform !== 'win32-x64'
        || !version(m.fromVersion) || !version(m.toVersion) || m.fromVersion !== trust.currentVersion || !newer(m.toVersion, m.fromVersion)
        || !commit(m.baseCommit) || !commit(m.candidateCommit) || !commit(m.candidateTree) || m.baseCommit !== trust.currentCommit || m.baseCommit === m.candidateCommit
        || !int(m.issuedAt, 1, now) || !int(m.expiresAt, now + 1, now + 7 * 86400000) || m.expiresAt - m.issuedAt > 7 * 86400000 || m.policyFingerprint !== policyFingerprint || !hex(m.testsHash) || !hex(m.independentReviewHash)
        || !Array.isArray(m.files) || m.files.length < 1 || m.files.length > MAX_FILES)
        return false;
    let total = 0;
    const seen = new Set();
    for (const f of m.files) {
        if (!obj(f) || !keys(f, ['path', 'bytes', 'sha256']) || !rel(f.path) || !int(f.bytes, 0, MAX_FILE) || !hex(f.sha256) || seen.has(f.path.toLowerCase()))
            return false;
        total += f.bytes;
        if (total > MAX_TOTAL)
            return false;
        seen.add(f.path.toLowerCase());
    }
    return m.files.some(f => f.path === 'evidence/tests.json' && f.sha256 === m.testsHash) && m.files.some(f => f.path === 'evidence/review.json' && f.sha256 === m.independentReviewHash);
}
const block = (state, reason) => ({ state, reason, authority: 'none', canInstall: false, canPublish: false, authenticode: 'not-verified' });
/** Trust pins must be explicitly configured by the owner through existing local
 * trusted install/configuration practice; this module never enrolls a key.
 * Even a verified Ed25519 manifest is not Windows Authenticode or a release grant. */
export function verifyEvolutionUpgradePlan(trust, actionPolicy, root, envelopePath, now = Date.now()) {
    if (trust?.enabled !== true)
        return block('disabled', 'explicit-trust-not-enabled');
    try {
        if (!obj(trust) || !keys(trust, ['enabled', 'currentVersion', 'currentCommit', 'publisher', 'reviewer']) || !version(trust.currentVersion) || !commit(trust.currentCommit) || !isAbsolute(root) || !isAbsolute(envelopePath) || !int(now, 1, Number.MAX_SAFE_INTEGER - 7 * 86400000))
            return block('blocked', 'invalid-local-trust');
        const op = evaluateActionPolicy(actionPolicy, { type: 'deploy' }), pub = evaluateActionPolicy(actionPolicy, { type: 'network_publish' });
        if (op.mode !== 'enforce' || pub.mode !== 'enforce' || op.decision !== 'manual' || pub.decision !== 'manual' || op.wouldDecide !== 'manual' || pub.wouldDecide !== 'manual' || !hex(op.policyFingerprint) || pub.policyFingerprint !== op.policyFingerprint)
            return block('blocked', 'original-policy-not-manual');
        const publisher = role(trust.publisher), reviewer = role(trust.reviewer);
        if (publisher.fingerprint === reviewer.fingerprint)
            return block('blocked', 'independent-role-required');
        const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readExact(envelopePath, 256 * 1024)));
        if (!obj(envelope) || !keys(envelope, ['manifest', 'publisherSignature', 'reviewerSignature']) || !verifyManifest(envelope.manifest, trust, op.policyFingerprint, now) || !signature(envelope.publisherSignature) || !signature(envelope.reviewerSignature))
            return block('blocked', 'invalid-manifest');
        const m = envelope.manifest;
        if (!verify(null, upgradePublisherBytes(m), publisher.key, Buffer.from(envelope.publisherSignature, 'base64')) || !verify(null, upgradeReviewerBytes(m, envelope.publisherSignature), reviewer.key, Buffer.from(envelope.reviewerSignature, 'base64')))
            return block('blocked', 'signature-refused');
        inventory(root, m.files);
        for (const f of m.files) {
            const parts = f.path.split('/');
            let p = root;
            for (const part of parts.slice(0, -1)) {
                p = join(p, part);
                regular(p, true);
            }
            if (H(readExact(join(root, ...parts), f.bytes, f.bytes)) !== f.sha256)
                return block('blocked', 'file-hash-mismatch');
        }
        inventory(root, m.files);
        // The actual owner/independent platform verifier must establish Authenticode,
        // original installation identity and approval in another trusted process.
        return { state: 'verified-manifest-plan-only', authority: 'none', canInstall: false, canPublish: false, authenticode: 'not-verified', from: m.fromVersion, to: m.toVersion, base: m.baseCommit, candidate: m.candidateCommit, tree: m.candidateTree, manifestSHA256: H(upgradePublisherBytes(m)), files: m.files.length, requiredNext: ['independent-actual-source-and-test-receipt-verification', 'independent-platform-signature-verification', 'original-owner-approval', 'actual-installer-validation'] };
    }
    catch {
        return block('blocked', 'verification-failed');
    }
}
