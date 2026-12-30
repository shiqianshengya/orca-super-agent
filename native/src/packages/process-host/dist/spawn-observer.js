"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.E2E_USER_DATA_DIR_ENV = exports.E2E_SPAWN_LOG_ENV = void 0;
exports.setSpawnObserver = setSpawnObserver;
exports.notifySpawnObserver = notifySpawnObserver;
exports.hasSpawnObserver = hasSpawnObserver;
const node_fs_1 = require("node:fs");
let observer = null;
/**
 * E2E only: every process-host spawn, in any thread or child that inherits the environment, is
 * appended here as a JSON line, so a guard can see spawns main's own observer never would.
 * Logs full argv, which can include tokens; tests only (main drops it outside e2e mode).
 */
exports.E2E_SPAWN_LOG_ENV = 'ORCA_E2E_SPAWN_LOG';
/** Set only in e2e mode; a stray log variable alone never writes argv or captures stacks. */
exports.E2E_USER_DATA_DIR_ENV = 'ORCA_E2E_USER_DATA_DIR';
function e2eSpawnLog() {
    return (process.env[exports.E2E_USER_DATA_DIR_ENV] && process.env[exports.E2E_SPAWN_LOG_ENV]) || undefined;
}
function setSpawnObserver(next) {
    observer = next;
}
function notifySpawnObserver(command, args, blockMs) {
    observer?.(command, args, blockMs);
    const log = e2eSpawnLog();
    if (log) {
        try {
            // The caller's stack lets a guard name what launched a spawn it flags.
            const limit = Error.stackTraceLimit;
            Error.stackTraceLimit = 60;
            const raw = new Error('spawn-log caller').stack ?? '';
            Error.stackTraceLimit = limit;
            const stack = raw
                .split('\n')
                .slice(2)
                .map((line) => line.trim())
                .filter((line) => !/\((node:|<anonymous>)|^at (new Promise|process\.)/.test(line))
                .slice(0, 30);
            (0, node_fs_1.appendFileSync)(log, `${JSON.stringify({ file: command, args, at: Date.now(), stack })}\n`);
        }
        catch {
            // A diagnostics write must never fail the spawn it describes.
        }
    }
}
function hasSpawnObserver() {
    return observer !== null || e2eSpawnLog() !== undefined;
}
//# sourceMappingURL=spawn-observer.js.map