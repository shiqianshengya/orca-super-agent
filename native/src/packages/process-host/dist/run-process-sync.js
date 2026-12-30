"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runProcessSync = runProcessSync;
const spawn_resolution_1 = require("./spawn-resolution");
const native_process_spawn_1 = require("./native-process-spawn");
const spawn_observer_1 = require("./spawn-observer");
const process_spec_1 = require("./process-spec");
/** Prefer runProcess; reserve blocking execution for synchronous entry points and teardown. */
function runProcessSync(spec) {
    const resolved = (0, spawn_resolution_1.resolveSpawn)(spec, process.platform);
    return runResolvedProcessSync(spec, resolved);
}
function runResolvedProcessSync(spec, resolved) {
    const result = (0, native_process_spawn_1.spawnNativeProcessSync)(resolved.file, resolved.args, {
        ...resolved.options,
        input: spec.input,
        timeout: spec.timeoutMs === null ? undefined : (spec.timeoutMs ?? process_spec_1.DEFAULT_PROCESS_TIMEOUT_MS),
        // Synchronous waits cannot escalate later when a child ignores SIGTERM.
        killSignal: 'SIGKILL',
        maxBuffer: spec.maxOutputBytes ?? process_spec_1.DEFAULT_MAX_OUTPUT_BYTES,
        // Keep raw output without applying the nonexistent 'buffer' encoding to string stdin.
        encoding: null
    }, (0, spawn_observer_1.hasSpawnObserver)() ? spawn_observer_1.notifySpawnObserver : undefined);
    const timedOut = result.error
        ? 'code' in result.error && result.error.code === 'ETIMEDOUT'
        : false;
    if (result.error && !timedOut) {
        throw result.error;
    }
    return {
        code: result.status,
        signal: result.signal,
        stdout: spec.captureStdoutAsBytes ? '' : (result.stdout?.toString('utf8') ?? ''),
        ...(spec.captureStdoutAsBytes ? { stdoutBytes: result.stdout ?? Buffer.alloc(0) } : {}),
        stderr: spec.captureStderrAsBytes ? '' : (result.stderr?.toString('utf8') ?? ''),
        ...(spec.captureStderrAsBytes ? { stderrBytes: result.stderr ?? Buffer.alloc(0) } : {}),
        // ENOBUFS is rethrown above, so truncated output never reaches this result.
        outputTruncated: false,
        // SIGTERM can be deliberate; only ETIMEDOUT proves a timeout.
        timedOut
    };
}
//# sourceMappingURL=run-process-sync.js.map