//! Real isolated Windows toy checks; every process is created by this test.
//! The PowerShell child runs only Start-Sleep and always has an independent bounded lifetime.
use super::*;
use std::cell::Cell;

const TOY_ROLE: &str = "ORCA_NATIVE_ORIGINAL_JOB_TEST_TOY";
const TOY_TEST: &str = "pty_session::original_job_stop_windows::bounded_toy_root";

#[test]
fn bounded_toy_root() {
    if std::env::var_os(TOY_ROLE).as_deref() != Some(std::ffi::OsStr::new("root")) {
        // The ordinary suite executes this function as a no-op. Only the explicitly spawned
        // private toy instance creates a subprocess, never the user environment or workload.
        return;
    }
    let powershell = std::path::PathBuf::from(std::env::var_os("SystemRoot").expect("SystemRoot"))
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    let mut child = std::process::Command::new(powershell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Sleep -Seconds 15",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("owned, bounded local toy PowerShell");
    std::thread::sleep(Duration::from_secs(15));
    // A test that times out still cannot leave a long-running child.
    let _ = child.kill();
    let _ = child.wait();
}

struct Toy(Arc<PtySession>);
impl Drop for Toy {
    fn drop(&mut self) {
        self.0.dispose();
    }
}
fn spawn_toy() -> (Toy, OriginalJobIdentity) {
    // This toy needs no access to unrelated application environment or credential variables.
    let mut env = [
        "SystemRoot",
        "WINDIR",
        "SystemDrive",
        "COMSPEC",
        "PATH",
        "PATHEXT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "PROCESSOR_ARCHITECTURE",
    ]
    .into_iter()
    .filter_map(|key| std::env::var(key).ok().map(|value| (key.to_owned(), value)))
    .collect::<Vec<_>>();
    env.push((TOY_ROLE.into(), "root".into()));
    let executable = std::env::current_exe().expect("local test binary");
    let (session, response, pending) = PtySession::spawn(
        SpawnRequest {
            pty_id: 77,
            file: executable.to_string_lossy().into_owned(),
            args: vec!["--exact".into(), TOY_TEST.into(), "--nocapture".into()],
            cwd: None,
            env: Some(env),
            cols: 80,
            rows: 24,
            active_process_limit: Some(8),
        },
        Arc::new(|_, _, _| {}),
        Arc::new(|_| {}),
        Arc::new(|_, _| {}),
    )
    .expect("real ConPTY Job spawn");
    let toy = Toy(session);
    toy.0.start_io(pending);
    assert!(
        response.has_job,
        "real owned Job required; do not silently skip this check"
    );
    let until = Instant::now() + Duration::from_secs(6);
    loop {
        assert!(
            Instant::now() < until,
            "bounded toy child never entered the original Job"
        );
        if let Some(pin) = toy.0.original_job_identity() {
            if toy
                .0
                .list_job_pids()
                .is_some_and(|pids| pids.contains(&pin.root_pid) && pids.len() >= 2)
            {
                assert_eq!(response.pid, pin.root_pid);
                assert_eq!(
                    response.root_creation_time_ticks.as_deref(),
                    Some(pin.root_creation_time_ticks.as_str())
                );
                return (toy, pin);
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn original_job_real_boundary_observes_root_and_member_empty_once() {
    let (toy, pin) = spawn_toy();
    let calls = Cell::new(0);
    let mut wrong = pin.clone();
    wrong.root_creation_time_ticks.push('0');
    let denied = toy.0.consume_original_job_stop(
        &wrong,
        Duration::from_millis(50),
        || {
            calls.set(calls.get() + 1);
            true
        },
        || true,
    );
    assert!(matches!(denied, OriginalJobStopEvidence::Unknown));
    assert_eq!(calls.get(), 0, "wrong root identity cannot claim");
    let denied = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_millis(100),
        || {
            calls.set(calls.get() + 1);
            true
        },
        || false,
    );
    assert!(matches!(denied, OriginalJobStopEvidence::Unknown));
    assert_eq!(calls.get(), 0, "revoked grant cannot claim");
    let observed = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(5),
        || {
            calls.set(calls.get() + 1);
            true
        },
        || true,
    );
    let OriginalJobStopEvidence::ObservedOwnedJobEmpty { evidence } = observed else {
        panic!("no actual owned Job terminal evidence")
    };
    assert_eq!(calls.get(), 1);
    assert_eq!(evidence.identity(), &pin);
    assert_eq!(evidence.root_exit_code(), ORIGINAL_STOP_EXIT_CODE);
    assert!(evidence.before.active_processes >= 2);
    assert_eq!(evidence.after.active_processes, 0);
    let again = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(1),
        || {
            calls.set(calls.get() + 1);
            true
        },
        || true,
    );
    assert!(matches!(again, OriginalJobStopEvidence::Unknown));
    assert_eq!(
        calls.get(),
        1,
        "one physical entry and no reissue after exit"
    );
}

#[test]
fn grant_revocation_after_durable_callback_is_unknown_and_does_not_kill() {
    let (toy, pin) = spawn_toy();
    let current = Cell::new(true);
    let result = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(1),
        || {
            current.set(false);
            true
        },
        || current.get(),
    );
    assert!(matches!(result, OriginalJobStopEvidence::Unknown));
    let root = toy.0.killer.lock().unwrap_or_else(|e| e.into_inner());
    assert!(
        root.definitely_live(),
        "revocation before effect must leave original root alive"
    );
    drop(root);
    assert!(
        toy.0.original_job_identity().is_none(),
        "consumed entry cannot be reissued"
    );
    let result = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(1),
        || panic!("duplicate commit"),
        || true,
    );
    assert!(matches!(result, OriginalJobStopEvidence::Unknown));
}

#[test]
fn existing_legacy_stop_cannot_be_claimed_as_the_original() {
    let (toy, pin) = spawn_toy();
    assert!(
        toy.0.terminate_job(),
        "ordinary teardown of this isolated toy only"
    );
    let result = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(1),
        || panic!("legacy stop is not an original grant"),
        || true,
    );
    assert!(matches!(result, OriginalJobStopEvidence::Unknown));
}

#[test]
fn concurrent_ordinary_termination_cannot_join_special_physical_observation() {
    let (toy, pin) = spawn_toy();
    let session = Arc::clone(&toy.0);
    let (start_tx, start_rx) = std::sync::mpsc::channel();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let joined = Cell::new(false);
    let (send_tx, send_rx) = std::sync::mpsc::channel();
    let legacy = std::thread::spawn(move || {
        send_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("activate isolated competing toy stop");
        start_tx.send(()).unwrap();
        let _ = session.terminate_job();
        done_tx.send(()).unwrap();
    });
    let observed = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(5),
        || {
            send_tx.send(()).unwrap();
            start_rx.recv_timeout(Duration::from_secs(1)).unwrap();
            joined.set(done_rx.recv_timeout(Duration::from_millis(75)).is_ok());
            true
        },
        || true,
    );
    legacy.join().unwrap();
    assert!(
        !joined.get(),
        "legacy path returned while the original owned job gate was reserved"
    );
    assert!(matches!(
        observed,
        OriginalJobStopEvidence::ObservedOwnedJobEmpty { .. }
    ));
}

#[test]
fn post_effect_revocation_does_not_erase_actual_job_observation_or_reissue() {
    let (toy, pin) = spawn_toy();
    // Independent exact retained root HANDLE observes the actual kernel exit, not a synthetic
    // Session event or a replacement lookup. Revocation is set only after this native wait.
    let witness = toy
        .0
        .killer
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_for_wait_test();
    let authority = Arc::new(AtomicBool::new(true));
    let flag = Arc::clone(&authority);
    let revoke = std::thread::spawn(move || {
        let code = witness.wait_verified_exit(6_000);
        flag.store(false, Ordering::Release);
        code
    });
    let checked = Cell::new(0);
    let result = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(5),
        || true,
        || {
            checked.set(checked.get() + 1);
            authority.load(Ordering::Acquire)
        },
    );
    assert_eq!(revoke.join().unwrap(), Some(ORIGINAL_STOP_EXIT_CODE));
    assert!(!authority.load(Ordering::Acquire));
    assert_eq!(
        checked.get(),
        3,
        "only pre-effect authorization checks; no later effect or disclosure"
    );
    assert!(matches!(
        result,
        OriginalJobStopEvidence::ObservedOwnedJobEmpty { .. }
    ));
    let duplicate = toy.0.consume_original_job_stop(
        &pin,
        Duration::from_secs(1),
        || panic!("must not commit or reissue"),
        || true,
    );
    assert!(matches!(duplicate, OriginalJobStopEvidence::Unknown));
}
