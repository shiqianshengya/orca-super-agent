"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.windowsPowerShellPath = windowsPowerShellPath;
exports.windowsSystem32Binary = windowsSystem32Binary;
// Use Windows separators even when planning commands or testing from a POSIX host.
const node_path_1 = require("node:path");
// Absolute system paths avoid stripped or shadowed Electron PATH entries.
function systemRoot(env = process.env) {
    return env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows';
}
function windowsPowerShellPath(env = process.env) {
    return node_path_1.win32.join(systemRoot(env), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
function windowsSystem32Binary(fileName, env = process.env) {
    return node_path_1.win32.join(systemRoot(env), 'System32', fileName);
}
//# sourceMappingURL=windows-system-binary.js.map