"use strict";
// Main installs its Chromium kill guard here; daemon, relay, and CLI cannot import main code.
Object.defineProperty(exports, "__esModule", { value: true });
exports.setProcessTreeKillGate = setProcessTreeKillGate;
exports.admitProcessTreeKill = admitProcessTreeKill;
let gate = null;
function setProcessTreeKillGate(next) {
    gate = next;
}
function admitProcessTreeKill(kill) {
    try {
        return gate?.(kill) ?? true;
    }
    catch {
        // Diagnostics must never turn a successful termination into a failed one.
        return true;
    }
}
//# sourceMappingURL=process-tree-kill-gate.js.map