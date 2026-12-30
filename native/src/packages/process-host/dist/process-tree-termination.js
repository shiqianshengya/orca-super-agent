"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.signalProcessTree = signalProcessTree;
exports.forceTerminateProcessTree = forceTerminateProcessTree;
exports.childProcessHasExited = childProcessHasExited;
exports.posixProcessGroupQuiet = posixProcessGroupQuiet;
exports.processGroupExists = processGroupExists;
const node_child_process_1 = require("node:child_process");
const process_tree_kill_gate_1 = require("./process-tree-kill-gate");
const windows_tree_kill_1 = require("./windows-tree-kill");
const PROBE_INTERVAL_MS = 25;
const SUBPROCESS_TIMEOUT_MS = 2_000;
const MAX_PS_OUTPUT_BYTES = 8 * 1024 * 1024;
/** POSIX children must be detached: signaling -pid targets the process group. */
function signalProcessTree(child, signal) {
    if (!child.pid) {
        killRoot(child, signal);
        return Promise.resolve(true);
    }
    if (process.platform === 'win32') {
        // A tracked taskkill may have killed the root already; join its verdict before checking exit.
        const tracked = (0, windows_tree_kill_1.trackedWindowsTreeKill)(child);
        if (tracked) {
            return (0, windows_tree_kill_1.waitForWindowsTreeKill)(tracked);
        }
        // A reaped Windows PID can be reused; root exit alone does not prove descendants are gone.
        if (childProcessHasExited(child)) {
            killRoot(child, signal);
            return Promise.resolve(false);
        }
        return taskkillTree(child, child.pid, signal);
    }
    if (!(0, process_tree_kill_gate_1.admitProcessTreeKill)({
        pid: child.pid,
        site: 'run-process-tree',
        scope: 'posix-process-group'
    })) {
        // Refuse the group kill but still terminate the root through its handle.
        killRoot(child, signal);
        return Promise.resolve(false);
    }
    try {
        process.kill(-child.pid, signal);
        return Promise.resolve(true);
    }
    catch {
        return Promise.resolve(!processGroupExists(child.pid));
    }
}
async function forceTerminateProcessTree(child) {
    const signaled = await signalProcessTree(child, 'SIGKILL');
    if (!signaled) {
        return false;
    }
    if (process.platform !== 'win32' && child.pid) {
        return waitForPosixProcessGroupQuiescence(child.pid);
    }
    return true;
}
/** A stubbed child leaves both undefined; only a real code or signal proves exit. */
function childProcessHasExited(child) {
    return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;
}
function taskkillTree(child, rootPid, signal) {
    if (!(0, process_tree_kill_gate_1.admitProcessTreeKill)({ pid: rootPid, site: 'run-process-tree', scope: 'win-taskkill-tree' })) {
        killRoot(child, signal);
        return Promise.resolve(false);
    }
    return (0, windows_tree_kill_1.waitForWindowsTreeKill)((0, windows_tree_kill_1.startWindowsTreeKill)(child, rootPid, () => killRoot(child, signal)));
}
/** One process-table read: true only when the group is gone or every member is a zombie; a failed read proves nothing. */
async function posixProcessGroupQuiet(processGroupId) {
    if (!processGroupExists(processGroupId)) {
        return true;
    }
    const states = await readPosixProcessGroupStates(processGroupId);
    return states !== null && states.every((state) => state.startsWith('Z'));
}
async function waitForPosixProcessGroupQuiescence(processGroupId) {
    const deadline = Date.now() + SUBPROCESS_TIMEOUT_MS;
    while (true) {
        if (!processGroupExists(processGroupId)) {
            return true;
        }
        const states = await readPosixProcessGroupStates(processGroupId);
        if (states ? states.every((state) => state.startsWith('Z')) : !processGroupExists(processGroupId)) {
            return true;
        }
        if (Date.now() >= deadline) {
            return false;
        }
        await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
}
let runningTableRead;
let queuedTableRead;
// One parse per shared read; each waiter looks up only its own group.
function indexGroupStates(output) {
    if (output === null) {
        return null;
    }
    const groups = new Map();
    for (const line of output.split('\n')) {
        const match = line.trim().match(/^(\d+)\s+(\S+)/);
        if (match) {
            const id = Number(match[1]);
            const states = groups.get(id);
            if (states) {
                states.push(match[2]);
            }
            else {
                groups.set(id, [match[2]]);
            }
        }
    }
    return groups;
}
function startTableRead() {
    runningTableRead = readPosixProcessTable()
        .then(indexGroupStates)
        .finally(() => {
        runningTableRead = undefined;
    });
    return runningTableRead;
}
// Concurrent group waits share a table read, but only one that starts after they ask: an earlier snapshot can miss a newer group.
function readTableAfterNow() {
    if (!runningTableRead) {
        return startTableRead();
    }
    queuedTableRead ??= runningTableRead.then(() => {
        queuedTableRead = undefined;
        return startTableRead();
    });
    return queuedTableRead;
}
function readPosixProcessGroupStates(processGroupId) {
    return readTableAfterNow().then((groups) => (groups ? (groups.get(processGroupId) ?? []) : null));
}
function readPosixProcessTable() {
    return new Promise((resolve) => {
        let probe;
        try {
            probe = (0, node_child_process_1.spawn)('ps', ['-axo', 'pgid=,state='], {
                stdio: ['ignore', 'pipe', 'ignore'],
                windowsHide: true,
                shell: false
            });
        }
        catch {
            resolve(null);
            return;
        }
        let output = '';
        let truncated = false;
        let settled = false;
        const finish = (table) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve(table);
        };
        probe.stdout?.on('data', (chunk) => {
            const text = chunk.toString();
            if (output.length + text.length > MAX_PS_OUTPUT_BYTES) {
                truncated = true;
                return;
            }
            output += text;
        });
        probe.stdout?.on('error', () => { });
        probe.once('error', () => finish(null));
        probe.once('close', (code) => {
            if (code !== 0 || truncated) {
                finish(null);
                return;
            }
            finish(output);
        });
        const timer = setTimeout(() => {
            probe.kill();
            finish(null);
        }, SUBPROCESS_TIMEOUT_MS);
        timer.unref?.();
    });
}
function processGroupExists(processGroupId) {
    try {
        process.kill(-processGroupId, 0);
        return true;
    }
    catch (error) {
        return !(typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'ESRCH');
    }
}
function killRoot(child, signal) {
    try {
        child.kill(signal);
    }
    catch {
        /* already gone */
    }
}
//# sourceMappingURL=process-tree-termination.js.map