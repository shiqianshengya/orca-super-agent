"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isBareWindowsExecutable = isBareWindowsExecutable;
exports.resolveWindowsPathExecutable = resolveWindowsPathExecutable;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const windows_system_binary_1 = require("./windows-system-binary");
// Match libuv uv__search_path: only native .com/.exe binaries (never .bat/.cmd, which Node rejects without a shell).
const LIBUV_WINDOWS_EXTENSIONS = ['.com', '.exe'];
// cmd.exe runs these and also searches cwd first, so an explicit bare shim name resolves by its exact name.
const CMD_SHIM_EXTENSIONS = ['.cmd', '.bat'];
const CACHE_LIMIT = 256;
const executableCache = new Map();
function firstEnvKey(env, name) {
    const lower = name.toLowerCase();
    return Object.keys(env).find((key) => key.toLowerCase() === lower && env[key] !== undefined);
}
function defaultIsFile(filePath) {
    try {
        return (0, node_fs_1.statSync)(filePath).isFile();
    }
    catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return false;
        }
        // Store app aliases (WindowsApps\python.exe, winget.exe) are reparse points libuv launches but stat cannot follow.
        try {
            return !(0, node_fs_1.lstatSync)(filePath).isDirectory();
        }
        catch {
            return false;
        }
    }
}
function isBareWindowsExecutable(program) {
    return (program.length > 0 &&
        !program.includes('/') &&
        !program.includes('\\') &&
        !program.includes(':') &&
        !program.includes('\0'));
}
function candidateNames(program) {
    const lower = program.toLowerCase();
    if ([...LIBUV_WINDOWS_EXTENSIONS, ...CMD_SHIM_EXTENSIONS].some((ext) => lower.endsWith(ext))) {
        return [program];
    }
    return LIBUV_WINDOWS_EXTENSIONS.map((ext) => `${program}${ext}`);
}
function probeWindowsPath(program, pathValue, env, isFile) {
    const names = candidateNames(program);
    for (const rawEntry of pathValue.split(';')) {
        const trimmed = rawEntry.trim().replace(/^"(.*)"$/, '$1');
        // Skip empty and relative PATH entries (e.g. '.') so cwd is never searched.
        if (!trimmed || !node_path_1.win32.isAbsolute(trimmed)) {
            continue;
        }
        for (const name of names) {
            const candidate = node_path_1.win32.join(trimmed, name);
            if (isFile(candidate)) {
                return candidate;
            }
        }
    }
    for (const name of names) {
        const candidate = (0, windows_system_binary_1.windowsSystem32Binary)(name, env);
        if (isFile(candidate)) {
            return candidate;
        }
    }
    return null;
}
/**
 * Resolve a bare Windows executable strictly from absolute PATH entries and System32.
 * Never returns a bare name on win32: libuv searches cwd before PATH for bare names,
 * which would execute a repository-planted git.exe / git.com.
 */
function resolveWindowsPathExecutable(program, env = process.env, platform = process.platform, isFile = defaultIsFile) {
    if (platform !== 'win32' || !isBareWindowsExecutable(program)) {
        return program;
    }
    const pathKey = firstEnvKey(env, 'PATH');
    const fallbackPathKey = pathKey ? undefined : firstEnvKey(process.env, 'PATH');
    const pathValue = (pathKey ? env[pathKey] : fallbackPathKey ? process.env[fallbackPathKey] : undefined) ?? '';
    const systemRootKey = firstEnvKey(env, 'SystemRoot') ?? firstEnvKey(env, 'windir');
    const systemRootValue = (systemRootKey ? env[systemRootKey] : undefined) ?? '';
    const useCache = isFile === defaultIsFile;
    const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRootValue}` : '';
    if (useCache) {
        const cached = executableCache.get(cacheKey);
        if (cached !== undefined) {
            if (isFile(cached)) {
                return cached;
            }
            executableCache.delete(cacheKey);
        }
    }
    const resolved = probeWindowsPath(program, pathValue, env, isFile);
    // Cache positive hits only so newly installed CLIs in an existing PATH dir are picked up immediately.
    if (useCache && resolved !== null) {
        if (executableCache.size >= CACHE_LIMIT) {
            executableCache.clear();
        }
        executableCache.set(cacheKey, resolved);
    }
    // Absent from PATH/System32: return a non-bare path so libuv fails with ENOENT instead of searching cwd.
    return resolved ?? (0, windows_system_binary_1.windowsSystem32Binary)(program, env);
}
//# sourceMappingURL=windows-path-executable.js.map