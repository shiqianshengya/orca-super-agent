"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// live/agent/ports.entry.ts
var ports_entry_exports = {};
__export(ports_entry_exports, {
  DesktopScriptRequestQueue: () => DesktopScriptRequestQueue,
  actionCapabilityKey: () => actionCapabilityKey,
  bridgeTool: () => bridgeTool,
  bytesHash: () => bytesHash,
  canonical: () => canonical,
  canonicalHash: () => canonicalHash,
  capability: () => capability,
  classify: () => classify,
  desktopActionWindowTarget: () => desktopActionWindowTarget,
  elementParam: () => elementParam,
  identifier: () => identifier,
  intent: () => intent,
  isHash: () => isHash,
  isReplayableTool: () => isReplayableTool,
  matchingReadback: () => matchingReadback,
  operate: () => operate,
  operationRecord: () => operationRecord,
  originalOperation: () => originalOperation,
  parseMessageTaskId: () => parseMessageTaskId,
  pendingOperations: () => pendingOperations,
  provenOperation: () => provenOperation,
  rejection: () => rejection,
  spawnProcess: () => spawnProcess,
  validIntent: () => validIntent,
  validateComputerProviderActionParams: () => validateComputerProviderActionParams,
  withMessageTaskId: () => withMessageTaskId
});
module.exports = __toCommonJS(ports_entry_exports);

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
  const canonical2 = canonicalize(contents);
  const prog = NPM_PROG_NODE_SHIM.exec(canonical2)?.groups;
  if (prog?.script) {
    return isPlainRelativePath(prog.script) ? { kind: "node", script: prog.script } : null;
  }
  const branched = BRANCHED_NODE_SHIM.exec(canonical2)?.groups;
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
    const target = pattern.exec(canonical2)?.groups?.target;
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

// client/outputs/orca-super-agent/contract-v2.mjs
var import_node_crypto = require("node:crypto");

// client/outputs/orca-super-agent/control-flow.mjs
function providerRefusalText(value, structured = false, secret) {
  if (typeof value !== "string" || !value || value.length > 16384)
    return;
  const isRefusal = (s) => /user sensitive words detected:|请求触发内容安全策略|安全策略.{0,12}(?:拒绝|拦截)|\b(?:content[_ -]?(?:policy|safety|filter)|safety[_ -]?policy|blocked by safety|safety refusal)\b/i.test(s);
  const msg = structured ? value : value.split(/\r?\n/).find(isRefusal);
  if (!msg)
    return;
  const safe = (secret ? msg.split(secret).join("[redacted]") : msg).replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]").replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]").replace(/((?:api[_ -]?key|access[_ -]?token|authorization|password|secret)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]");
  return safe;
}

// client/outputs/orca-super-agent/contract-v2.mjs
var CONTRACT = "orca.contract/v2";
var ENVELOPE = "receiver-envelope/v2";
var kinds = [
  "agent.launch",
  "worker.start",
  "worker.stop",
  "terminal.close",
  "terminal.create",
  "run.create",
  "run.bind",
  "message.send",
  "preview.open",
  "preview.close",
  "model.route",
  "repository.create"
];
var isHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
var identifier = (value) => typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(value);
var pos = (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function exact(value, keys2) {
  return record(value) && Reflect.ownKeys(value).length === keys2.length && keys2.every((k) => {
    const d = Object.getOwnPropertyDescriptor(value, k);
    return d?.enumerable && "value" in d;
  });
}
function canonical(value) {
  let budget = 8192;
  function visit(v, depth) {
    if (depth > 32 || --budget < 0)
      throw Error("Envelope exceeds shape limit");
    if (v === null || typeof v === "boolean" || typeof v === "string")
      return JSON.stringify(v);
    if (typeof v === "number" && Number.isSafeInteger(v) && !Object.is(v, -0))
      return String(v);
    if (Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && v.length <= budget && Reflect.ownKeys(v).length === v.length + 1) {
      const entries = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d?.enumerable || !("value" in d))
          throw Error("Invalid list");
        entries.push(visit(d.value, depth + 1));
      }
      return "[" + entries.join(",") + "]";
    }
    if (record(v)) {
      const keys2 = Object.keys(v).sort();
      if (exact(v, keys2))
        return "{" + keys2.map((k) => JSON.stringify(k) + ":" + visit(v[k], depth + 1)).join(",") + "}";
    }
    throw Error("Noncanonical envelope");
  }
  return visit(value, 0);
}
var bytesHash = (value) => (0, import_node_crypto.createHash)("sha256").update(value).digest("hex");
var canonicalHash = (value) => bytesHash(canonical(value));
var pins = ["receiverId", "queueScope", "runtimeId"];
var hexFields = ["targetSHA256", "resourceSHA256", "grantSHA256", "budgetSHA256", "argumentsSHA256", "contentSHA256", "contextSHA256"];
var keys = [...pins, ...hexFields, "protocol", "kind", "taskId", "runVersion", "attempt", "launchToken", "operationId", "dispatchKey", "requestSHA256"];
function validIntent(x) {
  if (!exact(x, keys) || x.protocol !== ENVELOPE || !kinds.some((k) => k === x.kind) || !pins.every((k) => identifier(x[k])) || !hexFields.every((k) => isHash(x[k])) || ![x.taskId, x.operationId, x.dispatchKey, x.launchToken].every(identifier) || !pos(x.attempt) || !pos(x.runVersion))
    return false;
  const { requestSHA256, ...body } = x;
  return requestSHA256 === canonicalHash(body);
}
function intent(principal, subject, kind, target, resource, input) {
  const body = { protocol: ENVELOPE, ...principal, ...subject, kind, ...input, targetSHA256: canonicalHash(target), resourceSHA256: canonicalHash(resource) };
  const result = { ...body, requestSHA256: canonicalHash(body) };
  if (!validIntent(result))
    throw Error("\u539F\u6267\u884C\u8EAB\u4EFD\u6216\u6458\u8981\u4E0D\u5B8C\u6574\u3002");
  return Object.freeze(result);
}
function capability(expected, wire) {
  const closed = { state: "read-only", reason: "\u7F3A\u5C11\u53D7\u4FE1\u7684\u540C\u4EE3\u63A5\u6536\u7AEF\u6761\u4EF6\u5199\u5165\u548C\u539F\u64CD\u4F5C\u67E5\u8BE2\u80FD\u529B\u3002" };
  if (!validIntent(expected) || !exact(wire, ["protocol", ...pins, "kind", "targetSHA256", "conditional", "durableKey", "operationStatus"]) || wire.protocol !== CONTRACT || !pins.every((k) => wire[k] === expected[k]) || wire.kind !== expected.kind || wire.targetSHA256 !== expected.targetSHA256 || wire.conditional !== true || wire.durableKey !== true || wire.operationStatus !== true)
    return closed;
  return {
    state: "authorized",
    receiverId: expected.receiverId,
    queueScope: expected.queueScope,
    runtimeId: expected.runtimeId,
    kind: expected.kind,
    targetSHA256: expected.targetSHA256
  };
}
var vetoCode = /^(?:blocked|refus(?:al|ed)|safety|prohibited[_ -]?content|content[_ -]?(?:filter(?:ed)?|policy|safety)|safety[_ -]?(?:refusal|policy|blocked)|policy[_ -]?(?:violation|blocked)|no[_ -]?replay)$/i;
var hidden = "\u63D0\u4F9B\u65B9\u6216\u63A5\u6536\u7AEF\u62D2\u7EDD\u7EE7\u7EED\uFF0C\u4FDD\u7559\u539F\u64CD\u4F5C\u5F85\u6838\u5BF9\u3002";
function rejection(value, secret) {
  let budget = 512;
  const seen = /* @__PURE__ */ new Set();
  function scan(v, depth) {
    if (--budget < 0 || depth > 12)
      return hidden;
    if (v == null || typeof v !== "object")
      return;
    if (seen.has(v))
      return hidden;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) {
        const found = scan(item, depth + 1);
        if (found)
          return found;
      }
    } else if (record(v)) {
      for (const [k, x] of Object.entries(v)) {
        const key = k.replaceAll("_", "").toLowerCase();
        const typed = ["kind", "code", "type", "finishreason", "reason", "status", "blockreason"].includes(key) && typeof x === "string" && vetoCode.test(x);
        const refused = ["refusal", "blocked", "noreplay", "replaydenied", "replayveto"].includes(key) && x != null && x !== false && x !== "";
        if (typed || refused || key === "retrysafe" && x === false) {
          const text = typeof v.refusal === "string" ? v.refusal : typeof v.message === "string" ? v.message : typeof v.detail === "string" ? v.detail : typed && typeof v.text === "string" ? v.text : null;
          return providerRefusalText(text, true, secret) ?? hidden;
        }
        if ((key === "message" || key === "detail" || key === "reason" || key === "instructions") && typeof x === "string") {
          const match = providerRefusalText(x, false, secret);
          if (match)
            return match;
        }
      }
      for (const x of Object.values(v)) {
        const found = scan(x, depth + 1);
        if (found)
          return found;
      }
    } else
      return hidden;
    seen.delete(v);
    return;
  }
  return scan(value, 0);
}
var unknown = (reason) => ({ state: "unknown", reason });
function classify(expected, wire, requestId, minimumRevision = 1) {
  try {
    if (!validIntent(expected) || !record(wire))
      return unknown("missing-receipt");
    canonical(wire);
    if (!validIntent(wire.intent) || canonical(wire.intent) !== canonical(expected))
      return unknown("identity");
    if (!identifier(wire.requestId) || [expected.operationId, expected.dispatchKey, expected.launchToken].includes(wire.requestId) || requestId !== void 0 && wire.requestId !== requestId || !pos(wire.revision))
      return unknown("request-or-revision");
    if (!pos(minimumRevision) || wire.revision < minimumRevision)
      return unknown("stale-revision");
    const refusal = rejection(wire);
    if (refusal)
      return { state: "refused", detail: refusal };
    const base = ["intent", "state", "requestId", "revision"];
    if (wire.state === "not-started" && exact(wire, [...base, "retrySafe", "executionStarted", "objectExists", "effects"]) && wire.retrySafe === true && wire.executionStarted === false && wire.objectExists === false && wire.effects === 0)
      return { state: "not-started", requestId: wire.requestId, revision: wire.revision };
    if (wire.state === "applied" && exact(wire, [...base, "receiptId", "resultSHA256", "effects"]) && wire.effects === 1 && identifier(wire.receiptId) && ![wire.requestId, expected.operationId, expected.dispatchKey, expected.launchToken].includes(wire.receiptId) && isHash(wire.resultSHA256))
      return { state: "applied", requestId: wire.requestId, receiptId: wire.receiptId, revision: wire.revision, resultSHA256: wire.resultSHA256 };
    return unknown("incomplete-or-conflicting");
  } catch {
    return unknown("malformed");
  }
}
function matchingReadback(expected, ack, history, result) {
  const a = classify(expected, ack);
  if (a.state === "refused")
    return a;
  if (a.state === "unknown")
    return a;
  const b = classify(expected, history, a.requestId, a.revision);
  if (b.state === "refused")
    return b;
  if (a.state !== "applied" || b.state !== "applied" || a.requestId !== b.requestId || a.receiptId !== b.receiptId || b.revision < a.revision || a.resultSHA256 !== b.resultSHA256)
    return unknown("unconfirmed-original-history");
  try {
    if (canonicalHash(result) === b.resultSHA256)
      return b;
  } catch {
  }
  return unknown("result-content");
}

// client/outputs/orca-super-agent/operation-journal.mjs
var known = (d) => d?.state === "not-started" || d?.state === "applied" ? d : null;
function validKnown(d, i) {
  if (!identifier(d.requestId) || [i.operationId, i.dispatchKey, i.launchToken].includes(d.requestId) || !Number.isSafeInteger(d.revision) || d.revision < 1)
    return false;
  return d.state === "not-started" ? Object.keys(d).length === 3 : Object.keys(d).length === 5 && identifier(d.receiptId) && isHash(d.resultSHA256) && ![i.operationId, i.dispatchKey, i.launchToken, d.requestId].includes(d.receiptId);
}
function coherent(a, b, retried) {
  if (!a)
    return true;
  if (a.requestId !== b.requestId || b.revision < a.revision)
    return false;
  if (a.state === "applied")
    return b.state === "applied" && a.receiptId === b.receiptId && a.resultSHA256 === b.resultSHA256;
  return b.state === "not-started" || retried && b.revision > a.revision;
}
function bound(row) {
  if (!row)
    return null;
  return row.identity && (!row.high || row.identity.revision >= row.high.revision) ? row.identity : row.high;
}
function identityOf(i, wire, at) {
  const d = known(classify(i, wire, at?.requestId, at?.revision));
  return d ? { requestId: d.requestId, revision: d.revision, proofSHA256: canonicalHash(wire) } : void 0;
}
var blocked = (reason) => ({ state: "unknown", reason });
var fail = () => {
  throw Error("\u7248\u672C\u5316\u539F\u64CD\u4F5C\u8D26\u6216\u6388\u6743\u5DF2\u53D8\u5316\uFF0C\u505C\u6B62\u65B0\u8BF7\u6C42\u3002");
};
var idFor = (i) => canonicalHash([i.kind, i.dispatchKey]);
var stateAllowed = {
  "prepared": ["admitted"],
  "admitted": ["applied", "unknown", "not-started", "refused", "conflict"],
  "not-started": ["retry-admitted", "refused", "conflict"],
  "retry-admitted": ["applied", "unknown", "refused", "conflict"],
  "unknown": ["unknown", "applied", "conflict", "refused"],
  "refused": [],
  "conflict": ["conflict", "refused"],
  "applied": ["applied", "refused", "conflict"]
};
var family = (i) => ["agent.launch", "worker.start"].includes(i.kind) ? "native-launch" : ["worker.stop", "terminal.close"].includes(i.kind) ? "native-stop" : i.kind;
function sameResource(a, b) {
  return a.resourceSHA256 === b.resourceSHA256 || a.targetSHA256 === b.targetSHA256 || a.taskId === b.taskId || a.operationId === b.operationId || a.dispatchKey === b.dispatchKey;
}
var tag = "receiver_operation_v2";
var watermark = "receiver_watermark_v2";
var dedupe = (id, index) => "receiver-operation-v2:" + id + ":" + index;
function extended(id, e, prior) {
  const repeated = prior?.last.step === e.step && (e.step === "applied" || e.step === "unknown");
  const stamp2 = known(e.decision), observation = e.observed ?? null, oldBound = bound(prior), idFloor = e.identityFloor;
  if (e.floorChecked !== void 0 && (e.floorChecked !== true || e.step !== "conflict"))
    return fail();
  if (idFloor !== void 0 && (!idFloor || !e.floorChecked || !identifier(idFloor.requestId) || [e.intent.operationId, e.intent.dispatchKey, e.intent.launchToken].includes(idFloor.requestId) || !Number.isSafeInteger(idFloor.revision) || idFloor.revision < 1 || !isHash(idFloor.proofSHA256) || oldBound && (idFloor.requestId !== oldBound.requestId || idFloor.revision < oldBound.revision)))
    return fail();
  if (prior?.last.step === "conflict" && e.step === "conflict" && (!prior.last.floorChecked || !idFloor || oldBound && idFloor.revision <= oldBound.revision))
    return fail();
  if (e.origin !== void 0) {
    const o = e.origin;
    if (e.step !== "refused" || !o || !identifier(o.requestId) || [e.intent.operationId, e.intent.dispatchKey, e.intent.launchToken].includes(o.requestId) || !Number.isSafeInteger(o.revision) || o.revision < 1 || !isHash(o.proofSHA256) || o.resultSHA256 !== void 0 && !isHash(o.resultSHA256) || oldBound && (oldBound.requestId !== o.requestId || o.revision < oldBound.revision))
      return fail();
  }
  if (e.observed !== void 0 && (!observation || !known(observation) || !validKnown(observation, e.intent)))
    return fail();
  if (stamp2 && !validKnown(stamp2, e.intent))
    return fail();
  const high = observation ?? stamp2 ?? prior?.high ?? null, retried = !!prior?.retried || e.step === "retry-admitted";
  if (prior?.high && high && !coherent(prior.high, high, retried))
    return fail();
  if (observation && stamp2 && !coherent(stamp2, observation, retried))
    return fail();
  if (repeated && (!high || prior?.high && high.revision <= prior.high.revision))
    return fail();
  if (prior?.last.step === "applied" && e.step === "applied" && canonical(e.decision) !== canonical(prior.last.decision))
    return fail();
  return { id, first: prior?.first ?? e, last: e, count: (prior?.count ?? 0) + 1, high, retried, identity: idFloor ?? prior?.identity ?? null };
}
function histories(db) {
  const all = /* @__PURE__ */ new Map();
  const query = "SELECT task_id,kind,dedupe,payload FROM events WHERE kind IN (?,?) OR dedupe GLOB 'receiver-operation-v2:*' OR dedupe GLOB 'receiver-watermark-v2:*' ORDER BY seq";
  const statement = db.statement(query);
  for (const row of statement.iterate(tag, watermark)) {
    if (row.kind === watermark) {
      if (typeof row.payload !== "string")
        return fail();
      const w = JSON.parse(row.payload);
      if (!validIntent(w.intent) || !known(w.proof) || !validKnown(w.proof, w.intent))
        return fail();
      const id2 = idFor(w.intent), p = all.get(id2);
      if (!p || p.last.step === "prepared" || p.last.step === "refused" || p.last.step === "conflict" || row.task_id !== w.intent.taskId || canonical(w.intent) !== canonical(p.first.intent) || w.entry !== canonicalHash(p.last) || w.previous !== (p.high ? canonicalHash(p.high) : null) || !coherent(p.high, w.proof, p.retried) || p.high && w.proof.revision <= p.high.revision || row.dedupe !== "receiver-watermark-v2:" + id2 + ":" + w.proof.revision)
        return fail();
      all.set(id2, { ...p, high: w.proof });
      continue;
    }
    if (row.kind !== tag || typeof row.payload !== "string")
      return fail();
    const e = JSON.parse(row.payload);
    if (!validIntent(e.intent) || row.task_id !== e.intent.taskId || !Object.hasOwn(stateAllowed, e.step))
      return fail();
    const id = idFor(e.intent), prior = all.get(id);
    if (row.dedupe !== dedupe(id, prior?.count ?? 0))
      return fail();
    if (!prior) {
      if (e.step !== "prepared" || e.prior !== null || e.decision !== null)
        return fail();
    } else if (e.prior !== canonicalHash(prior.last) || !stateAllowed[prior.last.step].includes(e.step) || canonical(e.intent) !== canonical(prior.first.intent))
      return fail();
    if (e.step === "applied" && (e.decision?.state !== "applied" || !identifier(e.decision.receiptId)))
      return fail();
    all.set(id, extended(id, e, prior));
  }
  if (statement.sourceSQL !== query)
    return fail();
  return all;
}
function append(db, i, prior, step, reason = "", decision = null, observed, origin, identityFloor) {
  const id = idFor(i);
  if (prior ? !stateAllowed[prior.last.step].includes(step) : step !== "prepared")
    return fail();
  const e = { intent: i, step, prior: prior ? canonicalHash(prior.last) : null, reason, decision, ...observed ? { observed } : {}, ...origin ? { origin } : {}, ...step === "conflict" ? { floorChecked: true } : {}, ...identityFloor ? { identityFloor } : {} };
  const next = extended(id, e, prior);
  if (Number(db.event(i.taskId, tag, e, dedupe(id, prior?.count ?? 0))) !== 1)
    return fail();
  return next;
}
function original(db, i, want) {
  const row = histories(db).get(idFor(i));
  if (!row || canonical(row.first.intent) !== canonical(i) || want && (canonical(row.last) !== canonical(want.last) || canonical(row.high) !== canonical(want.high)))
    return fail();
  return row;
}
function frozen(db, i, row, reason, wire) {
  if (row.last.step === "refused" || row.last.step === "conflict" && !row.last.floorChecked)
    return row;
  const floor = bound(row), obs = identityOf(i, wire, floor);
  if (row.last.step === "conflict" && (!obs || floor && obs.revision <= floor.revision))
    return row;
  return append(db, i, row, "conflict", row.last.step === "conflict" ? row.last.reason : reason, null, void 0, void 0, obs);
}
function pendingOf(all) {
  return Array.from(all.values()).filter((r) => r.last.step !== "applied").map(({ last: e }) => ({
    taskId: e.intent.taskId,
    kind: e.intent.kind,
    operationId: e.intent.operationId,
    dispatchKey: e.intent.dispatchKey,
    receiverId: e.intent.receiverId,
    runtimeId: e.intent.runtimeId,
    queueScope: e.intent.queueScope,
    targetSHA256: e.intent.targetSHA256,
    requestSHA256: e.intent.requestSHA256,
    state: e.step,
    reason: e.reason,
    next: "read-only operation history"
  }));
}
function pendingOperations(db) {
  return pendingOf(histories(db));
}
function operationRecord(db, i) {
  const row = original(db, i), stamp2 = bound(row);
  return {
    step: row.last.step,
    reason: row.last.reason,
    requestId: row.last.origin?.requestId ?? stamp2?.requestId,
    revision: row.last.origin?.revision ?? stamp2?.revision
  };
}
function provenOperation(db, i, result) {
  try {
    const row = original(db, i).last;
    return row.step === "applied" && row.decision?.state === "applied" && row.decision.resultSHA256 === canonicalHash(result);
  } catch {
    return false;
  }
}
var pinned = (port, i) => port.principal.queueScope === i.queueScope && port.principal.receiverId === i.receiverId && port.principal.runtimeId === i.runtimeId;
async function read(p, i) {
  try {
    if (pinned(p, i))
      return await p.status(i);
  } catch {
  }
  return null;
}
function modelVeto(i, d, value) {
  if (i.kind !== "model.route" || d.state !== "applied" || value === void 0)
    return;
  try {
    if (canonicalHash(value) === d.resultSHA256)
      return rejection(value);
  } catch {
  }
}
function negativeMode(i, p, ack, history, requestId) {
  try {
    const bare = (x) => canonical(x) === canonical({ proof: x.proof });
    if (bare(ack) && bare(history))
      return "retry";
    if (i.kind !== "worker.start" || !p.coordinator || !identifier(p.coordinator.runId) || !identifier(p.coordinator.handle))
      return "conflict";
    for (const code of ["coordinator_not_bound", "terminal_handle_stale"]) {
      const bindingFailure = {
        code,
        requestId,
        requestSHA256: i.requestSHA256,
        runId: p.coordinator.runId,
        coordinator: p.coordinator.handle
      };
      if ([ack, history].every((x) => canonical(x) === canonical({ proof: x.proof, bindingFailure })))
        return "binding-rejected";
    }
  } catch {
  }
  return "conflict";
}
function checkReply(i, p, response, ack, floor, retried, at) {
  if (!response)
    return blocked("original-history-unavailable");
  const proof = classify(i, response.proof, at?.requestId, at?.revision);
  if (proof.state === "refused")
    return { state: "refused", reason: proof.detail };
  const veto = modelVeto(i, proof, response.result);
  if (veto)
    return { state: "refused", reason: veto };
  if (proof.state === "unknown" && ["identity", "request-or-revision"].includes(proof.reason))
    return { state: "conflict", reason: "history-identity-changed" };
  const observation = known(proof);
  if (observation && !coherent(floor, observation, retried))
    return { state: "conflict", reason: "contradictory-original-history" };
  if (proof.state !== "applied" || response.result === void 0)
    return blocked("original-result-unconfirmed");
  if ([response, ...ack ? [ack] : []].some((x) => canonical(x) !== canonical({ proof: x.proof, result: x.result })))
    return { state: "conflict", reason: "unexpected-receipt-fields" };
  if (ack) {
    const check = matchingReadback(i, ack.proof, response.proof, response.result);
    if (check.state !== "applied" || ack.result === void 0 || canonicalHash(ack.result) !== check.resultSHA256)
      return { state: "conflict", reason: "ack-history-mismatch" };
  }
  if (canonicalHash(response.result) !== proof.resultSHA256 || !p.validate(response.result, proof))
    return { state: "conflict", reason: "result-identity" };
  return { state: "applied", result: response.result, proof };
}
async function operate(db, input, port, policy, onlyRead = false) {
  if (!validIntent(input))
    return blocked("invalid-intent");
  const i = Object.freeze({ ...input });
  if (!pinned(port, i))
    return { state: "read-only", reason: "receiver-pin-mismatch" };
  const canRead = () => pinned(port, i) && policy.observer() === true;
  const canSend = () => canRead() && policy.current() === true;
  const ready = async () => {
    try {
      return canSend() && capability(i, await port.capability(i)).state === "authorized";
    } catch {
      return false;
    }
  };
  const atomicStop = !onlyRead && family(i) === "native-stop" && !!policy.onAdmission;
  const freshStop = atomicStop && db.transaction(() => canRead() && !histories(db).has(idFor(i)));
  if (freshStop && !await ready())
    return { state: "read-only", reason: "unverified-capability" };
  let admittedHere = false;
  const previous = db.transaction(() => {
    if (!canRead())
      return fail();
    const all = histories(db), own = all.get(idFor(i));
    if (own && canonical(i) !== canonical(own.first.intent))
      return fail();
    if (!onlyRead && (!own || own.last.step === "prepared")) {
      for (const other of all.values()) {
        if (other.id === idFor(i))
          continue;
        const prior = other.first.intent;
        if (other.last.step !== "applied" && sameResource(prior, i))
          return fail();
        if (family(i) === "native-stop" && family(prior) === "native-stop" && prior.resourceSHA256 === i.resourceSHA256)
          return fail();
      }
    }
    if (own || onlyRead)
      return own;
    if (!canSend())
      return fail();
    const prepared = append(db, i, void 0, "prepared");
    if (!freshStop)
      return prepared;
    policy.onAdmission(i, void 0);
    admittedHere = true;
    return append(db, i, prepared, "admitted");
  });
  if (!previous)
    return blocked("absent-original-admission");
  let row = previous;
  const record2 = (step, reason, decision = null, wire) => {
    row = db.transaction(() => {
      if (!canRead())
        return fail();
      const latest = original(db, i);
      if (latest.last.step === "refused")
        return latest;
      if (step === "conflict" || latest.last.step === "conflict")
        return frozen(db, i, latest, reason, wire);
      return append(db, i, original(db, i, row), step, reason, decision);
    });
    const observed = row.last.step;
    if (observed !== "refused" && observed !== "conflict" && observed !== "unknown" && observed !== "not-started")
      return fail();
    return { state: observed, reason: row.last.reason };
  };
  const settle = (response, ack2, supplied = null) => db.transaction(() => {
    if (!canRead())
      return fail();
    row = original(db, i);
    if (row.last.step === "refused")
      return { state: "refused", reason: row.last.reason };
    const conflicted = row.last.step === "conflict";
    const mark = (step, reason, decision = null, observed, origin) => {
      row = append(db, i, row, step, reason, decision, observed, origin);
    };
    const freeze = (reason) => {
      row = frozen(db, i, row, reason, response?.proof);
      return { state: "conflict", reason: row.last.reason };
    };
    if (conflicted && !row.last.floorChecked)
      return { state: "conflict", reason: row.last.reason };
    let floor = row.high;
    let ackClash = false;
    if (supplied && floor) {
      if (supplied.requestId !== floor.requestId)
        return conflicted ? { state: "conflict", reason: row.last.reason } : freeze("ack-request-changed");
      ackClash = supplied.revision >= floor.revision && !coherent(floor, supplied, row.retried);
    }
    if (supplied && (!floor || supplied.revision > floor.revision))
      floor = supplied;
    let at = bound(row);
    if (floor && (!at || floor.revision > at.revision))
      at = floor;
    let outcome;
    try {
      outcome = checkReply(i, policy, response, ack2, floor, row.retried, at);
    } catch {
      outcome = { state: "conflict", reason: "malformed-result" };
    }
    if (outcome.state === "refused" && (!conflicted || at)) {
      if (!response)
        return fail();
      const wire = response.proof;
      const origin = { requestId: wire.requestId, revision: wire.revision, proofSHA256: canonicalHash(response.proof) };
      const checked = classify(i, response.proof, at?.requestId, at?.revision);
      if (checked.state === "applied")
        origin.resultSHA256 = checked.resultSHA256;
      mark("refused", outcome.reason, { state: "refused", detail: outcome.reason }, void 0, origin);
      return outcome;
    }
    if (conflicted)
      return freeze(row.last.reason);
    if (ackClash)
      return freeze("ack-history-changed");
    if (outcome.state === "conflict")
      return freeze(outcome.reason);
    const stamp2 = known(classify(i, response?.proof, floor?.requestId, floor?.revision));
    if (row.last.step === "not-started") {
      if (stamp2?.state === "not-started") {
        if (!row.high || stamp2.revision > row.high.revision) {
          const w = { intent: i, proof: stamp2, entry: canonicalHash(row.last), previous: row.high ? canonicalHash(row.high) : null };
          if (Number(db.event(i.taskId, watermark, w, "receiver-watermark-v2:" + row.id + ":" + stamp2.revision)) !== 1)
            return fail();
        }
        return { state: "not-started", reason: row.last.reason };
      }
      return blocked("original-nonexecution-unconfirmed");
    }
    if (outcome.state === "applied") {
      if (row.last.step === "applied") {
        const old = row.last.decision;
        if (old?.state !== "applied")
          return fail();
        if (!row.high || outcome.proof.revision > row.high.revision)
          mark("applied", "advanced-original-history", old, outcome.proof);
        return { ...outcome, proof: old };
      }
      mark("applied", "", outcome.proof);
      return outcome;
    }
    const high = stamp2 ?? floor;
    if (row.last.step === "applied") {
      if (high && (!row.high || high.revision > row.high.revision))
        mark("applied", "advanced-original-history", row.last.decision, high);
    } else if (row.last.step !== "unknown" || high && (!row.high || high.revision > row.high.revision))
      mark("unknown", outcome.reason, high);
    return outcome;
  });
  const last = row.last;
  if (last.step === "refused")
    return { state: "refused", reason: last.reason };
  if (last.step === "conflict" || last.step === "not-started") {
    if (onlyRead && bound(row) && (last.step !== "conflict" || last.floorChecked))
      return settle(await read(port, i), null);
    return { state: last.step, reason: last.reason };
  }
  if (!admittedHere && last.step !== "prepared")
    return settle(await read(port, i), null);
  if (onlyRead)
    return blocked("prepared-not-sent");
  if (!admittedHere && !await ready())
    return { state: "read-only", reason: "unverified-capability" };
  const resultIfTerminal = (state) => state.last.step === "refused" || state.last.step === "conflict" ? { state: state.last.step, reason: state.last.reason } : void 0;
  const send = async (proof) => {
    const admission = admittedHere && !proof ? { row } : db.transaction(() => {
      if (!canRead())
        return fail();
      const latest = original(db, i);
      const terminal = resultIfTerminal(latest);
      if (terminal)
        return { terminal, row: latest };
      if (!canSend())
        return fail();
      const current = original(db, i, row);
      if (proof ? current.last.step !== "not-started" || canonical(current.last.decision) !== canonical(proof) : current.last.step !== "prepared")
        return fail();
      policy.onAdmission?.(i, proof?.requestId);
      return { row: append(db, i, current, proof ? "retry-admitted" : "admitted", "", proof ?? null) };
    });
    row = admission.row;
    if (admission.terminal)
      return { ack: null, terminal: admission.terminal };
    try {
      const sent = db.transaction(() => {
        original(db, i, row);
        if (!canSend())
          return fail();
        return { pending: port.mutate(i, proof?.requestId) };
      });
      return { ack: await sent.pending };
    } catch {
      return { ack: null };
    }
  };
  let transmission = await send();
  if (transmission.terminal)
    return transmission.terminal;
  let ack = transmission.ack;
  for (let count = 0; count < 2; count++) {
    if (!canRead())
      return blocked("observer-revoked");
    if (!ack)
      return record2("unknown", "lost-receipt", row.last.decision);
    const floor = row.high;
    const receipt = classify(i, ack.proof, floor?.requestId, floor?.revision);
    if (receipt.state === "refused")
      return settle(ack, null);
    const veto = modelVeto(i, receipt, ack.result);
    if (veto)
      return settle(ack, null);
    if (receipt.state === "unknown") {
      const conflict = receipt.reason === "identity" || receipt.reason === "request-or-revision";
      return record2(conflict ? "conflict" : "unknown", receipt.reason, row.last.decision);
    }
    if (!coherent(floor, receipt, row.retried))
      return record2("conflict", "contradictory-ack", null, ack.proof);
    const pre = db.transaction(() => {
      if (!canRead())
        return fail();
      row = original(db, i);
      if (row.last.step === "refused")
        return { state: "refused", reason: row.last.reason };
      if (row.last.step === "conflict") {
        row = frozen(db, i, row, row.last.reason, ack?.proof);
        return { state: "conflict", reason: row.last.reason };
      }
      if (row.high && receipt.revision < row.high.revision && receipt.requestId === row.high.requestId)
        return blocked("stale-revision");
      if (!coherent(row.high, receipt, row.retried)) {
        row = frozen(db, i, row, "contradictory-ack", ack?.proof);
        return { state: "conflict", reason: "contradictory-ack" };
      }
      if (!row.high || receipt.revision > row.high.revision) {
        const w = { intent: i, proof: receipt, entry: canonicalHash(row.last), previous: row.high ? canonicalHash(row.high) : null };
        if (Number(db.event(i.taskId, watermark, w, "receiver-watermark-v2:" + row.id + ":" + receipt.revision)) !== 1)
          return fail();
        row = { ...row, high: receipt };
      }
      return null;
    });
    if (pre)
      return pre;
    const history = await read(port, i);
    if (receipt.state === "applied")
      return settle(history, ack, receipt);
    const h = classify(i, history?.proof, receipt.requestId, receipt.revision);
    if (h.state === "refused" || modelVeto(i, h, history?.result))
      return settle(history, null, receipt);
    if (count > 0 || h.state !== "not-started" || h.revision < receipt.revision || ack.result !== void 0 || history?.result !== void 0) {
      return record2("conflict", "nonexecution-not-confirmed", null, history?.proof);
    }
    const mode = negativeMode(i, policy, ack, history, h.requestId);
    if (mode === "conflict")
      return record2("conflict", "conflicting-nonexecution-envelope", null, history?.proof);
    const saved = record2("not-started", mode === "binding-rejected" ? "coordinator-binding-rejected" : "original-nonexecution", h);
    if (saved.state !== "not-started" || !policy.allowRetry || mode !== "retry")
      return saved;
    let eligible2 = await ready();
    if (eligible2 && policy.beforeRetry) {
      try {
        eligible2 = await policy.beforeRetry() === true;
      } catch {
        eligible2 = false;
      }
    }
    if (!canRead())
      return blocked("observer-revoked");
    const latest = db.transaction(() => {
      if (!canRead())
        return fail();
      return original(db, i);
    });
    const terminal = resultIfTerminal(latest);
    if (terminal)
      return terminal;
    if (!eligible2)
      return saved;
    transmission = await send(h);
    if (transmission.terminal)
      return transmission.terminal;
    ack = transmission.ack;
  }
  return blocked("retry-limit");
}
function originalOperation(db, kind, dispatchKey) {
  const row = histories(db).get(canonicalHash([kind, dispatchKey]));
  return row ? Object.freeze({ ...row.first.intent }) : null;
}

// native/src/shared/computer/computer-use-key-spec.ts
var HOTKEY_MODIFIERS = /* @__PURE__ */ new Set([
  "alt",
  "cmd",
  "cmdorctrl",
  "command",
  "commandorcontrol",
  "control",
  "ctrl",
  "meta",
  "option",
  "shift",
  "super",
  "win"
]);
var HOTKEY_HINT = "Hotkey requires a modifier and one key, e.g. CmdOrCtrl+A. Use press-key for a single key.";
var PRESS_KEY_HINT = "Press-key accepts one key only, e.g. Return, Escape, Tab, or +. Use hotkey for modifier combinations.";
var CLICK_MODIFIERS_HINT = "Click modifiers accept modifier keys only, e.g. CmdOrCtrl or CmdOrCtrl+Shift.";
function computerUseHotkeyValidationMessage(key) {
  const parts = key.split("+").map((part) => part.trim());
  if (parts.length < 2 || parts.some((part) => part.length === 0)) {
    return HOTKEY_HINT;
  }
  let keyPartCount = 0;
  for (const part of parts) {
    if (!HOTKEY_MODIFIERS.has(normalizeHotkeyPart(part))) {
      keyPartCount += 1;
    }
  }
  if (keyPartCount !== 1) {
    return HOTKEY_HINT;
  }
  return null;
}
function computerUsePressKeyValidationMessage(key) {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    return PRESS_KEY_HINT;
  }
  if (trimmed !== "+" && trimmed.includes("+")) {
    return PRESS_KEY_HINT;
  }
  return null;
}
function computerUseClickModifiersValidationMessage(modifiers) {
  const parts = modifiers.split("+").map((part) => part.trim());
  if (parts.length === 0 || parts.length > 4 || parts.some((part) => part.length === 0 || !HOTKEY_MODIFIERS.has(part.toLowerCase()))) {
    return CLICK_MODIFIERS_HINT;
  }
  return null;
}
function normalizeHotkeyPart(part) {
  return part.toLowerCase().replace(/[\s_-]/g, "");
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

// native/src/main/computer/action-contracts/computer-blocked-key-combos.ts
var SHARED_KEY_ALIASES = { esc: "escape" };
var MACOS_RULES = {
  modifierAliases: {
    cmd: "cmd",
    command: "cmd",
    meta: "cmd",
    super: "cmd",
    win: "cmd",
    cmdorctrl: "cmd",
    commandorcontrol: "cmd",
    ctrl: "ctrl",
    control: "ctrl",
    alt: "alt",
    option: "alt",
    shift: "shift"
  },
  // The macOS provider sends both names as the same physical Delete key.
  keyAliases: { ...SHARED_KEY_ALIASES, delete: "backspace" },
  blocked: [
    { modifiers: ["cmd", "ctrl"], keys: ["q"], effect: "lock the screen" },
    { modifiers: ["cmd", "shift"], keys: ["q"], effect: "log out of macOS" },
    { modifiers: ["cmd", "alt"], keys: ["escape"], effect: "open the Force Quit window" },
    { modifiers: ["cmd", "shift"], keys: ["backspace"], effect: "empty the Trash" },
    { modifiers: ["cmd"], keys: ["q"], effect: "quit the app" }
  ]
};
var WINDOWS_RULES = {
  modifierAliases: {
    ctrl: "ctrl",
    control: "ctrl",
    cmdorctrl: "ctrl",
    commandorcontrol: "ctrl",
    meta: "win",
    super: "win",
    win: "win",
    cmd: "win",
    command: "win",
    alt: "alt",
    option: "alt",
    shift: "shift"
  },
  keyAliases: SHARED_KEY_ALIASES,
  // Ctrl+Alt+Delete is absent: Windows never honors a synthesized Secure Attention Sequence.
  blocked: [
    { modifiers: ["alt"], keys: ["f4"], effect: "close the app" },
    { modifiers: ["win"], keys: ["l"], effect: "lock Windows" },
    { modifiers: ["ctrl", "shift"], keys: ["escape"], effect: "open Task Manager" }
  ]
};
var NUMERIC_KEYSYM = "numeric keysym";
var LINUX_RULES = {
  modifierAliases: {
    ctrl: "ctrl",
    control: "ctrl",
    cmdorctrl: "ctrl",
    commandorcontrol: "ctrl",
    // xdotool sends Meta_L, which default XKB layouts put on the Alt modifier.
    meta: "alt",
    super: "super",
    win: "super",
    cmd: "super",
    command: "super",
    alt: "alt",
    option: "alt",
    shift: "shift"
  },
  // X11 names F11 and F12 L1 and L2 too.
  keyAliases: { ...SHARED_KEY_ALIASES, l1: "f11", l2: "f12" },
  // Xlib and GDK resolve 0x/U hex keysyms and drop an optional XF86 prefix; xdotool reads any
  // other token starting with a digit as a raw keycode (atoi ignores trailing text).
  canonicalKey: (key) => /^(\d[\s\S]+|u[0-9a-f]+)$/.test(key) ? NUMERIC_KEYSYM : key.replace(/^xf86_?/, ""),
  blocked: [
    {
      modifiers: [],
      keys: [NUMERIC_KEYSYM],
      effect: "send a numeric keysym or keycode that computer use cannot check"
    },
    {
      modifiers: [],
      keys: ["poweroff", "powerdown", "logoff", "sleep", "suspend", "hibernate", "standby"],
      effect: "power off, suspend or log out of the session"
    },
    { modifiers: [], keys: ["screensaver"], effect: "lock the screen" },
    {
      modifiers: [],
      keys: Array.from({ length: 12 }, (_, index) => `switch_vt_${index + 1}`),
      effect: "switch to another virtual terminal"
    },
    { modifiers: [], keys: ["terminate_server"], effect: "end the X session" },
    {
      modifiers: ["ctrl", "alt"],
      keys: ["delete"],
      effect: "open the log out and power off dialog"
    },
    { modifiers: ["ctrl", "alt"], keys: ["backspace"], effect: "end the X session" },
    {
      modifiers: ["ctrl", "alt"],
      keys: ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12"],
      effect: "switch to another virtual terminal"
    },
    { modifiers: ["ctrl", "alt"], keys: ["l"], effect: "lock the screen" },
    { modifiers: ["super"], keys: ["l"], effect: "lock the screen" },
    { modifiers: ["alt"], keys: ["f4"], effect: "close the window" },
    { modifiers: ["ctrl"], keys: ["q"], effect: "quit the app" }
  ]
};
function platformKeyRules(platform) {
  if (platform === "darwin") {
    return MACOS_RULES;
  }
  return platform === "win32" ? WINDOWS_RULES : LINUX_RULES;
}
function findBlockedKeyCombo(key, platform) {
  const rules = platformKeyRules(platform);
  const parts = key === "+" ? ["+"] : key.split("+");
  const modifiers = /* @__PURE__ */ new Set();
  let keyName = "";
  for (const part of parts) {
    const normalized = part.trim().toLowerCase();
    const modifier = rules.modifierAliases[normalized.replace(/[\s_-]/g, "")];
    if (modifier) {
      modifiers.add(modifier);
    } else {
      const aliased = rules.keyAliases[normalized] ?? normalized;
      keyName = rules.canonicalKey ? rules.canonicalKey(aliased) : aliased;
    }
  }
  return rules.blocked.find(
    (combo) => combo.keys.includes(keyName) && combo.modifiers.every((modifier) => modifiers.has(modifier))
  ) ?? null;
}
function assertComputerKeyComboAllowed(params, key, platform) {
  if (params.allowSystemShortcut === true) {
    return;
  }
  const blocked2 = findBlockedKeyCombo(key, platform);
  if (blocked2) {
    throw new RuntimeClientError(
      "system_shortcut_blocked",
      `'${key}' would ${blocked2.effect}, so computer use refuses it unless the caller passes --allow-system-shortcut`
    );
  }
}

// native/src/shared/concurrency/event-loop-yield.ts
var pendingRendererYields = /* @__PURE__ */ new Map();
var nextRendererYieldId = 0;
var rendererYieldChannel = null;
function isVitestEnvironment() {
  return typeof process !== "undefined" && process.env?.VITEST === "true";
}
function getRendererYieldChannel() {
  if (!rendererYieldChannel) {
    rendererYieldChannel = new globalThis.MessageChannel();
    rendererYieldChannel.port1.onmessage = (event) => {
      const yieldId = event.data;
      const resolve = typeof yieldId === "number" ? pendingRendererYields.get(yieldId) : void 0;
      if (!resolve) {
        return;
      }
      pendingRendererYields.delete(yieldId);
      resolve();
    };
  }
  return rendererYieldChannel;
}
function yieldToEventLoop() {
  return new Promise((resolve) => {
    if (isVitestEnvironment()) {
      globalThis.setTimeout(resolve, 0);
      return;
    }
    const setImmediate = globalThis.setImmediate;
    if (typeof window === "undefined" && setImmediate) {
      setImmediate(resolve);
      return;
    }
    if (typeof globalThis.MessageChannel === "function") {
      const yieldId = nextRendererYieldId;
      nextRendererYieldId += 1;
      pendingRendererYields.set(yieldId, resolve);
      getRendererYieldChannel().port2.postMessage(yieldId);
      return;
    }
    globalThis.setTimeout(resolve, 0);
  });
}

// native/src/shared/text/utf8-byte-limits.ts
function readUtf8CodePointAt(text, index) {
  const leadUnit = text.charCodeAt(index);
  if (leadUnit < 55296 || leadUnit > 56319 || index + 1 >= text.length) {
    return leadUnit;
  }
  const trailUnit = text.charCodeAt(index + 1);
  if (trailUnit < 56320 || trailUnit > 57343) {
    return leadUnit;
  }
  return (leadUnit - 55296) * 1024 + (trailUnit - 56320) + 65536;
}
function measureUtf8ByteLength(text, options = {}) {
  const stopAfterBytes = options.stopAfterBytes;
  let byteLength = 0;
  for (let index = 0; index < text.length; index += 1) {
    const codePoint = readUtf8CodePointAt(text, index);
    byteLength += getUtf8ByteLengthForCodePoint(codePoint);
    if (Number.isFinite(stopAfterBytes) && byteLength > (stopAfterBytes ?? 0)) {
      return { byteLength, exceededLimit: true };
    }
    if (codePoint > 65535) {
      index += 1;
    }
  }
  return { byteLength, exceededLimit: false };
}
var MAX_UTF8_SCRATCH_BYTES = 1024 * 1024;
var utf8Encoder = new TextEncoder();
var utf8Scratch = new Uint8Array(0);
function getUtf8ByteLengthForCodePoint(codePoint) {
  if (codePoint <= 127) {
    return 1;
  }
  if (codePoint <= 2047) {
    return 2;
  }
  if (codePoint <= 65535) {
    return 3;
  }
  return 4;
}

// native/src/shared/clipboard/clipboard-text.ts
var CLIPBOARD_TEXT_READ_MAX_BYTES = 16 * 1024 * 1024;
var CLIPBOARD_TEXT_WRITE_MAX_BYTES = 16 * 1024 * 1024;
var CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR = "Clipboard text is too large to copy safely.";
var CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS = 256 * 1024;
async function measureClipboardTextByteLengthWithYield(text, options = {}) {
  const stopAfterBytes = options.stopAfterBytes;
  const yieldAfterCodeUnits = Math.max(
    1,
    options.yieldAfterCodeUnits ?? CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS
  );
  const yieldBetweenBatches = options.yieldToEventLoop ?? yieldToEventLoop;
  let nextYieldAt = yieldAfterCodeUnits;
  let byteLength = 0;
  for (let index = 0; index < text.length; index += 1) {
    const codePoint = readUtf8CodePointAt(text, index);
    byteLength += getUtf8ByteLengthForCodePoint(codePoint);
    if (Number.isFinite(stopAfterBytes) && byteLength > (stopAfterBytes ?? 0)) {
      return { byteLength, exceededLimit: true };
    }
    if (codePoint > 65535) {
      index += 1;
    }
    if (index >= nextYieldAt) {
      await yieldBetweenBatches();
      nextYieldAt = index + yieldAfterCodeUnits;
    }
  }
  return { byteLength, exceededLimit: false };
}
function isClipboardTextByteLengthOverLimit(text, maxBytes) {
  return text.length > maxBytes || measureUtf8ByteLength(text, { stopAfterBytes: maxBytes }).exceededLimit;
}
async function isClipboardTextByteLengthOverLimitWithYield(text, maxBytes, options = {}) {
  if (text.length > maxBytes) {
    return true;
  }
  return (await measureClipboardTextByteLengthWithYield(text, {
    stopAfterBytes: maxBytes,
    yieldAfterCodeUnits: options.yieldAfterCodeUnits,
    yieldToEventLoop: options.yieldToEventLoop
  })).exceededLimit;
}
function getClipboardTextWriteMaxBytes(options, fallback = CLIPBOARD_TEXT_WRITE_MAX_BYTES) {
  return Number.isFinite(options?.maxBytes) && (options?.maxBytes ?? 0) > 0 ? Math.floor(options?.maxBytes ?? fallback) : fallback;
}
function assertClipboardTextWriteWithinLimit(text, options) {
  const maxBytes = getClipboardTextWriteMaxBytes(options);
  if (isClipboardTextByteLengthOverLimit(text, maxBytes)) {
    throw new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR);
  }
  return text;
}
async function assertClipboardTextWriteWithinLimitWithYield(text, options) {
  const maxBytes = getClipboardTextWriteMaxBytes(options);
  if (await isClipboardTextByteLengthOverLimitWithYield(text, maxBytes)) {
    throw new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR);
  }
  return text;
}
function isClipboardTextWriteTooLargeError(error) {
  return error instanceof Error && error.message.includes(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR);
}

// native/src/main/computer/action-contracts/computer-clipboard-paste-validation.ts
function validateComputerClipboardPasteText(text) {
  try {
    assertClipboardTextWriteWithinLimit(text);
  } catch (error) {
    if (isClipboardTextWriteTooLargeError(error)) {
      throw new RuntimeClientError("invalid_argument", CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR);
    }
    throw error;
  }
}
async function validateComputerClipboardPasteTextWithYield(text) {
  try {
    await assertClipboardTextWriteWithinLimitWithYield(text);
  } catch (error) {
    if (isClipboardTextWriteTooLargeError(error)) {
      throw new RuntimeClientError("invalid_argument", CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR);
    }
    throw error;
  }
}
function validateComputerClipboardPasteTextWithBoundedYield(text) {
  if (text.length <= CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS) {
    validateComputerClipboardPasteText(text);
    return;
  }
  return validateComputerClipboardPasteTextWithYield(text);
}

// native/src/main/computer/action-contracts/computer-provider-action-validation.ts
async function validateComputerProviderActionParams(method, params, platform = process.platform) {
  const app = requireNonEmptyString(params, "app");
  validateWindowTarget(params);
  switch (method) {
    case "click":
      validateElementOrCoordinates("Click", params);
      validatePositiveInteger(params, "clickCount");
      validateMouseButton(params);
      validateClickModifiers(params);
      return app;
    case "performSecondaryAction":
      requireNonNegativeInteger(params, "elementIndex");
      requireNonEmptyString(params, "action");
      return app;
    case "scroll":
      validateElementOrCoordinates("Scroll", params);
      validateScrollDirection(params);
      validatePositiveNumber(params, "pages");
      return app;
    case "drag":
      validateDragTarget(params);
      return app;
    case "typeText":
      if (params.elementIndex !== void 0) {
        requireNonNegativeInteger(params, "elementIndex");
      }
      requireNonEmptyString(params, "text");
      return app;
    case "pasteText":
      await validatePasteText(params);
      return app;
    case "pressKey":
      validatePressKey(params, platform);
      return app;
    case "hotkey":
      validateHotkey(params, platform);
      return app;
    case "setValue":
      requireNonNegativeInteger(params, "elementIndex");
      requireStringAllowingEmpty(params, "value");
      return app;
  }
}
function validateWindowTarget(params) {
  if (params.windowId !== void 0 && params.windowIndex !== void 0) {
    throw new RuntimeClientError(
      "invalid_argument",
      "Window targeting accepts either windowId or windowIndex, not both"
    );
  }
}
function validateElementOrCoordinates(actionName, params) {
  const hasElement = params.elementIndex !== void 0;
  const hasX = params.x !== void 0;
  const hasY = params.y !== void 0;
  if (!hasElement && !(hasX && hasY)) {
    throw new RuntimeClientError(
      "invalid_argument",
      `${actionName} requires elementIndex or both x and y`
    );
  }
  if (hasX !== hasY) {
    throw new RuntimeClientError(
      "invalid_argument",
      `${actionName} coordinates require both x and y`
    );
  }
  if (hasElement && (hasX || hasY)) {
    throw new RuntimeClientError(
      "invalid_argument",
      `${actionName} accepts either elementIndex or coordinate fields, not both`
    );
  }
  if (params.elementIndex !== void 0) {
    requireNonNegativeInteger(params, "elementIndex");
  }
  requireFiniteNumber(params, "x");
  requireFiniteNumber(params, "y");
}
function validateDragTarget(params) {
  const hasElementPair = params.fromElementIndex !== void 0 && params.toElementIndex !== void 0;
  const hasPartialElementPair = params.fromElementIndex !== void 0 || params.toElementIndex !== void 0;
  const coordinates = [params.fromX, params.fromY, params.toX, params.toY];
  const hasCoordinatePair = coordinates.every((coordinate) => coordinate !== void 0);
  const hasPartialCoordinatePair = coordinates.some((coordinate) => coordinate !== void 0);
  if (hasElementPair && hasCoordinatePair) {
    throw new RuntimeClientError(
      "invalid_argument",
      "Drag accepts either element indexes or coordinate fields, not both"
    );
  }
  if (hasPartialElementPair && !hasElementPair) {
    throw new RuntimeClientError(
      "invalid_argument",
      "Drag element targeting requires both fromElementIndex and toElementIndex"
    );
  }
  if (hasPartialCoordinatePair && !hasCoordinatePair) {
    throw new RuntimeClientError(
      "invalid_argument",
      "Drag coordinates require fromX, fromY, toX, and toY"
    );
  }
  if (!hasElementPair && !hasCoordinatePair) {
    throw new RuntimeClientError(
      "invalid_argument",
      "Drag requires fromElementIndex and toElementIndex, or all coordinate fields"
    );
  }
  if (hasElementPair) {
    requireNonNegativeInteger(params, "fromElementIndex");
    requireNonNegativeInteger(params, "toElementIndex");
  }
  if (hasCoordinatePair) {
    requireFiniteNumber(params, "fromX");
    requireFiniteNumber(params, "fromY");
    requireFiniteNumber(params, "toX");
    requireFiniteNumber(params, "toY");
  }
}
function validateMouseButton(params) {
  const mouseButton = params.mouseButton;
  if (mouseButton !== void 0 && mouseButton !== "left" && mouseButton !== "right" && mouseButton !== "middle") {
    throw new RuntimeClientError(
      "invalid_argument",
      "Unsupported mouseButton; expected left, right, or middle"
    );
  }
}
function validateClickModifiers(params) {
  if (params.modifiers === void 0) {
    return;
  }
  const modifiers = requireNonEmptyString(params, "modifiers");
  const message = computerUseClickModifiersValidationMessage(modifiers);
  if (message) {
    throw new RuntimeClientError("invalid_argument", message);
  }
}
function validateScrollDirection(params) {
  const direction = requireNonEmptyString(params, "direction");
  if (direction !== "up" && direction !== "down" && direction !== "left" && direction !== "right") {
    throw new RuntimeClientError(
      "invalid_argument",
      "Unsupported direction; expected up, down, left, or right"
    );
  }
}
function validatePressKey(params, platform) {
  const key = requireNonEmptyString(params, "key");
  const message = computerUsePressKeyValidationMessage(key);
  if (message) {
    throw new RuntimeClientError("invalid_argument", message);
  }
  assertComputerKeyComboAllowed(params, key, platform);
}
function validateHotkey(params, platform) {
  const key = requireNonEmptyString(params, "key");
  const message = computerUseHotkeyValidationMessage(key);
  if (message) {
    throw new RuntimeClientError("invalid_argument", message);
  }
  assertComputerKeyComboAllowed(params, key, platform);
}
function validatePasteText(params) {
  const text = requireNonEmptyString(params, "text");
  return validateComputerClipboardPasteTextWithBoundedYield(text);
}
function requireStringAllowingEmpty(params, key) {
  const value = params[key];
  if (typeof value !== "string") {
    throw new RuntimeClientError("invalid_argument", `Missing ${key}`);
  }
  return value;
}
function requireNonEmptyString(params, key) {
  const value = requireStringAllowingEmpty(params, key);
  if (value.length === 0) {
    throw new RuntimeClientError("invalid_argument", `Missing ${key}`);
  }
  return value;
}
function requireNonNegativeInteger(params, key) {
  const value = params[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new RuntimeClientError("invalid_argument", `${key} must be a non-negative integer`);
  }
  return value;
}
function requireFiniteNumber(params, key) {
  const value = params[key];
  if (value === void 0) {
    return void 0;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RuntimeClientError("invalid_argument", `${key} must be a finite number`);
  }
  return value;
}
function validatePositiveInteger(params, key) {
  const value = params[key];
  if (value === void 0) {
    return;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new RuntimeClientError("invalid_argument", `${key} must be a positive integer`);
  }
}
function validatePositiveNumber(params, key) {
  const value = params[key];
  if (value === void 0) {
    return;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RuntimeClientError("invalid_argument", `${key} must be a positive number`);
  }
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

// native/src/main/computer/desktop-script/actions/desktop-script-action.ts
function bridgeTool(method) {
  return {
    click: "click",
    performSecondaryAction: "perform_secondary_action",
    scroll: "scroll",
    drag: "drag",
    typeText: "type_text",
    pressKey: "press_key",
    hotkey: "hotkey",
    pasteText: "paste_text",
    setValue: "set_value"
  }[method];
}
function actionCapabilityKey(method) {
  const keys2 = {
    click: "click",
    performSecondaryAction: "performAction",
    scroll: "scroll",
    drag: "drag",
    typeText: "typeText",
    pressKey: "pressKey",
    hotkey: "hotkey",
    pasteText: "pasteText",
    setValue: "setValue"
  };
  return keys2[method];
}
function desktopActionWindowTarget(explicitWindowId, explicitWindowIndex, current) {
  if (explicitWindowId !== void 0) {
    return { windowId: explicitWindowId };
  }
  if (explicitWindowIndex !== void 0) {
    return { windowIndex: explicitWindowIndex };
  }
  if (current?.windowId !== null && current?.windowId !== void 0) {
    return { windowId: current.windowId };
  }
  if (current?.windowIndex !== null && current?.windowIndex !== void 0) {
    return { windowIndex: current.windowIndex };
  }
  return {};
}
function elementParam(snapshot, index) {
  if (index === void 0) {
    return void 0;
  }
  const element = snapshot?.elements?.find((candidate) => candidate.index === index);
  if (!element) {
    throw new RuntimeClientError(
      "element_not_found",
      `element ${index} is not in the current cached snapshot; run get-app-state again and use a fresh element index`
    );
  }
  return element;
}
var OBSERVATION_TOOLS = /* @__PURE__ */ new Set(["handshake", "list_apps", "list_windows", "get_app_state"]);
function isReplayableTool(tool, restoreWindow) {
  return OBSERVATION_TOOLS.has(tool) && !(tool === "get_app_state" && restoreWindow === true);
}

// native/src/main/runtime/orchestration/orchestration-error.ts
var OrchestrationError = class extends Error {
  code;
  data;
  constructor(code, message, data) {
    super(message);
    this.name = "OrchestrationError";
    this.code = code;
    this.data = data;
  }
};

// native/src/main/runtime/rpc/methods/orchestration/messaging/message-payload.ts
function parseRemoteWorkerPayload(payload) {
  if (!payload) {
    return {};
  }
  try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (
      // SAFETY: JSON is narrowed to a non-array object; its property values remain unknown.
      parsed
    ) : {};
  } catch {
    throw new OrchestrationError("invalid_argument", "Message payload must be valid JSON.");
  }
}
function parseMessageTaskId(payload) {
  if (!payload) {
    return void 0;
  }
  try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (
      // SAFETY: JSON is narrowed to a non-array object before inspecting this optional field.
      typeof parsed.taskId === "string" ? (
        // SAFETY: The preceding check confirms this field is a string.
        parsed.taskId
      ) : void 0
    ) : void 0;
  } catch {
    return void 0;
  }
}
function withMessageTaskId(payload, taskId) {
  const parsed = parseRemoteWorkerPayload(payload);
  return JSON.stringify({ ...parsed, taskId });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DesktopScriptRequestQueue,
  actionCapabilityKey,
  bridgeTool,
  bytesHash,
  canonical,
  canonicalHash,
  capability,
  classify,
  desktopActionWindowTarget,
  elementParam,
  identifier,
  intent,
  isHash,
  isReplayableTool,
  matchingReadback,
  operate,
  operationRecord,
  originalOperation,
  parseMessageTaskId,
  pendingOperations,
  provenOperation,
  rejection,
  spawnProcess,
  validIntent,
  validateComputerProviderActionParams,
  withMessageTaskId
});
