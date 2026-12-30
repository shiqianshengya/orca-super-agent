"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setIsolatedSpawner = setIsolatedSpawner;
exports.buildWindowsEnvironmentBlock = buildWindowsEnvironmentBlock;
exports.spawnDetachedWithoutInheritance = spawnDetachedWithoutInheritance;
const node_events_1 = require("node:events");
const node_path_1 = require("node:path");
const run_process_1 = require("./run-process");
const spawn_resolution_1 = require("./spawn-resolution");
const spawn_observer_1 = require("./spawn-observer");
const windows_command_line_1 = require("./windows-command-line");
let isolatedSpawner = null;
function setIsolatedSpawner(next) {
    isolatedSpawner = next;
}
// Variables libuv copies from the parent when the given env lacks them; Windows breaks without some.
const REQUIRED_WINDOWS_ENV = [
    'HOMEDRIVE',
    'HOMEPATH',
    'LOGONSERVER',
    'PATH',
    'SYSTEMDRIVE',
    'SYSTEMROOT',
    'TEMP',
    'USERDOMAIN',
    'USERNAME',
    'USERPROFILE',
    'WINDIR'
];
/** libuv's make_program_env: required variables filled in, sorted case-insensitively, `\0\0`-ended. */
function buildWindowsEnvironmentBlock(env, parentEnv = process.env) {
    const entries = new Map();
    for (const [key, value] of Object.entries(env)) {
        if (value !== undefined && !entries.has(key.toUpperCase())) {
            entries.set(key.toUpperCase(), `${key}=${value}`);
        }
    }
    for (const required of REQUIRED_WINDOWS_ENV) {
        if (entries.has(required)) {
            continue;
        }
        const inherited = Object.entries(parentEnv).find(([key]) => key.toUpperCase() === required);
        if (inherited?.[1] !== undefined) {
            entries.set(required, `${inherited[0]}=${inherited[1]}`);
        }
    }
    const sorted = [...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `${sorted.map(([, entry]) => `${entry}\0`).join('')}\0`;
}
/**
 * Detached, stdio-ignoring spawn whose child inherits none of Orca's handles on Windows.
 * Falls back to spawnProcess off Windows, without an installed spawner, or for programs that need
 * cmd.exe or a relative-path lookup.
 */
function spawnDetachedWithoutInheritance(spec) {
    const fallback = () => (0, run_process_1.spawnProcess)({ ...spec, detached: true, stdio: 'ignore' });
    const spawner = isolatedSpawner;
    if (process.platform !== 'win32' || !spawner) {
        return fallback();
    }
    const resolved = (0, spawn_resolution_1.resolveSpawn)({ ...spec, detached: true, stdio: 'ignore' }, 'win32');
    if (resolved.options.windowsVerbatimArguments || !node_path_1.win32.isAbsolute(resolved.file)) {
        return fallback();
    }
    const child = new node_events_1.EventEmitter();
    const commandLine = [resolved.file, ...resolved.args].map(windows_command_line_1.quoteWindowsArgumentLikeLibuv).join(' ');
    const startedAt = (0, spawn_observer_1.hasSpawnObserver)() ? performance.now() : null;
    let pid;
    let exited = false;
    // No exit watch means no exit event: the pid may be reused, so kill() must not target it.
    let untracked = false;
    let killedWith = null;
    // Like libuv: an exit after our own kill() reports (null, signal); any other exit, its code.
    const onExit = (code) => {
        exited = true;
        child.emit('exit', killedWith ? null : code, killedWith);
        child.emit('close', killedWith ? null : code, killedWith);
    };
    const kill = (signal = 'SIGTERM') => {
        if (pid === undefined || exited || untracked) {
            return false;
        }
        try {
            process.kill(pid, signal);
        }
        catch {
            return false;
        }
        killedWith = signal;
        return true;
    };
    try {
        const spawned = spawner(resolved.file, commandLine, spec.cwd ?? '', buildWindowsEnvironmentBlock(resolved.options.env ?? process.env), onExit);
        pid = spawned.pid;
        if (startedAt !== null) {
            (0, spawn_observer_1.notifySpawnObserver)(resolved.file, resolved.args, performance.now() - startedAt);
        }
        if (spawned.breakawayDenied) {
            // The child stays in a job this process is in, and dies if that job is closed with it.
            console.warn(`[process-host] pid ${pid} could not break away from this process's job`);
        }
        if (spawned.exitWatchError !== null) {
            untracked = true;
            console.warn(`[process-host] pid ${pid} is untracked: its exit is unobservable (Win32 error ${spawned.exitWatchError}), so kill() will refuse it`);
        }
        process.nextTick(() => child.emit('spawn'));
    }
    catch (error) {
        process.nextTick(() => child.emit('error', error));
    }
    // The native exit watch never holds the event loop, so unref has nothing to release.
    return Object.assign(child, { pid, unref: () => { }, kill });
}
//# sourceMappingURL=isolated-detached-spawn.js.map