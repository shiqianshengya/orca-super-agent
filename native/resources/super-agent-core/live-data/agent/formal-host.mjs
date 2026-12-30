// Trusted in-process embedding only. No environment, socket, browser or
// model-output registration. Stock intake has no bridge.
import * as ports from './formal-ports.cjs';
import { validModelAuthorization } from './formal-model-authorization.mjs';
const hash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const name = (v) => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,180}$/.test(v);
const row = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const data = (v, key) => { const d = Object.getOwnPropertyDescriptor(v, key); return d && 'value' in d ? d.value : undefined; };
const exactData = (v, keys) => row(v) && Object.getPrototypeOf(v) === Object.prototype &&
    Reflect.ownKeys(v).length === keys.length && keys.every(k => { const d = Object.getOwnPropertyDescriptor(v, k); return d?.enumerable && 'value' in d; });
const mailFields = ['bindingSHA256', 'intentSHA256', 'nativeRuntimeId', 'callerFingerprint', 'nativeRequestId', 'nativePayloadSHA256', 'method', 'db', 'expiresAt'];
const modelFields = ['bindingSHA256', 'expiresAt', 'context', 'routerSHA256'];
const contextFields = ['db', 'owner', 'gateway', 'task', 'router', 'quote', 'policyHash', 'system', 'input'];
const unknown = (nativeState = 'unavailable', receiptSHA256) => Object.freeze({ state: 'unknown', source: 'native-original-receipt-diagnostic/v1', nativeState, ...(receiptSHA256 ? { receiptSHA256 } : {}) });
const deny = () => { throw Object.assign(Error('Independent current model authority required'), { code: 'formal_model_unavailable' }); };
const expiry = (value) => Number.isSafeInteger(value) && value > Date.now();
export class FormalHostBridge {
    #source;
    #mail;
    #model;
    #mailRetired = false;
    #modelRetired = false;
    #dead = new WeakSet();
    #modelDenied = new WeakSet();
    #mailDenied = new WeakMap();
    constructor(authority) {
        this.#source = authority;
        this.#mail = authority && typeof data(authority, 'currentMail') === 'function' ? authority.currentMail : undefined;
        this.#model = authority && typeof data(authority, 'currentModel') === 'function' ? authority.currentModel : undefined;
    }
    // Reference and lease checks must straddle every independent source callback.
    // A detected revocation or replacement retires the same capability forever;
    // reusing the original object/reference is not new enrollment.
    #live(lease, kind) {
        if (this.#dead.has(lease))
            return false;
        const pinned = () => {
            const source = this.#source;
            if (!source)
                return false;
            if (kind === 'mail') {
                if (this.#mailRetired || !this.#mail || data(source, 'currentMail') !== this.#mail) {
                    this.#mailRetired = true;
                    return false;
                }
            }
            else if (this.#modelRetired || !this.#model || data(source, 'currentModel') !== this.#model) {
                this.#modelRetired = true;
                return false;
            }
            return true;
        };
        try {
            if (!pinned())
                return false;
            if (!lease.validity() || !expiry(lease.grant.expires) || !pinned()) {
                this.#dead.add(lease);
                return false;
            }
            return true;
        }
        catch {
            this.#dead.add(lease);
            return false;
        }
    }
    #retireMail(lease, original) {
        const ignored = this.#mailDenied.get(lease) ?? new Set();
        ignored.add(original.requestSHA256);
        this.#mailDenied.set(lease, ignored);
        return unknown();
    }
    observeMail(lease, original) {
        try {
            if (!this.#source || !this.#mail || this.#mailDenied.get(lease)?.has(original.requestSHA256) ||
                !this.#live(lease, 'mail') || !lease.grant.actions.includes('message') ||
                !ports.validIntent(original) || original.kind !== 'message.send')
                return unknown();
            const b = lease.grant.binding;
            if (original.receiverId !== b.receiverId || original.runtimeId !== b.runtimeId || original.queueScope !== b.queueScope ||
                original.taskId !== b.taskId || original.runVersion !== b.runVersion || original.attempt !== b.attempt ||
                original.launchToken !== b.launchToken || original.grantSHA256 !== b.grantSHA256 || original.budgetSHA256 !== b.budgetSHA256 ||
                lease.scope !== ports.canonicalHash(b) || original.dispatchKey !== ports.canonicalHash([b.dispatchKey, b.dispatchId, original.operationId, original.kind]))
                return unknown();
            const resolve = () => {
                if (!this.#live(lease, 'mail'))
                    return null;
                const g = this.#mail.call(this.#source, b, original);
                return this.#live(lease, 'mail') && exactData(g, mailFields) ? g : null;
            };
            const grant = resolve();
            if (!grant || !expiry(grant.expiresAt) || grant.expiresAt > lease.grant.expires ||
                grant.bindingSHA256 !== lease.scope || grant.intentSHA256 !== original.requestSHA256 || grant.nativeRuntimeId !== b.runtimeId ||
                grant.method !== 'orchestration.send' || !hash(grant.callerFingerprint) || !hash(grant.nativePayloadSHA256) || !name(grant.nativeRequestId))
                return this.#retireMail(lease, original);
            const fixed = { bindingSHA256: grant.bindingSHA256, intentSHA256: grant.intentSHA256, nativeRuntimeId: grant.nativeRuntimeId,
                callerFingerprint: grant.callerFingerprint, nativeRequestId: grant.nativeRequestId, nativePayloadSHA256: grant.nativePayloadSHA256,
                method: grant.method, expiresAt: grant.expiresAt, db: grant.db };
            const same = () => {
                if (!expiry(fixed.expiresAt))
                    return false;
                const next = resolve();
                return !!next && Object.keys(fixed).every(k => next[k] === fixed[k]) && this.#live(lease, 'mail') && expiry(fixed.expiresAt);
            };
            // The registration deadline can be shorter than the enclosing Live lease.
            // Check the fixed deadline after callbacks and immediately before reads.
            const read = () => { if (!expiry(fixed.expiresAt))
                throw Error('Original registration expired'); return ports.readNativeMutationReceipt(fixed.db, fixed.callerFingerprint, fixed.nativeRequestId); };
            const finish = (value) => this.#live(lease, 'mail') && expiry(fixed.expiresAt) ? value : this.#retireMail(lease, original);
            if (!same())
                return this.#retireMail(lease, original);
            const a = read();
            if (!same())
                return this.#retireMail(lease, original);
            const second = read();
            const snapshot = (v) => {
                if (v === undefined || v === null)
                    return 'absent';
                if (!row(v))
                    return null;
                const keys = ['caller_fingerprint', 'request_id', 'method', 'payload_hash', 'state', 'receipt', 'created_at', 'updated_at'];
                if (Object.keys(v).length !== keys.length || !keys.every(k => Object.hasOwn(v, k)) ||
                    !keys.filter(k => k !== 'receipt').every(k => typeof v[k] === 'string') || !(v.receipt === null || typeof v.receipt === 'string'))
                    return null;
                return ports.canonical(keys.map(k => v[k]));
            };
            const before = snapshot(a), after = snapshot(second);
            if (!same() || before === null || before !== after)
                return this.#retireMail(lease, original);
            if (a === undefined || a === null)
                return finish(unknown('absent'));
            if (!row(a) || a.caller_fingerprint !== fixed.callerFingerprint || a.request_id !== fixed.nativeRequestId ||
                a.method !== fixed.method || a.payload_hash !== fixed.nativePayloadSHA256)
                return this.#retireMail(lease, original);
            if (a.state === 'pending')
                return finish(unknown('pending'));
            if (a.state === 'completed' && typeof a.receipt === 'string')
                return finish(unknown('completed', ports.bytesHash(a.receipt)));
            return unknown();
        }
        catch {
            return this.#retireMail(lease, original);
        }
    }
    model(lease, observeOnly) {
        const fail = () => { this.#modelDenied.add(lease); return deny(); };
        if (this.#modelDenied.has(lease) || !this.#source || !this.#model || !this.#live(lease, 'model') ||
            !lease.grant.actions.includes('model') || !validModelAuthorization(lease.grant.modelAuthorization, lease.grant))
            return fail();
        const b = lease.grant.binding, auth = lease.grant.modelAuthorization;
        const pinnedAuth = ports.canonical(auth);
        const resolve = () => {
            if (!this.#live(lease, 'model') || !expiry(auth.authorizationExpiresAt) || ports.canonical(lease.grant.modelAuthorization) !== pinnedAuth)
                return null;
            const value = this.#model.call(this.#source, b);
            return this.#live(lease, 'model') && expiry(auth.authorizationExpiresAt) && ports.canonical(lease.grant.modelAuthorization) === pinnedAuth && exactData(value, modelFields) ? value : null;
        };
        const g = resolve();
        if (!g || g.bindingSHA256 !== lease.scope || lease.scope !== ports.canonicalHash(b) ||
            !expiry(g.expiresAt) || g.expiresAt > lease.grant.expires || g.expiresAt > auth.authorizationExpiresAt || !hash(g.routerSHA256))
            return fail();
        // Snapshot the exact registration expiry before additional client-owned
        // callbacks (queue identity and peer properties) may block or mutate state.
        const fixed = { bindingSHA256: g.bindingSHA256, expiresAt: g.expiresAt, routerSHA256: g.routerSHA256 };
        const ctx = g.context;
        if (!ctx || !exactData(ctx, contextFields) || !ctx.gateway || !ctx.gateway.peer)
            return fail();
        const gateway = ctx.gateway, peer = gateway.peer;
        const pinBytes = ports.canonical(gateway.pin);
        const pinned = () => ports.canonical(peer.principal) === pinBytes && ports.canonical(gateway.pin) === pinBytes &&
            gateway.pin.receiverId === auth.receiverId && gateway.pin.runtimeId === auth.runtimeId && gateway.pin.queueScope === auth.queueScope;
        const routerHash = ports.canonicalHash(ctx.router);
        const taskId = ctx.task.id, version = ctx.task.version, attempt = ctx.task.attempt;
        const db = ctx.db, owner = ctx.owner, task = ctx.task, router = ctx.router, quote = ctx.quote, policyHash = ctx.policyHash;
        const contentHash = () => ports.bytesHash(JSON.stringify({ system: ctx.system, input: ctx.input }));
        const terms = () => router.accountId === auth.accountId && router.authorizationId === auth.authorizationId &&
            router.authorizationExpiresAt === auth.authorizationExpiresAt && router.provider === auth.provider && router.model === auth.model &&
            router.modelVersion === auth.modelVersion && typeof router.endpoint === 'string' && ports.bytesHash(router.endpoint) === auth.endpointSHA256 &&
            router.retention === auth.retention && router.maxCalls === auth.maxCalls && router.maxCostMicros === auth.maxCostMicros &&
            router.contract === 'orca.contract/v2' && contentHash() === auth.contentSHA256;
        if (!peer.registeredKinds?.includes('model.route') || !pinned() || !terms() ||
            db.queueIdentity() !== b.queueScope || taskId !== b.taskId || version !== b.runVersion || attempt !== b.attempt - 1 ||
            routerHash !== fixed.routerSHA256 || !this.#live(lease, 'model') || !expiry(fixed.expiresAt) || !expiry(auth.authorizationExpiresAt))
            return fail();
        const methods = { capability: peer.capability, mutate: peer.mutate, status: peer.status, read: peer.read };
        let retired = false;
        const retire = () => { retired = true; this.#modelDenied.add(lease); return false; };
        const inTime = () => !retired && !this.#modelDenied.has(lease) && expiry(fixed.expiresAt) && expiry(auth.authorizationExpiresAt) || retire();
        const allowed = () => {
            if (!inTime())
                return false;
            try {
                const next = resolve();
                if (!next || next.bindingSHA256 !== fixed.bindingSHA256 || next.expiresAt !== fixed.expiresAt || next.context !== ctx ||
                    next.routerSHA256 !== fixed.routerSHA256 || ctx.gateway !== gateway || gateway.peer !== peer || ctx.db !== db || ctx.owner !== owner ||
                    ctx.task !== task || ctx.router !== router || ctx.quote !== quote || ctx.policyHash !== policyHash || task.id !== taskId ||
                    task.version !== version || task.attempt !== attempt || ports.canonicalHash(router) !== routerHash || !terms() || !pinned() ||
                    db.queueIdentity() !== b.queueScope || !peer.registeredKinds?.includes('model.route') || peer.capability !== methods.capability ||
                    peer.mutate !== methods.mutate || peer.status !== methods.status || peer.read !== methods.read || !this.#live(lease, 'model'))
                    return retire();
                // A final source callback or client/peer property read can cross the
                // shorter fixed registration deadline; recheck after all of them.
                return inTime();
            }
            catch {
                return retire();
            }
        };
        if (!allowed())
            return fail();
        let entered = false;
        const requireOriginal = (i) => ports.validIntent(i) && i.kind === 'model.route' && i.taskId === taskId &&
            i.runVersion === version && i.attempt === b.attempt && i.queueScope === auth.queueScope && i.receiverId === auth.receiverId &&
            i.runtimeId === auth.runtimeId && i.contentSHA256 === auth.contentSHA256 && allowed();
        const guarded = {
            get principal() { return gateway.pin; }, registeredKinds: ['model.route'], read: async () => null,
            capability: async (i) => { if (observeOnly || !requireOriginal(i) || !inTime())
                return null; const v = await methods.capability.call(peer, i); return requireOriginal(i) && inTime() ? v : null; },
            mutate: async (i, retry, packet) => {
                if (observeOnly || entered || retry !== undefined || !requireOriginal(i))
                    return null;
                entered = true;
                if (!inTime())
                    return null;
                const v = await methods.mutate.call(peer, i, undefined, packet);
                return requireOriginal(i) && inTime() ? v : null;
            },
            status: async (i) => { if (!requireOriginal(i) || !inTime())
                return null; const v = await methods.status.call(peer, i); return requireOriginal(i) && inTime() ? v : null; }
        };
        const bound = Object.freeze({ pin: Object.freeze({ ...gateway.pin }), peer: Object.freeze(guarded) });
        return Object.freeze({ ...ctx, gateway: bound,
            quote: () => {
                if (!allowed() || !inTime())
                    return null;
                const q = quote.call(ctx);
                if (!q || ports.canonicalHash(q) !== auth.quoteSHA256 || !allowed() || !inTime()) {
                    retire();
                    return null;
                }
                return q;
            },
            policyHash: () => { if (!allowed() || !inTime())
                return deny(); const value = policyHash.call(ctx); return allowed() && inTime() ? value : deny(); }
        });
    }
    routeExistingClientModel(lease) { return ports.routeModel(this.model(lease, false)); }
    async reconcileExistingClientModel(lease) { const c = this.model(lease, true); return ports.reconcileModel(c.db, c.owner, c.gateway, c.task); }
}
