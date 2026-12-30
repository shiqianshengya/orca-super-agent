//! Native original-stop authorization. No wire key, path, registration or inferred outcome.
use ed25519_dalek::{Signature, VerifyingKey};
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::OpenOptions;
use std::path::Path;

const SEND_DOMAIN: &[u8] = b"orca.native-original-stop/send/v1\0";
const READ_DOMAIN: &[u8] = b"orca.native-original-stop/read/v1\0";
const JOB_OBSERVATION_DOMAIN: &[u8] = b"orca.native-original-stop/owned-job-observation/v1\0";
const SCOPE: &str = "one-owned-windows-job-no-helpers/v1";
const MAX_WIRE_BYTES: usize = 32_768;
const MAX_LEDGER_ROWS: i64 = 8192;
const MAX_GRANT_MILLIS: u64 = 86_400_000;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const ED25519_SPKI_PREFIX: &[u8] = &[
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];
const SCHEMA: &str = r#"
CREATE TABLE native_original_stop_ledger_identity(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), ledger_id TEXT NOT NULL UNIQUE
) WITHOUT ROWID;
CREATE TABLE native_original_stop_entered(
 principal TEXT NOT NULL, dispatch_key TEXT NOT NULL, operation_id TEXT NOT NULL,
 native_id TEXT NOT NULL UNIQUE, request_sha TEXT NOT NULL UNIQUE,
 target_key TEXT NOT NULL UNIQUE, send_sha TEXT NOT NULL UNIQUE,
 original_target TEXT NOT NULL, grant_bytes BLOB NOT NULL,
 PRIMARY KEY(principal,dispatch_key), UNIQUE(principal,operation_id)
) WITHOUT ROWID;
CREATE TABLE native_original_stop_observed(
 send_sha TEXT NOT NULL PRIMARY KEY REFERENCES native_original_stop_entered(send_sha),
 proof TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER native_stop_identity_no_replace BEFORE INSERT ON native_original_stop_ledger_identity
WHEN EXISTS(SELECT 1 FROM native_original_stop_ledger_identity)
BEGIN SELECT RAISE(ABORT,'identity retained'); END;
CREATE TRIGGER native_stop_identity_no_update BEFORE UPDATE ON native_original_stop_ledger_identity
BEGIN SELECT RAISE(ABORT,'identity immutable'); END;
CREATE TRIGGER native_stop_identity_no_delete BEFORE DELETE ON native_original_stop_ledger_identity
BEGIN SELECT RAISE(ABORT,'identity retained'); END;
CREATE TRIGGER native_stop_entered_no_replace BEFORE INSERT ON native_original_stop_entered
WHEN EXISTS(SELECT 1 FROM native_original_stop_entered WHERE
 (principal=NEW.principal AND (dispatch_key=NEW.dispatch_key OR operation_id=NEW.operation_id))
 OR native_id=NEW.native_id OR request_sha=NEW.request_sha OR target_key=NEW.target_key OR send_sha=NEW.send_sha)
BEGIN SELECT RAISE(ABORT,'original retained'); END;
CREATE TRIGGER native_stop_entered_no_update BEFORE UPDATE ON native_original_stop_entered
BEGIN SELECT RAISE(ABORT,'original immutable'); END;
CREATE TRIGGER native_stop_entered_no_delete BEFORE DELETE ON native_original_stop_entered
BEGIN SELECT RAISE(ABORT,'original retained'); END;
CREATE TRIGGER native_stop_observed_no_replace BEFORE INSERT ON native_original_stop_observed
WHEN EXISTS(SELECT 1 FROM native_original_stop_observed WHERE send_sha=NEW.send_sha)
BEGIN SELECT RAISE(ABORT,'observation retained'); END;
CREATE TRIGGER native_stop_observed_no_update BEFORE UPDATE ON native_original_stop_observed
BEGIN SELECT RAISE(ABORT,'observation immutable'); END;
CREATE TRIGGER native_stop_observed_no_delete BEFORE DELETE ON native_original_stop_observed
BEGIN SELECT RAISE(ABORT,'observation retained'); END;
"#;

const SIGNED_OBSERVATION_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS native_original_stop_signed_observed(
 send_sha TEXT NOT NULL PRIMARY KEY REFERENCES native_original_stop_observed(send_sha),
 signed_hex TEXT NOT NULL, signature_hex TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS native_stop_signed_no_replace BEFORE INSERT ON native_original_stop_signed_observed
WHEN EXISTS(SELECT 1 FROM native_original_stop_signed_observed WHERE send_sha=NEW.send_sha)
BEGIN SELECT RAISE(ABORT,'signed observation retained'); END;
CREATE TRIGGER IF NOT EXISTS native_stop_signed_no_update BEFORE UPDATE ON native_original_stop_signed_observed
BEGIN SELECT RAISE(ABORT,'signed observation immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_stop_signed_no_delete BEFORE DELETE ON native_original_stop_signed_observed
BEGIN SELECT RAISE(ABORT,'signed observation retained'); END;
"#;

fn hex_lower(bytes: &[u8]) -> String {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        result.push(H[(b >> 4) as usize] as char);
        result.push(H[(b & 15) as usize] as char);
    }
    result
}
fn decode_hex(s: &str, max: usize) -> Option<Vec<u8>> {
    if s.len() > max.checked_mul(2)? || s.len() % 2 != 0 {
        return None;
    }
    fn nib(b: u8) -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            _ => None,
        }
    }
    s.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| Some((nib(c[0])? << 4) | nib(c[1])?))
        .collect()
}
fn sha(bytes: &[u8]) -> String {
    hex_lower(&Sha256::digest(bytes))
}
fn hash_id(s: &str) -> bool {
    s.len() == 64 && decode_hex(s, 32).is_some()
}
fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.@:/".contains(&b))
}
fn positive(n: u64) -> bool {
    n > 0 && n <= MAX_SAFE_INTEGER
}
fn exact_ticks(s: &str) -> bool {
    s.parse::<u64>()
        .ok()
        .is_some_and(|n| n > 0 && n.to_string() == s)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LiveStopPin {
    // Field declaration order is the exact lexicographic wire JSON property order.
    pub daemon_generation: String,
    pub daemon_session_id: String,
    pub host_generation: String,
    pub host_id: String,
    pub process_incarnation: String,
    pub pty_id: u32,
    pub root_creation_time_ticks: String,
    pub root_pid: u32,
    pub runtime_id: String,
}
impl LiveStopPin {
    fn valid(&self) -> bool {
        [
            &self.daemon_generation,
            &self.daemon_session_id,
            &self.host_generation,
            &self.host_id,
            &self.process_incarnation,
            &self.runtime_id,
        ]
        .into_iter()
        .all(|x| identifier(x))
            && self.pty_id > 0
            && self.root_pid > 0
            && exact_ticks(&self.root_creation_time_ticks)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StopTarget {
    pub daemon_entry_sha256: String,
    pub daemon_peer_fingerprint: String,
    pub dispatch_key: String,
    pub grant_sha256: String,
    pub main_fence_sha256: String,
    pub native_id: String,
    pub operation_id: String,
    pub pin: LiveStopPin,
    pub provider_id: String,
    pub queue_scope: String,
    pub receiver_id: String,
    pub receiver_ledger_id: String,
    pub request_sha256: String,
    pub sender_ledger_id: String,
    pub target_sha256: String,
}
impl StopTarget {
    fn valid(&self) -> bool {
        self.pin.valid()
            && [
                &self.daemon_entry_sha256,
                &self.daemon_peer_fingerprint,
                &self.grant_sha256,
                &self.main_fence_sha256,
                &self.request_sha256,
                &self.target_sha256,
            ]
            .into_iter()
            .all(|x| hash_id(x))
            && [
                &self.dispatch_key,
                &self.native_id,
                &self.operation_id,
                &self.provider_id,
                &self.queue_scope,
                &self.receiver_id,
                &self.receiver_ledger_id,
                &self.sender_ledger_id,
            ]
            .into_iter()
            .all(|x| identifier(x))
    }
    fn principal(&self) -> String {
        // This tuple avoids ambiguous delimiters in independently approved identifiers.
        serde_json::to_string(&[&self.receiver_id, &self.queue_scope, &self.pin.runtime_id])
            .expect("strings")
    }
    fn target_key(&self) -> String {
        // Uniqueness keyed by the authoritative physical job, not merely the signed wrapper's target hash.
        // An alternate logical PTY/daemon alias for the same owned root cannot enter again.
        serde_json::to_string(&(
            &self.pin.host_id,
            self.pin.root_pid,
            &self.pin.root_creation_time_ticks,
        ))
        .expect("pin")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StopGrant {
    pub epoch: u64,
    pub expires_at_ms: u64,
    pub issued_at_ms: u64,
    pub ledger_id: String,
    pub original_send_sha256: Option<String>,
    pub scope: String,
    pub signer_pin: String,
    pub target: StopTarget,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GrantEnvelope {
    pub signed_hex: String,
    pub signature_hex: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GrantMode {
    Send,
    Read,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovedSigner {
    pub public_key: [u8; 32],
    pub pin: String,
    pub epoch: u64,
    pub not_before_ms: u64,
    pub not_after_ms: u64,
}
type CurrentGrantSource = dyn Fn(&StopGrant, GrantMode, &str) -> bool + Send + Sync;
type CurrentPinSource = dyn Fn(&StopTarget) -> Option<LiveStopPin> + Send + Sync;
// Explicit independent historical authorization for one exact former target AND original send hash.
// No lookup from old wire alone is sufficient and this callback cannot authorize SEND.
type HistoricalOriginalSource = dyn Fn(&StopTarget, &str) -> bool + Send + Sync;
// Independent approved fact signer, not a source of execution or read grants. The binding
// always includes this exact original target and durable SEND digest.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReceiptSignerBinding {
    pub target: StopTarget,
    pub original_send_sha256: String,
    pub observed_at_ms: u64,
    pub scope: &'static str,
}
type CurrentReceiptSigner = dyn Fn(&ReceiptSignerBinding) -> Option<ApprovedSigner> + Send + Sync;
type ReceiptSign =
    dyn Fn(&ReceiptSignerBinding, &ApprovedSigner, &[u8]) -> Option<[u8; 64]> + Send + Sync;
type HistoricalReceiptSigner =
    dyn Fn(&ReceiptSignerBinding, &str, u64) -> Option<ApprovedSigner> + Send + Sync;
pub struct ReceiptSigningAuthority {
    pub current_receipt_signer: Box<CurrentReceiptSigner>,
    // Sign exact domain-prefixed bytes, with the independent approved key in protected owner.
    pub sign_recorded_job: Box<ReceiptSign>,
    pub approved_receipt_signer: Box<HistoricalReceiptSigner>,
}
pub struct EnrolledRegistry {
    pub ledger_id: String,
    pub host_id: String,
    pub host_generation: String,
    pub daemon_generation: String,
    pub runtime_id: String,
    pub provider_id: String,
    pub daemon_peer_fingerprint: String,
    // Distinct externally approved signer roots for effects and historical observation.
    pub sender: ApprovedSigner,
    pub observer: ApprovedSigner,
    // Must verify current independently sourced grant/lease, epoch, durable original main+daemon
    // handoffs, and anti-rollback store continuity. A wire-provided value or static allow-all is
    // not an enrollment. Missing product authority must never invoke this constructor.
    pub current_grant: Box<CurrentGrantSource>,
    // Independent live lookup from trusted startup composition. A signed target alone is not a
    // live authorization. Never derive this pin by echoing the grant/wire.
    pub current_pin: Box<CurrentPinSource>,
    pub current_historical_original: Box<HistoricalOriginalSource>,
    // Missing authority leaves raw observations available but can never issue or validate a
    // signed native fact. No public wire registration or key.
    pub receipt_signing: Option<ReceiptSigningAuthority>,
}

pub struct VerifiedGrant {
    grant: StopGrant,
    mode: GrantMode,
    bytes: Vec<u8>,
    signature: Signature,
    digest: String,
}
impl VerifiedGrant {
    pub fn pin(&self) -> &LiveStopPin {
        &self.grant.target.pin
    }
    pub fn target(&self) -> &StopTarget {
        &self.grant.target
    }
    pub fn digest(&self) -> &str {
        &self.digest
    }
}
/// Non-cloneable opaque token produced by one successful durable transaction only.
pub struct EnteredOriginalStop {
    verified: VerifiedGrant,
}
impl EnteredOriginalStop {
    pub fn pin(&self) -> &LiveStopPin {
        self.verified.pin()
    }
    pub fn digest(&self) -> &str {
        self.verified.digest()
    }
}

// This DTO is only for validation of persisted readback bytes. It cannot construct the physical
// provider's OwnedJobEmptyProof, nor admit any operation.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersistedRootIdentity {
    root_pid: u32,
    root_creation_time_ticks: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersistedAccounting {
    total_processes: u32,
    active_processes: u32,
    total_terminated_processes: u32,
}
impl PersistedAccounting {
    fn valid(&self) -> bool {
        self.total_processes > 0
            && self.active_processes <= self.total_processes
            && self.total_terminated_processes <= self.total_processes
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersistedJobObservation {
    identity: PersistedRootIdentity,
    root_exit_code: u32,
    before: PersistedAccounting,
    after: PersistedAccounting,
}
fn valid_persisted_job(json: &str, pin: &LiveStopPin) -> Option<serde_json::Value> {
    let p: PersistedJobObservation = serde_json::from_str(json).ok()?;
    if p.identity.root_pid != pin.root_pid
        || p.identity.root_creation_time_ticks != pin.root_creation_time_ticks
        || p.root_exit_code != crate::pty_session::ORIGINAL_STOP_EXIT_CODE
        || !p.before.valid()
        || !p.after.valid()
        || p.before.active_processes == 0
        || p.after.active_processes != 0
        || p.after.total_processes < p.before.total_processes
        || p.after.total_terminated_processes < p.before.total_terminated_processes
    {
        return None;
    }
    serde_json::to_value(p).ok()
}

/// This is a native-owned Job observation, not an Orca V2 'applied', 'not-started' or retry verdict.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OriginalStopReceipt {
    state: &'static str,
    physical_outcome: &'static str,
    original_send_sha256: String,
    request_sha256: String,
    job_observation: Option<serde_json::Value>,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignedJobObservationPayload {
    job_observation: serde_json::Value,
    ledger_id: String,
    observed_at_ms: u64,
    original_send_sha256: String,
    scope: String,
    signer_epoch: u64,
    signer_pin: String,
    target: StopTarget,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedObservationEnvelope {
    pub signed_hex: String,
    pub signature_hex: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedOriginalStopReceipt {
    state: &'static str,
    physical_outcome: &'static str,
    original_send_sha256: String,
    request_sha256: String,
    pub signed_observation: SignedObservationEnvelope,
}
pub struct OriginalStopAuthority {
    db: Connection,
    registry: EnrolledRegistry,
}

fn signer_valid(s: &ApprovedSigner) -> bool {
    if !positive(s.epoch)
        || !positive(s.not_before_ms)
        || !positive(s.not_after_ms)
        || s.not_before_ms >= s.not_after_ms
    {
        return false;
    }
    let mut der = ED25519_SPKI_PREFIX.to_vec();
    der.extend_from_slice(&s.public_key);
    sha(&der) == s.pin && VerifyingKey::from_bytes(&s.public_key).is_ok_and(|k| !k.is_weak())
}
fn registry_valid(r: &EnrolledRegistry) -> bool {
    [
        &r.ledger_id,
        &r.host_id,
        &r.host_generation,
        &r.daemon_generation,
        &r.runtime_id,
        &r.provider_id,
    ]
    .into_iter()
    .all(|x| identifier(x))
        && hash_id(&r.daemon_peer_fingerprint)
        && signer_valid(&r.sender)
        && signer_valid(&r.observer)
        && r.sender.pin != r.observer.pin
}
fn identity(db: &Connection) -> Option<String> {
    db.query_row(
        "SELECT ledger_id FROM native_original_stop_ledger_identity WHERE singleton=1",
        [],
        |r| r.get(0),
    )
    .ok()
}
fn durable(db: &Connection) -> bool {
    db.query_row("PRAGMA synchronous", [], |r| r.get::<_, i64>(0))
        .is_ok_and(|v| v >= 2)
        && db
            .query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .is_ok_and(|v| matches!(v.as_str(), "wal" | "delete" | "persist" | "truncate"))
        && db
            .query_row("PRAGMA foreign_keys", [], |r| r.get::<_, i64>(0))
            .is_ok_and(|v| v == 1)
        && db
            .query_row(
                "SELECT file FROM pragma_database_list WHERE name='main'",
                [],
                |r| r.get::<_, String>(0),
            )
            .is_ok_and(|x| !x.is_empty())
}
impl OriginalStopAuthority {
    fn open(path: &Path, registry: EnrolledRegistry, provision: bool) -> Option<Self> {
        if !registry_valid(&registry) || !path.is_absolute() {
            return None;
        }
        // Existing approved identity must already have a persistent database. Provision is
        // a distinct trusted startup act and cannot replace or erase an existing ledger.
        if provision {
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .ok()?;
        }
        if !path.is_file() {
            return None;
        }
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).ok()?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")
            .ok()?;
        if !durable(&db) {
            return None;
        }
        if provision {
            let txn = Transaction::new_unchecked(&db, TransactionBehavior::Immediate).ok()?;
            txn.execute_batch(SCHEMA).ok()?;
            txn.execute_batch(SIGNED_OBSERVATION_SCHEMA).ok()?;
            txn.execute(
                "INSERT INTO native_original_stop_ledger_identity VALUES(1,?1)",
                [&registry.ledger_id],
            )
            .ok()?;
            txn.commit().ok()?;
        }
        if identity(&db).as_deref() != Some(registry.ledger_id.as_str()) {
            return None;
        }
        // Existing ledgers are never migrated or re-provisioned on open; an older store
        // without the independent signed fact table stays raw-only.
        Some(Self { db, registry })
    }
    /// Product-authorized provisioning only (not called from command wire).
    // In the stock binary, boot must only OPEN a separately provisioned identity. This constructor
    // is available to the test-only registrar; formal provisioning needs its own separately approved
    // release registrar and must never be inferred from a missing receipt/ledger.
    #[cfg(test)]
    pub fn provision_enrolled(path: &Path, registry: EnrolledRegistry) -> Option<Self> {
        Self::open(path, registry, true)
    }
    pub fn open_enrolled(path: &Path, registry: EnrolledRegistry) -> Option<Self> {
        Self::open(path, registry, false)
    }

    fn enrolled(&self, g: &StopGrant, mode: GrantMode, now: u64) -> bool {
        let r = &self.registry;
        let s = match mode {
            GrantMode::Send => &r.sender,
            GrantMode::Read => &r.observer,
        };
        let p = &g.target.pin;
        g.target.valid()
            && g.scope == SCOPE
            && g.ledger_id == r.ledger_id
            && p.host_id == r.host_id
            && ((p.host_generation == r.host_generation
                && p.daemon_generation == r.daemon_generation
                && p.runtime_id == r.runtime_id)
                || (mode == GrantMode::Read
                    && g.original_send_sha256
                        .as_deref()
                        .is_some_and(|send| (r.current_historical_original)(&g.target, send))))
            && g.target.provider_id == r.provider_id
            && g.target.daemon_peer_fingerprint == r.daemon_peer_fingerprint
            && positive(g.epoch)
            && g.epoch == s.epoch
            && g.signer_pin == s.pin
            && positive(now)
            && positive(g.issued_at_ms)
            && positive(g.expires_at_ms)
            && s.not_before_ms <= g.issued_at_ms
            && g.issued_at_ms <= now
            && now < g.expires_at_ms
            && g.expires_at_ms <= s.not_after_ms
            && g.expires_at_ms - g.issued_at_ms <= MAX_GRANT_MILLIS
            && match mode {
                GrantMode::Send => g.original_send_sha256.is_none(),
                GrantMode::Read => g.original_send_sha256.as_deref().is_some_and(hash_id),
            }
    }
    fn check_signature(
        &self,
        g: &StopGrant,
        bytes: &[u8],
        sig: &Signature,
        mode: GrantMode,
    ) -> bool {
        let (signer, domain) = match mode {
            GrantMode::Send => (&self.registry.sender, SEND_DOMAIN),
            GrantMode::Read => (&self.registry.observer, READ_DOMAIN),
        };
        if !signer_valid(signer) || g.signer_pin != signer.pin {
            return false;
        }
        let Ok(key) = VerifyingKey::from_bytes(&signer.public_key) else {
            return false;
        };
        let mut message = Vec::with_capacity(domain.len() + bytes.len());
        message.extend_from_slice(domain);
        message.extend_from_slice(bytes);
        key.verify_strict(&message, sig).is_ok()
    }
    fn current(&self, v: &VerifiedGrant, now: u64) -> bool {
        durable(&self.db)
            && identity(&self.db).as_deref() == Some(self.registry.ledger_id.as_str())
            && self.enrolled(&v.grant, v.mode, now)
            && self.check_signature(&v.grant, &v.bytes, &v.signature, v.mode)
            && (self.registry.current_grant)(&v.grant, v.mode, &v.digest)
    }
    pub fn validate(
        &self,
        now_ms: u64,
        envelope: &GrantEnvelope,
        mode: GrantMode,
    ) -> Option<VerifiedGrant> {
        let bytes = decode_hex(&envelope.signed_hex, MAX_WIRE_BYTES)?;
        let sig_bytes: [u8; 64] = decode_hex(&envelope.signature_hex, 64)?.try_into().ok()?;
        let signature = Signature::from_bytes(&sig_bytes);
        let grant: StopGrant = serde_json::from_slice(&bytes).ok()?;
        // Reject duplicate keys, unknown fields, whitespace/escape ambiguities and noncanonical types.
        // Exact signed JSON property order is mandatory, rather than verifying a reconstructed object.
        if serde_json::to_vec(&grant).ok()?.as_slice() != bytes.as_slice() {
            return None;
        }
        let digest = sha(&bytes);
        let v = VerifiedGrant {
            grant,
            mode,
            bytes,
            signature,
            digest,
        };
        self.current(&v, now_ms).then_some(v)
    }
    fn exact_entered(&self, v: &VerifiedGrant) -> bool {
        let t = v.target();
        self.db.query_row("SELECT original_target,grant_bytes FROM native_original_stop_entered WHERE principal=?1 AND dispatch_key=?2 AND operation_id=?3 AND native_id=?4 AND request_sha=?5 AND target_key=?6 AND send_sha=?7",
       params![t.principal(),t.dispatch_key,t.operation_id,t.native_id,t.request_sha256,t.target_key(),v.digest],
       |r|Ok((r.get::<_,String>(0)?,r.get::<_,Vec<u8>>(1)?))).ok().is_some_and(|(target,bytes)|serde_json::to_string(t).ok().as_ref()==Some(&target)&&bytes==v.bytes)
    }
    /// Caller must hold the exact current physical Session/Job gate for pin. No physical operation
    /// occurs here. A failed commit, timeout or already-entered row can never create a new token.
    pub fn current_pin_for(&self, now_ms: u64, v: &VerifiedGrant) -> Option<LiveStopPin> {
        if v.mode != GrantMode::Send || !self.current(v, now_ms) {
            return None;
        }
        let p = (self.registry.current_pin)(v.target())?;
        if &p != v.pin() || !self.current(v, now_ms) {
            return None;
        }
        Some(p)
    }
    pub fn admit(
        &self,
        now_ms: u64,
        v: &VerifiedGrant,
        pin: &LiveStopPin,
    ) -> Option<EnteredOriginalStop> {
        if v.mode != GrantMode::Send
            || v.pin() != pin
            || self.current_pin_for(now_ms, v).as_ref() != Some(pin)
            || !self.db.is_autocommit()
        {
            return None;
        }
        let txn = Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate).ok()?;
        if self.current_pin_for(now_ms, v).as_ref() != Some(pin)
            || txn
                .query_row(
                    "SELECT count(*) FROM native_original_stop_entered",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .ok()?
                >= MAX_LEDGER_ROWS
        {
            return None;
        }
        let t = v.target();
        txn.execute("INSERT INTO native_original_stop_entered(principal,dispatch_key,operation_id,native_id,request_sha,target_key,send_sha,original_target,grant_bytes) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
      params![t.principal(),t.dispatch_key,t.operation_id,t.native_id,t.request_sha256,t.target_key(),v.digest,serde_json::to_string(t).ok()?,v.bytes]).ok()?;
        if self.current_pin_for(now_ms, v).as_ref() != Some(pin) {
            return None;
        }
        txn.commit().ok()?;
        // Receipt loss / recheck failure after commit never releases the durable original.
        if self.current_pin_for(now_ms, v).as_ref() != Some(pin) || !self.exact_entered(v) {
            return None;
        }
        Some(EnteredOriginalStop {
            verified: VerifiedGrant {
                grant: v.grant.clone(),
                mode: v.mode,
                bytes: v.bytes.clone(),
                signature: v.signature,
                digest: v.digest.clone(),
            },
        })
    }
    pub fn revalidate_entered(
        &self,
        now_ms: u64,
        entered: &EnteredOriginalStop,
        pin: &LiveStopPin,
    ) -> bool {
        entered.pin() == pin
            && self.exact_entered(&entered.verified)
            && self.current_pin_for(now_ms, &entered.verified).as_ref() == Some(pin)
            && self.exact_entered(&entered.verified)
    }

    /// Observation is separately signed, strictly read-only, and never assumes missing means unissued.
    #[cfg(test)]
    fn read_original(&self, now_ms: u64, envelope: &GrantEnvelope) -> Option<OriginalStopReceipt> {
        self.read_original_with_clock(envelope, || Some(now_ms))
    }
    pub fn read_original_with_clock(
        &self,
        envelope: &GrantEnvelope,
        clock: impl Fn() -> Option<u64>,
    ) -> Option<OriginalStopReceipt> {
        let v = self.validate(clock()?, envelope, GrantMode::Read)?;
        let send = v.grant.original_send_sha256.as_deref()?;
        let t = v.target();
        if !self.db.is_autocommit() {
            return None;
        }
        let txn = Transaction::new_unchecked(&self.db, TransactionBehavior::Deferred).ok()?;
        if !self.current(&v, clock()?) {
            return None;
        }
        let saved:String=txn.query_row("SELECT original_target FROM native_original_stop_entered WHERE principal=?1 AND dispatch_key=?2 AND operation_id=?3 AND native_id=?4 AND request_sha=?5 AND target_key=?6 AND send_sha=?7",
      params![t.principal(),t.dispatch_key,t.operation_id,t.native_id,t.request_sha256,t.target_key(),send],|r|r.get(0)).ok()?;
        if serde_json::to_string(t).ok()? != saved {
            return None;
        }
        let proof: Option<String> = txn
            .query_row(
                "SELECT proof FROM native_original_stop_observed WHERE send_sha=?1",
                [send],
                |r| r.get(0),
            )
            .optional()
            .ok()?;
        let job_observation = proof
            .as_deref()
            .and_then(|json| valid_persisted_job(json, v.pin()));
        if !self.current(&v, clock()?) {
            return None;
        }
        // No write path, no send slot, no provider call. Check real clock again after DB read/commit.
        txn.commit().ok()?;
        if !self.current(&v, clock()?) {
            return None;
        }
        Some(OriginalStopReceipt {
            state: "unknown",
            physical_outcome: if job_observation.is_some() {
                "owned-job-empty-observed"
            } else {
                "unknown"
            },
            original_send_sha256: send.to_owned(),
            request_sha256: t.request_sha256.clone(),
            job_observation,
        })
    }
    fn qualified_receipt_signer(&self, s: &ApprovedSigner, at: u64) -> bool {
        positive(at)
            && signer_valid(s)
            && s.pin != self.registry.sender.pin
            && s.pin != self.registry.observer.pin
            && s.not_before_ms <= at
            && at < s.not_after_ms
    }
    fn receipt_binding(p: &SignedJobObservationPayload) -> ReceiptSignerBinding {
        ReceiptSignerBinding {
            target: p.target.clone(),
            original_send_sha256: p.original_send_sha256.clone(),
            observed_at_ms: p.observed_at_ms,
            scope: SCOPE,
        }
    }
    fn canonical_job_payload(payload: &SignedJobObservationPayload) -> Option<Vec<u8>> {
        // Fact signer and verifier agree on exact lexicographic JSON keys, recursively.
        fn encode(v: &serde_json::Value, out: &mut Vec<u8>) -> Option<()> {
            match v {
                serde_json::Value::Null
                | serde_json::Value::Bool(_)
                | serde_json::Value::String(_) => out.extend(serde_json::to_vec(v).ok()?),
                serde_json::Value::Number(n) => {
                    let c = n.as_u64()?;
                    if c > MAX_SAFE_INTEGER {
                        return None;
                    };
                    out.extend(c.to_string().bytes())
                }
                serde_json::Value::Array(a) => {
                    out.push(b'[');
                    for (i, e) in a.iter().enumerate() {
                        if i > 0 {
                            out.push(b',')
                        };
                        encode(e, out)?;
                    }
                    out.push(b']')
                }
                serde_json::Value::Object(o) => {
                    let mut keys: Vec<_> = o.keys().collect();
                    keys.sort();
                    out.push(b'{');
                    for (i, k) in keys.into_iter().enumerate() {
                        if i > 0 {
                            out.push(b',')
                        };
                        out.extend(serde_json::to_vec(k).ok()?);
                        out.push(b':');
                        encode(o.get(k)?, out)?;
                    }
                    out.push(b'}')
                }
            }
            Some(())
        }
        let mut out = Vec::new();
        encode(&serde_json::to_value(payload).ok()?, &mut out)?;
        (out.len() <= MAX_WIRE_BYTES).then_some(out)
    }
    fn verify_job_signature(s: &ApprovedSigner, bytes: &[u8], sig: &[u8; 64]) -> bool {
        let Ok(k) = VerifyingKey::from_bytes(&s.public_key) else {
            return false;
        };
        let mut message = JOB_OBSERVATION_DOMAIN.to_vec();
        message.extend_from_slice(bytes);
        k.verify_strict(&message, &Signature::from_bytes(sig))
            .is_ok()
    }

    #[cfg(windows)]
    fn current_fact_issuer(
        &self,
        binding: &ReceiptSignerBinding,
        signer: &ApprovedSigner,
        clock: &impl Fn() -> Option<u64>,
    ) -> bool {
        let Some(authority) = self.registry.receipt_signing.as_ref() else {
            return false;
        };
        let time_valid = || {
            clock().is_some_and(|now| {
                now >= binding.observed_at_ms && self.qualified_receipt_signer(signer, now)
            })
        };
        time_valid()
            && self.qualified_receipt_signer(signer, binding.observed_at_ms)
            && (authority.current_receipt_signer)(binding).as_ref() == Some(signer)
            && (authority.approved_receipt_signer)(binding, &signer.pin, signer.epoch).as_ref()
                == Some(signer)
            && (authority.current_receipt_signer)(binding).as_ref() == Some(signer)
            && time_valid()
    }

    #[cfg(windows)]
    fn sign_typed_job_fact(
        &self,
        entered: &EnteredOriginalStop,
        now_ms: u64,
        observation: serde_json::Value,
        clock: &impl Fn() -> Option<u64>,
    ) -> Option<(
        SignedObservationEnvelope,
        ReceiptSignerBinding,
        ApprovedSigner,
    )> {
        let authority = self.registry.receipt_signing.as_ref()?;
        let binding = ReceiptSignerBinding {
            target: entered.verified.target().clone(),
            original_send_sha256: entered.digest().to_owned(),
            observed_at_ms: now_ms,
            scope: SCOPE,
        };
        let signer = (authority.current_receipt_signer)(&binding)?;
        if !self.current_fact_issuer(&binding, &signer, clock) {
            return None;
        }
        let payload = SignedJobObservationPayload {
            job_observation: observation,
            ledger_id: self.registry.ledger_id.clone(),
            observed_at_ms: now_ms,
            original_send_sha256: entered.digest().to_owned(),
            scope: SCOPE.into(),
            signer_epoch: signer.epoch,
            signer_pin: signer.pin.clone(),
            target: entered.verified.target().clone(),
        };
        let bytes = Self::canonical_job_payload(&payload)?;
        let mut signed = JOB_OBSERVATION_DOMAIN.to_vec();
        signed.extend_from_slice(&bytes);
        if !self.current_fact_issuer(&binding, &signer, clock) {
            return None;
        }
        let sig = (authority.sign_recorded_job)(&binding, &signer, &signed)?;
        // Re-read wall clock AND independent approval, not merely historical observedAt.
        if !Self::verify_job_signature(&signer, &bytes, &sig)
            || !self.current_fact_issuer(&binding, &signer, clock)
        {
            return None;
        }
        Some((
            SignedObservationEnvelope {
                signed_hex: hex_lower(&bytes),
                signature_hex: hex_lower(&sig),
            },
            binding,
            signer,
        ))
    }

    pub fn read_signed_observation_with_clock(
        &self,
        envelope: &GrantEnvelope,
        clock: impl Fn() -> Option<u64>,
    ) -> Option<SignedOriginalStopReceipt> {
        let v = self.validate(clock()?, envelope, GrantMode::Read)?;
        let send = v.grant.original_send_sha256.as_deref()?;
        let t = v.target();
        if !self.db.is_autocommit() {
            return None;
        }
        let txn = Transaction::new_unchecked(&self.db, TransactionBehavior::Deferred).ok()?;
        if !self.current(&v, clock()?) {
            return None;
        }
        let (target,raw,signed_hex,signature_hex):(String,String,String,String)=txn.query_row(
            "SELECT e.original_target,r.proof,s.signed_hex,s.signature_hex FROM native_original_stop_entered e
             JOIN native_original_stop_observed r ON r.send_sha=e.send_sha
             JOIN native_original_stop_signed_observed s ON s.send_sha=e.send_sha
             WHERE e.principal=?1 AND e.dispatch_key=?2 AND e.operation_id=?3 AND e.native_id=?4 AND e.request_sha=?5 AND e.target_key=?6 AND e.send_sha=?7",
            params![t.principal(),t.dispatch_key,t.operation_id,t.native_id,t.request_sha256,t.target_key(),send],
            |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).ok()?;
        if serde_json::to_string(t).ok()? != target {
            return None;
        }
        let bytes = decode_hex(&signed_hex, MAX_WIRE_BYTES)?;
        let sig: [u8; 64] = decode_hex(&signature_hex, 64)?.try_into().ok()?;
        let payload: SignedJobObservationPayload = serde_json::from_slice(&bytes).ok()?;
        if Self::canonical_job_payload(&payload)? != bytes
            || payload.scope != SCOPE
            || payload.ledger_id != self.registry.ledger_id
            || &payload.target != t
            || payload.original_send_sha256 != send
            || payload.job_observation != valid_persisted_job(&raw, v.pin())?
        {
            return None;
        }
        let authority = self.registry.receipt_signing.as_ref()?;
        let binding = Self::receipt_binding(&payload);
        let signer = (authority.approved_receipt_signer)(
            &binding,
            &payload.signer_pin,
            payload.signer_epoch,
        )?;
        let valid = |now| {
            payload.observed_at_ms <= now
                && self.qualified_receipt_signer(&signer, payload.observed_at_ms)
                && signer.pin == payload.signer_pin
                && signer.epoch == payload.signer_epoch
                && Self::verify_job_signature(&signer, &bytes, &sig)
                && (authority.approved_receipt_signer)(
                    &binding,
                    &payload.signer_pin,
                    payload.signer_epoch,
                )
                .as_ref()
                    == Some(&signer)
        };
        if !valid(clock()?) || !self.current(&v, clock()?) {
            return None;
        }
        txn.commit().ok()?;
        // Renewal/revocation is checked at response, not assumed from an unexpired old SEND.
        if !self.current(&v, clock()?)
            || !valid(clock()?)
            || !self.current(&v, clock()?)
            || !valid(clock()?)
        {
            return None;
        }
        Some(SignedOriginalStopReceipt {
            state: "unknown",
            physical_outcome: "owned-job-empty-signed-observation",
            original_send_sha256: send.to_owned(),
            request_sha256: t.request_sha256.clone(),
            signed_observation: SignedObservationEnvelope {
                signed_hex,
                signature_hex,
            },
        })
    }

    /// Save a fact from the physical owner, even if its former execution grant was revoked
    /// after a real effect. Reading it later still requires independent current observation rights.
    #[cfg(windows)]
    pub fn record_terminal_with_clock(
        &self,
        now_ms: u64,
        entered: EnteredOriginalStop,
        pin: &LiveStopPin,
        proof: &crate::pty_session::OwnedJobEmptyProof,
        clock: impl Fn() -> Option<u64>,
    ) -> bool {
        if entered.pin() != pin
            || proof.root_exit_code() != crate::pty_session::ORIGINAL_STOP_EXIT_CODE
            || proof.identity().root_pid != pin.root_pid
            || proof.identity().root_creation_time_ticks != pin.root_creation_time_ticks
            || !self.exact_entered(&entered.verified)
            || !self.db.is_autocommit()
            || !durable(&self.db)
            || identity(&self.db).as_deref() != Some(self.registry.ledger_id.as_str())
        {
            return false;
        }
        let Ok(json) = serde_json::to_string(proof) else {
            return false;
        };
        let Ok(tx) = Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate) else {
            return false;
        };
        if !self.exact_entered(&entered.verified) {
            return false;
        }
        if tx
            .execute(
                "INSERT INTO native_original_stop_observed(send_sha,proof) VALUES(?1,?2)",
                params![entered.digest(), json],
            )
            .is_err()
        {
            return false;
        }
        self.finish_typed_observation(tx, &entered, now_ms, &json, pin, clock)
    }
    #[cfg(windows)]
    fn finish_typed_observation(
        &self,
        tx: Transaction<'_>,
        entered: &EnteredOriginalStop,
        now_ms: u64,
        json: &str,
        pin: &LiveStopPin,
        clock: impl Fn() -> Option<u64>,
    ) -> bool {
        // Wall clock at physical observation is immutable. The authority may not extend a
        // signer lifetime by moving the wall clock backwards during signing.
        let last = std::cell::Cell::new(now_ms);
        let checked_clock = || {
            let now = clock()?;
            if now < last.get() {
                return None;
            }
            last.set(now);
            Some(now)
        };
        // Only after the first raw INSERT succeeds may the typed proof be signed. Its optional
        // signed child is isolated by a savepoint so expiry/revocation cannot erase the raw fact.
        let has_table=tx.query_row("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='native_original_stop_signed_observed'",[],|r|r.get::<_,i64>(0)).optional().ok().flatten()==Some(1);
        let signed = has_table
            .then(|| valid_persisted_job(json, pin))
            .flatten()
            .and_then(|o| self.sign_typed_job_fact(entered, now_ms, o, &checked_clock));
        if let Some((signed, binding, signer)) = signed {
            if self.current_fact_issuer(&binding, &signer, &checked_clock)
                && tx.execute_batch("SAVEPOINT original_signed_fact").is_ok()
            {
                let inserted=tx.execute("INSERT INTO native_original_stop_signed_observed(send_sha,signed_hex,signature_hex) VALUES(?1,?2,?3)",
                    params![entered.digest(),signed.signed_hex,signed.signature_hex]).is_ok();
                // Last check immediately before outer COMMIT (which releases active savepoints).
                if inserted && self.current_fact_issuer(&binding, &signer, &checked_clock) {
                    return tx.commit().is_ok();
                }
                if tx
                    .execute_batch(
                        "ROLLBACK TO original_signed_fact; RELEASE original_signed_fact;",
                    )
                    .is_err()
                {
                    return false;
                }
            }
        }
        tx.commit().is_ok()
    }
}

#[cfg(test)]
#[path = "original_stop_authority.tests.rs"]
pub(crate) mod tests;
