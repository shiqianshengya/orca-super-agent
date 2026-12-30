"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// agent/formal-ports.entry.ts
var formal_ports_entry_exports = {};
__export(formal_ports_entry_exports, {
  bytesHash: () => bytesHash,
  canonical: () => canonical,
  canonicalHash: () => canonicalHash,
  intent: () => intent,
  readNativeMutationReceipt: () => readNativeMutationReceipt,
  reconcileModel: () => reconcileModel,
  routeModel: () => routeModel,
  validIntent: () => validIntent
});
module.exports = __toCommonJS(formal_ports_entry_exports);

// ../native/src/main/runtime/orchestration/db/row-column-lists.ts
var RUN_COLUMNS = [
  "id",
  "objective",
  "home_database",
  "coordinator_handle",
  "coordinator_pane_key",
  "coordinator_orca_session_id",
  "coordinator_orca_session_id_generation",
  "consumer_generation",
  "legacy",
  "created_at",
  "updated_at"
];
var DISPATCH_CONTEXT_COLUMNS = [
  "id",
  "run_id",
  "task_id",
  "contract_version",
  "launch_token_hash",
  "assignee_handle",
  "assignee_pane_key",
  "assignee_orca_session_id",
  "capability_hash",
  "process_incarnation",
  "capability_revoked_at",
  "retry_of_dispatch_id",
  "creator_dispatch_id",
  "creator_handle",
  "creator_pane_key",
  "creator_orca_session_id",
  "host_scope",
  "status",
  "failure_count",
  "last_failure",
  "termination_reason",
  "depth",
  "consumer_generation",
  "dispatched_at",
  "completed_at",
  "created_at",
  "last_heartbeat_at",
  "progress_note",
  "progress_updated_at",
  "follow_up_of_dispatch_id",
  "follow_up_mail_at",
  "creator_turn_source",
  "origin_ref",
  "for_message_id",
  "chat_lineage",
  "brief_fetched_at",
  "brief_context",
  "acts_for",
  "starter_person"
];
var WORKER_DISPATCH_COLUMNS = [
  "dispatch_id",
  "runtime_epoch",
  "state",
  "stage",
  "worktree_id",
  "agent_terminal_handle",
  "setup_state",
  "effects",
  "residual_resources",
  "start_options",
  "last_error",
  "created_at",
  "updated_at"
];
var WORKER_TERMINAL_RESOURCE_COLUMNS = [
  "id",
  "origin_dispatch_id",
  "owner_dispatch_id",
  "prior_owner_dispatch_ids",
  "worktree_id",
  "terminal_handle",
  "pane_key",
  "process_incarnation",
  "endpoint_id",
  "endpoint_incarnation",
  "host_scope",
  "ownership_state",
  "release_state",
  "retained_reason",
  "release_requested_at",
  "release_completed_at",
  "release_error",
  "recovery_attempt_count",
  "last_recovery_at",
  "archive_source",
  "archive_status",
  "auto_release_at",
  "auto_release_dispatch_id",
  "created_at",
  "updated_at",
  "resume_session"
];
var ATTEMPT_OBSERVATION_FACT_COLUMNS = [
  "id",
  "dispatch_id",
  "task_id",
  "sequence",
  "authority_id",
  "authority_clock",
  "facet",
  "payload",
  "source_observed_at",
  "execution_received_at",
  "home_received_at",
  "created_at"
];
var REMOTE_DISPATCH_ATTACHMENT_COLUMNS = [
  "home_run_id",
  "dispatch_id",
  "task_id",
  "home_peer_fingerprint",
  "protocol_version",
  "runtime_epoch",
  "capability_hash",
  "pane_key",
  "process_incarnation",
  "state",
  "stage",
  "worktree_id",
  "terminal_handle",
  "setup_state",
  "effects",
  "residual_resources",
  "to_worker_imported_sequence",
  "depth",
  "consumer_generation",
  "last_error",
  "created_at",
  "updated_at"
];
function selectColumns(columns, alias) {
  return columns.map((column) => alias ? `${alias}.${column}` : column).join(", ");
}
var RUN_COLUMN_LIST = selectColumns(RUN_COLUMNS);
var DISPATCH_CONTEXT_COLUMN_LIST = selectColumns(DISPATCH_CONTEXT_COLUMNS);
var WORKER_DISPATCH_COLUMN_LIST = selectColumns(WORKER_DISPATCH_COLUMNS);
var WORKER_TERMINAL_RESOURCE_COLUMN_LIST = selectColumns(WORKER_TERMINAL_RESOURCE_COLUMNS);
var ATTEMPT_OBSERVATION_FACT_COLUMN_LIST = selectColumns(ATTEMPT_OBSERVATION_FACT_COLUMNS);
var REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST = selectColumns(
  REMOTE_DISPATCH_ATTACHMENT_COLUMNS
);
function everyColumnOf() {
  return (columns) => selectColumns(columns);
}
var MESSAGE_COLUMN_LIST = everyColumnOf()([
  "id",
  "run_id",
  "delivery_contract",
  "from_handle",
  "to_handle",
  "subject",
  "body",
  "type",
  "priority",
  "thread_id",
  "payload",
  "read",
  "sequence",
  "created_at",
  "delivered_at",
  "sender_pane_key",
  "answer_sender_snapshot",
  "reply_to",
  "whole_offer_operation_id",
  "pointer_enter_pending",
  "pointer_pty_id",
  "pointer_process_incarnation"
]);
var DELIVERY_COLUMN_LIST = everyColumnOf()([
  "id",
  "run_id",
  "mailbox_handle",
  "consumer_generation",
  "message_ids",
  "status",
  "created_at",
  "acknowledged_at"
]);
var MUTATION_RECEIPT_COLUMN_LIST = everyColumnOf()([
  "caller_fingerprint",
  "request_id",
  "method",
  "payload_hash",
  "state",
  "receipt",
  "created_at",
  "updated_at"
]);
var LEGACY_ADOPTION_COLUMN_LIST = everyColumnOf()([
  "source_run_id",
  "adopted_run_id",
  "scheduler_state_lost",
  "adopted_at"
]);
var FEDERATED_DISPATCH_COLUMN_LIST = everyColumnOf()([
  "dispatch_id",
  "environment_id",
  "environment_name",
  "peer_fingerprint",
  "remote_runtime_epoch",
  "protocol_version",
  "remote_worktree_id",
  "remote_terminal_handle",
  "to_home_imported_sequence",
  "to_home_acknowledged_sequence",
  "home_auto_release_at",
  "home_auto_release_state",
  "created_at",
  "updated_at"
]);

// ../native/src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-store.ts
function getMutationReceipt(callerFingerprint, requestId) {
  return this.db.prepare(
    `SELECT ${MUTATION_RECEIPT_COLUMN_LIST} FROM mutation_receipts
       WHERE caller_fingerprint = ? AND request_id = ?`
  ).get(callerFingerprint, requestId);
}

// ../client/outputs/orca-super-agent/model-v2.mjs
var import_node_crypto3 = require("node:crypto");

// ../client/outputs/orca-super-agent/contract-v2.mjs
var import_node_crypto2 = require("node:crypto");

// ../client/outputs/orca-super-agent/policy-decisions.mjs
var import_node_crypto = require("node:crypto");
var digest = (value) => (0, import_node_crypto.createHash)("sha256").update(JSON.stringify(value)).digest("hex");

// ../client/outputs/orca-super-agent/control-flow.mjs
function providerRefusalText(value, structured = false, secret) {
  if (typeof value !== "string" || !value || value.length > 16384)
    return;
  const isRefusal = (s) => /user sensitive words detected:|请求触发内容安全策略|安全策略.{0,12}(?:拒绝|拦截)|\b(?:content[_ -]?(?:policy|safety|filter)|safety[_ -]?policy|blocked by safety|safety refusal)\b/i.test(s);
  const msg = structured ? value : value.split(/\r?\n/).find(isRefusal);
  if (!msg)
    return;
  const safe = (secret ? msg.split(secret).join("[redacted]") : msg).replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]").replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]").replace(/((?:api[_ -]?key|access[_ -]?token|authorization|password|secret)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]");
  return safe;
}

// ../client/outputs/orca-super-agent/contract-v2.mjs
var CONTRACT = "orca.contract/v2";
var ENVELOPE = "receiver-envelope/v2";
var kinds = [
  "agent.launch",
  "worker.start",
  "worker.stop",
  "terminal.close",
  "terminal.create",
  "run.create",
  "run.bind",
  "message.send",
  "preview.open",
  "preview.close",
  "model.route",
  "repository.create"
];
var isHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
var identifier = (value) => typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(value);
var pos = (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function exact(value, keys2) {
  return record(value) && Reflect.ownKeys(value).length === keys2.length && keys2.every((k) => {
    const d = Object.getOwnPropertyDescriptor(value, k);
    return d?.enumerable && "value" in d;
  });
}
function canonical(value) {
  let budget = 8192;
  function visit(v, depth) {
    if (depth > 32 || --budget < 0)
      throw Error("Envelope exceeds shape limit");
    if (v === null || typeof v === "boolean" || typeof v === "string")
      return JSON.stringify(v);
    if (typeof v === "number" && Number.isSafeInteger(v) && !Object.is(v, -0))
      return String(v);
    if (Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && v.length <= budget && Reflect.ownKeys(v).length === v.length + 1) {
      const entries = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d?.enumerable || !("value" in d))
          throw Error("Invalid list");
        entries.push(visit(d.value, depth + 1));
      }
      return "[" + entries.join(",") + "]";
    }
    if (record(v)) {
      const keys2 = Object.keys(v).sort();
      if (exact(v, keys2))
        return "{" + keys2.map((k) => JSON.stringify(k) + ":" + visit(v[k], depth + 1)).join(",") + "}";
    }
    throw Error("Noncanonical envelope");
  }
  return visit(value, 0);
}
var bytesHash = (value) => (0, import_node_crypto2.createHash)("sha256").update(value).digest("hex");
var canonicalHash = (value) => bytesHash(canonical(value));
var pins = ["receiverId", "queueScope", "runtimeId"];
var hexFields = ["targetSHA256", "resourceSHA256", "grantSHA256", "budgetSHA256", "argumentsSHA256", "contentSHA256", "contextSHA256"];
var keys = [...pins, ...hexFields, "protocol", "kind", "taskId", "runVersion", "attempt", "launchToken", "operationId", "dispatchKey", "requestSHA256"];
function validIntent(x) {
  if (!exact(x, keys) || x.protocol !== ENVELOPE || !kinds.some((k) => k === x.kind) || !pins.every((k) => identifier(x[k])) || !hexFields.every((k) => isHash(x[k])) || ![x.taskId, x.operationId, x.dispatchKey, x.launchToken].every(identifier) || !pos(x.attempt) || !pos(x.runVersion))
    return false;
  const { requestSHA256, ...body } = x;
  return requestSHA256 === canonicalHash(body);
}
function intent(principal, subject, kind, target, resource, input) {
  const body = { protocol: ENVELOPE, ...principal, ...subject, kind, ...input, targetSHA256: canonicalHash(target), resourceSHA256: canonicalHash(resource) };
  const result = { ...body, requestSHA256: canonicalHash(body) };
  if (!validIntent(result))
    throw Error("\u539F\u6267\u884C\u8EAB\u4EFD\u6216\u6458\u8981\u4E0D\u5B8C\u6574\u3002");
  return Object.freeze(result);
}
function capability(expected, wire) {
  const closed = { state: "read-only", reason: "\u7F3A\u5C11\u53D7\u4FE1\u7684\u540C\u4EE3\u63A5\u6536\u7AEF\u6761\u4EF6\u5199\u5165\u548C\u539F\u64CD\u4F5C\u67E5\u8BE2\u80FD\u529B\u3002" };
  if (!validIntent(expected) || !exact(wire, ["protocol", ...pins, "kind", "targetSHA256", "conditional", "durableKey", "operationStatus"]) || wire.protocol !== CONTRACT || !pins.every((k) => wire[k] === expected[k]) || wire.kind !== expected.kind || wire.targetSHA256 !== expected.targetSHA256 || wire.conditional !== true || wire.durableKey !== true || wire.operationStatus !== true)
    return closed;
  return {
    state: "authorized",
    receiverId: expected.receiverId,
    queueScope: expected.queueScope,
    runtimeId: expected.runtimeId,
    kind: expected.kind,
    targetSHA256: expected.targetSHA256
  };
}
var vetoCode = /^(?:blocked|refus(?:al|ed)|safety|prohibited[_ -]?content|content[_ -]?(?:filter(?:ed)?|policy|safety)|safety[_ -]?(?:refusal|policy|blocked)|policy[_ -]?(?:violation|blocked)|no[_ -]?replay)$/i;
var hidden = "\u63D0\u4F9B\u65B9\u6216\u63A5\u6536\u7AEF\u62D2\u7EDD\u7EE7\u7EED\uFF0C\u4FDD\u7559\u539F\u64CD\u4F5C\u5F85\u6838\u5BF9\u3002";
function rejection(value, secret) {
  let budget = 512;
  const seen = /* @__PURE__ */ new Set();
  function scan(v, depth) {
    if (--budget < 0 || depth > 12)
      return hidden;
    if (v == null || typeof v !== "object")
      return;
    if (seen.has(v))
      return hidden;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) {
        const found = scan(item, depth + 1);
        if (found)
          return found;
      }
    } else if (record(v)) {
      for (const [k, x] of Object.entries(v)) {
        const key = k.replaceAll("_", "").toLowerCase();
        const typed = ["kind", "code", "type", "finishreason", "reason", "status", "blockreason"].includes(key) && typeof x === "string" && vetoCode.test(x);
        const refused = ["refusal", "blocked", "noreplay", "replaydenied", "replayveto"].includes(key) && x != null && x !== false && x !== "";
        if (typed || refused || key === "retrysafe" && x === false) {
          const text = typeof v.refusal === "string" ? v.refusal : typeof v.message === "string" ? v.message : typeof v.detail === "string" ? v.detail : typed && typeof v.text === "string" ? v.text : null;
          return providerRefusalText(text, true, secret) ?? hidden;
        }
        if ((key === "message" || key === "detail" || key === "reason" || key === "instructions") && typeof x === "string") {
          const match = providerRefusalText(x, false, secret);
          if (match)
            return match;
        }
      }
      for (const x of Object.values(v)) {
        const found = scan(x, depth + 1);
        if (found)
          return found;
      }
    } else
      return hidden;
    seen.delete(v);
    return;
  }
  return scan(value, 0);
}
var unknown = (reason) => ({ state: "unknown", reason });
function classify(expected, wire, requestId, minimumRevision = 1) {
  try {
    if (!validIntent(expected) || !record(wire))
      return unknown("missing-receipt");
    canonical(wire);
    if (!validIntent(wire.intent) || canonical(wire.intent) !== canonical(expected))
      return unknown("identity");
    if (!identifier(wire.requestId) || [expected.operationId, expected.dispatchKey, expected.launchToken].includes(wire.requestId) || requestId !== void 0 && wire.requestId !== requestId || !pos(wire.revision))
      return unknown("request-or-revision");
    if (!pos(minimumRevision) || wire.revision < minimumRevision)
      return unknown("stale-revision");
    const refusal = rejection(wire);
    if (refusal)
      return { state: "refused", detail: refusal };
    const base = ["intent", "state", "requestId", "revision"];
    if (wire.state === "not-started" && exact(wire, [...base, "retrySafe", "executionStarted", "objectExists", "effects"]) && wire.retrySafe === true && wire.executionStarted === false && wire.objectExists === false && wire.effects === 0)
      return { state: "not-started", requestId: wire.requestId, revision: wire.revision };
    if (wire.state === "applied" && exact(wire, [...base, "receiptId", "resultSHA256", "effects"]) && wire.effects === 1 && identifier(wire.receiptId) && ![wire.requestId, expected.operationId, expected.dispatchKey, expected.launchToken].includes(wire.receiptId) && isHash(wire.resultSHA256))
      return { state: "applied", requestId: wire.requestId, receiptId: wire.receiptId, revision: wire.revision, resultSHA256: wire.resultSHA256 };
    return unknown("incomplete-or-conflicting");
  } catch {
    return unknown("malformed");
  }
}
function matchingReadback(expected, ack, history, result) {
  const a = classify(expected, ack);
  if (a.state === "refused")
    return a;
  if (a.state === "unknown")
    return a;
  const b = classify(expected, history, a.requestId, a.revision);
  if (b.state === "refused")
    return b;
  if (a.state !== "applied" || b.state !== "applied" || a.requestId !== b.requestId || a.receiptId !== b.receiptId || b.revision < a.revision || a.resultSHA256 !== b.resultSHA256)
    return unknown("unconfirmed-original-history");
  try {
    if (canonicalHash(result) === b.resultSHA256)
      return b;
  } catch {
  }
  return unknown("result-content");
}

// ../client/outputs/orca-super-agent/operation-journal.mjs
var known = (d) => d?.state === "not-started" || d?.state === "applied" ? d : null;
function validKnown(d, i) {
  if (!identifier(d.requestId) || [i.operationId, i.dispatchKey, i.launchToken].includes(d.requestId) || !Number.isSafeInteger(d.revision) || d.revision < 1)
    return false;
  return d.state === "not-started" ? Object.keys(d).length === 3 : Object.keys(d).length === 5 && identifier(d.receiptId) && isHash(d.resultSHA256) && ![i.operationId, i.dispatchKey, i.launchToken, d.requestId].includes(d.receiptId);
}
function coherent(a, b, retried) {
  if (!a)
    return true;
  if (a.requestId !== b.requestId || b.revision < a.revision)
    return false;
  if (a.state === "applied")
    return b.state === "applied" && a.receiptId === b.receiptId && a.resultSHA256 === b.resultSHA256;
  return b.state === "not-started" || retried && b.revision > a.revision;
}
function bound(row) {
  if (!row)
    return null;
  return row.identity && (!row.high || row.identity.revision >= row.high.revision) ? row.identity : row.high;
}
function identityOf(i, wire, at) {
  const d = known(classify(i, wire, at?.requestId, at?.revision));
  return d ? { requestId: d.requestId, revision: d.revision, proofSHA256: canonicalHash(wire) } : void 0;
}
var blocked = (reason) => ({ state: "unknown", reason });
var fail = () => {
  throw Error("\u7248\u672C\u5316\u539F\u64CD\u4F5C\u8D26\u6216\u6388\u6743\u5DF2\u53D8\u5316\uFF0C\u505C\u6B62\u65B0\u8BF7\u6C42\u3002");
};
var idFor = (i) => canonicalHash([i.kind, i.dispatchKey]);
var stateAllowed = {
  "prepared": ["admitted"],
  "admitted": ["applied", "unknown", "not-started", "refused", "conflict"],
  "not-started": ["retry-admitted", "refused", "conflict"],
  "retry-admitted": ["applied", "unknown", "refused", "conflict"],
  "unknown": ["unknown", "applied", "conflict", "refused"],
  "refused": [],
  "conflict": ["conflict", "refused"],
  "applied": ["applied", "refused", "conflict"]
};
var family = (i) => ["agent.launch", "worker.start"].includes(i.kind) ? "native-launch" : ["worker.stop", "terminal.close"].includes(i.kind) ? "native-stop" : i.kind;
function sameResource(a, b) {
  return a.resourceSHA256 === b.resourceSHA256 || a.targetSHA256 === b.targetSHA256 || a.taskId === b.taskId || a.operationId === b.operationId || a.dispatchKey === b.dispatchKey;
}
var tag = "receiver_operation_v2";
var watermark = "receiver_watermark_v2";
var dedupe = (id, index) => "receiver-operation-v2:" + id + ":" + index;
function extended(id, e, prior) {
  const repeated = prior?.last.step === e.step && (e.step === "applied" || e.step === "unknown");
  const stamp = known(e.decision), observation = e.observed ?? null, oldBound = bound(prior), idFloor = e.identityFloor;
  if (e.floorChecked !== void 0 && (e.floorChecked !== true || e.step !== "conflict"))
    return fail();
  if (idFloor !== void 0 && (!idFloor || !e.floorChecked || !identifier(idFloor.requestId) || [e.intent.operationId, e.intent.dispatchKey, e.intent.launchToken].includes(idFloor.requestId) || !Number.isSafeInteger(idFloor.revision) || idFloor.revision < 1 || !isHash(idFloor.proofSHA256) || oldBound && (idFloor.requestId !== oldBound.requestId || idFloor.revision < oldBound.revision)))
    return fail();
  if (prior?.last.step === "conflict" && e.step === "conflict" && (!prior.last.floorChecked || !idFloor || oldBound && idFloor.revision <= oldBound.revision))
    return fail();
  if (e.origin !== void 0) {
    const o = e.origin;
    if (e.step !== "refused" || !o || !identifier(o.requestId) || [e.intent.operationId, e.intent.dispatchKey, e.intent.launchToken].includes(o.requestId) || !Number.isSafeInteger(o.revision) || o.revision < 1 || !isHash(o.proofSHA256) || o.resultSHA256 !== void 0 && !isHash(o.resultSHA256) || oldBound && (oldBound.requestId !== o.requestId || o.revision < oldBound.revision))
      return fail();
  }
  if (e.observed !== void 0 && (!observation || !known(observation) || !validKnown(observation, e.intent)))
    return fail();
  if (stamp && !validKnown(stamp, e.intent))
    return fail();
  const high = observation ?? stamp ?? prior?.high ?? null, retried = !!prior?.retried || e.step === "retry-admitted";
  if (prior?.high && high && !coherent(prior.high, high, retried))
    return fail();
  if (observation && stamp && !coherent(stamp, observation, retried))
    return fail();
  if (repeated && (!high || prior?.high && high.revision <= prior.high.revision))
    return fail();
  if (prior?.last.step === "applied" && e.step === "applied" && canonical(e.decision) !== canonical(prior.last.decision))
    return fail();
  return { id, first: prior?.first ?? e, last: e, count: (prior?.count ?? 0) + 1, high, retried, identity: idFloor ?? prior?.identity ?? null };
}
function histories(db) {
  const all = /* @__PURE__ */ new Map();
  const query = "SELECT task_id,kind,dedupe,payload FROM events WHERE kind IN (?,?) OR dedupe GLOB 'receiver-operation-v2:*' OR dedupe GLOB 'receiver-watermark-v2:*' ORDER BY seq";
  const statement = db.statement(query);
  for (const row of statement.iterate(tag, watermark)) {
    if (row.kind === watermark) {
      if (typeof row.payload !== "string")
        return fail();
      const w = JSON.parse(row.payload);
      if (!validIntent(w.intent) || !known(w.proof) || !validKnown(w.proof, w.intent))
        return fail();
      const id2 = idFor(w.intent), p = all.get(id2);
      if (!p || p.last.step === "prepared" || p.last.step === "refused" || p.last.step === "conflict" || row.task_id !== w.intent.taskId || canonical(w.intent) !== canonical(p.first.intent) || w.entry !== canonicalHash(p.last) || w.previous !== (p.high ? canonicalHash(p.high) : null) || !coherent(p.high, w.proof, p.retried) || p.high && w.proof.revision <= p.high.revision || row.dedupe !== "receiver-watermark-v2:" + id2 + ":" + w.proof.revision)
        return fail();
      all.set(id2, { ...p, high: w.proof });
      continue;
    }
    if (row.kind !== tag || typeof row.payload !== "string")
      return fail();
    const e = JSON.parse(row.payload);
    if (!validIntent(e.intent) || row.task_id !== e.intent.taskId || !Object.hasOwn(stateAllowed, e.step))
      return fail();
    const id = idFor(e.intent), prior = all.get(id);
    if (row.dedupe !== dedupe(id, prior?.count ?? 0))
      return fail();
    if (!prior) {
      if (e.step !== "prepared" || e.prior !== null || e.decision !== null)
        return fail();
    } else if (e.prior !== canonicalHash(prior.last) || !stateAllowed[prior.last.step].includes(e.step) || canonical(e.intent) !== canonical(prior.first.intent))
      return fail();
    if (e.step === "applied" && (e.decision?.state !== "applied" || !identifier(e.decision.receiptId)))
      return fail();
    all.set(id, extended(id, e, prior));
  }
  if (statement.sourceSQL !== query)
    return fail();
  return all;
}
function append(db, i, prior, step, reason = "", decision = null, observed, origin, identityFloor) {
  const id = idFor(i);
  if (prior ? !stateAllowed[prior.last.step].includes(step) : step !== "prepared")
    return fail();
  const e = { intent: i, step, prior: prior ? canonicalHash(prior.last) : null, reason, decision, ...observed ? { observed } : {}, ...origin ? { origin } : {}, ...step === "conflict" ? { floorChecked: true } : {}, ...identityFloor ? { identityFloor } : {} };
  const next = extended(id, e, prior);
  if (Number(db.event(i.taskId, tag, e, dedupe(id, prior?.count ?? 0))) !== 1)
    return fail();
  return next;
}
function original(db, i, want) {
  const row = histories(db).get(idFor(i));
  if (!row || canonical(row.first.intent) !== canonical(i) || want && (canonical(row.last) !== canonical(want.last) || canonical(row.high) !== canonical(want.high)))
    return fail();
  return row;
}
function frozen(db, i, row, reason, wire) {
  if (row.last.step === "refused" || row.last.step === "conflict" && !row.last.floorChecked)
    return row;
  const floor = bound(row), obs = identityOf(i, wire, floor);
  if (row.last.step === "conflict" && (!obs || floor && obs.revision <= floor.revision))
    return row;
  return append(db, i, row, "conflict", row.last.step === "conflict" ? row.last.reason : reason, null, void 0, void 0, obs);
}
function pendingOf(all) {
  return Array.from(all.values()).filter((r) => r.last.step !== "applied").map(({ last: e }) => ({
    taskId: e.intent.taskId,
    kind: e.intent.kind,
    operationId: e.intent.operationId,
    dispatchKey: e.intent.dispatchKey,
    receiverId: e.intent.receiverId,
    runtimeId: e.intent.runtimeId,
    queueScope: e.intent.queueScope,
    targetSHA256: e.intent.targetSHA256,
    requestSHA256: e.intent.requestSHA256,
    state: e.step,
    reason: e.reason,
    next: "read-only operation history"
  }));
}
function pendingOperations(db) {
  return pendingOf(histories(db));
}
function provenOperation(db, i, result) {
  try {
    const row = original(db, i).last;
    return row.step === "applied" && row.decision?.state === "applied" && row.decision.resultSHA256 === canonicalHash(result);
  } catch {
    return false;
  }
}
var pinned = (port, i) => port.principal.queueScope === i.queueScope && port.principal.receiverId === i.receiverId && port.principal.runtimeId === i.runtimeId;
async function read(p, i) {
  try {
    if (pinned(p, i))
      return await p.status(i);
  } catch {
  }
  return null;
}
function modelVeto(i, d, value) {
  if (i.kind !== "model.route" || d.state !== "applied" || value === void 0)
    return;
  try {
    if (canonicalHash(value) === d.resultSHA256)
      return rejection(value);
  } catch {
  }
}
function negativeMode(i, p, ack, history, requestId) {
  try {
    const bare = (x) => canonical(x) === canonical({ proof: x.proof });
    if (bare(ack) && bare(history))
      return "retry";
    if (i.kind !== "worker.start" || !p.coordinator || !identifier(p.coordinator.runId) || !identifier(p.coordinator.handle))
      return "conflict";
    for (const code of ["coordinator_not_bound", "terminal_handle_stale"]) {
      const bindingFailure = {
        code,
        requestId,
        requestSHA256: i.requestSHA256,
        runId: p.coordinator.runId,
        coordinator: p.coordinator.handle
      };
      if ([ack, history].every((x) => canonical(x) === canonical({ proof: x.proof, bindingFailure })))
        return "binding-rejected";
    }
  } catch {
  }
  return "conflict";
}
function checkReply(i, p, response, ack, floor, retried, at) {
  if (!response)
    return blocked("original-history-unavailable");
  const proof = classify(i, response.proof, at?.requestId, at?.revision);
  if (proof.state === "refused")
    return { state: "refused", reason: proof.detail };
  const veto = modelVeto(i, proof, response.result);
  if (veto)
    return { state: "refused", reason: veto };
  if (proof.state === "unknown" && ["identity", "request-or-revision"].includes(proof.reason))
    return { state: "conflict", reason: "history-identity-changed" };
  const observation = known(proof);
  if (observation && !coherent(floor, observation, retried))
    return { state: "conflict", reason: "contradictory-original-history" };
  if (proof.state !== "applied" || response.result === void 0)
    return blocked("original-result-unconfirmed");
  if ([response, ...ack ? [ack] : []].some((x) => canonical(x) !== canonical({ proof: x.proof, result: x.result })))
    return { state: "conflict", reason: "unexpected-receipt-fields" };
  if (ack) {
    const check = matchingReadback(i, ack.proof, response.proof, response.result);
    if (check.state !== "applied" || ack.result === void 0 || canonicalHash(ack.result) !== check.resultSHA256)
      return { state: "conflict", reason: "ack-history-mismatch" };
  }
  if (canonicalHash(response.result) !== proof.resultSHA256 || !p.validate(response.result, proof))
    return { state: "conflict", reason: "result-identity" };
  return { state: "applied", result: response.result, proof };
}
async function operate(db, input, port, policy, onlyRead = false) {
  if (!validIntent(input))
    return blocked("invalid-intent");
  const i = Object.freeze({ ...input });
  if (!pinned(port, i))
    return { state: "read-only", reason: "receiver-pin-mismatch" };
  const canRead = () => pinned(port, i) && policy.observer() === true;
  const canSend = () => canRead() && policy.current() === true;
  const ready = async () => {
    try {
      return canSend() && capability(i, await port.capability(i)).state === "authorized";
    } catch {
      return false;
    }
  };
  const atomicStop = !onlyRead && family(i) === "native-stop" && !!policy.onAdmission;
  const freshStop = atomicStop && db.transaction(() => canRead() && !histories(db).has(idFor(i)));
  if (freshStop && !await ready())
    return { state: "read-only", reason: "unverified-capability" };
  let admittedHere = false;
  const previous = db.transaction(() => {
    if (!canRead())
      return fail();
    const all = histories(db), own = all.get(idFor(i));
    if (own && canonical(i) !== canonical(own.first.intent))
      return fail();
    if (!onlyRead && (!own || own.last.step === "prepared")) {
      for (const other of all.values()) {
        if (other.id === idFor(i))
          continue;
        const prior = other.first.intent;
        if (other.last.step !== "applied" && sameResource(prior, i))
          return fail();
        if (family(i) === "native-stop" && family(prior) === "native-stop" && prior.resourceSHA256 === i.resourceSHA256)
          return fail();
      }
    }
    if (own || onlyRead)
      return own;
    if (!canSend())
      return fail();
    const prepared = append(db, i, void 0, "prepared");
    if (!freshStop)
      return prepared;
    policy.onAdmission(i, void 0);
    admittedHere = true;
    return append(db, i, prepared, "admitted");
  });
  if (!previous)
    return blocked("absent-original-admission");
  let row = previous;
  const record2 = (step, reason, decision = null, wire) => {
    row = db.transaction(() => {
      if (!canRead())
        return fail();
      const latest = original(db, i);
      if (latest.last.step === "refused")
        return latest;
      if (step === "conflict" || latest.last.step === "conflict")
        return frozen(db, i, latest, reason, wire);
      return append(db, i, original(db, i, row), step, reason, decision);
    });
    const observed = row.last.step;
    if (observed !== "refused" && observed !== "conflict" && observed !== "unknown" && observed !== "not-started")
      return fail();
    return { state: observed, reason: row.last.reason };
  };
  const settle = (response, ack2, supplied = null) => db.transaction(() => {
    if (!canRead())
      return fail();
    row = original(db, i);
    if (row.last.step === "refused")
      return { state: "refused", reason: row.last.reason };
    const conflicted = row.last.step === "conflict";
    const mark = (step, reason, decision = null, observed, origin) => {
      row = append(db, i, row, step, reason, decision, observed, origin);
    };
    const freeze = (reason) => {
      row = frozen(db, i, row, reason, response?.proof);
      return { state: "conflict", reason: row.last.reason };
    };
    if (conflicted && !row.last.floorChecked)
      return { state: "conflict", reason: row.last.reason };
    let floor = row.high;
    let ackClash = false;
    if (supplied && floor) {
      if (supplied.requestId !== floor.requestId)
        return conflicted ? { state: "conflict", reason: row.last.reason } : freeze("ack-request-changed");
      ackClash = supplied.revision >= floor.revision && !coherent(floor, supplied, row.retried);
    }
    if (supplied && (!floor || supplied.revision > floor.revision))
      floor = supplied;
    let at = bound(row);
    if (floor && (!at || floor.revision > at.revision))
      at = floor;
    let outcome;
    try {
      outcome = checkReply(i, policy, response, ack2, floor, row.retried, at);
    } catch {
      outcome = { state: "conflict", reason: "malformed-result" };
    }
    if (outcome.state === "refused" && (!conflicted || at)) {
      if (!response)
        return fail();
      const wire = response.proof;
      const origin = { requestId: wire.requestId, revision: wire.revision, proofSHA256: canonicalHash(response.proof) };
      const checked = classify(i, response.proof, at?.requestId, at?.revision);
      if (checked.state === "applied")
        origin.resultSHA256 = checked.resultSHA256;
      mark("refused", outcome.reason, { state: "refused", detail: outcome.reason }, void 0, origin);
      return outcome;
    }
    if (conflicted)
      return freeze(row.last.reason);
    if (ackClash)
      return freeze("ack-history-changed");
    if (outcome.state === "conflict")
      return freeze(outcome.reason);
    const stamp = known(classify(i, response?.proof, floor?.requestId, floor?.revision));
    if (row.last.step === "not-started") {
      if (stamp?.state === "not-started") {
        if (!row.high || stamp.revision > row.high.revision) {
          const w = { intent: i, proof: stamp, entry: canonicalHash(row.last), previous: row.high ? canonicalHash(row.high) : null };
          if (Number(db.event(i.taskId, watermark, w, "receiver-watermark-v2:" + row.id + ":" + stamp.revision)) !== 1)
            return fail();
        }
        return { state: "not-started", reason: row.last.reason };
      }
      return blocked("original-nonexecution-unconfirmed");
    }
    if (outcome.state === "applied") {
      if (row.last.step === "applied") {
        const old = row.last.decision;
        if (old?.state !== "applied")
          return fail();
        if (!row.high || outcome.proof.revision > row.high.revision)
          mark("applied", "advanced-original-history", old, outcome.proof);
        return { ...outcome, proof: old };
      }
      mark("applied", "", outcome.proof);
      return outcome;
    }
    const high = stamp ?? floor;
    if (row.last.step === "applied") {
      if (high && (!row.high || high.revision > row.high.revision))
        mark("applied", "advanced-original-history", row.last.decision, high);
    } else if (row.last.step !== "unknown" || high && (!row.high || high.revision > row.high.revision))
      mark("unknown", outcome.reason, high);
    return outcome;
  });
  const last = row.last;
  if (last.step === "refused")
    return { state: "refused", reason: last.reason };
  if (last.step === "conflict" || last.step === "not-started") {
    if (onlyRead && bound(row) && (last.step !== "conflict" || last.floorChecked))
      return settle(await read(port, i), null);
    return { state: last.step, reason: last.reason };
  }
  if (!admittedHere && last.step !== "prepared")
    return settle(await read(port, i), null);
  if (onlyRead)
    return blocked("prepared-not-sent");
  if (!admittedHere && !await ready())
    return { state: "read-only", reason: "unverified-capability" };
  const resultIfTerminal = (state) => state.last.step === "refused" || state.last.step === "conflict" ? { state: state.last.step, reason: state.last.reason } : void 0;
  const send = async (proof) => {
    const admission = admittedHere && !proof ? { row } : db.transaction(() => {
      if (!canRead())
        return fail();
      const latest = original(db, i);
      const terminal = resultIfTerminal(latest);
      if (terminal)
        return { terminal, row: latest };
      if (!canSend())
        return fail();
      const current = original(db, i, row);
      if (proof ? current.last.step !== "not-started" || canonical(current.last.decision) !== canonical(proof) : current.last.step !== "prepared")
        return fail();
      policy.onAdmission?.(i, proof?.requestId);
      return { row: append(db, i, current, proof ? "retry-admitted" : "admitted", "", proof ?? null) };
    });
    row = admission.row;
    if (admission.terminal)
      return { ack: null, terminal: admission.terminal };
    try {
      const sent = db.transaction(() => {
        original(db, i, row);
        if (!canSend())
          return fail();
        return { pending: port.mutate(i, proof?.requestId) };
      });
      return { ack: await sent.pending };
    } catch {
      return { ack: null };
    }
  };
  let transmission = await send();
  if (transmission.terminal)
    return transmission.terminal;
  let ack = transmission.ack;
  for (let count = 0; count < 2; count++) {
    if (!canRead())
      return blocked("observer-revoked");
    if (!ack)
      return record2("unknown", "lost-receipt", row.last.decision);
    const floor = row.high;
    const receipt = classify(i, ack.proof, floor?.requestId, floor?.revision);
    if (receipt.state === "refused")
      return settle(ack, null);
    const veto = modelVeto(i, receipt, ack.result);
    if (veto)
      return settle(ack, null);
    if (receipt.state === "unknown") {
      const conflict = receipt.reason === "identity" || receipt.reason === "request-or-revision";
      return record2(conflict ? "conflict" : "unknown", receipt.reason, row.last.decision);
    }
    if (!coherent(floor, receipt, row.retried))
      return record2("conflict", "contradictory-ack", null, ack.proof);
    const pre = db.transaction(() => {
      if (!canRead())
        return fail();
      row = original(db, i);
      if (row.last.step === "refused")
        return { state: "refused", reason: row.last.reason };
      if (row.last.step === "conflict") {
        row = frozen(db, i, row, row.last.reason, ack?.proof);
        return { state: "conflict", reason: row.last.reason };
      }
      if (row.high && receipt.revision < row.high.revision && receipt.requestId === row.high.requestId)
        return blocked("stale-revision");
      if (!coherent(row.high, receipt, row.retried)) {
        row = frozen(db, i, row, "contradictory-ack", ack?.proof);
        return { state: "conflict", reason: "contradictory-ack" };
      }
      if (!row.high || receipt.revision > row.high.revision) {
        const w = { intent: i, proof: receipt, entry: canonicalHash(row.last), previous: row.high ? canonicalHash(row.high) : null };
        if (Number(db.event(i.taskId, watermark, w, "receiver-watermark-v2:" + row.id + ":" + receipt.revision)) !== 1)
          return fail();
        row = { ...row, high: receipt };
      }
      return null;
    });
    if (pre)
      return pre;
    const history = await read(port, i);
    if (receipt.state === "applied")
      return settle(history, ack, receipt);
    const h = classify(i, history?.proof, receipt.requestId, receipt.revision);
    if (h.state === "refused" || modelVeto(i, h, history?.result))
      return settle(history, null, receipt);
    if (count > 0 || h.state !== "not-started" || h.revision < receipt.revision || ack.result !== void 0 || history?.result !== void 0) {
      return record2("conflict", "nonexecution-not-confirmed", null, history?.proof);
    }
    const mode = negativeMode(i, policy, ack, history, h.requestId);
    if (mode === "conflict")
      return record2("conflict", "conflicting-nonexecution-envelope", null, history?.proof);
    const saved = record2("not-started", mode === "binding-rejected" ? "coordinator-binding-rejected" : "original-nonexecution", h);
    if (saved.state !== "not-started" || !policy.allowRetry || mode !== "retry")
      return saved;
    let eligible = await ready();
    if (eligible && policy.beforeRetry) {
      try {
        eligible = await policy.beforeRetry() === true;
      } catch {
        eligible = false;
      }
    }
    if (!canRead())
      return blocked("observer-revoked");
    const latest = db.transaction(() => {
      if (!canRead())
        return fail();
      return original(db, i);
    });
    const terminal = resultIfTerminal(latest);
    if (terminal)
      return terminal;
    if (!eligible)
      return saved;
    transmission = await send(h);
    if (transmission.terminal)
      return transmission.terminal;
    ack = transmission.ack;
  }
  return blocked("retry-limit");
}
function originalOperation(db, kind, dispatchKey) {
  const row = histories(db).get(canonicalHash([kind, dispatchKey]));
  return row ? Object.freeze({ ...row.first.intent }) : null;
}

// ../client/outputs/orca-super-agent/execution-fence.mjs
function versionedFailure(reason, state = "unknown", correlation) {
  const rejected = correlation?.bindingRejected === true;
  const detail = state === "refused" ? reason : rejected ? "\u63A5\u6536\u7AEF\u786E\u8BA4\u539F\u8BF7\u6C42\u672A\u6267\u884C\uFF0C\u534F\u8C03\u8005\u672A\u7ED1\u5B9A\u5230\u8BE5 Run\u3002\u8BF7\u6838\u5BF9\u539F\u7ED1\u5B9A\u3002" : "\u7F3A\u5C11\u539F\u63A5\u6536\u7AEF\u8BC1\u660E\uFF0C\u5DF2\u505C\u6B62\u5916\u90E8\u5199\u5165\uFF0C\u4EC5\u53EF\u6838\u5BF9\u539F\u64CD\u4F5C\u3002";
  throw Object.assign(Error(detail), {
    code: "receiver_v2_" + state,
    uncertain: !rejected,
    reason,
    ...correlation,
    ...rejected && { executionStarted: false },
    providerRefusal: state === "refused",
    replayDenied: true,
    nativeMutation: true,
    quota: false
  });
}
function authorized(db, owner) {
  if (!owner)
    return false;
  return !!db.statement(`SELECT 1 FROM controller c JOIN controller_grant g ON c.owner=g.controller
    WHERE c.owner=? AND c.pid=? AND (g.supervisor IS NULL OR EXISTS(
      SELECT 1 FROM watchdog_owner w WHERE w.owner=g.supervisor AND w.pid=g.parent))`).get(owner, process.pid);
}

// ../client/outputs/orca-super-agent/native-v2.mjs
function channel(peer, argv, content, target) {
  const original2 = canonical(target), args = [...argv], bytes = Uint8Array.from(content);
  return {
    get principal() {
      return peer.principal;
    },
    capability: (i) => peer.capability(i),
    status: (i) => peer.status(i),
    mutate: (i, key) => {
      if (i.contentSHA256 !== bytesHash(bytes) || i.argumentsSHA256 !== digest(args) || i.targetSHA256 !== canonicalHash(target) || original2 !== canonical(target))
        return versionedFailure("changed-packet");
      return peer.mutate(i, key, { argv: [...args], content: Uint8Array.from(bytes), target: JSON.parse(original2) });
    }
  };
}
function authority(db, owner) {
  return owner === null ? !db.controller()?.owner : authorized(db, owner);
}
async function conditional(c) {
  const { db, owner, peer, kind, key, target, resource, argv, content, subject } = c;
  const pin = { receiverId: c.pin.receiverId, queueScope: c.pin.queueScope, runtimeId: c.pin.runtimeId };
  if (canonical(peer.principal) !== canonical(pin) || db.queueIdentity() !== pin.queueScope)
    return versionedFailure("foreign-mutation");
  const grantSHA256 = canonicalHash([owner, db.queueIdentity()]);
  const args = [...argv], data = Uint8Array.from(content);
  const i = intent(pin, {
    ...subject ?? { taskId: "coordinator", runVersion: 1, attempt: 1, launchToken: key },
    operationId: key,
    dispatchKey: key,
    grantSHA256,
    budgetSHA256: c.budgetSHA256 ?? canonicalHash(null)
  }, kind, target, resource, { argumentsSHA256: digest(args), contentSHA256: bytesHash(data), contextSHA256: canonicalHash([kind, key, target, resource]) });
  const observer = () => authority(db, owner) && db.queueIdentity() === i.queueScope;
  const current = () => observer() && c.eligible() && canonicalHash(target) === i.targetSHA256 && canonicalHash(resource) === i.resourceSHA256;
  const r = await operate(db, i, channel(peer, args, data, target), {
    observer,
    current,
    ...c.admit ? { onAdmission: (_, retry) => {
      if (retry === void 0)
        c.admit();
    } } : {},
    ...c.beforeRetry ? { allowRetry: true, beforeRetry: c.beforeRetry } : {},
    validate: c.validate
  });
  if (r.state !== "applied")
    return versionedFailure(r.reason, r.state);
  return r.result;
}
async function statusOnly(db, owner, peer, kind, key, validate) {
  const i = originalOperation(db, kind, key);
  if (!i || db.queueIdentity() !== i.queueScope || !authority(db, owner))
    return null;
  const r = await operate(db, i, channel(peer, [], new Uint8Array(), null), {
    current: () => false,
    observer: () => authority(db, owner) && db.queueIdentity() === i.queueScope,
    validate
  }, true);
  return r.state === "applied" ? r.result : null;
}

// ../client/outputs/orca-super-agent/model-v2.mjs
var number = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
var whole = (n) => number(n) && n > 0;
function exact2(x, keys2) {
  return !!x && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype && Object.keys(x).length === keys2.length && keys2.every((k) => Object.hasOwn(x, k));
}
var criteria = (t) => digest([t.id, t.version, t.attempt, t.goal, t.constraints, t.acceptance, t.instructions, t.worktreeId, t.worktreePath]);
var terms = (t) => canonicalHash([
  t.accountId,
  t.authorizationId,
  t.authorizationExpiresAt,
  t.provider,
  t.model,
  t.modelVersion,
  t.endpointSHA256,
  t.retention,
  t.maxCalls,
  t.maxCostMicros,
  t.receiverId,
  t.queueScope
]);
function totals(db, id, t) {
  const query = "SELECT task_id,kind,payload FROM events WHERE kind IN ('router_intent','router_usage_v2') ORDER BY seq";
  const statement = db.statement(query), rows = statement.iterate();
  const sent = /* @__PURE__ */ new Set(), paid = /* @__PURE__ */ new Set(), open = /* @__PURE__ */ new Map();
  let spent = 0;
  for (const row of rows) {
    const e = JSON.parse(String(row.payload));
    if (e.contract !== CONTRACT) {
      if (row.task_id === id)
        return versionedFailure("unmetered-router-history");
      continue;
    }
    if (!identifier(e.key))
      return versionedFailure("missing-paid-operation");
    if (row.kind === "router_intent") {
      const target = e.target;
      if (!target || target.taskId !== row.task_id || target.operationId !== e.key || !identifier(target.accountId) || !identifier(target.authorizationId))
        return versionedFailure("unbound-router-history");
      if (target.authorizationId === t.authorizationId) {
        if (terms(target) !== terms(t) || sent.has(e.key) || target.call !== sent.size + 1 || target.remainingMicros !== t.maxCostMicros - spent || sent.size !== paid.size)
          return versionedFailure("changed-billing-authorization");
        sent.add(e.key);
      }
      if (target.accountId === t.accountId || row.task_id === id) {
        if (open.has(e.key))
          return versionedFailure("duplicate-router-operation");
        open.set(e.key, target);
      }
    } else {
      const target = open.get(e.key);
      if (!target) {
        if (e.accountId === t.accountId || e.authorizationId === t.authorizationId || row.task_id === id)
          return versionedFailure("unmatched-charge");
        continue;
      }
      if (target.taskId !== row.task_id || e.accountId !== target.accountId || e.authorizationId !== target.authorizationId || e.termsSHA256 !== terms(target) || !number(e.usage?.costMicros) || e.usage.costMicros > target.remainingMicros || e.meterSHA256 !== canonicalHash([e.requestSHA256, e.receiptSHA256, e.providerRequestId, e.usage]))
        return versionedFailure("conflicting-usage");
      open.delete(e.key);
      if (target.authorizationId === t.authorizationId) {
        if (!sent.has(e.key) || paid.has(e.key))
          return versionedFailure("duplicate-usage");
        paid.add(e.key);
        spent += e.usage.costMicros;
      }
    }
  }
  if (statement.sourceSQL !== query)
    return versionedFailure("unbound-router-history");
  if (!number(spent))
    return versionedFailure("cost-overflow");
  return { sent, paid, spent, open };
}
function plan(router, task, key, g, db) {
  const { provider, model, modelVersion, endpoint, retention, maxCalls, maxCostMicros, accountId, authorizationId, authorizationExpiresAt } = router;
  const p = g.pin;
  if (router.contract !== CONTRACT || !identifier(provider) || !identifier(model) || !identifier(modelVersion) || !identifier(accountId) || !identifier(authorizationId) || !whole(authorizationExpiresAt) || authorizationExpiresAt <= Date.now() || authorizationExpiresAt > 864e13 || typeof endpoint !== "string" || !identifier(retention) || !whole(maxCalls) || !whole(maxCostMicros) || ![p.receiverId, p.runtimeId, p.queueScope].every(identifier) || p.queueScope !== db.queueIdentity() || canonical(p) !== canonical(g.peer.principal))
    return versionedFailure("missing-provider-capability");
  const url = new URL(endpoint);
  if (url.username || url.password || url.search || url.hash || url.href !== endpoint || url.protocol !== "https:" && !(url.hostname === "127.0.0.1" && url.protocol === "http:"))
    return versionedFailure("unapproved-endpoint");
  const grant = {
    accountId,
    authorizationId,
    authorizationExpiresAt,
    provider,
    model,
    modelVersion,
    endpointSHA256: bytesHash(endpoint),
    retention,
    maxCalls,
    maxCostMicros,
    receiverId: p.receiverId,
    queueScope: p.queueScope
  };
  const { sent, paid, spent, open } = totals(db, task.id, grant);
  if (open.size || sent.size !== paid.size || sent.size >= maxCalls || spent >= maxCostMicros)
    return versionedFailure("provider-limit");
  return {
    ...grant,
    call: sent.size + 1,
    remainingMicros: maxCostMicros - spent,
    taskId: task.id,
    version: task.version,
    operationId: key,
    runtimeId: p.runtimeId
  };
}
function valid(p, r, d) {
  try {
    const target = p.target;
    return exact2(r, ["protocol", "source", "target", "contentSHA256", "budgetSHA256", "receiverRequestId", "providerRequestId", "usage", "decision"]) && r.protocol === ENVELOPE && r.source === "provider-operation-history" && canonical(r.target) === canonical(target) && r.contentSHA256 === p.contentSHA256 && r.budgetSHA256 === p.budgetSHA256 && r.receiverRequestId === d.requestId && identifier(r.providerRequestId) && r.providerRequestId !== p.key && r.providerRequestId !== d.requestId && exact2(r.usage, ["inputTokens", "outputTokens", "costMicros"]) && number(r.usage.inputTokens) && number(r.usage.outputTokens) && number(r.usage.costMicros) && r.usage.costMicros <= target.remainingMicros && exact2(r.decision, ["action", "phase", "workerId", "reason", "instructions"]) && ["dispatch", "review", "needs_input"].includes(String(r.decision.action)) && ["investigate", "implement", "verify"].includes(String(r.decision.phase)) && typeof r.decision.reason === "string" && !!r.decision.reason.trim() && typeof r.decision.instructions === "string" && (r.decision.action === "needs_input" ? r.decision.workerId === null : identifier(r.decision.workerId)) && !rejection(r);
  } catch {
    return false;
  }
}
function reservation(db, p) {
  const id = p.target.taskId;
  const rows = db.statement("SELECT kind,payload FROM events WHERE task_id=? AND ((kind='budget_reserved' AND json_extract(payload,'$.operationId')=?) OR (kind='router_intent' AND json_extract(payload,'$.key')=?)) ORDER BY seq").all(id, p.key, p.key);
  if (rows.length !== 2 || rows[0]?.kind !== "budget_reserved" || rows[1]?.kind !== "router_intent")
    return false;
  const counts = totals(db, id, p.target);
  if (counts.open.size !== 1 || !counts.open.has(p.key))
    return false;
  return canonicalHash(JSON.parse(String(rows[0].payload))) === p.budgetSHA256 && canonical(JSON.parse(String(rows[1].payload))) === canonical(p) && counts.sent.size === p.target.call && counts.paid.size === p.target.call - 1 && counts.spent === p.target.maxCostMicros - p.target.remainingMicros;
}
function proofOfCharge(db, p, r) {
  const original2 = originalOperation(db, "model.route", p.key);
  if (!original2 || original2.taskId !== p.target.taskId || original2.runVersion !== p.version || original2.targetSHA256 !== canonicalHash(p.target) || original2.contentSHA256 !== p.contentSHA256 || original2.budgetSHA256 !== p.budgetSHA256 || original2.queueScope !== db.queueIdentity() || !provenOperation(db, original2, r))
    return versionedFailure("unproven-model-usage");
  const receiptSHA256 = canonicalHash(r);
  return {
    contract: CONTRACT,
    key: p.key,
    accountId: p.target.accountId,
    authorizationId: p.target.authorizationId,
    termsSHA256: terms(p.target),
    meterSHA256: canonicalHash([original2.requestSHA256, receiptSHA256, r.providerRequestId, r.usage]),
    provider: p.target.provider,
    model: p.target.model,
    modelVersion: p.target.modelVersion,
    endpointSHA256: p.target.endpointSHA256,
    providerRequestId: r.providerRequestId,
    receiverRequestId: r.receiverRequestId,
    requestSHA256: original2.requestSHA256,
    receiptSHA256,
    usage: r.usage
  };
}
function settleModel(db, task, p, r) {
  if (canonical(task.routerIntent) !== canonical(p) || task.id !== p.target.taskId || !reservation(db, p))
    return versionedFailure("reservation-lost");
  const charge = proofOfCharge(db, p, r);
  const dedupe2 = "router-usage-v2:" + canonicalHash([charge.provider, charge.endpointSHA256, charge.providerRequestId]);
  if (Number(db.event(task.id, "router_usage_v2", charge, dedupe2)) !== 1)
    return versionedFailure("provider-request-reused");
  return charge;
}
async function routeModel(c) {
  const { db, owner, gateway: g, task, router } = c;
  if (!g)
    return versionedFailure("authenticated-model-receiver-required");
  const key = (0, import_node_crypto3.randomUUID)(), requestContext = c.policyHash(), expected = criteria(task);
  const content = Buffer.from(JSON.stringify({ system: c.system, input: c.input }), "utf8");
  const contentSHA256 = bytesHash(content);
  let prepared;
  const registered = db.change(task.id, (row) => {
    if (!authorized(db, owner) || row.state !== "routing" || row.routerIntent || db.pausedBy(row) || criteria(row) !== expected || pendingOperations(db).some((x) => x.taskId === task.id))
      return false;
    const quote = c.quote();
    if (!quote || quote.blocked !== false || quote.wouldBlock !== false || !whole(quote.units))
      return false;
    const target = plan(router, row, key, g, db);
    const budget = { ...quote, workerId: "router", version: row.version, operationId: key };
    const p2 = {
      contract: CONTRACT,
      key,
      version: row.version,
      criteria: expected,
      target,
      requestContext,
      contentSHA256,
      budgetSHA256: canonicalHash(budget)
    };
    if (Number(db.event(row.id, "budget_reserved", budget, "router-budget-v2:" + key)) !== 1 || Number(db.event(row.id, "router_intent", p2, "router-intent-v2:" + key)) !== 1)
      return versionedFailure("reservation-conflict");
    row.routerIntent = p2;
    prepared = p2;
  });
  const p = prepared;
  if (!registered || !p)
    return versionedFailure("missing-router-reservation");
  const eligible = () => {
    const row = db.get(task.id);
    return p.target.authorizationExpiresAt > Date.now() && row.state === "routing" && !db.pausedBy(row) && criteria(row) === expected && c.policyHash() === requestContext && canonical(row.routerIntent) === canonical(p) && reservation(db, p);
  };
  const r = await conditional({
    db,
    owner,
    peer: g.peer,
    pin: g.pin,
    kind: "model.route",
    key,
    target: p.target,
    resource: ["routing", task.id],
    argv: ["model", "route", p.target.provider, p.target.model, p.target.modelVersion],
    content,
    budgetSHA256: p.budgetSHA256,
    subject: { taskId: task.id, runVersion: task.version, attempt: task.attempt + 1, launchToken: key },
    eligible,
    validate: (value, d) => valid(p, value, d)
  });
  if (!eligible() || !authorized(db, owner))
    return versionedFailure("routing-authority-changed");
  return { pin: p, result: r, eligible };
}
async function reconcileModel(db, owner, g, task) {
  const p = task.routerIntent;
  if (!p || !g || p.contract !== CONTRACT || task.state !== "needs_input" || task.run || !authorized(db, owner))
    return false;
  if (p.target?.taskId !== task.id || p.target.operationId !== p.key || p.target.receiverId !== g.pin.receiverId || p.target.runtimeId !== g.pin.runtimeId || p.target.queueScope !== g.pin.queueScope || canonical(g.pin) !== canonical(g.peer.principal) || !reservation(db, p))
    return false;
  const result = await statusOnly(db, owner, g.peer, "model.route", p.key, (r, d) => valid(p, r, d));
  if (!result) {
    const veto = pendingOperations(db).find((o) => o.kind === "model.route" && o.operationId === p.key && o.state === "refused");
    if (veto && veto.reason && veto.reason !== task.detail)
      db.change(task.id, (row) => {
        if (!authorized(db, owner) || row.state !== "needs_input" || row.run || canonical(row.routerIntent) !== canonical(p))
          return false;
        row.detail = veto.reason;
      });
    return false;
  }
  return !!db.change(task.id, (row) => {
    if (!authorized(db, owner) || row.state !== "needs_input" || row.run || canonical(row.routerIntent) !== canonical(p))
      return false;
    const charge = settleModel(db, row, p, result);
    db.event(task.id, "router_reconciled", charge, "router-reconciled-v2:" + p.key);
    delete row.routerIntent;
    row.detail = "\u539F\u6A21\u578B\u8BF7\u6C42\u53CA\u7528\u91CF\u5DF2\u6838\u5BF9\uFF0C\u672A\u91CD\u53D1\u6216\u6267\u884C\u539F\u5EFA\u8BAE\u3002\u8BF7\u786E\u8BA4\u540E\u7EED\u64CD\u4F5C\u3002";
  });
}

// agent/formal-ports.entry.ts
function readNativeMutationReceipt(db, callerFingerprint, requestId) {
  return Reflect.apply(getMutationReceipt, { db }, [callerFingerprint, requestId]);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  bytesHash,
  canonical,
  canonicalHash,
  intent,
  readNativeMutationReceipt,
  reconcileModel,
  routeModel,
  validIntent
});
