"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.spawnProcess = exports.setDefaultProcessLauncher = exports.runProcessSync = void 0;
exports.runProcess = runProcess;
const spawn_process_1 = require("./spawn-process");
const posix_group_termination_1 = require("./posix-group-termination");
const process_tree_termination_1 = require("./process-tree-termination");
const windows_tree_kill_1 = require("./windows-tree-kill");
const bounded_output_sink_1 = require("./bounded-output-sink");
const child_termination_reporter_1 = require("./child-termination-reporter");
const process_spec_1 = require("./process-spec");
// An unverifiable, silent tree must not leave barrier callers pending forever.
const BARRIER_UNVERIFIED_EXIT_GRACE_MS = 10_000;
/** Nonzero exits resolve; spawn errors reject. Tail capture preserves final diagnostics. */
function runProcess(spec, outputCapture = 'head') {
    if (spec.signal?.aborted) {
        spec.onChildTerminated?.();
        spec.onTreeTerminationVerified?.();
        return Promise.resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false });
    }
    const waitForPosixGroup = spec.terminationBarrier === 'wait-for-posix-group';
    const maxOutputBytes = spec.maxOutputBytes ?? process_spec_1.DEFAULT_MAX_OUTPUT_BYTES;
    return new Promise((resolve, reject) => {
        const terminationReporter = (0, child_termination_reporter_1.createChildTerminationReporter)(spec.onChildTerminated);
        const treeTerminationReporter = (0, child_termination_reporter_1.createChildTerminationReporter)(spec.onTreeTerminationVerified, terminationReporter.report);
        let child;
        let launched = null;
        try {
            launched = (0, spawn_process_1.launchWithDefaultProcessLauncher)(spec, outputCapture);
            child = launched?.child ?? (0, spawn_process_1.spawnProcess)(spec);
        }
        catch (error) {
            treeTerminationReporter.report();
            return reject(error);
        }
        const stdout = (0, bounded_output_sink_1.createOutputSink)(maxOutputBytes, outputCapture);
        const stderr = (0, bounded_output_sink_1.createOutputSink)(maxOutputBytes, outputCapture);
        let timedOut = false;
        let settled = false;
        let barrierStopping = false;
        let barrierAttemptComplete = false;
        let barrierTerminationVerified = false;
        let initialBarrierTermination;
        let deferredExit = null;
        let deferredClose = null;
        let deferredError = null;
        let rootExitedBeforeBarrier = false;
        const onGroupTerminated = () => {
            treeTerminationReporter.report();
            if (barrierStopping) {
                markBarrierTerminationVerified();
            }
        };
        launched?.ownedGroup?.onTerminated(onGroupTerminated);
        const nativeGroupTermination = launched?.ownedGroup ??
            ((spec.terminationBarrier === true || waitForPosixGroup) && process.platform !== 'win32'
                ? (0, posix_group_termination_1.createPosixGroupTermination)(child, onGroupTerminated, waitForPosixGroup)
                : undefined);
        const settle = (act) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            clearTimeout(graceTimer);
            clearTimeout(barrierDeadlineTimer);
            spec.signal?.removeEventListener('abort', onAbort);
            act();
        };
        child.stdout?.on('data', (chunk) => {
            stdout.write(chunk);
            if (spec.killOnOutputLimit && stdout.truncated()) {
                stopAndSettle();
            }
        });
        child.stderr?.on('data', (chunk) => {
            stderr.write(chunk);
            spec.onStderr?.(chunk);
            if (spec.killOnOutputLimit && stderr.truncated()) {
                stopAndSettle();
            }
            if (typeof spec.terminationBarrier === 'object') {
                spec.terminationBarrier.observeStderr?.(chunk);
            }
        });
        // Stream errors (including stdin EPIPE) are otherwise uncaught; the exit still reaches callers.
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
            stream?.on('error', () => { });
        }
        let graceTimer;
        let barrierDeadlineTimer;
        const signalBarrierTree = (signal) => (typeof spec.terminationBarrier === 'object'
            ? spec.terminationBarrier.signal(child, signal)
            : (0, process_tree_termination_1.signalProcessTree)(child, signal)).catch(() => false);
        const forceBarrierTree = () => (typeof spec.terminationBarrier === 'object'
            ? spec.terminationBarrier.force(child)
            : (0, process_tree_termination_1.forceTerminateProcessTree)(child)).catch(() => false);
        const resolveFromClose = (code, signal) => settle(() => resolve({
            code,
            signal,
            stdout: spec.captureStdoutAsBytes ? '' : stdout.text(),
            ...(spec.captureStdoutAsBytes ? { stdoutBytes: stdout.buffer() } : {}),
            stderr: spec.captureStderrAsBytes ? '' : stderr.text(),
            ...(spec.captureStderrAsBytes ? { stderrBytes: stderr.buffer() } : {}),
            timedOut,
            outputTruncated: stdout.truncated() || stderr.truncated()
        }));
        const settleBarrierOutcome = () => {
            const rootExit = deferredClose ?? deferredExit;
            if (deferredError) {
                return settle(() => reject(deferredError));
            }
            resolveFromClose(rootExit?.code ?? null, rootExit?.signal ?? null);
        };
        const markBarrierTerminationVerified = () => {
            barrierAttemptComplete = true;
            barrierTerminationVerified = true;
            treeTerminationReporter.report();
            resolveBarrierIfSafe();
        };
        // Let taskkill finish reading the tree before killing the root, or descendants may be orphaned.
        const killRootUnlessTreeKillInFlight = () => {
            if (!(0, windows_tree_kill_1.inFlightWindowsTreeKill)(child)) {
                (0, spawn_process_1.terminateChild)(child, 'SIGKILL');
            }
        };
        const resolveBarrierIfSafe = () => {
            const rootExit = deferredClose ?? deferredExit;
            if (barrierTerminationVerified ||
                (!nativeGroupTermination && rootExitedBeforeBarrier && rootExit)) {
                return settleBarrierOutcome();
            }
            if (!barrierAttemptComplete) {
                return;
            }
            // Nothing else can settle a silent tree after all termination attempts fail.
            barrierDeadlineTimer ??= setTimeout(settleBarrierOutcome, BARRIER_UNVERIFIED_EXIT_GRACE_MS);
            barrierDeadlineTimer.unref?.();
        };
        // Barrier callers wait for termination evidence, bounded by a final deadline.
        const stopAndSettle = () => {
            if (nativeGroupTermination) {
                if (barrierStopping) {
                    return;
                }
                barrierStopping = true;
                void nativeGroupTermination.stop().then((verified) => {
                    barrierAttemptComplete = true;
                    barrierTerminationVerified = verified;
                    resolveBarrierIfSafe();
                });
                return;
            }
            if (spec.terminationBarrier) {
                barrierStopping = true;
                initialBarrierTermination ??= signalBarrierTree();
                if (process.platform === 'win32') {
                    // The tracked taskkill outlives the caller's wait; a late success still verifies.
                    void (0, windows_tree_kill_1.inFlightWindowsTreeKill)(child)?.then((verdict) => verdict === 'exited' && markBarrierTerminationVerified());
                    void initialBarrierTermination.then((terminated) => terminated && markBarrierTerminationVerified());
                }
            }
            else {
                (0, spawn_process_1.terminateChild)(child);
            }
            graceTimer ??= setTimeout(() => {
                if (spec.terminationBarrier) {
                    const initialTermination = initialBarrierTermination ?? Promise.resolve(false);
                    if (process.platform === 'win32') {
                        if (typeof spec.terminationBarrier === 'object') {
                            void Promise.all([initialTermination, forceBarrierTree()]).then(([initialTerminated, forceTerminated]) => {
                                barrierAttemptComplete = true;
                                barrierTerminationVerified = initialTerminated || forceTerminated;
                                treeTerminationReporter.reportIf(barrierTerminationVerified);
                                if (!barrierTerminationVerified) {
                                    // Unverified termination must not leave the root running beyond abort/timeout.
                                    killRootUnlessTreeKillInFlight();
                                }
                                resolveBarrierIfSafe();
                            });
                            return;
                        }
                        void initialTermination.then((terminated) => {
                            if (!terminated) {
                                killRootUnlessTreeKillInFlight();
                            }
                            barrierAttemptComplete = true;
                            barrierTerminationVerified = terminated;
                            treeTerminationReporter.reportIf(barrierTerminationVerified);
                            resolveBarrierIfSafe();
                        });
                        return;
                    }
                    void Promise.all([initialTermination, forceBarrierTree()]).then(([_initialTerminated, forceTerminated]) => {
                        barrierAttemptComplete = true;
                        barrierTerminationVerified = forceTerminated;
                        treeTerminationReporter.reportIf(barrierTerminationVerified);
                        if (!barrierTerminationVerified) {
                            (0, spawn_process_1.terminateChild)(child, 'SIGKILL');
                        }
                        resolveBarrierIfSafe();
                    });
                    return;
                }
                (0, spawn_process_1.terminateChild)(child, 'SIGKILL');
                resolveFromClose(null, null);
            }, posix_group_termination_1.PROCESS_EXIT_GRACE_MS);
            graceTimer.unref?.();
        };
        // A launched child's pid arrives later; stopping before it would kill only a root, or nothing, and claim the tree ended.
        let awaitingPid = launched !== null && child.pid === undefined;
        let stopDeferred = false;
        const requestStop = () => {
            if (!awaitingPid) {
                stopAndSettle();
                return;
            }
            if (stopDeferred) {
                return;
            }
            stopDeferred = true;
            launched?.withdrawPendingLaunch();
            // A stalled launcher must not hold the caller; termination is still reported only by the child.
            graceTimer ??= setTimeout(() => resolveFromClose(null, null), posix_group_termination_1.PROCESS_EXIT_GRACE_MS);
            graceTimer.unref?.();
        };
        if (awaitingPid) {
            child.once('spawn', () => {
                awaitingPid = false;
                if (stopDeferred) {
                    clearTimeout(graceTimer);
                    graceTimer = undefined;
                    stopAndSettle();
                }
            });
        }
        const timer = spec.timeoutMs === null
            ? undefined
            : setTimeout(() => {
                timedOut = true;
                requestStop();
            }, spec.timeoutMs ?? process_spec_1.DEFAULT_PROCESS_TIMEOUT_MS);
        timer?.unref?.();
        const onAbort = () => requestStop();
        spec.signal?.addEventListener('abort', onAbort, { once: true });
        if (spec.signal?.aborted) {
            onAbort();
        }
        child.once('error', (error) => {
            treeTerminationReporter.reportIf(!child.pid);
            if (barrierStopping) {
                deferredError = error;
                resolveBarrierIfSafe();
                return;
            }
            settle(() => reject(error));
        });
        child.once('exit', (code, signal) => {
            if (!barrierStopping) {
                rootExitedBeforeBarrier = true;
            }
            deferredExit = { code, signal };
            if (barrierStopping) {
                resolveBarrierIfSafe();
            }
        });
        child.once('close', (code, signal) => {
            deferredClose = { code, signal };
            if (nativeGroupTermination) {
                nativeGroupTermination.close();
            }
            else {
                ;
                (barrierStopping ? terminationReporter : treeTerminationReporter).report();
            }
            if (!barrierStopping) {
                rootExitedBeforeBarrier = true;
                return resolveFromClose(code, signal);
            }
            resolveBarrierIfSafe();
        });
        // Send EOF so stdin readers do not wait until timeout.
        child.stdin?.end(spec.input);
    });
}
var run_process_sync_1 = require("./run-process-sync");
Object.defineProperty(exports, "runProcessSync", { enumerable: true, get: function () { return run_process_sync_1.runProcessSync; } });
var spawn_process_2 = require("./spawn-process");
Object.defineProperty(exports, "setDefaultProcessLauncher", { enumerable: true, get: function () { return spawn_process_2.setDefaultProcessLauncher; } });
Object.defineProperty(exports, "spawnProcess", { enumerable: true, get: function () { return spawn_process_2.spawnProcess; } });
//# sourceMappingURL=run-process.js.map