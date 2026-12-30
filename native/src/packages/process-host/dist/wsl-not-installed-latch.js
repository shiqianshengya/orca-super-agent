"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WSL_NOT_INSTALLED_CODE = void 0;
exports.latchWslNotInstalled = latchWslNotInstalled;
exports.isWslNotInstalledLatched = isWslNotInstalledLatched;
exports.assertWslNotLatchedAbsent = assertWslNotLatchedAbsent;
// Windows 11's inbox wsl.exe stub opens the WSL installer and a UAC prompt on every call.
// Once a service query proves WSL is absent, no wsl.exe call may run for the rest of the process.
exports.WSL_NOT_INSTALLED_CODE = 'ENOENT';
let wslNotInstalled = false;
function isWslProgram(program) {
    const base = program.slice(Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\')) + 1);
    const lower = base.toLowerCase();
    return lower === 'wsl' || lower === 'wsl.exe';
}
function latchWslNotInstalled() {
    wslNotInstalled = true;
}
function isWslNotInstalledLatched() {
    return wslNotInstalled;
}
/** Throw an ENOENT before a wsl.exe spawn on a host known to have no WSL install. */
function assertWslNotLatchedAbsent(program) {
    if (wslNotInstalled && isWslProgram(program)) {
        throw Object.assign(new Error('wsl.exe not spawned: WSL is not installed'), {
            code: exports.WSL_NOT_INSTALLED_CODE
        });
    }
}
//# sourceMappingURL=wsl-not-installed-latch.js.map