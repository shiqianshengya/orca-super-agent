use super::*;
use ed25519_dalek::{Signer, SigningKey};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const NOW: u64 = 1_800_000_000_000;
fn temp_db() -> (std::path::PathBuf, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!(
        "orca-original-stop-test-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let file = dir.join("original-stop.sqlite");
    (dir, file)
}
fn approved(k: &SigningKey, epoch: u64) -> ApprovedSigner {
    let public_key = k.verifying_key().to_bytes();
    let mut der = ED25519_SPKI_PREFIX.to_vec();
    der.extend_from_slice(&public_key);
    ApprovedSigner {
        public_key,
        pin: sha(&der),
        epoch,
        not_before_ms: NOW - 1000,
        not_after_ms: NOW + 10000,
    }
}
fn pin() -> LiveStopPin {
    LiveStopPin {
        daemon_generation: "daemon_1".into(),
        daemon_session_id: "ds_1".into(),
        host_generation: "hg_1".into(),
        host_id: "host_1".into(),
        process_incarnation: "pty_42:incarnation".into(),
        pty_id: 42,
        root_creation_time_ticks: "133765000000000000".into(),
        root_pid: 999,
        runtime_id: "runtime_1".into(),
    }
}
fn trust(
    pub_send: &SigningKey,
    pub_read: &SigningKey,
    ok: Arc<AtomicBool>,
    p: Arc<Mutex<Option<LiveStopPin>>>,
) -> EnrolledRegistry {
    EnrolledRegistry {
        ledger_id: "ledger_1".into(),
        host_id: "host_1".into(),
        host_generation: "hg_1".into(),
        daemon_generation: "daemon_1".into(),
        runtime_id: "runtime_1".into(),
        provider_id: "provider_1".into(),
        daemon_peer_fingerprint: sha(b"isolated-peer"),
        sender: approved(pub_send, 1),
        observer: approved(pub_read, 2),
        current_grant: Box::new(move |_, _, _| ok.load(Ordering::SeqCst)),
        current_pin: Box::new(move |_| p.lock().unwrap().clone()),
        current_historical_original: Box::new(|_, _| false),
        receipt_signing: None,
    }
}
fn target() -> StopTarget {
    StopTarget {
        daemon_entry_sha256: sha(b"entry"),
        daemon_peer_fingerprint: sha(b"isolated-peer"),
        dispatch_key: "dispatch_1".into(),
        grant_sha256: sha(b"grant"),
        main_fence_sha256: sha(b"main"),
        native_id: "native_1".into(),
        operation_id: "op_1".into(),
        pin: pin(),
        provider_id: "provider_1".into(),
        queue_scope: "queue_1".into(),
        receiver_id: "receiver_1".into(),
        receiver_ledger_id: "receiver_ledger".into(),
        request_sha256: sha(b"request"),
        sender_ledger_id: "sender_ledger".into(),
        target_sha256: sha(b"target"),
    }
}
fn grant(key: &SigningKey, mode: GrantMode, t: StopTarget, send: Option<String>) -> StopGrant {
    let epoch = if mode == GrantMode::Send { 1 } else { 2 };
    StopGrant {
        epoch,
        expires_at_ms: NOW + 1000,
        issued_at_ms: NOW - 10,
        ledger_id: "ledger_1".into(),
        original_send_sha256: send,
        scope: SCOPE.into(),
        signer_pin: approved(key, epoch).pin,
        target: t,
    }
}
fn raw(key: &SigningKey, bytes: &[u8], domain: &[u8]) -> GrantEnvelope {
    let mut msg = domain.to_vec();
    msg.extend_from_slice(bytes);
    GrantEnvelope {
        signed_hex: hex_lower(bytes),
        signature_hex: hex_lower(&key.sign(&msg).to_bytes()),
    }
}
fn envelope(key: &SigningKey, g: &StopGrant, mode: GrantMode) -> GrantEnvelope {
    raw(
        key,
        &serde_json::to_vec(g).unwrap(),
        if mode == GrantMode::Send {
            SEND_DOMAIN
        } else {
            READ_DOMAIN
        },
    )
}
fn fixture() -> (
    SigningKey,
    SigningKey,
    Arc<AtomicBool>,
    Arc<Mutex<Option<LiveStopPin>>>,
) {
    (
        SigningKey::from_bytes(&[11; 32]),
        SigningKey::from_bytes(&[22; 32]),
        Arc::new(AtomicBool::new(true)),
        Arc::new(Mutex::new(Some(pin()))),
    )
}
#[test]
fn sends_need_distinct_current_enrollment_and_exact_signed_bytes() {
    let (dir, file) = temp_db();
    let (s, r, ok, p) = fixture();
    let a = OriginalStopAuthority::provision_enrolled(&file, trust(&s, &r, ok.clone(), p.clone()))
        .unwrap();
    let g = grant(&s, GrantMode::Send, target(), None);
    let e = envelope(&s, &g, GrantMode::Send);
    let v = a.validate(NOW, &e, GrantMode::Send).unwrap();
    assert_eq!(a.current_pin_for(NOW, &v), Some(pin()));
    assert!(a.validate(NOW, &e, GrantMode::Read).is_none());
    assert!(a.validate(NOW + 1000, &e, GrantMode::Send).is_none());
    let wrong_scope = StopGrant {
        scope: "allow-all".into(),
        ..g.clone()
    };
    assert!(a
        .validate(
            NOW,
            &envelope(&s, &wrong_scope, GrantMode::Send),
            GrantMode::Send
        )
        .is_none());
    let wrong_runtime = StopGrant {
        target: StopTarget {
            pin: LiveStopPin {
                runtime_id: "other".into(),
                ..pin()
            },
            ..target()
        },
        ..g.clone()
    };
    assert!(a
        .validate(
            NOW,
            &envelope(&s, &wrong_runtime, GrantMode::Send),
            GrantMode::Send
        )
        .is_none());
    let wrong_host = StopGrant {
        target: StopTarget {
            pin: LiveStopPin {
                host_generation: "old".into(),
                ..pin()
            },
            ..target()
        },
        ..g.clone()
    };
    assert!(a
        .validate(
            NOW,
            &envelope(&s, &wrong_host, GrantMode::Send),
            GrantMode::Send
        )
        .is_none());
    let b = serde_json::to_vec(&g).unwrap();
    let mut spaced = b.clone();
    spaced.push(b' ');
    assert!(a
        .validate(NOW, &raw(&s, &spaced, SEND_DOMAIN), GrantMode::Send)
        .is_none());
    let mut duplicate = b.clone();
    duplicate.pop();
    duplicate.extend_from_slice(b",\"epoch\":1}");
    assert!(a
        .validate(NOW, &raw(&s, &duplicate, SEND_DOMAIN), GrantMode::Send)
        .is_none());
    assert!(a
        .validate(NOW, &raw(&r, &b, SEND_DOMAIN), GrantMode::Send)
        .is_none());
    assert!(a
        .validate(NOW, &raw(&s, &b, READ_DOMAIN), GrantMode::Send)
        .is_none());
    let mut wrong = e.clone();
    wrong.signature_hex = "00".repeat(64);
    assert!(a.validate(NOW, &wrong, GrantMode::Send).is_none());
    *p.lock().unwrap() = Some(LiveStopPin {
        root_creation_time_ticks: "133765000000000001".into(),
        ..pin()
    });
    assert!(a.current_pin_for(NOW, &v).is_none());
    assert!(a.admit(NOW, &v, &pin()).is_none());
    ok.store(false, Ordering::SeqCst);
    assert!(a.validate(NOW, &e, GrantMode::Send).is_none());
    drop(a);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_committed_original_never_reenters_even_after_reopen_and_read_cannot_admit() {
    let (dir, file) = temp_db();
    let (s, r, ok, p) = fixture();
    let a = OriginalStopAuthority::provision_enrolled(&file, trust(&s, &r, ok.clone(), p.clone()))
        .unwrap();
    let e = envelope(
        &s,
        &grant(&s, GrantMode::Send, target(), None),
        GrantMode::Send,
    );
    let v = a.validate(NOW, &e, GrantMode::Send).unwrap();
    let read = envelope(
        &r,
        &grant(&r, GrantMode::Read, target(), Some(v.digest().to_owned())),
        GrantMode::Read,
    );
    assert!(a.read_original(NOW, &read).is_none());
    let rv = a.validate(NOW, &read, GrantMode::Read).unwrap();
    assert!(a.admit(NOW, &rv, &pin()).is_none());
    let entered = a.admit(NOW, &v, &pin()).unwrap();
    assert!(a.revalidate_entered(NOW, &entered, &pin()));
    assert!(a.admit(NOW, &v, &pin()).is_none());
    ok.store(false, Ordering::SeqCst);
    assert!(!a.revalidate_entered(NOW, &entered, &pin()));
    assert!(a.read_original(NOW, &read).is_none());
    ok.store(true, Ordering::SeqCst);
    let receipt = a.read_original(NOW, &read).unwrap();
    assert_eq!(receipt.state, "unknown");
    assert_eq!(receipt.physical_outcome, "unknown");
    assert!(receipt.job_observation.is_none());
    drop(entered);
    drop(a);
    let a =
        OriginalStopAuthority::open_enrolled(&file, trust(&s, &r, ok.clone(), p.clone())).unwrap();
    let v = a.validate(NOW, &e, GrantMode::Send).unwrap();
    assert!(a.admit(NOW, &v, &pin()).is_none());
    *p.lock().unwrap() = None;
    assert_eq!(
        a.read_original(NOW, &read).unwrap().physical_outcome,
        "unknown"
    );
    assert!(
        OriginalStopAuthority::provision_enrolled(&file, trust(&s, &r, ok.clone(), p.clone()))
            .is_none()
    );
    drop(a);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn original_rows_and_physical_target_are_immutable_under_all_conflict_routes() {
    let (dir, file) = temp_db();
    let (s, r, ok, p) = fixture();
    let a = OriginalStopAuthority::provision_enrolled(&file, trust(&s, &r, ok, p)).unwrap();
    let v = a
        .validate(
            NOW,
            &envelope(
                &s,
                &grant(&s, GrantMode::Send, target(), None),
                GrantMode::Send,
            ),
            GrantMode::Send,
        )
        .unwrap();
    assert!(a.admit(NOW, &v, &pin()).is_some());
    let changed = StopTarget {
        dispatch_key: "different".into(),
        operation_id: "other_op".into(),
        native_id: "other_native".into(),
        request_sha256: sha(b"other_req"),
        target_sha256: sha(b"other_target"),
        ..target()
    };
    let v2 = a
        .validate(
            NOW,
            &envelope(
                &s,
                &grant(&s, GrantMode::Send, changed, None),
                GrantMode::Send,
            ),
            GrantMode::Send,
        )
        .unwrap();
    assert!(
        a.admit(NOW, &v2, &pin()).is_none(),
        "same physical root has a permanent unique slot"
    );
    assert!(a.db.execute_batch("PRAGMA recursive_triggers=OFF;").is_ok());
    for sql in ["DELETE FROM native_original_stop_entered","UPDATE native_original_stop_entered SET native_id='rebound'",
  "INSERT OR REPLACE INTO native_original_stop_entered SELECT * FROM native_original_stop_entered",
  "INSERT OR REPLACE INTO native_original_stop_ledger_identity VALUES(1,'changed')",
  "UPDATE native_original_stop_ledger_identity SET ledger_id='changed'","DELETE FROM native_original_stop_ledger_identity"]{
    assert!(a.db.execute_batch(sql).is_err(),"{sql}");
 }
    assert!(a.exact_entered(&v));
    assert_eq!(
        a.db.query_row(
            "SELECT count(*) FROM native_original_stop_entered",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    drop(a);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Isolated signed fixture; compiled only by Rust test builds, never startup registration.
pub(crate) struct TestEnrollment {
    pub send: GrantEnvelope,
    pub read: GrantEnvelope,
    pub signed_read: GrantEnvelope,
    pub receipt_sign_calls: Arc<std::sync::atomic::AtomicUsize>,
    pub receipt_active: Arc<AtomicBool>,
    pub active: Arc<AtomicBool>,
    pub live: Arc<Mutex<Option<LiveStopPin>>>,
    sender: SigningKey,
    observer: SigningKey,
    receipt_key: SigningKey,
    pin: LiveStopPin,
    now: u64,
}
impl TestEnrollment {
    pub(crate) fn new(pin: LiveStopPin, now: u64) -> Self {
        let (sender, observer, active, _) = fixture();
        let live = Arc::new(Mutex::new(Some(pin.clone())));
        let t = StopTarget {
            pin: pin.clone(),
            ..target()
        };
        let mut sg = grant(&sender, GrantMode::Send, t.clone(), None);
        sg.issued_at_ms = now.saturating_sub(1000);
        sg.expires_at_ms = now + 120_000;
        let send = envelope(&sender, &sg, GrantMode::Send);
        let mut rg = grant(
            &observer,
            GrantMode::Read,
            t,
            Some(sha(&serde_json::to_vec(&sg).unwrap())),
        );
        rg.issued_at_ms = now.saturating_sub(1000);
        rg.expires_at_ms = now + 120_000;
        let read = envelope(&observer, &rg, GrantMode::Read);
        Self {
            sender,
            observer,
            receipt_key: SigningKey::from_bytes(&[33; 32]),
            send,
            signed_read: read.clone(),
            read,
            receipt_sign_calls: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            receipt_active: Arc::new(AtomicBool::new(true)),
            active,
            live,
            pin,
            now,
        }
    }
    fn registry(&self) -> EnrolledRegistry {
        let mut r = trust(
            &self.sender,
            &self.observer,
            self.active.clone(),
            self.live.clone(),
        );
        r.host_id = self.pin.host_id.clone();
        r.host_generation = self.pin.host_generation.clone();
        r.daemon_generation = self.pin.daemon_generation.clone();
        r.runtime_id = self.pin.runtime_id.clone();
        r.sender.not_before_ms = self.now.saturating_sub(2000);
        r.observer.not_before_ms = r.sender.not_before_ms;
        r.sender.not_after_ms = self.now + 180_000;
        r.observer.not_after_ms = r.sender.not_after_ms;
        let mut chosen = approved(&self.receipt_key, 3);
        chosen.not_before_ms = self.now.saturating_sub(2000);
        chosen.not_after_ms = self.now + 180_000;
        // Explicit test-only registry scope and original digest, never a wire-selected owner.
        let send_payload: StopGrant =
            serde_json::from_slice(&decode_hex(&self.send.signed_hex, MAX_WIRE_BYTES).unwrap())
                .unwrap();
        let send_sha = sha(&serde_json::to_vec(&send_payload).unwrap());
        let target = send_payload.target;
        let approval = move |binding: &ReceiptSignerBinding| {
            binding.scope == SCOPE
                && binding.original_send_sha256 == send_sha
                && binding.target == target
        };
        let approve = Arc::new(approval);
        let live = self.receipt_active.clone();
        let current_key = chosen.clone();
        let check = approve.clone();
        let history_key = chosen.clone();
        let historical = self.receipt_active.clone();
        let check_history = approve.clone();
        let key = self.receipt_key.clone();
        let calls = self.receipt_sign_calls.clone();
        r.receipt_signing = Some(ReceiptSigningAuthority {
            current_receipt_signer: Box::new(move |b| {
                (live.load(Ordering::SeqCst) && check(b)).then(|| current_key.clone())
            }),
            sign_recorded_job: Box::new(move |b, s, bytes| {
                if !approve(b) || s != &chosen || !bytes.starts_with(JOB_OBSERVATION_DOMAIN) {
                    return None;
                }
                calls.fetch_add(1, Ordering::SeqCst);
                Some(key.sign(bytes).to_bytes())
            }),
            approved_receipt_signer: Box::new(move |b, pin, epoch| {
                (historical.load(Ordering::SeqCst)
                    && check_history(b)
                    && pin == history_key.pin
                    && epoch == history_key.epoch)
                    .then(|| history_key.clone())
            }),
        });
        r
    }
    /// Public testing pin only, no production private signing material exported.
    pub(crate) fn receipt_public_key_spki_der_hex(&self) -> String {
        let mut der = ED25519_SPKI_PREFIX.to_vec();
        der.extend_from_slice(&self.receipt_key.verifying_key().to_bytes());
        hex_lower(&der)
    }
    pub(crate) fn provision(&self, path: &Path) -> OriginalStopAuthority {
        OriginalStopAuthority::provision_enrolled(path, self.registry()).unwrap()
    }
    pub(crate) fn reopen_historical_generation(
        &self,
        path: &Path,
        approved: bool,
    ) -> OriginalStopAuthority {
        let mut r = self.registry();
        r.host_generation = "next_host_generation".into();
        r.daemon_generation = "next_daemon_generation".into();
        r.runtime_id = "next_runtime_generation".into();
        if approved {
            // Test registrar has independently retained the original signed scope and exact digest.
            let bytes = decode_hex(&self.send.signed_hex, MAX_WIRE_BYTES).unwrap();
            let original: StopGrant = serde_json::from_slice(&bytes).unwrap();
            let original_hash = sha(&bytes);
            r.current_historical_original =
                Box::new(move |target, send| *target == original.target && send == original_hash);
        }
        OriginalStopAuthority::open_enrolled(path, r).unwrap()
    }
    pub(crate) fn reopen(&self, path: &Path) -> OriginalStopAuthority {
        OriginalStopAuthority::open_enrolled(path, self.registry()).unwrap()
    }
}

#[test]
fn original_read_does_not_return_facts_under_expired_authority_at_response_time() {
    let (dir, file) = temp_db();
    let (s, r, ok, p) = fixture();
    let a = OriginalStopAuthority::provision_enrolled(&file, trust(&s, &r, ok, p)).unwrap();
    let v = a
        .validate(
            NOW,
            &envelope(
                &s,
                &grant(&s, GrantMode::Send, target(), None),
                GrantMode::Send,
            ),
            GrantMode::Send,
        )
        .unwrap();
    let read = envelope(
        &r,
        &grant(&r, GrantMode::Read, target(), Some(v.digest().to_owned())),
        GrantMode::Read,
    );
    assert!(a.admit(NOW, &v, &pin()).is_some());
    let calls = std::cell::Cell::new(0);
    let clock = || {
        let n = calls.get();
        calls.set(n + 1);
        Some(if n < 3 { NOW } else { NOW + 1000 })
    };
    assert!(
        a.read_original_with_clock(&read, clock).is_none(),
        "independently enrolled query expires before response"
    );
    assert!(
        a.read_original(NOW, &read).is_some(),
        "durable original remains retained"
    );
    drop(a);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn malformed_restored_job_observation_cannot_be_mistaken_for_physical_fact() {
    let correct = serde_json::json!({"identity":{"rootPid":pin().root_pid,"rootCreationTimeTicks":pin().root_creation_time_ticks},
        "rootExitCode":crate::pty_session::ORIGINAL_STOP_EXIT_CODE,
        "before":{"totalProcesses":2,"activeProcesses":2,"totalTerminatedProcesses":0},
        "after":{"totalProcesses":2,"activeProcesses":0,"totalTerminatedProcesses":0}});
    let mut wrong_pid = correct.clone();
    wrong_pid["identity"]["rootPid"] = serde_json::json!(999999);
    let mut active = correct.clone();
    active["after"]["activeProcesses"] = serde_json::json!(1);
    let mut wrong_exit = correct.clone();
    wrong_exit["rootExitCode"] = serde_json::json!(1);
    let mut malformed = correct.clone();
    malformed["before"]["totalProcesses"] = serde_json::json!(0);
    for bad in [
        serde_json::Value::Null,
        serde_json::json!({}),
        wrong_pid,
        active,
        wrong_exit,
        malformed,
    ] {
        let (dir, file) = temp_db();
        let (s, r, ok, p) = fixture();
        let a = OriginalStopAuthority::provision_enrolled(&file, trust(&s, &r, ok, p)).unwrap();
        let v = a
            .validate(
                NOW,
                &envelope(
                    &s,
                    &grant(&s, GrantMode::Send, target(), None),
                    GrantMode::Send,
                ),
                GrantMode::Send,
            )
            .unwrap();
        let read = envelope(
            &r,
            &grant(&r, GrantMode::Read, target(), Some(v.digest().to_owned())),
            GrantMode::Read,
        );
        assert!(a.admit(NOW, &v, &pin()).is_some());
        // Simulate already corrupted/restored storage in this isolated test only.
        // Normal production writes only the unforgeable typed physical owner proof.
        a.db.execute(
            "INSERT INTO native_original_stop_observed(send_sha,proof) VALUES(?1,?2)",
            params![v.digest(), bad.to_string()],
        )
        .unwrap();
        let found = a.read_original(NOW, &read).unwrap();
        assert_eq!(
            found.physical_outcome, "unknown",
            "malformed storage: {bad}"
        );
        assert!(found.job_observation.is_none());
        drop(a);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn unsigned_legacy_or_raw_only_fact_does_not_gain_signature_on_read_or_reopen() {
    let (dir, file) = temp_db();
    let fixture = TestEnrollment::new(pin(), NOW);
    let a = fixture.provision(&file);
    let v = a.validate(NOW, &fixture.send, GrantMode::Send).unwrap();
    assert!(a.admit(NOW, &v, &pin()).is_some());
    // Deliberate raw-only test storage, not typed OS evidence: no producer can
    // retroactively sign/read this without a signed observation row.
    let raw = serde_json::json!({"identity":{"rootPid":pin().root_pid,"rootCreationTimeTicks":pin().root_creation_time_ticks},
        "rootExitCode":crate::pty_session::ORIGINAL_STOP_EXIT_CODE,
        "before":{"totalProcesses":2,"activeProcesses":2,"totalTerminatedProcesses":0},
        "after":{"totalProcesses":2,"activeProcesses":0,"totalTerminatedProcesses":0}});
    a.db.execute(
        "INSERT INTO native_original_stop_observed(send_sha,proof) VALUES(?1,?2)",
        params![v.digest(), raw.to_string()],
    )
    .unwrap();
    assert!(a
        .read_signed_observation_with_clock(&fixture.signed_read, || Some(NOW))
        .is_none());
    assert_eq!(fixture.receipt_sign_calls.load(Ordering::SeqCst), 0);
    // Historical older schema (test only) must not silently migrate even at approved open.
    a.db.execute_batch("DROP TABLE native_original_stop_signed_observed;")
        .unwrap();
    drop(a);
    let a = fixture.reopen(&file);
    assert!(a
        .read_signed_observation_with_clock(&fixture.signed_read, || Some(NOW))
        .is_none());
    assert_eq!(
        a.read_original(NOW, &fixture.read)
            .unwrap()
            .physical_outcome,
        "owned-job-empty-observed"
    );
    assert_eq!(
        a.db.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name='native_original_stop_signed_observed'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(fixture.receipt_sign_calls.load(Ordering::SeqCst), 0);
    drop(a);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn signed_read_rejects_bad_bytes_signature_scope_target_time_and_signer_role() {
    // Tests below deliberately simulate tampered immutable rows, not OS facts. The actual
    // producer is covered by the main.rs real isolated owned Job test.
    for failure in [
        "malformed",
        "bad_signature",
        "wrong_domain",
        "wrong_target",
        "wrong_scope",
        "future",
        "sender_role",
        "raw_mismatch",
        "noncanonical",
        "revoke",
    ] {
        let (dir, file) = temp_db();
        let fixture = TestEnrollment::new(pin(), NOW);
        let a = fixture.provision(&file);
        let v = a.validate(NOW, &fixture.send, GrantMode::Send).unwrap();
        assert!(a.admit(NOW, &v, &pin()).is_some());
        let raw = serde_json::json!({"identity":{"rootPid":pin().root_pid,"rootCreationTimeTicks":pin().root_creation_time_ticks},
            "rootExitCode":crate::pty_session::ORIGINAL_STOP_EXIT_CODE,
            "before":{"totalProcesses":2,"activeProcesses":2,"totalTerminatedProcesses":0},
            "after":{"totalProcesses":2,"activeProcesses":0,"totalTerminatedProcesses":0}});
        a.db.execute(
            "INSERT INTO native_original_stop_observed(send_sha,proof) VALUES(?1,?2)",
            params![v.digest(), raw.to_string()],
        )
        .unwrap();
        let mut payload = SignedJobObservationPayload {
            job_observation: raw.clone(),
            ledger_id: "ledger_1".into(),
            observed_at_ms: NOW,
            original_send_sha256: v.digest().into(),
            scope: SCOPE.into(),
            signer_epoch: 3,
            signer_pin: approved(&fixture.receipt_key, 3).pin,
            target: v.target().clone(),
        };
        if failure == "wrong_target" {
            payload.target.pin.pty_id += 1
        }
        if failure == "wrong_scope" {
            payload.scope = "another scope".into()
        }
        if failure == "future" {
            payload.observed_at_ms += 1
        }
        if failure == "sender_role" {
            payload.signer_pin = approved(&fixture.sender, 1).pin;
            payload.signer_epoch = 1;
        }
        if failure == "raw_mismatch" {
            payload.job_observation["after"]["totalProcesses"] = serde_json::json!(3);
        }
        let mut bytes = OriginalStopAuthority::canonical_job_payload(&payload).unwrap();
        if failure == "noncanonical" {
            bytes.push(b' ')
        }
        let domain = if failure == "wrong_domain" {
            SEND_DOMAIN
        } else {
            JOB_OBSERVATION_DOMAIN
        };
        let mut message = domain.to_vec();
        message.extend_from_slice(&bytes);
        let signer = if failure == "sender_role" {
            &fixture.sender
        } else {
            &fixture.receipt_key
        };
        let mut signature = hex_lower(&signer.sign(&message).to_bytes());
        if failure == "malformed" {
            bytes = b"{}".to_vec()
        }
        if failure == "bad_signature" {
            signature = "00".repeat(64)
        }
        if failure == "revoke" {
            fixture.receipt_active.store(false, Ordering::SeqCst)
        }
        a.db.execute("INSERT INTO native_original_stop_signed_observed(send_sha,signed_hex,signature_hex) VALUES(?1,?2,?3)",
            params![v.digest(),hex_lower(&bytes),signature]).unwrap();
        assert!(
            a.read_signed_observation_with_clock(&fixture.signed_read, || Some(NOW))
                .is_none(),
            "{failure}"
        );
        // Immutable fact tables must retain even denied/corrupt records; never retry/resign.
        for sql in ["DELETE FROM native_original_stop_signed_observed","UPDATE native_original_stop_signed_observed SET signature_hex='rebound'",
          "INSERT OR REPLACE INTO native_original_stop_signed_observed SELECT * FROM native_original_stop_signed_observed"]{
            assert!(a.db.execute_batch(sql).is_err(),"{sql}");
        }
        assert_eq!(fixture.receipt_sign_calls.load(Ordering::SeqCst), 0);
        drop(a);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn signed_job_clock_expiry_keeps_raw_and_never_persists_or_resigns_optional_fact() {
    // This exercises the real Ed25519 callback and production transaction finishing helper,
    // with an isolated synthetic raw DTO. Real Windows Job ownership is independently tested
    // by the main bridge tests; this deterministic clock test claims no OS stop occurred.
    for expire_after_signed_clock_reads in [0usize, 4usize] {
        let (dir, file) = temp_db();
        let fixture = TestEnrollment::new(pin(), NOW);
        let a = fixture.provision(&file);
        let grant = a.validate(NOW, &fixture.send, GrantMode::Send).unwrap();
        let entered = a.admit(NOW, &grant, &pin()).unwrap();
        let raw=serde_json::json!({"identity":{"rootPid":pin().root_pid,"rootCreationTimeTicks":pin().root_creation_time_ticks},
            "rootExitCode":crate::pty_session::ORIGINAL_STOP_EXIT_CODE,
            "before":{"totalProcesses":2,"activeProcesses":2,"totalTerminatedProcesses":0},
            "after":{"totalProcesses":2,"activeProcesses":0,"totalTerminatedProcesses":0}}).to_string();
        let txn = Transaction::new_unchecked(&a.db, TransactionBehavior::Immediate).unwrap();
        txn.execute(
            "INSERT INTO native_original_stop_observed(send_sha,proof) VALUES(?1,?2)",
            params![entered.digest(), raw],
        )
        .unwrap();
        let reads = std::cell::Cell::new(0usize);
        let clock = || {
            if fixture.receipt_sign_calls.load(Ordering::SeqCst) == 0 {
                return Some(NOW);
            }
            let n = reads.get();
            reads.set(n + 1);
            // Same signer remains returned by registry, but the independently sampled real time
            // first crosses notAfter either inside the signing callback or at the final commit gate.
            Some(if n >= expire_after_signed_clock_reads {
                NOW + 180_000
            } else {
                NOW
            })
        };
        assert!(a.finish_typed_observation(txn, &entered, NOW, &raw, &pin(), clock));
        assert_eq!(fixture.receipt_sign_calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            a.db.query_row(
                "SELECT count(*) FROM native_original_stop_observed",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(a.db.query_row("SELECT count(*) FROM native_original_stop_signed_observed",[],|r|r.get::<_,i64>(0)).unwrap(),0,
            "an issuer that expires with the same key must not create a signed fact (clock reads {expire_after_signed_clock_reads})");
        assert_eq!(
            a.read_original(NOW, &fixture.read)
                .unwrap()
                .physical_outcome,
            "owned-job-empty-observed"
        );
        assert!(a
            .read_signed_observation_with_clock(&fixture.signed_read, || Some(NOW))
            .is_none());
        assert_eq!(
            fixture.receipt_sign_calls.load(Ordering::SeqCst),
            1,
            "no delayed signing"
        );
        drop(a);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
