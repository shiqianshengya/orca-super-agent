"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.spawnProcess = spawnProcess;
exports.setDefaultProcessLauncher = setDefaultProcessLauncher;
exports.launchWithDefaultProcessLauncher = launchWithDefaultProcessLauncher;
exports.terminateChild = terminateChild;
const spawn_resolution_1 = require("./spawn-resolution");
const spawn_observer_1 = require("./spawn-observer");
const native_process_spawn_1 = require("./native-process-spawn");
function spawnProcess(spec, selection) {
    const resolved = (0, spawn_resolution_1.resolveSpawn)(spec, process.platform);
    return (0, native_process_spawn_1.spawnNativeProcess)(resolved.file, resolved.args, resolved.options, selection?.program === resolved.file ? selection : undefined, (0, spawn_observer_1.hasSpawnObserver)() ? spawn_observer_1.notifySpawnObserver : undefined);
}
// Main installs this; daemon, relay, and CLI cannot depend on main code.
let defaultLauncher = null;
/** runProcess uses it for specs without their own launch; returning null spawns on this thread. */
function setDefaultProcessLauncher(next) {
    defaultLauncher = next;
}
function launchWithDefaultProcessLauncher(spec, outputCapture = 'head') {
    return spec.launch
        ? spec.launch(spec, outputCapture)
        : (defaultLauncher?.(spec, outputCapture) ?? null);
}
/** Best-effort root termination; tree termination is handled separately. */
function terminateChild(child, signal) {
    try {
        child.kill(signal);
    }
    catch {
        /* already gone */
    }
}
//# sourceMappingURL=spawn-process.js.map