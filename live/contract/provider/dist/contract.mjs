// Pure synthetic contract. No real URL, secret, prompt or external transport.
import { digest } from "./policy-decisions.mjs";
export const LAB_SCOPE = "synthetic-fixture-only";
export const KIND = ["official-api", "trusted-gateway", "other-vendor", "local-model"];
export const CAP = ["text", "vision", "stream", "realtime"];
export const CASES = ["ok", "known-quota", "quota-lost", "unproven-quota", "refused", "mixed-refusal-quota", "timeout", "disconnect", "bad-receipt", "over-cap", "late-ok", "no-result"];
export const MAX_COST = 1000000, MAX_CALLS = 64, MAX_AUDIT = 512, MAX_BODY = 8192;
export function need(x, msg) { if (!x)
    throw Error(msg); }
export function dict(x) { need(x !== null && typeof x === "object" && !Array.isArray(x), "object required"); return x; }
export function exact(d, keys) { need(Object.keys(d).length === keys.length && keys.every(k => Object.hasOwn(d, k)), "unexpected fields"); }
export function int(x, min = 0, max = MAX_COST) { need(typeof x === "number" && Number.isSafeInteger(x) && x >= min && x <= max, "integer bounds"); return x; }
export function str(x, pattern, msg) { need(typeof x === "string" && pattern.test(x), msg); return x; }
export function flag(x) { need(typeof x === "boolean", "boolean required"); return x; }
function member(x, values) { need(typeof x === "string" && values.includes(x), "unsupported enum"); return x; }
function endpoint(x) {
    const s = str(x, /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.invalid(?::[0-9]+)?\/[a-z0-9/_-]{1,80}$/, "only nonresolving synthetic HTTPS fixture bases");
    const u = new URL(s);
    need(u.href === s && !u.username && !u.password && !u.search && !u.hash && u.hostname.endsWith(".invalid") && u.protocol === "https:", "noncanonical fixture endpoint");
    return s;
}
function profile(x, allowed) {
    const d = dict(x);
    exact(d, ["id", "kind", "baseUrl", "modelId", "keySlot", "capabilities", "realtimeConfirmed", "budgetMicros", "maxPerCallMicros", "callLimit", "outbound", "retention"]);
    const id = str(d.id, /^[a-z][a-z0-9-]{1,31}$/, "provider id"), kind = member(d.kind, KIND), modelId = str(d.modelId, /^fixture-[a-z0-9._-]{1,64}$/, "synthetic model id");
    const local = kind === "local-model", baseUrl = local ? null : endpoint(d.baseUrl);
    need(local ? d.baseUrl === null : allowed.has(baseUrl), "provider base not explicitly allowlisted");
    const keySlot = local ? null : str(d.keySlot, /^fixture-slot:[a-z0-9-]{1,40}$/, "key slot identifier only");
    need(!local || d.keySlot === null, "local fixture never uses key slot");
    need(d.outbound === (local ? "none" : LAB_SCOPE) && d.retention === "synthetic-fixtures-only", "outbound/retention scope");
    const c = dict(d.capabilities);
    exact(c, CAP);
    const capabilities = { text: flag(c.text), vision: flag(c.vision), stream: flag(c.stream), realtime: flag(c.realtime) };
    const realtimeConfirmed = flag(d.realtimeConfirmed);
    need(capabilities.text && (!capabilities.realtime || (capabilities.vision && capabilities.stream && realtimeConfirmed)) &&
        (kind !== "trusted-gateway" || (!capabilities.realtime && !realtimeConfirmed)), "unverified realtime capability");
    const budgetMicros = int(d.budgetMicros, 1), maxPerCallMicros = int(d.maxPerCallMicros, 1, budgetMicros), callLimit = int(d.callLimit, 1, MAX_CALLS);
    return { id, kind, baseUrl, modelId, keySlot, capabilities, realtimeConfirmed, budgetMicros, maxPerCallMicros, callLimit, outbound: local ? "none" : LAB_SCOPE, retention: "synthetic-fixtures-only" };
}
export function policyOf(input) {
    const d = dict(input);
    exact(d, ["schema", "sessionId", "scope", "approvedSynthetic", "approvedEndpoints", "maxMicros", "maxCalls", "profiles", "alternatives"]);
    need(d.schema === 1 && d.scope === LAB_SCOPE && d.approvedSynthetic === true, "explicit synthetic approval required");
    const sessionId = str(d.sessionId, /^fixture-session-[a-z0-9-]{1,48}$/, "synthetic session"), maxMicros = int(d.maxMicros, 1), maxCalls = int(d.maxCalls, 1, MAX_CALLS);
    need(Array.isArray(d.approvedEndpoints) && d.approvedEndpoints.length <= 8 && Array.isArray(d.profiles) && d.profiles.length >= 1 && d.profiles.length <= 8 && Array.isArray(d.alternatives) && d.alternatives.length <= 16, "bounded config");
    const approvedEndpoints = d.approvedEndpoints.map(endpoint), allowed = new Set(approvedEndpoints);
    need(allowed.size === approvedEndpoints.length, "duplicate endpoint");
    const profiles = d.profiles.map(x => profile(x, allowed)), ids = new Set(profiles.map(p => p.id)), slot = profiles.filter(p => p.keySlot).map(p => p.keySlot);
    need(ids.size === profiles.length && new Set(slot).size === slot.length, "duplicate provider/key slot");
    const alternatives = d.alternatives.map(x => { const a = dict(x); exact(a, ["from", "to"]); const from = str(a.from, /^[a-z][a-z0-9-]{1,31}$/, "alternative id"), to = str(a.to, /^[a-z][a-z0-9-]{1,31}$/, "alternative id"); need(from !== to && ids.has(from) && ids.has(to), "invalid explicitly approved alternative"); return { from, to }; });
    need(new Set(alternatives.map(a => a.from + "|" + a.to)).size === alternatives.length, "duplicate alternative");
    return { schema: 1, sessionId, scope: LAB_SCOPE, approvedSynthetic: true, approvedEndpoints, maxMicros, maxCalls, profiles, alternatives };
}
export function requestOf(input) {
    const d = dict(input);
    exact(d, ["operationId", "providerId", "capability", "fixture", "maxMicros", "scope"]);
    need(d.scope === LAB_SCOPE, "synthetic scope only");
    return { operationId: str(d.operationId, /^fixture-op-[a-z0-9-]{1,48}$/, "synthetic operation id"), providerId: str(d.providerId, /^[a-z][a-z0-9-]{1,31}$/, "provider id"),
        capability: member(d.capability, CAP), fixture: member(d.fixture, CASES), maxMicros: int(d.maxMicros, 1), scope: LAB_SCOPE };
}
export function profileFor(policy, request) {
    const p = policy.profiles.find(x => x.id === request.providerId);
    need(p && p.capabilities[request.capability], "unsupported or undeclared capability");
    need(request.maxMicros <= p.maxPerCallMicros, "per-call budget cap");
    return p;
}
export function makeAdmission(policy, request, epoch, attempt) {
    const p = profileFor(policy, request);
    const fields = { ...request, sessionId: policy.sessionId, epoch, attempt, modelId: p.modelId, baseUrl: p.baseUrl, keySlot: p.keySlot };
    return { ...fields, requestDigest: digest(fields) };
}
export function receiptId(r) {
    return digest([r.version, r.operationId, r.sessionId, r.attempt, r.providerId, r.modelId, r.requestDigest, r.outcome, r.usedMicros, r.output, r.error]);
}
export function receiptOf(raw, a) {
    need(typeof raw === "string" && Buffer.byteLength(raw) <= MAX_BODY, "receipt byte cap");
    const d = dict(JSON.parse(raw));
    exact(d, ["version", "receiptId", "operationId", "sessionId", "attempt", "providerId", "modelId", "requestDigest", "outcome", "usedMicros", "output", "error"]);
    need(d.version === 1 && d.operationId === a.operationId && d.sessionId === a.sessionId && d.attempt === a.attempt && d.providerId === a.providerId && d.modelId === a.modelId && d.requestDigest === a.requestDigest, "receipt identity mismatch");
    const r = { version: 1, operationId: a.operationId, sessionId: a.sessionId, attempt: a.attempt, providerId: a.providerId, modelId: a.modelId, requestDigest: a.requestDigest,
        outcome: member(d.outcome, ["success", "quota", "refusal", "error"]), usedMicros: int(d.usedMicros), output: d.output === null ? null : str(d.output, /^[\s\S]{1,2048}$/, "bounded synthetic response"),
        error: d.error === null ? null : dict(d.error), receiptId: str(d.receiptId, /^[a-f0-9]{64}$/, "receipt digest") };
    need(receiptId(r) === r.receiptId, "receipt digest mismatch");
    return r;
}
export const policyDigest = (p) => digest(p);
