"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dropInheritedNiceBoost = dropInheritedNiceBoost;
exports.spawnNativeProcess = spawnNativeProcess;
exports.spawnNativeProcessSync = spawnNativeProcessSync;
exports.execNativeFileSync = execNativeFileSync;
const node_child_process_1 = require("node:child_process");
const node_os_1 = require("node:os");
const native_executable_resolution_1 = require("./native-executable-resolution");
const windows_path_executable_1 = require("./windows-path-executable");
function eligible(options) {
    const stdio = options.stdio;
    return (!options.shell &&
        options.uid === undefined &&
        options.gid === undefined &&
        (stdio === undefined ||
            typeof stdio === 'string' ||
            stdio.every((value) => value == null ||
                typeof value === 'number' ||
                value === 'pipe' ||
                value === 'ignore' ||
                value === 'inherit' ||
                value === 'overlapped')));
}
function spawnFailure(error) {
    return (error instanceof Error &&
        'syscall' in error &&
        typeof error.syscall === 'string' &&
        /^spawn(?:Sync)?(?: |$)/.test(error.syscall));
}
// Chromium's kPresentation nice (base/threading/platform_thread_linux.cc).
const CHROMIUM_UI_THREAD_NICE = -8;
/** Chromium runs Electron's UI thread at nice -8 and children copy it, so reset theirs (#14639). */
function dropInheritedNiceBoost(pid) {
    if (process.platform !== 'linux' || !pid) {
        return;
    }
    try {
        // Only -8 is reset so a user-chosen nice passes through; raising a
        // same-user child's nice needs no privilege.
        if ((0, node_os_1.getPriority)(pid) === CHROMIUM_UI_THREAD_NICE) {
            (0, node_os_1.setPriority)(pid, node_os_1.constants.priority.PRIORITY_NORMAL);
        }
    }
    catch {
        /* Best effort: the child may already be gone. */
    }
}
function spawnNativeProcess(program, args, options, selection, observe) {
    let startedAt = performance.now();
    // A shell owns lookup of its command line; qualifying it would corrupt the command.
    const safeProgram = options.shell ? program : (0, windows_path_executable_1.resolveWindowsPathExecutable)(program, options.env);
    // Node cleans spawn timeout/abort state on exit, which a failed candidate never emits.
    const selected = eligible(options) && options.timeout === undefined && options.signal === undefined
        ? (selection ?? native_executable_resolution_1.nativeExecutableResolver.resolve(safeProgram, options.env))
        : { program: safeProgram, file: safeProgram };
    const file = native_executable_resolution_1.nativeExecutableResolver.file(selected, options.env);
    const launch = (binary) => {
        try {
            const child = (0, node_child_process_1.spawn)(binary, [...args], {
                ...options,
                ...(binary !== safeProgram ? { argv0: options.argv0 || safeProgram } : {})
            });
            dropInheritedNiceBoost(child.pid);
            return child;
        }
        finally {
            observe?.(binary, args, performance.now() - startedAt);
            startedAt = performance.now();
        }
    };
    let child;
    try {
        child = launch(file);
    }
    catch (error) {
        if (file === safeProgram || !spawnFailure(error)) {
            throw error;
        }
        const fallback = launch(safeProgram);
        if (fallback.pid && fallback.pid > 0) {
            native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
        }
        return fallback;
    }
    if (file === safeProgram || (child.pid && child.pid > 0)) {
        return child;
    }
    // No operation started; Node owns closing this private failed handle and its pipes.
    child.on('error', () => { });
    const fallback = launch(safeProgram);
    if (fallback.pid && fallback.pid > 0) {
        native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
    }
    return fallback;
}
function noChildSyncFailure(result) {
    if (result === null || typeof result !== 'object') {
        return false;
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Every read is compared with an exact value or passed to the unknown-value error guard.
    const value = result;
    return (value.pid === 0 &&
        value.status === null &&
        value.signal === null &&
        spawnFailure(value.error ?? result));
}
function logicalError(error, file, program) {
    if (!(error instanceof Error) || file === program) {
        return;
    }
    for (const prefix of ['Command failed: ', 'spawnSync ', 'spawn ']) {
        if (error.message.startsWith(`${prefix}${file}`)) {
            error.message = `${prefix}${program}${error.message.slice(prefix.length + file.length)}`;
            break;
        }
    }
}
function runNativeSync(program, args, options, run, started, observe) {
    let startedAt = performance.now();
    // A shell owns lookup of its command line; qualifying it would corrupt the command.
    const safeProgram = options.shell ? program : (0, windows_path_executable_1.resolveWindowsPathExecutable)(program, options.env);
    const deadline = options.timeout && options.timeout > 0 ? startedAt + options.timeout : null;
    const selected = eligible(options)
        ? native_executable_resolution_1.nativeExecutableResolver.resolve(safeProgram, options.env)
        : { program: safeProgram, file: safeProgram };
    const file = native_executable_resolution_1.nativeExecutableResolver.file(selected, options.env);
    const launch = (binary) => {
        try {
            return run(binary, {
                ...options,
                ...(binary !== safeProgram ? { argv0: options.argv0 || safeProgram } : {}),
                ...(deadline ? { timeout: Math.max(1, Math.ceil(deadline - performance.now())) } : {})
            });
        }
        catch (error) {
            logicalError(error, binary, program);
            throw error;
        }
        finally {
            observe?.(binary, args, performance.now() - startedAt);
            startedAt = performance.now();
        }
    };
    let result;
    try {
        result = launch(file);
    }
    catch (error) {
        if (file === safeProgram ||
            !noChildSyncFailure(error) ||
            (deadline && performance.now() >= deadline)) {
            throw error;
        }
        try {
            const fallback = launch(safeProgram);
            if (started(fallback)) {
                native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
            }
            return fallback;
        }
        catch (fallbackError) {
            if (fallbackError &&
                typeof fallbackError === 'object' &&
                'pid' in fallbackError &&
                typeof fallbackError.pid === 'number' &&
                fallbackError.pid > 0) {
                native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
            }
            throw fallbackError;
        }
    }
    if (file !== safeProgram &&
        noChildSyncFailure(result) &&
        (!deadline || performance.now() < deadline)) {
        result = launch(safeProgram);
        if (started(result)) {
            native_executable_resolution_1.nativeExecutableResolver.nativeFallbackStarted(selected);
        }
    }
    if (result && typeof result === 'object' && 'error' in result) {
        logicalError(result.error, file, program);
    }
    return result;
}
function spawnNativeProcessSync(program, args, options, observe) {
    return runNativeSync(program, args, options, (file, opts) => (0, node_child_process_1.spawnSync)(file, [...args], { ...opts, encoding: null }), (result) => result.pid > 0, observe);
}
function execNativeFileSync(program, args, options, observe) {
    return runNativeSync(program, args, options, (file, opts) => (0, node_child_process_1.execFileSync)(file, [...args], opts), () => true, observe);
}
//# sourceMappingURL=native-process-spawn.js.map