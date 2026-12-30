#[cfg(windows)]
mod original_stop_authority;
mod process_inspect;
mod pty_session;
mod windows_conpty;
mod wire;

use pty_session::{DataCallback, EventCallback, HostEvent, PtySession, SpawnRequest};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufReader, BufWriter, Stdout};
use std::sync::{Arc, Condvar, Mutex};

const PROTOCOL_VERSION: &str = "pty-bridge-v1";
const MAX_CONCURRENT_SPAWNS: usize = 8;
const MAX_QUEUED_SPAWNS: usize = 64;

struct QueuedSpawn {
    id: Option<u64>,
    req: SpawnRequest,
}

#[derive(Default)]
struct InFlightSpawn {
    queued: bool,
    cancelled: bool,
    dispose_reply_ids: Vec<Option<u64>>,
}

#[derive(Default)]
struct SpawnPoolState {
    queue: VecDeque<QueuedSpawn>,
    in_flight: HashMap<u32, InFlightSpawn>,
    closed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandEnvelope {
    id: Option<u64>,
    #[serde(flatten)]
    op: CommandOp,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum CommandOp {
    Ping,
    Spawn(SpawnRequest),
    #[serde(rename_all = "camelCase")]
    Resize {
        pty_id: u32,
        cols: u16,
        rows: u16,
    },
    #[serde(rename_all = "camelCase")]
    Pause {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Resume {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Clear {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Signal {
        pty_id: u32,
        signal: String,
    },
    #[serde(rename_all = "camelCase")]
    Kill {
        pty_id: u32,
        signal: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TerminateJob {
        pty_id: u32,
    },
    // The original-stop wire has no key, ledger path, owner pin or enrollment field
    // outside the separately verified signed grant. Legacy kill/terminateJob are unchanged.
    OriginalWorkerStopEffectV1 {
        grant: serde_json::Value,
    },
    OriginalWorkerStopReadV1 {
        grant: serde_json::Value,
    },
    OriginalWorkerStopSignedObservationReadV1 {
        grant: serde_json::Value,
    },
    #[serde(rename_all = "camelCase")]
    ListJobPids {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Inspect {
        pty_id: u32,
    },
    #[serde(rename_all = "camelCase")]
    Dispose {
        pty_id: u32,
    },
    Shutdown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandReply {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn send_reply(
    out: &Arc<Mutex<BufWriter<Stdout>>>,
    id: Option<u64>,
    result: Result<serde_json::Value, String>,
) {
    let Some(id) = id else {
        return;
    };
    let reply = match result {
        Ok(payload) => CommandReply {
            id,
            ok: true,
            payload: Some(payload),
            error: None,
        },
        Err(error) => CommandReply {
            id,
            ok: false,
            payload: None,
            error: Some(error),
        },
    };
    let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
    let _ = wire::write_json_frame(&mut *guard, &reply);
}

fn finish_in_flight_dispose(
    sessions: &Arc<Mutex<HashMap<u32, Arc<PtySession>>>>,
    lock: &Mutex<SpawnPoolState>,
    cvar: &Condvar,
    out: &Arc<Mutex<BufWriter<Stdout>>>,
    pty_id: u32,
    session_to_remove: Option<&Arc<PtySession>>,
    spawn_error_reply: Option<(Option<u64>, String)>,
) {
    if let Some((spawn_id, err)) = spawn_error_reply {
        send_reply(out, spawn_id, Err(err));
    }
    loop {
        let dispose_ids = {
            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
            let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(session) = session_to_remove {
                if map.get(&pty_id).is_some_and(|s| Arc::ptr_eq(s, session)) {
                    map.remove(&pty_id);
                }
            }
            let pending = pool
                .in_flight
                .get_mut(&pty_id)
                .map(|f| std::mem::take(&mut f.dispose_reply_ids))
                .unwrap_or_default();
            if pending.is_empty() {
                pool.in_flight.remove(&pty_id);
                cvar.notify_all();
                return;
            }
            pending
        };
        for dispose_id in dispose_ids {
            send_reply(out, dispose_id, Ok(serde_json::json!({})));
        }
    }
}

fn close_and_drain_spawn_pool(spawn_pool: &Arc<(Mutex<SpawnPoolState>, Condvar)>) {
    let (lock, cvar) = &**spawn_pool;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
    pool.closed = true;
    pool.queue.clear();
    pool.in_flight.retain(|_, flight| !flight.queued);
    for flight in pool.in_flight.values_mut() {
        flight.cancelled = true;
    }
    cvar.notify_all();
    // Wait briefly for in-flight workers to finish cancelling/disposing their spawns and
    // scheduling any Unix SIGKILL escalations before drain_pending_dispose_escalations runs.
    while !pool.in_flight.is_empty() {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        let (next, _) = cvar
            .wait_timeout(pool, remaining)
            .unwrap_or_else(|e| e.into_inner());
        pool = next;
    }
}

fn dispose_all_sessions(sessions: &Arc<Mutex<HashMap<u32, Arc<PtySession>>>>) {
    let all: Vec<Arc<PtySession>> = {
        let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.drain().map(|(_, session)| session).collect()
    };
    for session in &all {
        session.hangup_for_dispose();
    }
    #[cfg(unix)]
    pty_session::drain_pending_dispose_escalations(&all);
}

fn unknown_original_stop() -> serde_json::Value {
    serde_json::json!({"state":"unknown","physicalOutcome":"unknown"})
}

#[cfg(windows)]
fn native_now_ms() -> Option<u64> {
    let duration = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    u64::try_from(duration.as_millis()).ok()
}

/// Actual native bridge composition. No stock invocation may supply enrollment, wire key,
/// ledger path or registry. A production trusted registrar would construct the authority outside
/// this wire loop from its independently approved host/owner identity.
#[cfg(windows)]
fn handle_original_stop(
    authority: Option<&original_stop_authority::OriginalStopAuthority>,
    sessions: &Mutex<HashMap<u32, Arc<PtySession>>>,
    grant: serde_json::Value,
    mode: original_stop_authority::GrantMode,
) -> serde_json::Value {
    use original_stop_authority::{EnteredOriginalStop, GrantEnvelope, GrantMode};
    use pty_session::{OriginalJobIdentity, OriginalJobStopEvidence};
    use std::cell::RefCell;

    let result = (|| -> Option<serde_json::Value> {
        let authority = authority?;
        let envelope: GrantEnvelope = serde_json::from_value(grant).ok()?;
        let now = native_now_ms()?;
        if mode == GrantMode::Read {
            // No session creation, discovery, admission or OS effect on the historical read.
            let result =
                serde_json::to_value(authority.read_original_with_clock(&envelope, native_now_ms)?)
                    .ok()?;
            // Last synchronous boundary before the actual bridge reply; never reuse the entry time.
            authority.validate(native_now_ms()?, &envelope, GrantMode::Read)?;
            return Some(result);
        }
        let verified = authority.validate(now, &envelope, GrantMode::Send)?;
        let pin = authority.current_pin_for(now, &verified)?;
        let session = sessions.lock().ok()?.get(&pin.pty_id)?.clone();
        let expected = OriginalJobIdentity {
            root_pid: pin.root_pid,
            root_creation_time_ticks: pin.root_creation_time_ticks.clone(),
        };
        if session.original_job_identity()? != expected {
            return None;
        }
        // No live map lock across Job wait. Native Session holds the original owning handle;
        // compare this exact Arc against the current live entry before the actual effect.
        let same_session = || {
            sessions.lock().is_ok_and(|map| {
                map.get(&pin.pty_id)
                    .is_some_and(|s| Arc::ptr_eq(s, &session))
            })
        };
        let token: RefCell<Option<EnteredOriginalStop>> = RefCell::new(None);
        let admitted = || {
            if !same_session() {
                return false;
            }
            let Some(now) = native_now_ms() else {
                return false;
            };
            let Some(entered) = authority.admit(now, &verified, &pin) else {
                return false;
            };
            *token.borrow_mut() = Some(entered);
            true
        };
        let current = || {
            if !same_session() {
                return false;
            }
            let Some(now) = native_now_ms() else {
                return false;
            };
            let borrowed = token.borrow();
            let allowed = if let Some(entered) = borrowed.as_ref() {
                authority.revalidate_entered(now, entered, &pin)
            } else {
                // Before admission, prove current independently registered intent and pin.
                authority.current_pin_for(now, &verified).as_ref() == Some(&pin)
            };
            allowed && same_session()
        };
        let observation = session.consume_original_job_stop(
            &expected,
            std::time::Duration::from_secs(3),
            admitted,
            current,
        );
        // Record only the typed facts observed by the native Job owner. Losing the acknowledgement
        // or authorization afterwards does not erase the original's durable admission, and does not
        // authorize another effect. A failed persist/read leaves the state unknowable.
        if let OriginalJobStopEvidence::ObservedOwnedJobEmpty { evidence } = observation {
            if let Some(entered) = token.into_inner() {
                if let Some(now) = native_now_ms() {
                    let _ = authority.record_terminal_with_clock(
                        now,
                        entered,
                        &pin,
                        &evidence,
                        native_now_ms,
                    );
                }
            }
        }
        // Never acknowledge this as "applied" or as the full worker and helpers having stopped.
        // A distinct current signed READ may observe the persisted owned Job facts.
        Some(unknown_original_stop())
    })();
    result.unwrap_or_else(unknown_original_stop)
}

/// Separate read-only lane for an independently signed, original owned Job observation.
/// A missing enrollment, missing original signature, retired observer or any malformed data
/// remains unknown; this never enters the physical effect route or changes worker state.
#[cfg(windows)]
fn handle_signed_job_observation(
    authority: Option<&original_stop_authority::OriginalStopAuthority>,
    grant: serde_json::Value,
) -> serde_json::Value {
    use original_stop_authority::{GrantEnvelope, GrantMode};
    (|| -> Option<serde_json::Value> {
        let authority = authority?;
        let envelope: GrantEnvelope = serde_json::from_value(grant).ok()?;
        let result = serde_json::to_value(
            authority.read_signed_observation_with_clock(&envelope, native_now_ms)?,
        )
        .ok()?;
        // Recheck both historical receipt authority and independent current READ after preparing
        // the exact reply, without any write or effect. No cached signature is issued to a revoked reader.
        let current = serde_json::to_value(
            authority.read_signed_observation_with_clock(&envelope, native_now_ms)?,
        )
        .ok()?;
        if current != result {
            return None;
        }
        authority.validate(native_now_ms()?, &envelope, GrantMode::Read)?;
        Some(result)
    })()
    .unwrap_or_else(unknown_original_stop)
}

// Only the release/host registrar may supply this in-process type, separately from the
// bridge command wire. The current stock binary has no such registrar, so it supplies None.
#[cfg(windows)]
fn load_pre_enrolled_original_stop(
    enrolled: Option<(
        std::path::PathBuf,
        original_stop_authority::EnrolledRegistry,
    )>,
) -> Option<original_stop_authority::OriginalStopAuthority> {
    let (path, registry) = enrolled?;
    original_stop_authority::OriginalStopAuthority::open_enrolled(&path, registry)
}

fn main() {
    for arg in std::env::args().skip(1) {
        if arg == "--version" || arg == "-V" {
            println!("orca-terminal-host {}", env!("CARGO_PKG_VERSION"));
            return;
        }
    }

    // Stock startup has no project-enrolled release/runtime/owner capabilities. Do not accept a
    // public command, environment variable or caller-selected path to register that trust.
    #[cfg(windows)]
    run_pty_bridge(load_pre_enrolled_original_stop(None));
    #[cfg(not(windows))]
    run_pty_bridge();
}

fn run_pty_bridge(
    #[cfg(windows)] native_authority: Option<original_stop_authority::OriginalStopAuthority>,
) {
    #[cfg(unix)]
    // SAFETY: ignoring SIGPIPE prevents a closed parent stdout pipe from aborting before cleanup.
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }

    let sessions: Arc<Mutex<HashMap<u32, Arc<PtySession>>>> = Arc::new(Mutex::new(HashMap::new()));
    let spawn_pool: Arc<(Mutex<SpawnPoolState>, Condvar)> =
        Arc::new((Mutex::new(SpawnPoolState::default()), Condvar::new()));
    let out: Arc<Mutex<BufWriter<Stdout>>> = Arc::new(Mutex::new(BufWriter::new(io::stdout())));

    let emit_data: DataCallback = {
        let out_ref = Arc::clone(&out);
        Arc::new(move |pty_id: u32, fg_pgid: i32, bytes: &[u8]| {
            let mut guard = out_ref.lock().unwrap_or_else(|e| e.into_inner());
            let _ = wire::write_data_frame(&mut *guard, pty_id, fg_pgid, bytes);
        })
    };

    let emit_event: EventCallback = {
        let out_ref = Arc::clone(&out);
        Arc::new(move |event: HostEvent| {
            let mut guard = out_ref.lock().unwrap_or_else(|e| e.into_inner());
            let _ = wire::write_json_frame(&mut *guard, &event);
        })
    };

    let on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync> = {
        let sessions_ref = Arc::clone(&sessions);
        Arc::new(move |pty_id: u32, session_ptr: usize| {
            let mut map = sessions_ref.lock().unwrap_or_else(|e| e.into_inner());
            if map
                .get(&pty_id)
                .is_some_and(|s| Arc::as_ptr(s) as usize == session_ptr)
            {
                map.remove(&pty_id);
            }
        })
    };

    for worker_idx in 0..MAX_CONCURRENT_SPAWNS {
        let sessions_ref = Arc::clone(&sessions);
        let pool_ref = Arc::clone(&spawn_pool);
        let out_ref = Arc::clone(&out);
        let emit_data_ref = Arc::clone(&emit_data);
        let emit_event_ref = Arc::clone(&emit_event);
        let on_exit_ref = Arc::clone(&on_exit_cleanup);
        let _ = std::thread::Builder::new()
            .name(format!("pty-spawn-w{worker_idx}"))
            .spawn(move || {
                let (lock, cvar) = &*pool_ref;
                loop {
                    let task = {
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        while pool.queue.is_empty() && !pool.closed {
                            pool = cvar.wait(pool).unwrap_or_else(|e| e.into_inner());
                        }
                        if pool.closed {
                            return;
                        }
                        let Some(next) = pool.queue.pop_front() else {
                            continue;
                        };
                        if let Some(flight) = pool.in_flight.get_mut(&next.req.pty_id) {
                            flight.queued = false;
                        }
                        next
                    };
                    let pty_id = task.req.pty_id;
                    let id = task.id;
                    let spawn_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        PtySession::spawn(
                            task.req,
                            Arc::clone(&emit_data_ref),
                            Arc::clone(&emit_event_ref),
                            Arc::clone(&on_exit_ref),
                        )
                    }))
                    .unwrap_or_else(|_| Err("PTY spawn panicked unexpectedly".to_string()));

                    // Declare `pending_io` before `session` so any panic unwind drops `reader_file`
                    // before `WinConPtyMaster` (`ClosePseudoConsole`).
                    enum SpawnCommit {
                        Cancelled(Option<(pty_session::PendingSessionIo, Arc<PtySession>)>),
                        Published {
                            pending_io: pty_session::PendingSessionIo,
                            session: Arc<PtySession>,
                            info: pty_session::SpawnResponse,
                        },
                        Failed {
                            err: String,
                            dispose_ids: Vec<Option<u64>>,
                        },
                    }

                    // Atomically publish OR mark retiring under the same lock order as CommandOp::Dispose.
                    let outcome = {
                        let mut map = sessions_ref.lock().unwrap_or_else(|e| e.into_inner());
                        let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                        let is_cancelled =
                            pool.closed || pool.in_flight.get(&pty_id).is_none_or(|f| f.cancelled);
                        if is_cancelled {
                            // Keep `in_flight[pty_id]` alive until dispose cleanup finishes so repeated
                            // Dispose calls also wait for cleanup before receiving OK.
                            SpawnCommit::Cancelled(spawn_res.ok().map(|(s, _, io)| (io, s)))
                        } else {
                            match spawn_res {
                                Ok((session, info, pending_io)) => {
                                    // Keep `in_flight[pty_id]` alive until start_io() runs so any concurrent
                                    // Dispose waits until pty-read is draining before ClosePseudoConsole.
                                    map.insert(pty_id, Arc::clone(&session));
                                    SpawnCommit::Published {
                                        pending_io,
                                        session,
                                        info,
                                    }
                                }
                                Err(err) => {
                                    let flight = pool.in_flight.remove(&pty_id).unwrap_or_default();
                                    cvar.notify_all();
                                    SpawnCommit::Failed {
                                        err,
                                        dispose_ids: flight.dispose_reply_ids,
                                    }
                                }
                            }
                        }
                    };

                    match outcome {
                        SpawnCommit::Cancelled(maybe_spawned) => {
                            if let Some((pending_io, session)) = maybe_spawned {
                                session.dispose_cancelled_spawn(pending_io);
                            }
                            finish_in_flight_dispose(
                                &sessions_ref,
                                lock,
                                cvar,
                                &out_ref,
                                pty_id,
                                None,
                                Some((id, "spawn cancelled".to_string())),
                            );
                        }
                        SpawnCommit::Published {
                            pending_io,
                            session,
                            info,
                        } => {
                            let payload = serde_json::to_value(info)
                                .map_err(|err| format!("serialize spawn response: {err}"));
                            send_reply(&out_ref, id, payload);
                            let cancelled_during_reply = {
                                let pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                                pool.closed
                                    || pool.in_flight.get(&pty_id).is_some_and(|f| f.cancelled)
                            };
                            if cancelled_during_reply {
                                // Dispose before starting pty-wait so a fast Windows launcher
                                // cannot exit and release its non-kill-on-close job first.
                                session.dispose_cancelled_spawn(pending_io);
                                finish_in_flight_dispose(
                                    &sessions_ref,
                                    lock,
                                    cvar,
                                    &out_ref,
                                    pty_id,
                                    Some(&session),
                                    None,
                                );
                            } else {
                                session.start_io(pending_io);
                                let needs_late_dispose = {
                                    let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                                    let cancelled = pool.closed
                                        || pool.in_flight.get(&pty_id).is_some_and(|f| f.cancelled);
                                    if !cancelled {
                                        pool.in_flight.remove(&pty_id);
                                        cvar.notify_all();
                                    }
                                    cancelled
                                };
                                if needs_late_dispose {
                                    // Keep `in_flight[pty_id]` and `sessions[pty_id]` intact while
                                    // disposing so concurrent Dispose/Shutdown calls wait and cover it.
                                    session.dispose();
                                    finish_in_flight_dispose(
                                        &sessions_ref,
                                        lock,
                                        cvar,
                                        &out_ref,
                                        pty_id,
                                        Some(&session),
                                        None,
                                    );
                                }
                            }
                        }
                        SpawnCommit::Failed { err, dispose_ids } => {
                            send_reply(&out_ref, id, Err(err));
                            for dispose_id in dispose_ids {
                                send_reply(&out_ref, dispose_id, Ok(serde_json::json!({})));
                            }
                        }
                    }
                }
            });
    }

    let mut stdin_reader = BufReader::new(io::stdin());

    loop {
        let frame = match wire::read_frame(&mut stdin_reader) {
            Ok(Some(frame)) => frame,
            Ok(None) => break,
            Err(_) => break,
        };

        match frame.kind {
            wire::KIND_CMD_WRITE => {
                if frame.payload.len() < 4 {
                    continue;
                }
                let pty_id = u32::from_be_bytes([
                    frame.payload[0],
                    frame.payload[1],
                    frame.payload[2],
                    frame.payload[3],
                ]);
                let session = {
                    let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                    map.get(&pty_id).cloned()
                };
                if let Some(session) = session {
                    let _ = session.write_raw(&frame.payload[4..]);
                }
            }
            wire::KIND_CMD_FENCED_WRITE => {
                if frame.payload.len() < 8 {
                    continue;
                }
                let pty_id = u32::from_be_bytes([
                    frame.payload[0],
                    frame.payload[1],
                    frame.payload[2],
                    frame.payload[3],
                ]);
                let expected_fg_pgid = i32::from_be_bytes([
                    frame.payload[4],
                    frame.payload[5],
                    frame.payload[6],
                    frame.payload[7],
                ]);
                let session = {
                    let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                    map.get(&pty_id).cloned()
                };
                if let Some(session) = session {
                    let _ = session.fenced_write(expected_fg_pgid, &frame.payload[8..]);
                }
            }
            wire::KIND_CMD_JSON => {
                let envelope: CommandEnvelope = match serde_json::from_slice(&frame.payload) {
                    Ok(cmd) => cmd,
                    Err(err) => {
                        if let Ok(raw) = serde_json::from_slice::<serde_json::Value>(&frame.payload)
                        {
                            let id = raw.get("id").and_then(|v| v.as_u64());
                            send_reply(&out, id, Err(format!("invalid command payload: {err}")));
                        }
                        continue;
                    }
                };
                let id = envelope.id;
                match envelope.op {
                    CommandOp::Ping => {
                        send_reply(
                            &out,
                            id,
                            Ok(serde_json::json!({
                                "pong": true,
                                "protocol": PROTOCOL_VERSION,
                                "version": env!("CARGO_PKG_VERSION"),
                                "pid": std::process::id(),
                            })),
                        );
                    }
                    CommandOp::Spawn(req) => {
                        let pty_id = req.pty_id;
                        let enqueue_err: Option<String> = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            let (lock, cvar) = &*spawn_pool;
                            let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                            if map.contains_key(&pty_id) || pool.in_flight.contains_key(&pty_id) {
                                Some(format!("duplicate ptyId {pty_id}"))
                            } else if pool.queue.len() >= MAX_QUEUED_SPAWNS {
                                Some("PTY spawn queue full".to_string())
                            } else {
                                pool.in_flight.insert(
                                    pty_id,
                                    InFlightSpawn {
                                        queued: true,
                                        cancelled: false,
                                        dispose_reply_ids: Vec::new(),
                                    },
                                );
                                pool.queue.push_back(QueuedSpawn { id, req });
                                cvar.notify_one();
                                None
                            }
                        };
                        if let Some(err) = enqueue_err {
                            send_reply(&out, id, Err(err));
                        }
                    }
                    CommandOp::Resize { pty_id, cols, rows } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let res = match session {
                            Some(session) => {
                                session.resize(cols, rows).map(|()| serde_json::json!({}))
                            }
                            None => Ok(serde_json::json!({})),
                        };
                        send_reply(&out, id, res);
                    }
                    CommandOp::Pause { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.set_paused(true);
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Resume { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.set_paused(false);
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Clear { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.clear();
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::Signal { pty_id, signal } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let res = match session {
                            Some(session) => {
                                session.signal(&signal).map(|()| serde_json::json!({}))
                            }
                            None => Ok(serde_json::json!({})),
                        };
                        send_reply(&out, id, res);
                    }
                    CommandOp::Kill { pty_id, signal } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        if let Some(session) = session {
                            session.kill(signal.as_deref());
                        }
                        send_reply(&out, id, Ok(serde_json::json!({})));
                    }
                    CommandOp::TerminateJob { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let terminated = session.is_some_and(|s| s.terminate_job());
                        send_reply(
                            &out,
                            id,
                            Ok(serde_json::json!({ "terminated": terminated })),
                        );
                    }
                    CommandOp::OriginalWorkerStopEffectV1 { grant } => {
                        if id.is_some() {
                            #[cfg(windows)]
                            let result = handle_original_stop(
                                native_authority.as_ref(),
                                &sessions,
                                grant,
                                original_stop_authority::GrantMode::Send,
                            );
                            #[cfg(not(windows))]
                            let result = {
                                let _ = grant;
                                unknown_original_stop()
                            };
                            send_reply(&out, id, Ok(result));
                        }
                    }
                    CommandOp::OriginalWorkerStopReadV1 { grant } => {
                        if id.is_some() {
                            #[cfg(windows)]
                            let result = handle_original_stop(
                                native_authority.as_ref(),
                                &sessions,
                                grant,
                                original_stop_authority::GrantMode::Read,
                            );
                            #[cfg(not(windows))]
                            let result = {
                                let _ = grant;
                                unknown_original_stop()
                            };
                            send_reply(&out, id, Ok(result));
                        }
                    }
                    CommandOp::OriginalWorkerStopSignedObservationReadV1 { grant } => {
                        if id.is_some() {
                            #[cfg(windows)]
                            let result =
                                handle_signed_job_observation(native_authority.as_ref(), grant);
                            #[cfg(not(windows))]
                            let result = {
                                let _ = grant;
                                unknown_original_stop()
                            };
                            send_reply(&out, id, Ok(result));
                        }
                    }
                    CommandOp::ListJobPids { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let pids = session.and_then(|s| s.list_job_pids());
                        send_reply(&out, id, Ok(serde_json::json!({ "pids": pids })));
                    }
                    CommandOp::Inspect { pty_id } => {
                        let session = {
                            let map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            map.get(&pty_id).cloned()
                        };
                        let res = match session {
                            Some(session) => serde_json::to_value(session.inspect())
                                .map_err(|err| format!("serialize inspect: {err}")),
                            None => Ok(serde_json::json!({
                                "ptyId": pty_id,
                                "alive": false,
                            })),
                        };
                        send_reply(&out, id, res);
                    }
                    CommandOp::Dispose { pty_id } => {
                        enum DisposeAction {
                            Immediate(Option<Arc<PtySession>>),
                            CancelledQueued {
                                spawn_id: Option<u64>,
                                dispose_ids: Vec<Option<u64>>,
                            },
                            DeferredToWorker,
                        }
                        let action = {
                            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
                            let (lock, _) = &*spawn_pool;
                            let mut pool = lock.lock().unwrap_or_else(|e| e.into_inner());
                            if let Some(flight) = pool.in_flight.get_mut(&pty_id) {
                                if flight.queued {
                                    let mut removed_spawn_id = None;
                                    if let Some(pos) =
                                        pool.queue.iter().position(|q| q.req.pty_id == pty_id)
                                    {
                                        removed_spawn_id =
                                            pool.queue.remove(pos).and_then(|q| q.id);
                                    }
                                    let mut dispose_ids = pool
                                        .in_flight
                                        .remove(&pty_id)
                                        .map(|f| f.dispose_reply_ids)
                                        .unwrap_or_default();
                                    dispose_ids.push(id);
                                    DisposeAction::CancelledQueued {
                                        spawn_id: removed_spawn_id,
                                        dispose_ids,
                                    }
                                } else {
                                    flight.cancelled = true;
                                    flight.dispose_reply_ids.push(id);
                                    DisposeAction::DeferredToWorker
                                }
                            } else {
                                DisposeAction::Immediate(map.remove(&pty_id))
                            }
                        };
                        match action {
                            DisposeAction::Immediate(session) => {
                                if let Some(session) = session {
                                    session.dispose();
                                }
                                send_reply(&out, id, Ok(serde_json::json!({})));
                            }
                            DisposeAction::CancelledQueued {
                                spawn_id,
                                dispose_ids,
                            } => {
                                send_reply(&out, spawn_id, Err("spawn cancelled".to_string()));
                                for dispose_id in dispose_ids {
                                    send_reply(&out, dispose_id, Ok(serde_json::json!({})));
                                }
                            }
                            DisposeAction::DeferredToWorker => {}
                        }
                    }
                    CommandOp::Shutdown => {
                        close_and_drain_spawn_pool(&spawn_pool);
                        dispose_all_sessions(&sessions);
                        send_reply(&out, id, Ok(serde_json::json!({ "shuttingDown": true })));
                        return;
                    }
                }
            }
            _ => {}
        }
    }

    close_and_drain_spawn_pool(&spawn_pool);
    dispose_all_sessions(&sessions);
}

#[cfg(all(test, windows))]
mod original_native_bridge_tests {
    use super::*;
    use original_stop_authority::{tests::TestEnrollment, GrantEnvelope, GrantMode, LiveStopPin};
    use std::sync::atomic::Ordering;

    fn envelope(grant: &GrantEnvelope) -> serde_json::Value {
        serde_json::json!({"signedHex":grant.signed_hex,"signatureHex":grant.signature_hex})
    }

    #[test]
    fn enrolled_fixture_bridge_consumes_exact_owned_windows_job_and_historical_read_survives_reopen(
    ) {
        // The exact same unit-test executable is launched in a *new OS process* for historical
        // readback. This branch is compiled only under cfg(test); stock --pty-bridge never reads it.
        if let Ok(raw) = std::env::var("ORCA_TEST_ONLY_ORIGINAL_HISTORY") {
            let value: serde_json::Value =
                serde_json::from_str(&raw).expect("child fixture descriptor");
            let pin: LiveStopPin = serde_json::from_value(value["pin"].clone()).unwrap();
            let db = std::path::PathBuf::from(value["db"].as_str().unwrap());
            let fixture = TestEnrollment::new(pin, value["now"].as_u64().unwrap());
            *fixture.live.lock().unwrap() = None;
            let sessions = Mutex::new(HashMap::new());
            let denied = fixture.reopen_historical_generation(&db, false);
            assert_eq!(
                handle_original_stop(
                    Some(&denied),
                    &sessions,
                    envelope(&fixture.read),
                    GrantMode::Read
                ),
                unknown_original_stop(),
                "new generation without explicit independent historical approval remains denied"
            );
            drop(denied);
            assert_eq!(
                handle_signed_job_observation(None, envelope(&fixture.read)),
                unknown_original_stop()
            );
            let authority = fixture.reopen_historical_generation(&db, true);
            let read = handle_original_stop(
                Some(&authority),
                &sessions,
                envelope(&fixture.read),
                GrantMode::Read,
            );
            assert_eq!(
                read, value["expected"],
                "new OS process must read the original physical facts"
            );
            let signed = handle_signed_job_observation(Some(&authority), envelope(&fixture.read));
            assert_eq!(
                signed, value["expectedSigned"],
                "new native process must verify same historical signed bytes"
            );
            assert_eq!(
                handle_original_stop(
                    Some(&authority),
                    &sessions,
                    envelope(&fixture.send),
                    GrantMode::Send
                ),
                unknown_original_stop()
            );
            println!(
                "independent historical reader pid={} original_job_empty=true",
                std::process::id()
            );
            return;
        }
        // This fixture owns its own deliberately inert local process. It is not a production signer.
        let now = native_now_ms().unwrap();
        let dir =
            std::env::temp_dir().join(format!("orca-native-original-{}-{now}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let db = dir.join("native-test.sqlite");
        let system_root = std::env::var("SystemRoot").expect("Windows system root");
        let sessions = Mutex::new(HashMap::new());
        let (session, _, io) = PtySession::spawn(
            SpawnRequest {
                pty_id: 42,
                file: format!("{system_root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
                args: vec![
                    "-NoProfile".into(),
                    "-NonInteractive".into(),
                    "-Command".into(),
                    "Start-Sleep -Seconds 20".into(),
                ],
                cwd: Some(dir.to_string_lossy().into_owned()),
                env: Some(vec![
                    ("SystemRoot".into(), system_root.clone()),
                    ("PATH".into(), format!("{system_root}\\System32")),
                    ("TEMP".into(), dir.to_string_lossy().into_owned()),
                    ("TMP".into(), dir.to_string_lossy().into_owned()),
                ]),
                cols: 80,
                rows: 25,
                active_process_limit: Some(4),
            },
            Arc::new(|_, _, _| {}),
            Arc::new(|_| {}),
            Arc::new(|_, _| {}),
        )
        .expect("own disposable toy PTY");
        sessions.lock().unwrap().insert(42, session.clone());
        session.start_io(io);
        let id = session
            .original_job_identity()
            .expect("own live root+actual Job");
        let pin = LiveStopPin {
            daemon_generation: "fixture_daemon".into(),
            daemon_session_id: "fixture_session".into(),
            host_generation: "fixture_gen".into(),
            host_id: "fixture_host".into(),
            process_incarnation: "fixture_session:fixture_gen".into(),
            pty_id: 42,
            root_creation_time_ticks: id.root_creation_time_ticks.clone(),
            root_pid: id.root_pid,
            runtime_id: "fixture_runtime".into(),
        };
        let fixture = TestEnrollment::new(pin.clone(), now);
        let authority = fixture.provision(&db);
        // Same real engine, with the enrollment omitted by ordinary startup.
        assert_eq!(
            handle_original_stop(None, &sessions, envelope(&fixture.send), GrantMode::Send),
            unknown_original_stop()
        );
        assert!(session.original_job_identity().is_some());
        assert_eq!(
            handle_original_stop(
                Some(&authority),
                &sessions,
                envelope(&fixture.read),
                GrantMode::Send
            ),
            unknown_original_stop()
        );
        assert!(session.original_job_identity().is_some());
        assert_eq!(
            handle_original_stop(
                Some(&authority),
                &sessions,
                envelope(&fixture.read),
                GrantMode::Read
            ),
            unknown_original_stop()
        );
        assert_eq!(
            handle_original_stop(
                Some(&authority),
                &sessions,
                envelope(&fixture.send),
                GrantMode::Send
            ),
            unknown_original_stop()
        );
        // Once the native Job is physically observed, the bridge's SEND still never claims success;
        // the independently enrolled historical READ exposes the exact original owned Job fact.
        let observed = handle_original_stop(
            Some(&authority),
            &sessions,
            envelope(&fixture.read),
            GrantMode::Read,
        );
        assert_eq!(observed["state"], "unknown", "{observed}");
        assert_eq!(
            observed["physicalOutcome"], "owned-job-empty-observed",
            "{observed}"
        );
        assert_eq!(
            observed["jobObservation"]["identity"]["rootPid"],
            id.root_pid
        );
        assert_eq!(
            observed["jobObservation"]["identity"]["rootCreationTimeTicks"],
            id.root_creation_time_ticks
        );
        assert_eq!(observed["jobObservation"]["after"]["activeProcesses"], 0);
        let signed = handle_signed_job_observation(Some(&authority), envelope(&fixture.read));
        assert_eq!(signed["state"], "unknown", "{signed}");
        assert_eq!(
            signed["physicalOutcome"], "owned-job-empty-signed-observation",
            "{signed}"
        );
        assert_eq!(signed["originalSendSha256"], observed["originalSendSha256"]);
        assert_eq!(signed["requestSha256"], observed["requestSha256"]);
        // Public *test-only* fixture signature and DER public key. A separate TS process can verify
        // the actual Rust-produced toy observation, not a re-encoded synthetic proof.
        println!(
            "ORCA_TEST_ONLY_SIGNED_JOB_FACT {}",
            serde_json::json!({"reply":signed,"readGrant":envelope(&fixture.read),"sendGrant":envelope(&fixture.send),
                "identity":{"ptyId":pin.pty_id,"rootPid":pin.root_pid,"rootCreationTimeTicks":pin.root_creation_time_ticks},
                "receiptPublicKeyDerHex":fixture.receipt_public_key_spki_der_hex()})
        );
        let previous = observed.clone();
        let empty_sessions = Mutex::new(HashMap::new());
        drop(authority);
        let descriptor = serde_json::json!({"db":db,"pin":pin,"now":now,"expected":previous,"expectedSigned":signed});
        let child=std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact","original_native_bridge_tests::enrolled_fixture_bridge_consumes_exact_owned_windows_job_and_historical_read_survives_reopen","--nocapture","--test-threads=1"])
            .env_clear().env("SystemRoot",&system_root).env("PATH",format!("{system_root}\\System32"))
            .env("TEMP",&dir).env("TMP",&dir)
            .env("ORCA_TEST_ONLY_ORIGINAL_HISTORY",descriptor.to_string())
            .output().expect("isolated independent Rust readback process");
        assert!(
            child.status.success(),
            "{}",
            String::from_utf8_lossy(&child.stderr)
        );
        assert!(
            String::from_utf8_lossy(&child.stdout).contains("original_job_empty=true"),
            "{}",
            String::from_utf8_lossy(&child.stdout)
        );
        println!("{}", String::from_utf8_lossy(&child.stdout));
        let authority = fixture.reopen(&db);
        *fixture.live.lock().unwrap() = None; // actual host/session no longer exists
        let read = handle_original_stop(
            Some(&authority),
            &empty_sessions,
            envelope(&fixture.read),
            GrantMode::Read,
        );
        assert_eq!(
            read, previous,
            "historical original facts from same durable ledger after reopen"
        );
        assert_eq!(
            handle_original_stop(
                Some(&authority),
                &empty_sessions,
                envelope(&fixture.send),
                GrantMode::Send
            ),
            unknown_original_stop()
        );
        fixture.active.store(false, Ordering::SeqCst);
        assert_eq!(
            handle_original_stop(
                Some(&authority),
                &empty_sessions,
                envelope(&fixture.read),
                GrantMode::Read
            ),
            unknown_original_stop()
        );
        drop(authority);
        session.dispose();
        std::fs::remove_dir_all(dir).expect("remove explicitly owned test ledger");
    }
}
