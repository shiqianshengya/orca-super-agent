"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS = exports.WINDOWS_TASKKILL_DEADLINE_MS = exports.WINDOWS_TASKKILL_WAIT_MS = void 0;
exports.trackedWindowsTreeKill = trackedWindowsTreeKill;
exports.windowsTreeKillFor = windowsTreeKillFor;
exports.inFlightWindowsTreeKill = inFlightWindowsTreeKill;
exports.startWindowsTreeKill = startWindowsTreeKill;
exports.waitForWindowsTreeKill = waitForWindowsTreeKill;
exports._setWindowsTaskkillLauncherForTests = _setWindowsTaskkillLauncherForTests;
const node_child_process_1 = require("node:child_process");
const node_os_1 = require("node:os");
const windows_system_binary_1 = require("./windows-system-binary");
exports.WINDOWS_TASKKILL_WAIT_MS = 5_000;
// Outlive the caller wait: killing the root before taskkill reads it can orphan descendants.
exports.WINDOWS_TASKKILL_DEADLINE_MS = 30_000;
// Bound taskkill after root exit: Windows may reuse the PID once Node releases its handle.
exports.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS = 2_000;
const launchSystemTaskkill = (rootPid) => (0, node_child_process_1.spawn)((0, windows_system_binary_1.windowsSystem32Binary)('taskkill.exe'), ['/pid', String(rootPid), '/t', '/f'], {
    stdio: 'ignore',
    windowsHide: true,
    shell: false
});
let launchTaskkill = launchSystemTaskkill;
// Keyed by handle, not pid: a reused pid must never join another tree's kill.
const treeKills = new WeakMap();
function trackedWindowsTreeKill(child) {
    const kill = treeKills.get(child);
    return kill && kill.verdict() !== 'unverifiable' ? kill : undefined;
}
/** Any tree kill already started for this handle, settled or not: a second walk could hit a reused pid. */
function windowsTreeKillFor(child) {
    return treeKills.get(child);
}
function inFlightWindowsTreeKill(child) {
    const kill = treeKills.get(child);
    return kill?.verdict() === 'live' ? kill.settled : undefined;
}
/** Delay the root fallback until taskkill fails or its deadline expires. */
function startWindowsTreeKill(child, rootPid, killRoot) {
    const existing = trackedWindowsTreeKill(child);
    if (existing) {
        return existing;
    }
    let verdict = 'live';
    let resolveSettled = () => { };
    const settled = new Promise((resolve) => {
        resolveSettled = resolve;
    });
    const kill = { verdict: () => verdict, settled };
    treeKills.set(child, kill);
    let killer;
    let deadline;
    let afterRootExit;
    const abandon = () => {
        try {
            killer?.kill();
        }
        catch {
            /* already gone */
        }
        finish('unverifiable');
    };
    const onRootExit = () => {
        afterRootExit ??= setTimeout(abandon, exports.WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS);
        afterRootExit.unref?.();
    };
    function finish(next) {
        if (verdict !== 'live') {
            return;
        }
        verdict = next;
        clearTimeout(deadline);
        clearTimeout(afterRootExit);
        child.off('exit', onRootExit);
        if (next === 'unverifiable') {
            killRoot();
        }
        resolveSettled(next);
    }
    try {
        killer = launchTaskkill(rootPid);
    }
    catch {
        finish('unverifiable');
        return kill;
    }
    if (process.platform === 'win32' && killer.pid !== undefined) {
        try {
            // Tree termination must not inherit a background caller's scheduling penalty.
            if ((0, node_os_1.getPriority)(killer.pid) > node_os_1.constants.priority.PRIORITY_NORMAL) {
                (0, node_os_1.setPriority)(killer.pid, node_os_1.constants.priority.PRIORITY_NORMAL);
            }
        }
        catch {
            /* Priority changes are best effort; keep tracking the original termination. */
        }
    }
    killer.once('error', () => finish('unverifiable'));
    killer.once('close', (code) => finish(code === 0 ? 'exited' : 'unverifiable'));
    deadline = setTimeout(abandon, exports.WINDOWS_TASKKILL_DEADLINE_MS);
    deadline.unref?.();
    child.once('exit', onRootExit);
    if (childProcessExited(child)) {
        onRootExit();
    }
    return kill;
}
/** The tracked kill continues even if this caller stops waiting. */
function waitForWindowsTreeKill(kill, waitMs = exports.WINDOWS_TASKKILL_WAIT_MS) {
    if (kill.verdict() !== 'live') {
        return Promise.resolve(kill.verdict() === 'exited');
    }
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), waitMs);
        timer.unref?.();
        void kill.settled.then((verdict) => {
            clearTimeout(timer);
            resolve(verdict === 'exited');
        });
    });
}
function childProcessExited(child) {
    return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;
}
/** Simulates taskkill delays seen on loaded Windows hosts. */
function _setWindowsTaskkillLauncherForTests(launcher) {
    launchTaskkill = launcher ?? launchSystemTaskkill;
}
//# sourceMappingURL=windows-tree-kill.js.map