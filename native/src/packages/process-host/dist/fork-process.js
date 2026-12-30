"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.forkProcess = forkProcess;
// All host process creation goes through this package; callers cannot import child_process directly.
const node_child_process_1 = require("node:child_process");
function forkProcess(spec) {
    const options = {
        cwd: spec.cwd,
        env: spec.env,
        detached: spec.detached,
        stdio: spec.stdio,
        // Node treats an explicit undefined execPath differently from an absent key.
        ...(spec.execPath ? { execPath: spec.execPath } : {}),
        ...(spec.execArgv ? { execArgv: [...spec.execArgv] } : {}),
        ...(spec.serialization ? { serialization: spec.serialization } : {})
    };
    // Node forwards this undocumented fork option to spawn, preventing console flashes on Windows.
    return (0, node_child_process_1.fork)(spec.modulePath, [...(spec.args ?? [])], Object.assign({}, options, { windowsHide: true }));
}
//# sourceMappingURL=fork-process.js.map