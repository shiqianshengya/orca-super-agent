"use strict";

// native/src/packages/process-host/src/windows-command-line.ts
function quoteWindows(value, escapePercent) {
  if (!(escapePercent ? /[\\"%]/ : /[\\"]/).test(value)) {
    return `"${value}"`;
  }
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    if (char === '"') {
      quoted += `${"\\".repeat(backslashes * 2)}""`;
      backslashes = 0;
      continue;
    }
    if (escapePercent && char === "%") {
      quoted += `${"\\".repeat(backslashes * 2)}"^%"`;
      backslashes = 0;
      continue;
    }
    quoted += `${"\\".repeat(backslashes)}${char}`;
    backslashes = 0;
  }
  return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}
function quoteWindowsArgumentLikeLibuv(value) {
  if (value === "") {
    return '""';
  }
  if (!/[ \t"]/.test(value)) {
    return value;
  }
  if (!/["\\]/.test(value)) {
    return `"${value}"`;
  }
  let quoted = '"';
  let backslashes = 0;
  for (const char of value) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    quoted += char === '"' ? `${"\\".repeat(backslashes * 2 + 1)}"` : `${"\\".repeat(backslashes)}${char}`;
    backslashes = 0;
  }
  return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}
var CMD_ACTIVE_OR_NON_ASCII = /[^!-~]|[&|<>^%!(),;=]/;
function quoteWindowsCmdArgument(value) {
  const quotes = value.split('"').length - 1;
  if (quotes > 0 && quotes % 2 === 0 && !CMD_ACTIVE_OR_NON_ASCII.test(value)) {
    return quoteWindowsArgumentLikeLibuv(value);
  }
  return quoteWindows(value, true);
}
var WindowsCmdLineBreakError = class extends Error {
  constructor() {
    super("cmd.exe cannot receive an argument containing a line break");
    this.name = "WindowsCmdLineBreakError";
  }
};
function validateWindowsCmdArguments(values) {
  for (const value of values) {
    if (/[\r\n]/.test(value)) {
      throw new WindowsCmdLineBreakError();
    }
  }
}
function buildWindowsCmdShimCommandLine(program, args) {
  validateWindowsCmdArguments([program, ...args]);
  const inner = [program, ...args].map(quoteWindowsCmdArgument).join(" ");
  return `/d /v:off /s /c "${inner}"`;
}
var CMD_INTERPRETED_EXTENSIONS = [".cmd", ".bat"];
function isCmdInterpretedProgram(program) {
  const lower = program.toLowerCase();
  return CMD_INTERPRETED_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

// native/src/packages/process-host/src/windows-cmd-shim-resolution.ts
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var DISABLE_FLAG = "ORCA_DISABLE_CMD_SHIM_RESOLUTION";
var MAX_SHIM_BYTES = 64 * 1024;
var DP0 = String.raw`(?:%~dp0|%dp0%)\\?`;
var DP0_NODE_EXE = `"${DP0}node\\.exe"`;
var dp0Path = (group) => `"${DP0}(?<${group}>[^"\\r\\n]+)"`;
var ECHO_OFF = String.raw`@echo off\n`;
var FIND_DP0 = String.raw`GOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n`;
var NODE_PATH_BLOCK = String.raw`(?:@IF NOT DEFINED NODE_PATH \(\n@SET "NODE_PATH=(?<nodePath>[^"\r\n]*)"\n\) ELSE \(\n@SET "NODE_PATH=(?<nodePathElse>[^"\r\n]*)"\n\)\n)?`;
var PATHEXT_STRIP = String.raw`SET PATHEXT=%PATHEXT:;\.JS;=;%`;
var NPM_PROG_NODE_SHIM = new RegExp(
  String.raw`^${ECHO_OFF}${FIND_DP0}IF EXIST ${DP0_NODE_EXE} \(\nSET "_prog=${DP0}node\.exe"\n\) ELSE \(\nSET "_prog=node"\n${PATHEXT_STRIP}\n\)\nendLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +${dp0Path("script")} +%\*$`,
  "i"
);
var BRANCHED_NODE_SHIM = new RegExp(
  String.raw`^(?:@SETLOCAL\n)?${NODE_PATH_BLOCK}@?IF EXIST ${DP0_NODE_EXE} \(\n${DP0_NODE_EXE} +${dp0Path("script")} +%\*\n\) ELSE \(\n(?:@?SETLOCAL\n)?@?${PATHEXT_STRIP}\nnode +${dp0Path("scriptElse")} +%\*\n\)$`,
  "i"
);
var NPM_DIRECT_SHIM = new RegExp(
  String.raw`^${ECHO_OFF}(?:${FIND_DP0})?${dp0Path("target")} +%\*$`,
  "i"
);
var PNPM_DIRECT_SHIM = new RegExp(String.raw`^(?:@SETLOCAL\n)?@?${dp0Path("target")} +%\*$`, "i");
var UNSAFE_SHIM_PATH = /[%^&|<>":\r\n]/;
var DIRECT_TARGET_EXTENSIONS = [".exe", ".com"];
function isPlainRelativePath(spelled) {
  return !UNSAFE_SHIM_PATH.test(spelled) && !import_node_path.win32.isAbsolute(spelled);
}
function canonicalize(contents) {
  return contents.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0).join("\n");
}
function parseWindowsCmdShim(contents) {
  const canonical = canonicalize(contents);
  const prog = NPM_PROG_NODE_SHIM.exec(canonical)?.groups;
  if (prog?.script) {
    return isPlainRelativePath(prog.script) ? { kind: "node", script: prog.script } : null;
  }
  const branched = BRANCHED_NODE_SHIM.exec(canonical)?.groups;
  if (branched?.script) {
    if (branched.script !== branched.scriptElse || !isPlainRelativePath(branched.script)) {
      return null;
    }
    const nodePath = branched.nodePath;
    if (nodePath === void 0) {
      return { kind: "node", script: branched.script };
    }
    if (nodePath.includes("%") || branched.nodePathElse !== `${nodePath};%NODE_PATH%`) {
      return null;
    }
    return { kind: "node", script: branched.script, nodePathPrefix: nodePath };
  }
  for (const pattern of [NPM_DIRECT_SHIM, PNPM_DIRECT_SHIM]) {
    const target = pattern.exec(canonical)?.groups?.target;
    if (target) {
      return isPlainRelativePath(target) ? { kind: "direct", target } : null;
    }
  }
  return null;
}
var parseCache = /* @__PURE__ */ new Map();
var PARSE_CACHE_LIMIT = 256;
var nodeCache = /* @__PURE__ */ new Map();
var NODE_CACHE_LIMIT = 256;
function statFile(path) {
  try {
    const stats = (0, import_node_fs.statSync)(path);
    return stats.isFile() ? stats : null;
  } catch {
    return null;
  }
}
function readParsedShim(program) {
  const stats = statFile(program);
  if (!stats || stats.size > MAX_SHIM_BYTES) {
    return null;
  }
  const cached = parseCache.get(program);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.parsed;
  }
  let contents;
  try {
    contents = (0, import_node_fs.readFileSync)(program, "utf8");
  } catch {
    return null;
  }
  const parsed = parseWindowsCmdShim(contents);
  if (parseCache.size >= PARSE_CACHE_LIMIT) {
    parseCache.clear();
  }
  parseCache.set(program, { mtimeMs: stats.mtimeMs, size: stats.size, parsed });
  return parsed;
}
function firstEnvKey(env, name) {
  const lower = name.toLowerCase();
  return Object.keys(env).find((key) => key.toLowerCase() === lower && env[key] !== void 0);
}
var DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";
function resolveShimNode(directory, env) {
  const pathKey = firstEnvKey(env, "PATH");
  const pathValue = (pathKey ? env[pathKey] : void 0) ?? "";
  const pathExtKey = firstEnvKey(env, "PATHEXT");
  const pathExtValue = (pathExtKey ? env[pathExtKey] : void 0) || DEFAULT_PATHEXT;
  const key = `${directory}
${pathValue}
${pathExtValue}`;
  const cached = nodeCache.get(key);
  if (cached !== void 0 && (cached === null || statFile(cached))) {
    return cached;
  }
  const resolved = probeShimNode(directory, pathValue, pathExtValue);
  if (nodeCache.size >= NODE_CACHE_LIMIT) {
    nodeCache.clear();
  }
  nodeCache.set(key, resolved);
  return resolved;
}
function probeShimNode(directory, pathValue, pathExtValue) {
  const sibling = import_node_path.win32.join(directory, "node.exe");
  if (statFile(sibling)) {
    return sibling;
  }
  const extensions = pathExtValue.split(";").map((extension) => extension.trim().toLowerCase()).filter((extension) => extension.startsWith("."));
  for (const entry of pathValue.split(";")) {
    const trimmed = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed || !import_node_path.win32.isAbsolute(trimmed)) {
      continue;
    }
    for (const extension of extensions) {
      const candidate = import_node_path.win32.join(trimmed, `node${extension}`);
      if (!statFile(candidate)) {
        continue;
      }
      return extension === ".exe" ? candidate : null;
    }
  }
  return null;
}
function withNodePath(env, prefix) {
  const key = firstEnvKey(env, "NODE_PATH") ?? "NODE_PATH";
  const existing = env[key];
  return { ...env, [key]: existing ? `${prefix};${existing}` : prefix };
}
function resolveWindowsCmdShim(program, env) {
  const disableKey = firstEnvKey(env, DISABLE_FLAG);
  if (disableKey && env[disableKey]) {
    return null;
  }
  if (!import_node_path.win32.isAbsolute(program)) {
    return null;
  }
  const parsed = readParsedShim(program);
  if (!parsed) {
    return null;
  }
  const directory = import_node_path.win32.dirname(program);
  if (parsed.kind === "direct") {
    const target = import_node_path.win32.resolve(directory, parsed.target);
    const lower = target.toLowerCase();
    if (!DIRECT_TARGET_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
      return null;
    }
    return statFile(target) ? { program: target, prefixArgs: [] } : null;
  }
  const script = import_node_path.win32.resolve(directory, parsed.script);
  if (!statFile(script)) {
    return null;
  }
  const node = resolveShimNode(directory, env);
  if (!node) {
    return null;
  }
  return {
    program: node,
    prefixArgs: [script],
    ...parsed.nodePathPrefix ? { env: withNodePath(env, parsed.nodePathPrefix) } : {}
  };
}

// native/src/packages/process-host/src/windows-path-executable.ts
var import_node_fs2 = require("node:fs");
var import_node_path3 = require("node:path");

// native/src/packages/process-host/src/windows-system-binary.ts
var import_node_path2 = require("node:path");
function systemRoot(env = process.env) {
  return env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? "C:\\Windows";
}
function windowsPowerShellPath(env = process.env) {
  return import_node_path2.win32.join(systemRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
function windowsSystem32Binary(fileName, env = process.env) {
  return import_node_path2.win32.join(systemRoot(env), "System32", fileName);
}

// native/src/packages/process-host/src/windows-path-executable.ts
var LIBUV_WINDOWS_EXTENSIONS = [".com", ".exe"];
var CMD_SHIM_EXTENSIONS = [".cmd", ".bat"];
var CACHE_LIMIT = 256;
var executableCache = /* @__PURE__ */ new Map();
function firstEnvKey2(env, name) {
  const lower = name.toLowerCase();
  return Object.keys(env).find((key) => key.toLowerCase() === lower && env[key] !== void 0);
}
function defaultIsFile(filePath) {
  try {
    return (0, import_node_fs2.statSync)(filePath).isFile();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : void 0;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return false;
    }
    try {
      return !(0, import_node_fs2.lstatSync)(filePath).isDirectory();
    } catch {
      return false;
    }
  }
}
function isBareWindowsExecutable(program) {
  return program.length > 0 && !program.includes("/") && !program.includes("\\") && !program.includes(":") && !program.includes("\0");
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
  for (const rawEntry of pathValue.split(";")) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed || !import_node_path3.win32.isAbsolute(trimmed)) {
      continue;
    }
    for (const name of names) {
      const candidate = import_node_path3.win32.join(trimmed, name);
      if (isFile(candidate)) {
        return candidate;
      }
    }
  }
  for (const name of names) {
    const candidate = windowsSystem32Binary(name, env);
    if (isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}
function resolveWindowsPathExecutable(program, env = process.env, platform = process.platform, isFile = defaultIsFile) {
  if (platform !== "win32" || !isBareWindowsExecutable(program)) {
    return program;
  }
  const pathKey = firstEnvKey2(env, "PATH");
  const fallbackPathKey = pathKey ? void 0 : firstEnvKey2(process.env, "PATH");
  const pathValue = (pathKey ? env[pathKey] : fallbackPathKey ? process.env[fallbackPathKey] : void 0) ?? "";
  const systemRootKey = firstEnvKey2(env, "SystemRoot") ?? firstEnvKey2(env, "windir");
  const systemRootValue = (systemRootKey ? env[systemRootKey] : void 0) ?? "";
  const useCache = isFile === defaultIsFile;
  const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRootValue}` : "";
  if (useCache) {
    const cached = executableCache.get(cacheKey);
    if (cached !== void 0) {
      if (isFile(cached)) {
        return cached;
      }
      executableCache.delete(cacheKey);
    }
  }
  const resolved = probeWindowsPath(program, pathValue, env, isFile);
  if (useCache && resolved !== null) {
    if (executableCache.size >= CACHE_LIMIT) {
      executableCache.clear();
    }
    executableCache.set(cacheKey, resolved);
  }
  return resolved ?? windowsSystem32Binary(program, env);
}

// native/src/packages/process-host/src/wsl-distro-allowlist.ts
var WSL_DISTRO_ALLOWLIST_ENV = "ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST";
var WSL_DISTRO_NOT_ALLOWLISTED_CODE = "ORCA_WSL_DISTRO_NOT_ALLOWLISTED";
var EXEMPT_FLAGS = /* @__PURE__ */ new Set([
  "-l",
  "--list",
  "-v",
  "--verbose",
  "-q",
  "--quiet",
  "--running",
  "--all",
  "-o",
  "--online",
  "--status",
  "--version",
  "--help"
]);
var DISTRO_FLAGS = /* @__PURE__ */ new Set([
  "-d",
  "--distribution",
  "--distribution-id",
  "-t",
  "--terminate",
  "--unregister"
]);
var VALUE_FLAGS = /* @__PURE__ */ new Set(["-u", "--user", "--cd", "--shell-type"]);
var COMMAND_START = /* @__PURE__ */ new Set(["--exec", "-e", "--"]);
var DISTRO_NAME = /^[A-Za-z0-9._-]+$/;
var parsedFor;
var parsedAllowlist = null;
var warnedMalformed = false;
function parseWslDistroAllowlist(value) {
  const names = value.split(",").map((name) => name.trim());
  if (names.some((name) => !DISTRO_NAME.test(name))) {
    return null;
  }
  return new Set(names.map((name) => name.toLowerCase()));
}
function isWslProgram(program) {
  const base = program.slice(Math.max(program.lastIndexOf("/"), program.lastIndexOf("\\")) + 1);
  const lower = base.toLowerCase();
  return lower === "wsl" || lower === "wsl.exe";
}
function refusalReason(args, allowlist) {
  const targets = [];
  let exemptOnly = true;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (COMMAND_START.has(arg) || !arg.startsWith("-")) {
      exemptOnly = false;
      break;
    }
    if (DISTRO_FLAGS.has(arg)) {
      exemptOnly = false;
      const name = args[index + 1];
      targets.push(arg === "--distribution-id" ? "" : name ?? "");
      index++;
      continue;
    }
    if (arg === "--shutdown") {
      return "wsl --shutdown stops every distro";
    }
    if (VALUE_FLAGS.has(arg)) {
      index++;
    }
    if (!EXEMPT_FLAGS.has(arg)) {
      exemptOnly = false;
    }
  }
  if (exemptOnly) {
    return null;
  }
  if (allowlist === null) {
    return `${WSL_DISTRO_ALLOWLIST_ENV} is malformed, so no distro is allowed`;
  }
  if (targets.length === 0) {
    return "the call does not name a distro";
  }
  const refused = targets.find((name) => !allowlist.has(name.toLowerCase()));
  return refused === void 0 ? null : `distro "${refused}" is not on the allowlist`;
}
function readAllowlist(value) {
  if (parsedFor !== value) {
    parsedFor = value;
    parsedAllowlist = parseWslDistroAllowlist(value);
    if (parsedAllowlist === null && !warnedMalformed) {
      warnedMalformed = true;
      console.warn(
        `[process-host] ${WSL_DISTRO_ALLOWLIST_ENV} is malformed; refusing every WSL distro exec`
      );
    }
  }
  return parsedAllowlist;
}
function assertWslDistroAllowed(program, args) {
  const value = process.env[WSL_DISTRO_ALLOWLIST_ENV];
  if (value === void 0) {
    return;
  }
  if (!isWslProgram(program)) {
    return;
  }
  const argv = typeof args === "string" ? args.split(/\s+/).filter(Boolean) : args;
  const reason = refusalReason(argv, readAllowlist(value));
  if (reason !== null) {
    throw Object.assign(new Error(`WSL exec refused: ${reason}`), {
      code: WSL_DISTRO_NOT_ALLOWLISTED_CODE
    });
  }
}

// native/src/packages/process-host/src/wsl-not-installed-latch.ts
var WSL_NOT_INSTALLED_CODE = "ENOENT";
var wslNotInstalled = false;
function isWslProgram2(program) {
  const base = program.slice(Math.max(program.lastIndexOf("/"), program.lastIndexOf("\\")) + 1);
  const lower = base.toLowerCase();
  return lower === "wsl" || lower === "wsl.exe";
}
function assertWslNotLatchedAbsent(program) {
  if (wslNotInstalled && isWslProgram2(program)) {
    throw Object.assign(new Error("wsl.exe not spawned: WSL is not installed"), {
      code: WSL_NOT_INSTALLED_CODE
    });
  }
}

// native/src/packages/process-host/src/spawn-resolution.ts
function resolveSpawn(spec, platform) {
  const args = spec.args ?? [];
  assertWslNotLatchedAbsent(spec.program);
  assertWslDistroAllowed(spec.program, args);
  const base = {
    cwd: spec.cwd,
    env: spec.env,
    stdio: spec.stdio ?? ["pipe", "pipe", "pipe"],
    serialization: spec.serialization,
    // GUI-subsystem parents otherwise spawn visible consoles that steal foreground input.
    windowsHide: true,
    detached: spec.detached,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    // shell:true loses argument escaping and disables windowsHide.
    shell: false,
    ...spec.terminationBarrier && platform !== "win32" ? { detached: true } : {}
  };
  const program = resolveWindowsPathExecutable(spec.program, spec.env ?? process.env, platform);
  if (platform !== "win32" || !isCmdInterpretedProgram(program)) {
    return { file: program, args, options: base };
  }
  const shim = resolveWindowsCmdShim(program, spec.env ?? process.env);
  if (shim) {
    return {
      file: shim.program,
      args: [...shim.prefixArgs, ...args],
      options: {
        ...base,
        ...shim.env ? { env: shim.env } : {},
        // Node must quote argv normally after replacing the caller-owned cmd line.
        windowsVerbatimArguments: void 0
      }
    };
  }
  const comSpec = spec.env?.ComSpec ?? process.env.ComSpec ?? "cmd.exe";
  return {
    file: comSpec,
    args: [buildWindowsCmdShimCommandLine(program, args)],
    options: { ...base, windowsVerbatimArguments: true }
  };
}

// native/src/packages/process-host/src/spawn-observer.ts
var import_node_fs3 = require("node:fs");
var observer = null;
var E2E_SPAWN_LOG_ENV = "ORCA_E2E_SPAWN_LOG";
var E2E_USER_DATA_DIR_ENV = "ORCA_E2E_USER_DATA_DIR";
function e2eSpawnLog() {
  return process.env[E2E_USER_DATA_DIR_ENV] && process.env[E2E_SPAWN_LOG_ENV] || void 0;
}
function notifySpawnObserver(command, args, blockMs) {
  observer?.(command, args, blockMs);
  const log = e2eSpawnLog();
  if (log) {
    try {
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 60;
      const raw = new Error("spawn-log caller").stack ?? "";
      Error.stackTraceLimit = limit;
      const stack = raw.split("\n").slice(2).map((line) => line.trim()).filter((line) => !/\((node:|<anonymous>)|^at (new Promise|process\.)/.test(line)).slice(0, 30);
      (0, import_node_fs3.appendFileSync)(log, `${JSON.stringify({ file: command, args, at: Date.now(), stack })}
`);
    } catch {
    }
  }
}
function hasSpawnObserver() {
  return observer !== null || e2eSpawnLog() !== void 0;
}

// native/src/packages/process-host/src/native-process-spawn.ts
var import_node_child_process = require("node:child_process");
var import_node_os = require("node:os");

// native/src/packages/process-host/src/native-executable-resolution.ts
var import_node_fs4 = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_path4 = require("node:path");
var NATIVE_LOOKUP = /* @__PURE__ */ Symbol("native lookup required");
function stamp(stats) {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(":");
}
function statFailure(error) {
  return error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR") ? null : NATIVE_LOOKUP;
}
function probeSync(file) {
  let stats;
  try {
    stats = (0, import_node_fs4.statSync)(file);
  } catch (error) {
    return statFailure(error);
  }
  if (!stats.isFile()) {
    return NATIVE_LOOKUP;
  }
  try {
    (0, import_node_fs4.accessSync)(file, import_node_fs4.constants.X_OK);
    return stamp(stats);
  } catch {
    return NATIVE_LOOKUP;
  }
}
async function probeAsync(file) {
  let stats;
  try {
    stats = await (0, import_promises.stat)(file);
  } catch (error) {
    return statFailure(error);
  }
  if (!stats.isFile()) {
    return NATIVE_LOOKUP;
  }
  try {
    await (0, import_promises.access)(file, import_node_fs4.constants.X_OK);
    return stamp(stats);
  } catch {
    return NATIVE_LOOKUP;
  }
}
var NativeExecutableResolver = class {
  constructor(platform = process.platform, now = () => performance.now()) {
    this.platform = platform;
    this.now = now;
  }
  platform;
  now;
  entries = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  key(program, env) {
    const path = env.PATH;
    return this.platform === "darwin" && program.length > 0 && !program.includes("/") && !program.includes("\0") && typeof path === "string" && path.length > 0 && path.split(":").every((entry) => import_node_path4.posix.isAbsolute(entry)) ? JSON.stringify([program, path]) : null;
  }
  store(key, entry) {
    if (!this.entries.has(key) && this.entries.size >= 512) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== void 0) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, entry);
  }
  *lookup(program, path, key) {
    const native = { program, file: program };
    if (key === null) {
      return native;
    }
    let previous = this.entries.get(key);
    if (previous && previous.expiresAt <= this.now()) {
      this.entries.delete(key);
      previous = void 0;
    }
    if (previous?.file === null) {
      return native;
    }
    if (previous?.file) {
      const validated = yield previous.file;
      if (this.entries.get(key) !== previous || previous.file === null) {
        return native;
      }
      if (validated === previous.stamp) {
        return { program, file: previous.file, key, entry: previous };
      }
      this.entries.delete(key);
      previous = void 0;
    }
    for (const directory of path.split(":")) {
      const file = `${directory}/${program}`;
      const found = yield file;
      if (found === NATIVE_LOOKUP) {
        return native;
      }
      if (found !== null) {
        if (this.entries.get(key) !== previous) {
          return native;
        }
        const entry = { file, stamp: found, expiresAt: this.now() + 3e4 };
        this.store(key, entry);
        return { program, file, key, entry };
      }
    }
    if (this.entries.get(key) === previous) {
      this.entries.delete(key);
    }
    return native;
  }
  resolve(program, env = process.env) {
    const walk = this.lookup(program, env.PATH, this.key(program, env));
    let step = walk.next();
    while (!step.done) {
      step = walk.next(probeSync(step.value));
    }
    return step.value;
  }
  resolveAsync(program, env = process.env) {
    const key = this.key(program, env);
    const path = env.PATH;
    if (key !== null) {
      const pending = this.pending.get(key);
      if (pending) {
        return pending;
      }
    }
    const lookup = async () => {
      const walk = this.lookup(program, path, key);
      let step = walk.next();
      while (!step.done) {
        step = walk.next(await probeAsync(step.value));
      }
      return step.value;
    };
    const result = lookup();
    if (key !== null) {
      if (this.pending.size >= 512) {
        const oldest = this.pending.keys().next().value;
        if (oldest !== void 0) {
          this.pending.delete(oldest);
        }
      }
      this.pending.set(key, result);
      const cleanup = () => {
        if (this.pending.get(key) === result) {
          this.pending.delete(key);
        }
      };
      void result.then(cleanup, cleanup);
    }
    return result;
  }
  file(selection, env = process.env) {
    const { key, entry } = selection;
    return key && entry && (key !== JSON.stringify([selection.program, env.PATH]) || entry.expiresAt <= this.now() || this.entries.get(key) !== entry || entry.file === null) ? selection.program : selection.file;
  }
  nativeFallbackStarted(selection) {
    if (selection.key && this.entries.get(selection.key) === selection.entry && selection.entry) {
      selection.entry.file = null;
    }
  }
};
var nativeExecutableResolver = new NativeExecutableResolver();

// native/src/packages/process-host/src/native-process-spawn.ts
function eligible(options) {
  const stdio = options.stdio;
  return !options.shell && options.uid === void 0 && options.gid === void 0 && (stdio === void 0 || typeof stdio === "string" || stdio.every(
    (value) => value == null || typeof value === "number" || value === "pipe" || value === "ignore" || value === "inherit" || value === "overlapped"
  ));
}
function spawnFailure(error) {
  return error instanceof Error && "syscall" in error && typeof error.syscall === "string" && /^spawn(?:Sync)?(?: |$)/.test(error.syscall);
}
var CHROMIUM_UI_THREAD_NICE = -8;
function dropInheritedNiceBoost(pid) {
  if (process.platform !== "linux" || !pid) {
    return;
  }
  try {
    if ((0, import_node_os.getPriority)(pid) === CHROMIUM_UI_THREAD_NICE) {
      (0, import_node_os.setPriority)(pid, import_node_os.constants.priority.PRIORITY_NORMAL);
    }
  } catch {
  }
}
function spawnNativeProcess(program, args, options, selection, observe) {
  let startedAt = performance.now();
  const safeProgram = options.shell ? program : resolveWindowsPathExecutable(program, options.env);
  const selected = eligible(options) && options.timeout === void 0 && options.signal === void 0 ? selection ?? nativeExecutableResolver.resolve(safeProgram, options.env) : { program: safeProgram, file: safeProgram };
  const file = nativeExecutableResolver.file(selected, options.env);
  const launch = (binary) => {
    try {
      const child2 = (0, import_node_child_process.spawn)(binary, [...args], {
        ...options,
        ...binary !== safeProgram ? { argv0: options.argv0 || safeProgram } : {}
      });
      dropInheritedNiceBoost(child2.pid);
      return child2;
    } finally {
      observe?.(binary, args, performance.now() - startedAt);
      startedAt = performance.now();
    }
  };
  let child;
  try {
    child = launch(file);
  } catch (error) {
    if (file === safeProgram || !spawnFailure(error)) {
      throw error;
    }
    const fallback2 = launch(safeProgram);
    if (fallback2.pid && fallback2.pid > 0) {
      nativeExecutableResolver.nativeFallbackStarted(selected);
    }
    return fallback2;
  }
  if (file === safeProgram || child.pid && child.pid > 0) {
    return child;
  }
  child.on("error", () => {
  });
  const fallback = launch(safeProgram);
  if (fallback.pid && fallback.pid > 0) {
    nativeExecutableResolver.nativeFallbackStarted(selected);
  }
  return fallback;
}

// native/src/packages/process-host/src/spawn-process.ts
function spawnProcess(spec, selection) {
  const resolved = resolveSpawn(spec, process.platform);
  return spawnNativeProcess(
    resolved.file,
    resolved.args,
    resolved.options,
    selection?.program === resolved.file ? selection : void 0,
    hasSpawnObserver() ? notifySpawnObserver : void 0
  );
}

// native/src/packages/process-host/src/process-tree-termination.ts
var MAX_PS_OUTPUT_BYTES = 8 * 1024 * 1024;

// native/src/packages/process-host/src/process-spec.ts
var DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// native/src/main/computer/sidecar-transport/computer-sidecar-diagnostics.ts
var DIAGNOSTIC_KIND = "computer-sidecar-diagnostic";
function reportComputerDiagnostic(message) {
  if (process.send) {
    process.send({ kind: DIAGNOSTIC_KIND, message });
    return;
  }
  logComputerDiagnostic(message);
}
function logComputerDiagnostic(message) {
  console.warn(`[computer-use] ${message}`);
}

// native/src/main/computer/runtime-client-error.ts
var RuntimeClientError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "RuntimeClientError";
    this.code = code;
  }
};

// native/src/main/computer/desktop-script/actions/desktop-script-action.ts
var OBSERVATION_TOOLS = /* @__PURE__ */ new Set(["handshake", "list_apps", "list_windows", "get_app_state"]);
function isReplayableTool(tool, restoreWindow) {
  return OBSERVATION_TOOLS.has(tool) && !(tool === "get_app_state" && restoreWindow === true);
}

// native/src/main/computer/desktop-script/runtime-host/desktop-script-request-queue.ts
var DesktopScriptRequestQueue = class {
  constructor(waitTimeoutMs, onDrained) {
    this.waitTimeoutMs = waitTimeoutMs;
    this.onDrained = onDrained;
  }
  waitTimeoutMs;
  onDrained;
  /** Swallow predecessor failures so they cannot reject later requests. */
  tail = null;
  enqueue(run) {
    const queued = this.tail;
    if (!queued) {
      return this.track(run());
    }
    let expiry = null;
    let waitTimer;
    const waited = new Promise((_resolve, reject) => {
      waitTimer = setTimeout(() => {
        expiry = new RuntimeClientError(
          "action_timeout",
          `desktop provider timed out after ${this.waitTimeoutMs}ms waiting for earlier operations`
        );
        reject(expiry);
      }, this.waitTimeoutMs);
      waitTimer.unref?.();
    });
    const turn = () => {
      clearTimeout(waitTimer);
      return expiry ? Promise.reject(expiry) : run();
    };
    return Promise.race([waited, this.track(queued.then(turn, turn))]);
  }
  track(result) {
    const tail = result.then(
      () => void 0,
      () => void 0
    );
    this.tail = tail;
    void tail.finally(() => {
      if (this.tail !== tail) {
        return;
      }
      this.tail = null;
      this.onDrained();
    });
    return result;
  }
};

// native/src/main/computer/desktop-script/runtime-host/desktop-script-serve-channel.ts
var import_node_string_decoder = require("node:string_decoder");

// native/src/shared/text/owned-utf16-suffix.ts
var COPY_BLOCK_CODE_UNITS = 4 * 1024;
function copyUtf16SuffixToOwnedString(value, suffixCodeUnits) {
  const suffixLength = Math.max(0, Math.min(value.length, suffixCodeUnits));
  const start = value.length - suffixLength;
  const blocks = [];
  const codeUnits = [];
  codeUnits.length = Math.min(COPY_BLOCK_CODE_UNITS, suffixLength);
  for (let offset = start; offset < value.length; offset += COPY_BLOCK_CODE_UNITS) {
    const blockLength = Math.min(COPY_BLOCK_CODE_UNITS, value.length - offset);
    codeUnits.length = blockLength;
    for (let index = 0; index < blockLength; index += 1) {
      codeUnits[index] = value.charCodeAt(offset + index);
    }
    blocks.push(String.fromCharCode(...codeUnits));
  }
  return blocks.join("");
}

// native/src/shared/text/own-retained-string.ts
var MIN_SLICED_STRING_LENGTH = 13;
var SCRATCH_MAX_CODE_UNITS = 4096;
var ROUND_TRIP_PROBE = "\uD800a\uDFFF\0\u6F22";
var copyString = null;
function detectBufferCopier() {
  const buffer = globalThis.Buffer;
  if (typeof buffer?.from !== "function" || typeof buffer?.allocUnsafe !== "function") {
    return null;
  }
  let scratch;
  try {
    scratch = buffer.allocUnsafe(SCRATCH_MAX_CODE_UNITS * 2);
    const probeBytes = ROUND_TRIP_PROBE.length * 2;
    scratch.write(ROUND_TRIP_PROBE, 0, probeBytes, "utf16le");
    if (scratch.toString("utf16le", 0, probeBytes) !== ROUND_TRIP_PROBE || buffer.from(ROUND_TRIP_PROBE, "utf16le").toString("utf16le") !== ROUND_TRIP_PROBE) {
      return null;
    }
  } catch {
    return null;
  }
  return (value) => {
    if (value.length <= SCRATCH_MAX_CODE_UNITS) {
      const bytes = value.length * 2;
      scratch.write(value, 0, bytes, "utf16le");
      return scratch.toString("utf16le", 0, bytes);
    }
    return buffer.from(value, "utf16le").toString("utf16le");
  };
}
function resolveCopyString() {
  if (!copyString) {
    copyString = detectBufferCopier() ?? ((value) => copyUtf16SuffixToOwnedString(value, value.length));
  }
  return copyString;
}
function ownRetainedString(value) {
  if (value.length < MIN_SLICED_STRING_LENGTH) {
    return value;
  }
  return resolveCopyString()(value);
}

// native/src/main/computer/desktop-script/runtime-host/desktop-script-serve-channel.ts
var MAX_RESPONSE_CHARS = 20 * 1024 * 1024;
var MAX_STDERR_CHARS = 4096;
var DesktopScriptServeChannel = class {
  constructor(child, handlers) {
    this.child = child;
    this.handlers = handlers;
    const onStdout = (chunk) => this.readStdout(chunk);
    const onStderr = (chunk) => {
      this.stderrTail = `${this.stderrTail}${chunk.toString()}`.slice(-MAX_STDERR_CHARS);
    };
    const onClose = (code, signal) => this.reportGone(signal ? `signal ${signal}` : `code ${code ?? "unknown"}`);
    const onError = (error) => this.reportGone(error.message);
    child.stdout.on("data", onStdout);
    child.stderr.on("data", onStderr);
    child.once("close", onClose);
    child.once("error", onError);
    child.stdin.on("error", () => {
    });
    this.detach = () => {
      child.stdout.off("data", onStdout);
      child.stderr.off("data", onStderr);
      child.off("close", onClose);
      child.off("error", onError);
      child.on("error", () => {
      });
    };
  }
  child;
  handlers;
  decoder = new import_node_string_decoder.StringDecoder("utf8");
  buffer = "";
  stderrTail = "";
  detach = null;
  closed = false;
  write(payload, onError) {
    if (this.closed) {
      return;
    }
    this.child.stdin.write(payload, (error) => {
      if (error && !this.closed) {
        onError(error);
      }
    });
  }
  stop() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.detach?.();
    this.detach = null;
    this.buffer = "";
    try {
      this.child.stdin.end();
    } catch {
    }
    this.child.kill();
  }
  reportGone(detail) {
    if (this.closed) {
      return;
    }
    const text = [detail, this.stderrTail.trim()].filter(Boolean).join(": ");
    this.closed = true;
    this.detach?.();
    this.detach = null;
    this.handlers.onGone(text);
  }
  readStdout(chunk) {
    if (this.closed) {
      return;
    }
    const decoded = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    const retainedLength = this.buffer.length;
    this.buffer += decoded;
    if (this.buffer.length > MAX_RESPONSE_CHARS) {
      this.buffer = "";
      this.handlers.onOverflow();
      return;
    }
    const firstNewline = decoded.indexOf("\n");
    if (firstNewline === -1) {
      return;
    }
    for (let newline = retainedLength + firstNewline; newline >= 0; ) {
      const end = newline > 0 && this.buffer.charCodeAt(newline - 1) === 13 ? newline - 1 : newline;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) {
        this.handlers.onLine(line);
        if (this.closed) {
          this.buffer = "";
          return;
        }
      }
      newline = this.buffer.indexOf("\n");
    }
    this.buffer = ownRetainedString(this.buffer);
  }
};
function startServeChannel(spec, spawn2, handlers) {
  return new DesktopScriptServeChannel(spawn2(spec), handlers);
}

// native/src/main/computer/desktop-script/runtime-host/windows-powershell-execution-policy.ts
var PREFERRED_WINDOWS_EXECUTION_POLICY = "RemoteSigned";
var FALLBACK_WINDOWS_EXECUTION_POLICY = "Bypass";
var EXECUTION_POLICY_BLOCKED = /\bUnauthorizedAccess\b|\bSecurityError\b|about_Execution_Policies/;
function isExecutionPolicyBlocked(text) {
  return EXECUTION_POLICY_BLOCKED.test(text);
}
function windowsPowerShellRuntimeArgs(scriptPath, policy, scriptArgs = []) {
  return [
    // -NoLogo: a banner on stdout would be read as a malformed response line.
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    policy,
    "-File",
    scriptPath,
    ...scriptArgs
  ];
}

// native/src/main/computer/desktop-script/runtime-host/desktop-script-runtime-availability.ts
var MAX_START_ATTEMPTS = 3;
var START_FAILURE_COOLDOWN_MS = 6e4;
var monotonicNowMs = () => performance.now();
var RuntimeHostAvailability = class {
  constructor(cooldownMs, warn, now = monotonicNowMs) {
    this.cooldownMs = cooldownMs;
    this.warn = warn;
    this.now = now;
  }
  cooldownMs;
  warn;
  now;
  policy = PREFERRED_WINDOWS_EXECUTION_POLICY;
  retryUnderFallbackPolicy = false;
  consecutiveFailures = 0;
  consecutiveSuccesses = 0;
  /** Null, not 0, for "no cooldown": `performance.now()` legitimately returns 0. */
  cooldownStartedAtMs = null;
  /** Revert unproven Bypass: AppLocker/WDAC can resemble policy blocks that Bypass cannot fix. */
  fallbackPolicyUnproven = false;
  get executionPolicy() {
    return this.policy;
  }
  get policyRetryPending() {
    return this.retryUnderFallbackPolicy;
  }
  get atPreferredPolicy() {
    return this.policy === PREFERRED_WINDOWS_EXECUTION_POLICY;
  }
  /** Milliseconds left before the host may try a helper again; 0 when it may. */
  remainingCooldown() {
    if (this.cooldownStartedAtMs === null) {
      return 0;
    }
    return Math.max(0, Math.ceil(this.cooldownMs - (this.now() - this.cooldownStartedAtMs)));
  }
  requestPolicyRetry() {
    this.retryUnderFallbackPolicy = true;
  }
  escalateExecutionPolicy() {
    this.retryUnderFallbackPolicy = false;
    this.policy = FALLBACK_WINDOWS_EXECUTION_POLICY;
    this.fallbackPolicyUnproven = true;
    this.warn(
      `runtime host start blocked at ${PREFERRED_WINDOWS_EXECUTION_POLICY}; trying ${FALLBACK_WINDOWS_EXECUTION_POLICY}`
    );
  }
  confirmExecutionPolicy() {
    this.fallbackPolicyUnproven = false;
  }
  /** Revert to the preferred policy if the fallback never starts a helper. */
  abandonUnprovenFallback() {
    if (!this.fallbackPolicyUnproven) {
      return;
    }
    this.fallbackPolicyUnproven = false;
    this.policy = PREFERRED_WINDOWS_EXECUTION_POLICY;
    this.warn(
      `${FALLBACK_WINDOWS_EXECUTION_POLICY} did not start a helper either, so the execution policy was not the cause; returning to ${PREFERRED_WINDOWS_EXECUTION_POLICY}`
    );
  }
  recordFailure() {
    this.consecutiveSuccesses = 0;
    this.consecutiveFailures++;
  }
  get exhausted() {
    return this.consecutiveFailures >= MAX_START_ATTEMPTS;
  }
  recordSuccess() {
    this.consecutiveSuccesses++;
    this.fallbackPolicyUnproven = false;
    if (this.consecutiveSuccesses >= MAX_START_ATTEMPTS) {
      this.consecutiveFailures = 0;
    }
    if (this.cooldownStartedAtMs === null) {
      return;
    }
    this.cooldownStartedAtMs = null;
    this.warn("runtime host recovered; operations are served by the persistent helper again");
  }
  enterCooldown() {
    this.abandonUnprovenFallback();
    const failures = this.consecutiveFailures;
    this.cooldownStartedAtMs = this.now();
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
    this.warn(
      `runtime host unavailable after ${failures} consecutive failures; falling back to one powershell.exe per operation for ${this.cooldownMs}ms`
    );
  }
  clearCooldown() {
    this.cooldownStartedAtMs = null;
  }
};

// native/src/main/computer/desktop-script/runtime-host/desktop-script-runtime-host.ts
var REQUEST_TIMEOUT_MS = 3e4;
var IDLE_SHUTDOWN_MS = 12e4;
var RUNTIME_HOST_UNAVAILABLE = "runtime_host_unavailable";
function isRuntimeHostUnavailable(error) {
  return error instanceof RuntimeClientError && error.code === RUNTIME_HOST_UNAVAILABLE;
}
var DesktopScriptRuntimeHost = class {
  constructor(scriptPath, options = {}) {
    this.scriptPath = scriptPath;
    this.options = options;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.idleShutdownMs = options.idleShutdownMs ?? IDLE_SHUTDOWN_MS;
    this.queue = new DesktopScriptRequestQueue(this.requestTimeoutMs, () => this.armIdleTimer());
    this.availability = new RuntimeHostAvailability(
      options.cooldownMs ?? START_FAILURE_COOLDOWN_MS,
      (message) => (options.warn ?? reportComputerDiagnostic)(message),
      options.now
    );
  }
  scriptPath;
  options;
  channel = null;
  pending = null;
  idleTimer = null;
  childReady = false;
  childAnswered = false;
  /** Legacy override scripts may omit readiness; require protocol proof before replaying mutations. */
  readyProtocolConfirmed = false;
  disposed = false;
  nextRequestId = 1;
  availability;
  queue;
  requestTimeoutMs;
  idleShutdownMs;
  request(request) {
    return this.queue.enqueue(() => this.send(request));
  }
  dispose() {
    this.disposed = true;
    this.clearIdleTimer();
    this.availability.clearCooldown();
    this.stopChannel();
    this.rejectPending(
      new RuntimeClientError("accessibility_error", "desktop provider runtime host was shut down")
    );
  }
  async send(request) {
    this.clearIdleTimer();
    if (this.disposed) {
      throw this.unavailableError("runtime host was disposed");
    }
    const cooldown = this.availability.remainingCooldown();
    if (cooldown > 0) {
      throw this.unavailableError(`retrying the runtime host in ${cooldown}ms`);
    }
    let lastError;
    for (let attempt = 1; attempt <= MAX_START_ATTEMPTS; attempt++) {
      try {
        const response = await this.sendOnce(request);
        this.availability.recordSuccess();
        return response;
      } catch (error) {
        lastError = error;
        if (this.availability.policyRetryPending) {
          this.availability.escalateExecutionPolicy();
          continue;
        }
        if (isRuntimeHostUnavailable(error)) {
          this.availability.abandonUnprovenFallback();
        }
        if (!isRuntimeHostUnavailable(error) || !this.mayReplay(request)) {
          if (this.availability.exhausted) {
            this.availability.enterCooldown();
          }
          throw error;
        }
        this.availability.warn(
          `runtime host failed to start (attempt ${attempt}/${MAX_START_ATTEMPTS}): ${errorText(error)}`
        );
      }
    }
    this.availability.enterCooldown();
    throw lastError;
  }
  sendOnce(request) {
    let channel;
    try {
      channel = this.ensureChannel();
    } catch (error) {
      this.availability.recordFailure();
      return Promise.reject(this.unavailableError(errorText(error)));
    }
    const id = this.nextRequestId++;
    return new Promise((resolve2, reject) => {
      const timer = setTimeout(() => {
        this.abortChannel(
          new RuntimeClientError(
            "action_timeout",
            `desktop provider timed out after ${this.requestTimeoutMs}ms`
          )
        );
      }, this.requestTimeoutMs);
      timer.unref?.();
      this.pending = { id, resolve: resolve2, reject, timer };
      channel.write(`${JSON.stringify({ ...request, requestId: id })}
`, (error) => {
        if (this.channel !== channel || this.pending?.id !== id) {
          return;
        }
        this.abortChannel(new RuntimeClientError("accessibility_error", error.message));
      });
    });
  }
  ensureChannel() {
    if (this.channel) {
      return this.channel;
    }
    this.childReady = false;
    this.childAnswered = false;
    const channel = startServeChannel(
      {
        program: (this.options.powerShellPath ?? windowsPowerShellPath)(),
        args: windowsPowerShellRuntimeArgs(this.scriptPath, this.availability.executionPolicy, [
          "-Serve"
        ]),
        env: process.env
      },
      this.options.spawn ?? spawnProcess,
      {
        onLine: (line) => this.deliver(line),
        // A replaced channel can still report; that must not fail the live one.
        onGone: (detail) => {
          if (this.channel === channel) {
            this.handleGone(detail);
          }
        },
        onOverflow: () => this.abortChannel(
          new RuntimeClientError(
            "accessibility_error",
            "desktop provider response exceeded the runtime host buffer"
          )
        )
      }
    );
    this.channel = channel;
    return channel;
  }
  /** Replay mutations only after a protocol-confirmed helper fails before announcing readiness. */
  mayReplay(request) {
    if (this.childReady || this.childAnswered) {
      return false;
    }
    return this.readyProtocolConfirmed || isReplayableTool(request.tool, request.restoreWindow);
  }
  deliver(line) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (parsed.ready === true && parsed.requestId === void 0) {
      this.childReady = true;
      this.readyProtocolConfirmed = true;
      this.availability.confirmExecutionPolicy();
      return;
    }
    const pending = this.pending;
    if (!pending || parsed.requestId !== pending.id) {
      const reported = typeof parsed.error === "string" ? `: ${parsed.error}` : "";
      this.abortChannel(
        new RuntimeClientError(
          "accessibility_error",
          `desktop provider response did not match the pending request${reported}`
        )
      );
      return;
    }
    this.childAnswered = true;
    this.pending = null;
    clearTimeout(pending.timer);
    const { requestId: _echoed, ...response } = parsed;
    pending.resolve(response);
  }
  handleGone(detail) {
    const started = this.childReady || this.childAnswered;
    this.channel = null;
    this.availability.recordFailure();
    if (!started && this.availability.atPreferredPolicy && isExecutionPolicyBlocked(detail)) {
      this.availability.requestPolicyRetry();
      this.rejectPending(this.unavailableError(detail));
      return;
    }
    if (!started) {
      this.rejectPending(this.unavailableError(detail));
      return;
    }
    this.rejectPending(
      new RuntimeClientError(
        "accessibility_error",
        `desktop provider runtime host exited: ${detail}`
      )
    );
  }
  /** Count host-detected aborts too: stopping the channel suppresses its exit handler. */
  abortChannel(error) {
    this.stopChannel();
    this.availability.recordFailure();
    this.availability.warn(`runtime host helper stopped: ${error.message}`);
    this.rejectPending(error);
  }
  stopChannel() {
    const channel = this.channel;
    this.channel = null;
    channel?.stop();
  }
  takePending() {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      clearTimeout(pending.timer);
    }
    return pending;
  }
  rejectPending(error) {
    this.takePending()?.reject(error);
  }
  armIdleTimer() {
    this.clearIdleTimer();
    if (!this.channel) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.stopChannel();
    }, this.idleShutdownMs);
    this.idleTimer.unref?.();
  }
  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
  unavailableError(message) {
    return new RuntimeClientError(
      RUNTIME_HOST_UNAVAILABLE,
      `desktop provider runtime host could not start: ${message}`
    );
  }
};
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

// live/agent/handshake.entry.ts
var import_node_fs5 = require("node:fs");
var import_node_crypto = require("node:crypto");
var import_node_path5 = require("node:path");
async function probe() {
  const path = (0, import_node_path5.resolve)(__dirname, "../../../native/native/computer-use-windows/runtime.ps1");
  const hash = (0, import_node_crypto.createHash)("sha256").update((0, import_node_fs5.readFileSync)(path)).digest("hex");
  if (process.platform !== "win32" || hash !== "250ca5c6912b215f4afd2222027390f482cfb2b692f8e4677e5a151b62a681ec")
    throw Error("Unexpected adapter");
  let starts = 0;
  const host = new DesktopScriptRuntimeHost(path, {
    spawn(spec) {
      if (starts++ !== 0 || spec.program !== windowsPowerShellPath({ SystemRoot: "C:\\Windows" }) || JSON.stringify(spec.args) !== JSON.stringify([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "RemoteSigned",
        "-File",
        path,
        "-Serve"
      ])) throw Error("Unexpected host or fallback");
      console.error(JSON.stringify({ program: spec.program, args: spec.args, hash }));
      return spawnProcess({ ...spec, env: {
        SystemRoot: "C:\\Windows",
        WINDIR: "C:\\Windows",
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        ORCA_BACKGROUND_LAUNCH: "1"
      } });
    }
  });
  try {
    const response = await host.request({ tool: "handshake", noScreenshot: true });
    if (!response.ok || response.capabilities?.provider !== "orca-computer-use-windows")
      throw Error("Windows adapter unavailable");
    console.log(JSON.stringify(response));
  } finally {
    host.dispose();
  }
}
probe().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
