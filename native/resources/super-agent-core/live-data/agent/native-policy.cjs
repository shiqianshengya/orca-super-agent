"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// live/agent/native-policy.entry.ts
var native_policy_entry_exports = {};
__export(native_policy_entry_exports, {
  nativeMessage: () => nativeMessage,
  nativeTeamAllowsComputerUse: () => nativeTeamAllowsComputerUse
});
module.exports = __toCommonJS(native_policy_entry_exports);

// native/src/shared/orca-profiles/orca-cloud-team-policy.ts
var import_zod33 = require("zod");

// native/src/shared/schema/lazy-zod-schema.ts
var import_zod = require("zod");
var lazyResolvers = /* @__PURE__ */ new WeakMap();
function lazyZodSchema(factory) {
  let materialized;
  let maskedInternals;
  const resolve = () => {
    if (materialized === void 0) {
      materialized = factory();
      const meta = import_zod.globalRegistry.get(materialized);
      if (meta !== void 0) {
        import_zod.globalRegistry.add(proxy, meta);
      }
    }
    return materialized;
  };
  const internals = (schema) => {
    if (maskedInternals === void 0) {
      maskedInternals = new Proxy(schema._zod, {
        get(target, prop) {
          if (prop === "processJSONSchema") {
            return void 0;
          }
          return target[prop];
        },
        has(target, prop) {
          return prop === "processJSONSchema" ? false : Reflect.has(target, prop);
        }
      });
    }
    return maskedInternals;
  };
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        const schema = resolve();
        if (prop === "_zod") {
          return internals(schema);
        }
        const value = schema[prop];
        return typeof value === "function" ? value.bind(schema) : value;
      },
      has(_target, prop) {
        return Reflect.has(resolve(), prop);
      },
      ownKeys() {
        return Reflect.ownKeys(resolve());
      },
      getOwnPropertyDescriptor(_target, prop) {
        const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), prop);
        return descriptor ? { ...descriptor, configurable: true } : void 0;
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(resolve());
      }
    }
  );
  lazyResolvers.set(proxy, resolve);
  return proxy;
}
function unwrapLazyZodSchema(schema) {
  const resolve = lazyResolvers.get(schema);
  if (!resolve) {
    return schema;
  }
  return resolve();
}

// native/src/shared/orca-profiles/orca-cloud-team-policy.ts
var import_semver = require("semver");

// native/src/shared/plugins/catalog/plugin-marketplace.ts
var import_zod32 = require("zod");

// native/src/shared/text/display-text-safety.ts
var UNSAFE_DISPLAY_CHARACTER = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
var UNSAFE_DISPLAY_CHARACTERS = new RegExp(UNSAFE_DISPLAY_CHARACTER.source, "gu");
function stripUnsafeDisplayCharacters(value) {
  return value.replace(UNSAFE_DISPLAY_CHARACTERS, "");
}

// native/src/shared/plugins/manifest/plugin-display-text.ts
var LINE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
function sanitizePluginDisplayText(value) {
  return stripUnsafeDisplayCharacters(value.replace(LINE_BREAKS, " "));
}
function safePluginDisplayText(schema) {
  const safe = schema.overwrite(sanitizePluginDisplayText);
  return schema.minLength ? safe.min(schema.minLength, "must contain visible characters") : safe;
}

// native/src/shared/plugins/installation/plugin-install-lockfile.ts
var import_zod28 = require("zod");

// native/src/shared/plugins/manifest/plugin-manifest.ts
var import_zod27 = require("zod");

// native/src/shared/plugins/capabilities/plugin-capabilities.ts
var import_zod3 = require("zod");

// native/src/shared/plugins/manifest/plugin-engine-floor-keys.ts
var PLUGIN_ENUM_SINCE_KEY = "x-orca-enum-since";

// native/src/shared/plugins/workers/plugin-host-api-appearance.ts
var import_zod2 = require("zod");

// native/src/shared/plugins/workers/plugin-host-method-spec.ts
var ALL_SURFACES = ["worker", "panel", "editor"];
var WORKER_ONLY = ["worker"];
var spec = (entry) => entry;

// native/src/shared/plugins/workers/plugin-host-api-appearance.ts
var PLUGIN_APPEARANCE_SINCE = "1.4.251";
var revision = lazyZodSchema(() => import_zod2.z.string().regex(/^[a-f0-9]{64}$/));
var artifact = lazyZodSchema(
  () => import_zod2.z.string().min(1).max(16 * 1024)
);
var pluginAppearanceApplyParams = lazyZodSchema(
  () => import_zod2.z.strictObject({
    expectedRevision: revision,
    app: artifact,
    terminal: artifact
  })
);
var PLUGIN_APPEARANCE_API = {
  "appearance.read": spec({
    summary: "Reads the current desktop appearance revision for a conditional update.",
    since: 4,
    scope: "desktop",
    capability: "appearance:write",
    mutation: false,
    surfaces: WORKER_ONLY,
    params: import_zod2.z.strictObject({}).optional(),
    result: import_zod2.z.strictObject({ revision })
  }),
  "appearance.apply": spec({
    summary: "Publishes owned app/editor and terminal colors and selects them in the desktop. Returns publication, not renderer acknowledgement.",
    since: 4,
    scope: "desktop",
    capability: "appearance:write",
    mutation: true,
    surfaces: WORKER_ONLY,
    params: pluginAppearanceApplyParams,
    result: import_zod2.z.strictObject({
      revision,
      themeId: import_zod2.z.templateLiteral(["plugin:", import_zod2.z.string()]),
      mode: import_zod2.z.enum(["dark", "light"]),
      delivery: import_zod2.z.literal("published")
    })
  })
};

// native/src/shared/plugins/workers/plugin-host-api-1-8.ts
var PLUGIN_HOST_API_1_8_SINCE = "1.4.259";

// native/src/shared/plugins/workers/plugin-host-api-1-9.ts
var PLUGIN_HOST_API_1_9_SINCE = "1.4.259";

// native/src/shared/plugins/manifest/plugin-schema-field-docs.ts
var PLUGIN_SCHEMA_SINCE_V1 = "1.4.160";
var PLUGIN_MANIFEST_V2_SINCE = "1.4.245";
var PLUGIN_DERIVED_PUBLISHER_SINCE = "1.4.246";
var PLUGIN_PANEL_UI_SINCE = "1.4.246";
var PLUGIN_SOURCE_MODULES_SINCE = PLUGIN_PANEL_UI_SINCE;
var PLUGIN_PANEL_BRIDGE_SINCE = PLUGIN_PANEL_UI_SINCE;
var PLUGIN_EDITOR_FRAME_SINCE = "1.4.248";
var PLUGIN_HOOKS_SINCE = "1.4.248";
var PLUGIN_HOST_ACTIONS_SINCE = "1.4.248";
var PLUGIN_PANEL_PATH_ICON_SINCE = "1.4.274";
var PLUGIN_PANEL_WHEN_HIDDEN_SINCE = "1.4.291";
var PLUGIN_PATH_RUNTIME_RULES = "Relative to the plugin root; `..` segments and Windows device names such as `CON` are refused.";
function pluginPathFieldDoc(description, since, examples) {
  return pluginFieldDoc(`${description} ${PLUGIN_PATH_RUNTIME_RULES}`, since, examples);
}
function pluginFieldDoc(description, since, examples) {
  return examples ? { description, "x-orca-since": since, examples: [...examples] } : { description, "x-orca-since": since };
}

// native/src/shared/plugins/capabilities/plugin-capabilities.ts
var PLUGIN_CAPABILITY_KINDS = [
  "workspace:read",
  "workspace:write",
  "agent:read",
  "agent:launch",
  "terminal:send",
  "terminal:read",
  "notifications:show",
  "storage:own",
  "secrets:own",
  "settings:own",
  "appearance:write",
  "workspace:create",
  "automation:read",
  "automation:write",
  "history:read"
];
var PLUGIN_CAPABILITY_SINCE = {
  "workspace:read": PLUGIN_SCHEMA_SINCE_V1,
  "workspace:write": PLUGIN_HOST_ACTIONS_SINCE,
  "agent:read": PLUGIN_MANIFEST_V2_SINCE,
  "agent:launch": PLUGIN_HOST_ACTIONS_SINCE,
  "terminal:send": PLUGIN_SCHEMA_SINCE_V1,
  "terminal:read": PLUGIN_HOST_ACTIONS_SINCE,
  "notifications:show": PLUGIN_SCHEMA_SINCE_V1,
  "storage:own": PLUGIN_MANIFEST_V2_SINCE,
  "secrets:own": PLUGIN_MANIFEST_V2_SINCE,
  "settings:own": PLUGIN_SCHEMA_SINCE_V1,
  "appearance:write": PLUGIN_APPEARANCE_SINCE,
  "workspace:create": PLUGIN_HOST_API_1_8_SINCE,
  "automation:read": PLUGIN_HOST_API_1_8_SINCE,
  "automation:write": PLUGIN_HOST_API_1_8_SINCE,
  "history:read": PLUGIN_HOST_API_1_9_SINCE
};
var PLUGIN_V1_CAPABILITY_ALIASES = /* @__PURE__ */ new Map([
  ["storage", ["storage:own"]],
  ["secrets", ["secrets:own"]],
  ["events:subscribe", ["workspace:read", "agent:read"]]
]);
var pluginCapabilitySchema = import_zod3.z.object({
  kind: import_zod3.z.enum(PLUGIN_CAPABILITY_KINDS).meta({
    ...pluginFieldDoc("Capability granted on user consent.", PLUGIN_SCHEMA_SINCE_V1),
    [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_CAPABILITY_SINCE
  })
}).strict().meta({ id: "Capability", description: "A host API the plugin may call once the user consents." });

// native/src/shared/plugins/manifest/plugin-manifest-engine-range.ts
var import_zod4 = require("zod");
var orcaEngineRangeSchema = lazyZodSchema(
  () => import_zod4.z.string().max(64).regex(/^>=\d+\.\d+\.\d+$/, 'must be a ">=x.y.z" version range')
);
function satisfiesOrcaEngineRange(hostVersion, range) {
  const minimum = range.slice(2);
  const parse = (value) => value.split(/[-+]/)[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
  const host = parse(hostVersion);
  const min = parse(minimum);
  for (let i = 0; i < 3; i++) {
    const a = host[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) {
      return a > b;
    }
  }
  return !/^[^+]*-/.test(hostVersion);
}

// native/src/shared/plugins/contributions/plugin-contribution-points.ts
var import_zod22 = require("zod");

// native/src/shared/plugins/contributions/plugin-command-contribution.ts
var import_zod6 = require("zod");

// native/src/shared/plugins/contributions/plugin-command-actions.ts
var PLUGIN_COMMAND_ALIAS_ACTION_IDS = [
  "worktree.history.back",
  "worktree.history.forward",
  "sidebar.left.toggle",
  "sidebar.sleepingWorkspaces.toggle",
  "floatingWorkspace.maximize",
  "tab.rename",
  "workspace.rename",
  "workspace.openBoard",
  "view.tasks",
  "sidebar.right.toggle",
  "sidebar.explorer.toggle",
  "sidebar.search.toggle",
  "sidebar.sourceControl.toggle",
  "sidebar.checks.toggle",
  "sidebar.ports.toggle"
];
var PLUGIN_COMMAND_ACTION_SINCE = {
  "worktree.history.back": PLUGIN_SCHEMA_SINCE_V1,
  "worktree.history.forward": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.left.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.sleepingWorkspaces.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "floatingWorkspace.maximize": PLUGIN_SCHEMA_SINCE_V1,
  "tab.rename": PLUGIN_SCHEMA_SINCE_V1,
  "workspace.rename": PLUGIN_SCHEMA_SINCE_V1,
  "workspace.openBoard": PLUGIN_SCHEMA_SINCE_V1,
  "view.tasks": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.right.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.explorer.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.search.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.sourceControl.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.checks.toggle": PLUGIN_SCHEMA_SINCE_V1,
  "sidebar.ports.toggle": PLUGIN_SCHEMA_SINCE_V1
};
var PLUGIN_COMMAND_ALIAS_ACTION_ID_SET = new Set(PLUGIN_COMMAND_ALIAS_ACTION_IDS);
function isPluginCommandAliasActionId(value) {
  return PLUGIN_COMMAND_ALIAS_ACTION_ID_SET.has(value);
}

// native/src/shared/plugins/manifest/plugin-manifest-fields.ts
var import_zod5 = require("zod");

// native/src/shared/plugins/installation/plugin-path-safety.ts
var WINDOWS_DEVICE_NAME_RE = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\..*)?$/i;
var WINDOWS_FORBIDDEN_CHAR_RE = /[<>:"|?*]/;
var PATH_SEGMENT = String.raw`[^<>:"|?*\x00-\x1f\\/]*[^<>:"|?*\x00-\x1f\\/. ]`;
var PLUGIN_RELATIVE_PATH_RE = new RegExp(`^${PATH_SEGMENT}(?:[\\\\/]${PATH_SEGMENT})*$`);
var PLUGIN_REPOSITORY_PATH_RE = new RegExp(`^${PATH_SEGMENT}(?:/${PATH_SEGMENT})*$`);
function pluginPathSegmentError(segment) {
  if (segment.length === 0 || segment === "." || segment === "..") {
    return "empty and dot path segments are not allowed";
  }
  if (segment.endsWith(".") || segment.endsWith(" ")) {
    return "path segments may not end with a dot or space";
  }
  if (WINDOWS_FORBIDDEN_CHAR_RE.test(segment) || [...segment].some((character) => character.charCodeAt(0) <= 31)) {
    return "path segment contains a Windows-forbidden character or alternate-data-stream colon";
  }
  if (WINDOWS_DEVICE_NAME_RE.test(segment)) {
    return "path segment is a Windows reserved device name";
  }
  return null;
}
function pluginRelativePathError(value) {
  if (value.length === 0 || value.startsWith("/") || value.startsWith("\\")) {
    return "must be a non-empty relative path";
  }
  const segments = value.split(/[\\/]/);
  for (const segment of segments) {
    const error = pluginPathSegmentError(segment);
    if (error) {
      return error;
    }
  }
  return null;
}
function isSafePluginRelativePath(value) {
  return pluginRelativePathError(value) === null;
}
function isPluginRepositoryPath(value) {
  return PLUGIN_REPOSITORY_PATH_RE.test(value) && pluginRelativePathError(value) === null;
}

// native/src/shared/plugins/installation/plugin-id-format.ts
var PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var DANGEROUS_PLUGIN_NAMES = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
var PLUGIN_ID_MAX_LENGTH = 64;
function isSafePluginId(id) {
  return typeof id === "string" && id.length <= PLUGIN_ID_MAX_LENGTH && PLUGIN_ID_RE.test(id) && !DANGEROUS_PLUGIN_NAMES.has(id);
}
function isReservedPluginName(id) {
  return DANGEROUS_PLUGIN_NAMES.has(id);
}

// native/src/shared/plugins/manifest/plugin-manifest-fields.ts
var RELATIVE_PATH_MESSAGE = "must be a portable relative path inside the plugin directory";
var pluginIdSchema = lazyZodSchema(
  () => import_zod5.z.string().max(PLUGIN_ID_MAX_LENGTH).regex(PLUGIN_ID_RE, "must be kebab-case (a-z, 0-9, dashes)").refine((id) => !isReservedPluginName(id), "must not be a reserved name")
);
var pluginRelativePathSchema = lazyZodSchema(
  () => import_zod5.z.string().min(1).max(1024).regex(PLUGIN_RELATIVE_PATH_RE, RELATIVE_PATH_MESSAGE).refine(
    (value) => !PLUGIN_RELATIVE_PATH_RE.test(value) || isSafePluginRelativePath(value),
    RELATIVE_PATH_MESSAGE
  )
);
var pluginRelativeDirectorySchema = lazyZodSchema(
  () => import_zod5.z.string().min(1).max(1024).transform((value) => value.replace(/[\\/]+$/, "")).refine(isSafePluginRelativePath, RELATIVE_PATH_MESSAGE)
);
var pluginCommandIdSchema = lazyZodSchema(
  () => import_zod5.z.string().min(1).max(256).regex(/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/, "must be a portable command id")
);

// native/src/shared/plugins/contributions/plugin-command-contribution.ts
var PLUGIN_COMMAND_LIMIT = 256;
var PLUGIN_COMMAND_REPLACES_SINCE = "1.4.248";
var pluginCommandWhenSchema = lazyZodSchema(() => import_zod6.z.enum(["global", "workspace"]));
var PLUGIN_COMMAND_WHEN_SINCE = {
  [PLUGIN_ENUM_SINCE_KEY]: { global: PLUGIN_SCHEMA_SINCE_V1, workspace: PLUGIN_MANIFEST_V2_SINCE }
};
var pluginCommandContributionSchema = import_zod6.z.object({
  id: pluginCommandIdSchema.meta(
    pluginFieldDoc(
      "Command id, unique among this plugin's commands. Dotted namespaces are allowed.",
      PLUGIN_SCHEMA_SINCE_V1,
      ["jupyter.restartKernel"]
    )
  ),
  title: safePluginDisplayText(import_zod6.z.string().min(1).max(256)).meta(
    pluginFieldDoc("Title shown in the command palette.", PLUGIN_SCHEMA_SINCE_V1, [
      "Restart kernel"
    ])
  ),
  when: pluginCommandWhenSchema.optional().meta({
    ...pluginFieldDoc(
      "Where the command is available. `workspace` hides it when no workspace is active. Defaults to `global`.",
      PLUGIN_SCHEMA_SINCE_V1
    ),
    ...PLUGIN_COMMAND_WHEN_SINCE
  }),
  action: pluginCommandIdSchema.optional().meta({
    ...pluginFieldDoc(
      "Built-in Orca action this command runs. A command with an action is declarative and never starts the plugin worker; one without needs `main`.",
      PLUGIN_SCHEMA_SINCE_V1,
      ["view.tasks"]
    ),
    // Why: the runtime refinement accepts exactly this set, so editors can complete it.
    enum: [...PLUGIN_COMMAND_ALIAS_ACTION_IDS],
    [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_COMMAND_ACTION_SINCE
  }),
  replaces: pluginCommandIdSchema.optional().meta({
    ...pluginFieldDoc(
      "Built-in Orca action this worker command runs in place of, from its shortcut, the palette or a menu. To also run Orca\u2019s own, the command calls `commands.run` with the action (`workspace:write`); that never reaches a replacement. If the worker fails or takes over 2 s, Orca runs its own. The person sees it before approving and can turn it off in Settings; when two plugins replace one action, the one installed first does.",
      PLUGIN_COMMAND_REPLACES_SINCE,
      ["view.tasks"]
    ),
    enum: [...PLUGIN_COMMAND_ALIAS_ACTION_IDS]
  })
}).strict().meta({
  id: "CommandContribution",
  description: "A command palette entry. Requires the `declarative` execution profile or higher."
});

// native/src/shared/plugins/contributions/plugin-content-pack-contributions.ts
var import_zod8 = require("zod");

// native/src/shared/agent-launch/catalog/tui-agent-display-names.ts
var TUI_AGENT_DISPLAY_NAMES = {
  claude: "Claude",
  "claude-agent-teams": "Claude Agent Teams",
  codebuddy: "CodeBuddy",
  openclaude: "OpenClaude",
  codex: "Codex",
  devin: "Devin",
  ante: "Ante",
  trae: "Trae",
  muse: "Muse",
  dsh: "DeepSeek Harness",
  reasonix: "Reasonix",
  zcode: "ZCode",
  autohand: "Autohand Code",
  opencode: "OpenCode",
  opencode2: "OpenCode 2",
  "mimo-code": "MiMo Code",
  pi: "Pi",
  omp: "OMP",
  "prime-agent": "Prime Agent",
  qoder: "Qoder CLI",
  "qoder-cn": "Qoder CLI China",
  antigravity: "Antigravity",
  aider: "Aider",
  goose: "Goose",
  amp: "Amp",
  kilo: "Kilocode",
  kiro: "Kiro",
  crush: "Charm",
  aug: "Auggie",
  cline: "Cline",
  codebuff: "Codebuff",
  freebuff: "Freebuff",
  "command-code": "Command Code",
  continue: "Continue",
  cursor: "Cursor",
  droid: "Droid",
  kimi: "Kimi",
  "mistral-vibe": "Mistral Vibe",
  "qwen-code": "Qwen Code",
  rovo: "Rovo Dev",
  hermes: "Hermes",
  openclaw: "OpenClaw",
  copilot: "GitHub Copilot",
  grok: "Grok",
  jcode: "Jcode"
};
var ALL_TUI_AGENTS = Object.keys(TUI_AGENT_DISPLAY_NAMES);

// native/src/shared/keybindings/definitions-support.ts
function platformBindings(bindings) {
  return {
    darwin: bindings,
    linux: bindings,
    win32: bindings
  };
}

// native/src/shared/keybindings/definitions-core-1.ts
var KEYBINDING_DEFINITION_CORE_1 = [
  {
    id: "worktree.quickOpen",
    title: "Go to File",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "global", "file", "quick open"],
    defaultBindings: platformBindings(["Mod+P"])
  },
  {
    id: "app.settings",
    title: "Open Settings",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "settings", "preferences"],
    // macOS convention: ⌘, opens Settings; keep Ctrl+, on Windows/Linux for terminal apps such as Codex.
    defaultBindings: { darwin: ["Mod+Comma"], linux: [], win32: [] },
    // Why: ⌘, was unbound from #23136 until now, so a user may have assigned it to another action.
    implicitDefaultYields: true,
    conflictGroup: "menu"
  },
  {
    id: "app.forceReload",
    title: "Force Reload",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "reload", "refresh", "force"],
    defaultBindings: platformBindings(["Mod+Shift+R"]),
    conflictGroup: "menu"
  },
  {
    id: "worktree.palette",
    title: "Search everything",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "global", "search", "palette", "switch worktree", "jump"],
    defaultBindings: platformBindings(["Mod+K"])
  },
  {
    id: "worktree.navigateUp",
    title: "Previous worktree",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "global", "worktree", "previous", "up"],
    defaultBindings: platformBindings(["Mod+Shift+ArrowUp"]),
    // Why: default Mod+Shift+Up is the field's select-to-start.
    allowInTextField: "non-default-chords",
    runsInChatPrompt: true
  },
  {
    id: "worktree.navigateDown",
    title: "Next worktree",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "global", "worktree", "next", "down"],
    defaultBindings: platformBindings(["Mod+Shift+ArrowDown"]),
    // Why: default Mod+Shift+Down is the field's select-to-end.
    allowInTextField: "non-default-chords",
    runsInChatPrompt: true
  },
  {
    id: "workspace.create",
    title: "Create worktree",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "global", "worktree", "create", "new workspace"],
    defaultBindings: platformBindings(["Mod+N", "Mod+Shift+N"])
  },
  {
    id: "workspace.rename",
    title: "Rename worktree",
    group: "Global",
    scope: "global",
    conflictGroup: "workspace-shell",
    searchKeywords: ["shortcut", "global", "worktree", "rename", "workspace", "title"],
    // Why: macOS only — Windows/Linux Ctrl+Alt+R has no safe default (Ctrl+R reverse-search, Ctrl+Shift+R reload are taken).
    defaultBindings: {
      darwin: ["Mod+Alt+R"],
      linux: [],
      win32: []
    }
  },
  {
    id: "workspace.delete",
    title: "Delete Selected Workspace",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "global",
      "workspace",
      "selected workspace",
      "sidebar",
      "worktree",
      "delete",
      "remove",
      "trash"
    ],
    // Why: Backspace avoids the terminal pane's D-based split shortcuts on every platform.
    defaultBindings: platformBindings(["Mod+Shift+Backspace"])
  },
  {
    id: "workspace.openBoard",
    title: "Toggle Workspace Board",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "global",
      "workspace",
      "board",
      "kanban",
      "worktree",
      "toggle",
      "open",
      "close"
    ],
    // Why: configurable but unbound by default, to not take a global chord from terminal/browser/editor users.
    defaultBindings: platformBindings([]),
    allowInTerminal: true
  },
  {
    id: "dashboard.toggle",
    title: "Toggle Agent Dashboard",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "global",
      "agent",
      "agents",
      "dashboard",
      "kanban",
      "board",
      "toggle",
      "open",
      "close"
    ],
    // Experimental surfaces stay unbound rather than claim terminal users’ global chords, matching workspace.openBoard.
    defaultBindings: platformBindings([]),
    allowInTerminal: true
  },
  {
    id: "workspace.selectByIndex",
    title: "Select Workspace 1\u20139",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "global",
      "workspace",
      "worktree",
      "select",
      "switch",
      "number",
      "digit",
      "1-9",
      "index"
    ],
    // Why: one remappable row covers the whole 1-9 range (stored chord is a representative; any of 1-9 fires it).
    defaultBindings: platformBindings(["Mod+1"])
  },
  {
    id: "voice.dictation",
    title: "Dictation",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "dictation", "voice", "speech", "microphone"],
    defaultBindings: platformBindings(["Mod+E"])
  },
  {
    id: "view.tasks",
    title: "Open Tasks",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "tasks", "github issues", "linear"],
    defaultBindings: platformBindings([])
  },
  {
    id: "view.plugins",
    title: "Open Plugins",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "plugins", "extensions", "marketplace"],
    defaultBindings: { darwin: ["Mod+Alt+X"], linux: ["Mod+Shift+Y"], win32: ["Mod+Shift+Y"] }
  },
  {
    id: "sidebar.left.toggle",
    title: "Toggle Sidebar",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "left"],
    defaultBindings: platformBindings(["Mod+B"])
  },
  {
    id: "sidebar.right.toggle",
    title: "Toggle Right Sidebar",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "right"],
    defaultBindings: platformBindings(["Mod+L"])
  },
  {
    id: "sidebar.explorer.toggle",
    title: "Show Explorer",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "explorer", "files"],
    defaultBindings: platformBindings(["Mod+Shift+E"])
  },
  {
    id: "sidebar.search.toggle",
    title: "Show Search",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "search"],
    defaultBindings: platformBindings(["Mod+Shift+F"])
  },
  {
    id: "sidebar.sourceControl.toggle",
    title: "Show Source Control",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "source control", "git"],
    defaultBindings: platformBindings(["Mod+Shift+G"])
  },
  {
    id: "sidebar.checks.toggle",
    title: "Show Checks",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "checks", "ci"],
    defaultBindings: platformBindings([])
  },
  {
    id: "sidebar.ports.toggle",
    title: "Show Ports",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "ports"],
    defaultBindings: {
      darwin: ["Mod+Shift+I"],
      linux: [],
      win32: []
    }
  },
  {
    id: "sidebar.sleepingWorkspaces.toggle",
    title: "Toggle Sleeping Workspaces",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "sidebar",
      "sleeping",
      "asleep",
      "workspaces",
      "worktree",
      "filter",
      "show",
      "hide"
    ],
    // Why: ship unbound (issue #5209 asks users to assign it), avoiding a claimed cross-platform chord.
    defaultBindings: platformBindings([])
  },
  {
    id: "sidebar.focusWorktreeList",
    title: "Focus worktree list",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "worktree", "focus"],
    // Why: keep zoom.reset on the browser-standard Mod+0; this chord was unreachable while it shared that default (#8584).
    defaultBindings: platformBindings(["Mod+Shift+0"])
  },
  {
    id: "floatingTerminal.toggle",
    title: "Toggle Floating Terminal",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "floating terminal", "terminal"],
    defaultBindings: platformBindings(["Mod+Alt+A"]),
    allowInTerminal: true
  },
  {
    id: "floatingWorkspace.maximize",
    title: "Maximize Floating Workspace Panel",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "floating",
      "workspace",
      "panel",
      "floating workspace",
      "workspace panel",
      "maximize",
      "expand"
    ],
    // Why: pairs with floatingTerminal.toggle (Cmd+Opt+A) so maximize stays one-handed; macOS-only, Linux/Windows unbound.
    defaultBindings: {
      darwin: ["Mod+Alt+Shift+A"],
      linux: [],
      win32: []
    },
    allowInTerminal: true
  }
];

// native/src/shared/keybindings/definitions-core-2.ts
var KEYBINDING_DEFINITION_CORE_2 = [
  {
    id: "floatingWorkspace.minimize",
    title: "Minimize Floating Workspace Panel",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "floating",
      "workspace",
      "panel",
      "floating workspace",
      "workspace panel",
      "minimize",
      "hide"
    ],
    // Why: unbound everywhere since floatingTerminal.toggle owns show/hide; this exists only for an explicit user-bound "hide panel" shortcut.
    defaultBindings: {
      darwin: [],
      linux: [],
      win32: []
    },
    allowInTerminal: true
  },
  {
    id: "zoom.in",
    title: "Zoom In",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "zoom", "in", "scale"],
    defaultBindings: platformBindings(["Mod+Equal", "Mod+Shift+Plus", "Mod+NumpadAdd"])
  },
  {
    id: "zoom.out",
    title: "Zoom Out",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "zoom", "out", "scale"],
    defaultBindings: platformBindings(["Mod+Minus", "Mod+NumpadSubtract"])
  },
  {
    id: "zoom.reset",
    title: "Reset Size",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "zoom", "reset", "size", "actual"],
    defaultBindings: platformBindings(["Mod+0"])
  },
  {
    id: "worktree.history.back",
    title: "Worktree History Back",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "worktree", "history", "back"],
    defaultBindings: platformBindings(["Mod+Alt+ArrowLeft"])
  },
  {
    id: "worktree.history.forward",
    title: "Worktree History Forward",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "worktree", "history", "forward"],
    defaultBindings: platformBindings(["Mod+Alt+ArrowRight"])
  },
  {
    id: "tab.newTerminal",
    title: "New terminal tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "terminal", "new"],
    defaultBindings: platformBindings(["Mod+T"])
  },
  {
    id: "tab.newAgent",
    title: "New agent tab (default agent)",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "agent", "new", "default", "launch"],
    // Why: macOS only — Windows Ctrl+Alt is AltGr and Linux Ctrl+Alt+T is the desktop "open terminal", so no safe default there.
    defaultBindings: {
      darwin: ["Mod+Alt+T"],
      linux: [],
      win32: []
    }
  },
  {
    id: "tab.newBrowser",
    title: "New browser tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "browser", "new"],
    defaultBindings: platformBindings(["Mod+Shift+B"])
  },
  {
    id: "tab.newBrowserSplitRight",
    title: "New browser tab in right split",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "browser", "new", "split", "right", "side", "pane"],
    // Why: macOS only — Ctrl+Alt+letter is AltGr text input on Windows/Linux.
    defaultBindings: {
      darwin: ["Mod+Alt+B"],
      linux: [],
      win32: []
    }
  },
  {
    id: "tab.newSimulator",
    title: "New mobile emulator tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "simulator", "emulator", "mobile", "ios", "new"],
    // Why: keep explorer on Mod+Shift+E (VS Code muscle memory); emulator is macOS-only and less common, so it yields to a free chord (#8533).
    defaultBindings: {
      darwin: ["Mod+Alt+Shift+E"],
      linux: [],
      win32: []
    }
  },
  {
    id: "tab.newMarkdown",
    title: "New markdown tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "markdown", "file", "new"],
    defaultBindings: platformBindings(["Mod+Shift+M"])
  },
  {
    id: "tab.openMarkdown",
    title: "Open markdown tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "markdown", "file", "open"],
    defaultBindings: platformBindings(["Mod+Shift+O"])
  },
  {
    id: "tab.close",
    title: "Close active tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "close", "tab", "pane"],
    defaultBindings: platformBindings(["Mod+W"])
  },
  {
    id: "tab.closeAll",
    title: "Close all editor tabs",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "close", "all", "tabs", "files", "editors"],
    defaultBindings: platformBindings(["Mod+Alt+W"])
  },
  {
    id: "tab.rename",
    title: "Rename active tab",
    group: "Tabs",
    scope: "tabs",
    conflictGroup: "workspace-shell",
    searchKeywords: ["shortcut", "tab", "rename", "title", "label"],
    // Why: macOS only — Cmd+R is free in app/terminal focus; on Windows/Linux Ctrl+R is shell reverse-search, so left unbound.
    defaultBindings: {
      darwin: ["Mod+R"],
      linux: [],
      win32: []
    }
  },
  {
    id: "tab.reopenClosed",
    title: "Reopen closed tab",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "reopen", "restore", "closed"],
    defaultBindings: platformBindings(["Mod+Shift+T"])
  },
  {
    id: "tab.nextSameType",
    title: "Next tab (same type)",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "next", "switch", "cycle"],
    // Why: the widespread "switch tab" chord (Mod+Shift+Bracket) now drives all-types cycling; same-type moved to Mod+Alt for new installs.
    defaultBindings: platformBindings(["Mod+Alt+BracketRight"])
  },
  {
    id: "tab.previousSameType",
    title: "Previous tab (same type)",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "previous", "switch", "cycle"],
    defaultBindings: platformBindings(["Mod+Alt+BracketLeft"])
  },
  {
    id: "tab.nextAllTypes",
    title: "Next tab (all types)",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "next", "switch", "cycle", "all", "any"],
    defaultBindings: platformBindings(["Mod+Shift+BracketRight"])
  },
  {
    id: "tab.previousAllTypes",
    title: "Previous tab (all types)",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "previous", "switch", "cycle", "all", "any"],
    defaultBindings: platformBindings(["Mod+Shift+BracketLeft"])
  },
  {
    id: "tab.previousRecent",
    title: "Previous recent tab",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "recent", "mru", "switch", "last used"],
    defaultBindings: platformBindings(["Ctrl+Tab"]),
    allowInTerminal: true
  },
  {
    id: "tab.nextTerminal",
    title: "Next terminal tab",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "terminal", "next", "switch"],
    defaultBindings: platformBindings(["Ctrl+PageDown"]),
    allowInTerminal: true
  },
  {
    id: "tab.previousTerminal",
    title: "Previous terminal tab",
    group: "Tab Navigation",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "terminal", "previous", "switch"],
    defaultBindings: platformBindings(["Ctrl+PageUp"]),
    allowInTerminal: true
  },
  {
    id: "tab.selectByIndex",
    title: "Select Tab 1\u20139",
    group: "Tab Navigation",
    scope: "tabs",
    // Separate workspace/tab digit conflict groups allow modifier swaps; resolveWindowShortcutAction checks workspace ranges first.
    searchKeywords: ["shortcut", "tab", "select", "switch", "number", "digit", "1-9", "index"],
    // Why: representative chord for the 1-9 range (see workspace.selectByIndex); each platform avoids the workspace-jump chord (Mod+1-9).
    defaultBindings: {
      darwin: ["Ctrl+1"],
      linux: ["Alt+1"],
      win32: ["Alt+1"]
    }
  },
  {
    id: "tab.openQuickCommandsMenu",
    title: "Toggle Quick Commands menu",
    group: "Quick Commands",
    scope: "tabs",
    // Why: this tab-scoped action is also routed through the main-window allowlist, so Settings must warn when it shadows global chords.
    conflictGroup: "global",
    searchKeywords: ["shortcut", "quick", "command", "menu", "tab", "group", "toggle"],
    defaultBindings: platformBindings([])
  },
  {
    id: "browser.find",
    title: "Find in Browser",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "find", "search"],
    defaultBindings: platformBindings(["Mod+F"])
  },
  {
    id: "browser.back",
    title: "Go Back in Browser",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "history", "back", "previous"],
    defaultBindings: {
      darwin: ["Mod+BracketLeft"],
      linux: ["Alt+ArrowLeft"],
      win32: ["Alt+ArrowLeft"]
    }
  },
  {
    id: "browser.forward",
    title: "Go Forward in Browser",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "history", "forward", "next"],
    defaultBindings: {
      darwin: ["Mod+BracketRight"],
      linux: ["Alt+ArrowRight"],
      win32: ["Alt+ArrowRight"]
    }
  },
  {
    id: "browser.showHistory",
    title: "Show Browser History",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "history", "visited", "clear"],
    // Why Chrome's split: Ctrl+Y is redo (and readline yank) in pages on Linux/Windows.
    defaultBindings: { darwin: ["Mod+Y"], linux: ["Mod+H"], win32: ["Mod+H"] }
  }
];

// native/src/shared/keybindings/definitions-core-3.ts
var KEYBINDING_DEFINITION_CORE_3 = [
  {
    id: "browser.reload",
    title: "Reload Browser Page",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "reload", "refresh"],
    defaultBindings: platformBindings(["Mod+R"])
  },
  {
    id: "browser.hardReload",
    title: "Hard Reload Browser Page",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "reload", "refresh", "cache"],
    defaultBindings: platformBindings(["Mod+Shift+R"])
  },
  {
    id: "browser.focusAddressBar",
    title: "Focus Browser Address Bar",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "address", "url", "location"],
    defaultBindings: platformBindings(["Mod+L"])
  },
  {
    id: "browser.grabElement",
    title: "Grab Page Element",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "grab", "copy", "element"],
    defaultBindings: platformBindings(["Mod+C"])
  },
  {
    id: "browser.annotateElement",
    title: "Annotate Page Element",
    group: "Browser",
    scope: "browser",
    searchKeywords: ["shortcut", "browser", "annotate", "comment", "element"],
    // Why: Ctrl+Shift+C is terminal copy on Linux/Windows, including web terminals in the page.
    defaultBindings: {
      darwin: ["Mod+Shift+C"],
      linux: ["Alt+Shift+N"],
      win32: ["Alt+Shift+N"]
    }
  },
  {
    id: "editor.find",
    title: "Find in editor",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "find", "search"],
    defaultBindings: platformBindings(["Mod+F"])
  },
  {
    id: "editor.replace",
    title: "Replace in editor",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "replace", "find", "search"],
    // Why: match the source editor's native replace shortcut per platform.
    defaultBindings: {
      darwin: ["Mod+Alt+F"],
      linux: ["Mod+H"],
      win32: ["Mod+H"]
    }
  },
  {
    id: "editor.save",
    title: "Save File",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "save"],
    defaultBindings: platformBindings(["Mod+S"])
  },
  {
    id: "editor.markdownPreview",
    title: "Show Markdown Preview",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "markdown", "preview"],
    defaultBindings: platformBindings(["Mod+Shift+V"])
  },
  {
    id: "editor.toggleWordWrap",
    title: "Toggle Word Wrap",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "word wrap", "wrap", "long lines", "soft wrap"],
    // Why: Alt+Z matches VS Code; bare Alt+letter is not AltGr, so it stays cross-platform (#9974).
    defaultBindings: platformBindings(["Alt+Z"])
  },
  {
    id: "editor.toggleChangesView",
    title: "Toggle Changes View",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "changes", "diff", "diff viewer", "uncommitted", "edit"],
    // Why: unbound by default so it never collides with existing chords; users opt in via Settings.
    defaultBindings: platformBindings([])
  },
  {
    id: "editor.copyContext",
    title: "Copy Context",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "copy", "context"],
    defaultBindings: platformBindings(["Mod+Alt+C"])
  },
  // Why: F7 / Shift+F7 mirror VS Code / JetBrains diff-change nav; function keys are safe bare/Shift, so both opt into allowBareKeybindings.
  {
    id: "editor.previousChange",
    title: "Go to Previous Change",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "diff", "change", "hunk", "previous"],
    defaultBindings: platformBindings(["Shift+F7"]),
    allowBareKeybindings: true
  },
  {
    id: "editor.nextChange",
    title: "Go to Next Change",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "diff", "change", "hunk", "next"],
    defaultBindings: platformBindings(["F7"]),
    allowBareKeybindings: true
  },
  {
    id: "editor.addReviewNote",
    title: "Add Review Note",
    group: "Editors",
    scope: "editor",
    searchKeywords: ["shortcut", "editor", "markdown", "note", "comment", "annotation", "review"],
    // Why: Ctrl+Alt+letter is AltGr text input on Windows/Linux, so an editor default must not reserve chars like Polish `ń`.
    defaultBindings: platformBindings(["Mod+Shift+A"])
  },
  {
    id: "sourceControl.sendReviewNotes",
    title: "Send Review Notes to Agent",
    group: "Global",
    scope: "global",
    // Global capture also fires in editors; include editor collisions such as Add Review Note in Settings warnings.
    conflictGroup: "editor",
    searchKeywords: [
      "shortcut",
      "source control",
      "diff",
      "notes",
      "send",
      "agent",
      "review",
      "annotate"
    ],
    // Why: unbound by default so it never collides with existing chords; users opt in via Settings.
    defaultBindings: platformBindings([])
  },
  {
    id: "fileExplorer.undo",
    title: "Undo file operation",
    group: "File Explorer",
    scope: "fileExplorer",
    searchKeywords: ["shortcut", "file explorer", "undo"],
    defaultBindings: platformBindings(["Mod+Z"])
  },
  {
    id: "fileExplorer.redo",
    title: "Redo file operation",
    group: "File Explorer",
    scope: "fileExplorer",
    searchKeywords: ["shortcut", "file explorer", "redo"],
    defaultBindings: {
      darwin: ["Mod+Shift+Z"],
      linux: ["Mod+Shift+Z", "Ctrl+Y"],
      win32: ["Mod+Shift+Z", "Ctrl+Y"]
    }
  },
  {
    id: "fileExplorer.copyPath",
    title: "Copy file path",
    group: "File Explorer",
    scope: "fileExplorer",
    searchKeywords: ["shortcut", "file explorer", "copy", "path"],
    defaultBindings: {
      darwin: ["Mod+Alt+C"],
      linux: ["Alt+Shift+C"],
      win32: ["Alt+Shift+C"]
    }
  },
  {
    id: "fileExplorer.copyRelativePath",
    title: "Copy relative file path",
    group: "File Explorer",
    scope: "fileExplorer",
    searchKeywords: ["shortcut", "file explorer", "copy", "relative", "path"],
    defaultBindings: platformBindings(["Mod+Alt+Shift+C"])
  },
  {
    id: "fileExplorer.delete",
    title: "Delete file",
    group: "File Explorer",
    scope: "fileExplorer",
    searchKeywords: ["shortcut", "file explorer", "delete", "remove", "trash"],
    defaultBindings: {
      darwin: ["Mod+Backspace", "Delete"],
      linux: ["Delete"],
      win32: ["Delete"]
    },
    allowBareKeybindings: true
  },
  {
    id: "fileExplorer.toggleDotfiles",
    title: "Toggle dotfiles",
    group: "File Explorer",
    scope: "fileExplorer",
    searchKeywords: [
      "shortcut",
      "file explorer",
      "dotfiles",
      "hidden",
      "hidden files",
      "show",
      "hide",
      "toggle",
      "dot"
    ],
    // Why: matches macOS Finder (⌘⇧.); Linux Ctrl+H collides with browser.showHistory, and Windows Explorer has no built-in shortcut.
    defaultBindings: platformBindings(["Mod+Shift+Period"])
  },
  {
    id: "settings.search",
    title: "Search Settings",
    group: "Settings",
    scope: "settings",
    searchKeywords: ["shortcut", "settings", "search", "find"],
    defaultBindings: platformBindings(["Mod+F"])
  },
  {
    id: "page.search",
    title: "Search this page",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "search", "find", "filter", "tasks", "skills", "automations"],
    defaultBindings: platformBindings(["Mod+F"])
  },
  {
    id: "terminal.copySelection",
    title: "Copy terminal selection",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "copy", "selection"],
    defaultBindings: {
      darwin: ["Mod+C"],
      linux: ["Ctrl+Shift+C", "Ctrl+C"],
      win32: ["Ctrl+Shift+C", "Ctrl+C"]
    }
  },
  {
    id: "terminal.selectAll",
    title: "Select all terminal text",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "select", "all"],
    defaultBindings: {
      darwin: ["Mod+A"],
      linux: ["Ctrl+Shift+A"],
      win32: ["Ctrl+Shift+A"]
    }
  },
  {
    id: "terminal.paste",
    title: "Paste into terminal",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "paste", "clipboard"],
    defaultBindings: {
      darwin: ["Mod+V"],
      linux: ["Ctrl+V", "Ctrl+Shift+V", "Shift+Insert"],
      win32: ["Ctrl+V", "Ctrl+Shift+V", "Shift+Insert"]
    }
  },
  {
    id: "terminal.search",
    title: "Search active pane",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "search", "find"],
    defaultBindings: platformBindings(["Mod+F"])
  },
  {
    id: "terminal.clear",
    title: "Clear active pane",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "clear"],
    defaultBindings: platformBindings([])
  },
  {
    id: "terminal.focusNextPane",
    title: "Focus next pane",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "focus", "next"],
    defaultBindings: platformBindings(["Mod+BracketRight"])
  }
];

// native/src/shared/keybindings/definitions-core-4.ts
var WINDOWS_LINUX_TOGGLE_BINDINGS = ["Mod+Shift+F11", "Mod+Shift+J"];
var KEYBINDING_DEFINITION_CORE_4 = [
  {
    id: "terminal.focusPreviousPane",
    title: "Focus previous pane",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "focus", "previous"],
    defaultBindings: platformBindings(["Mod+BracketLeft"])
  },
  {
    id: "terminal.equalizePaneSizes",
    title: "Equalize pane sizes",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "split", "equalize", "resize", "balance", "size"],
    defaultBindings: platformBindings([])
  },
  {
    id: "terminal.expandPane",
    title: "Expand / collapse pane",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "expand", "collapse"],
    defaultBindings: platformBindings(["Mod+Shift+Enter"])
  },
  {
    id: "terminal.setTitle",
    title: "Set Title\u2026",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "pane", "set title", "title", "rename"],
    defaultBindings: platformBindings([])
  },
  {
    id: "sidebar.projects.toggleCollapse",
    title: "Collapse / Expand All Projects",
    group: "Global",
    scope: "global",
    searchKeywords: ["shortcut", "sidebar", "projects", "collapse", "expand", "all"],
    defaultBindings: {
      darwin: ["Mod+Alt+P"],
      linux: ["Mod+Shift+H"],
      win32: ["Mod+Shift+H"]
    }
  },
  {
    id: "chat.find",
    title: "Find in chat",
    group: "Chat",
    scope: "chat",
    searchKeywords: ["shortcut", "chat", "find", "search"],
    defaultBindings: platformBindings(["Mod+F"])
  },
  {
    id: "terminal.toggleNativeChat",
    title: "Switch between Chat UI and terminal",
    group: "Chat",
    scope: "terminal",
    conflictGroups: ["global", "tabs", "terminal", "chat", "fileExplorer"],
    implicitDefaultYields: true,
    searchKeywords: ["shortcut", "chat", "chat ui", "native chat", "terminal", "toggle", "switch"],
    defaultBindings: {
      darwin: ["Mod+Shift+J"],
      // Why: Ctrl+Alt chords skip the physical-key fallback (AltGr guard), so a
      // letter primary would fail on non-Latin layouts and IMEs. Mod+Shift+J stays
      // as the alias wherever Search everything is remapped or terminal-first.
      linux: WINDOWS_LINUX_TOGGLE_BINDINGS,
      win32: WINDOWS_LINUX_TOGGLE_BINDINGS
    }
  },
  {
    id: "sidebar.childWorkspaces.toggle",
    title: "Toggle Child Workspaces",
    group: "Global",
    scope: "global",
    searchKeywords: [
      "shortcut",
      "sidebar",
      "child",
      "children",
      "nested",
      "lineage",
      "workspaces",
      "worktree",
      "collapse",
      "expand",
      "show",
      "hide"
    ],
    // Why: ship unbound like the sleeping toggle, so no existing chord is claimed on any platform.
    defaultBindings: platformBindings([])
  },
  {
    id: "terminal.clearPaneTitle",
    title: "Clear Pane Title",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "pane", "clear title", "remove title", "title"],
    defaultBindings: platformBindings([])
  },
  {
    id: "terminal.copySessionId",
    title: "Copy Session ID",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "terminal", "pane", "agent", "copy", "session id", "fork"],
    defaultBindings: platformBindings([])
  },
  {
    id: "terminal.closePane",
    title: "Close active pane",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "close"],
    defaultBindings: platformBindings(["Mod+W"])
  },
  {
    id: "terminal.splitRight",
    title: "Split terminal right",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "split", "right"],
    defaultBindings: {
      darwin: ["Mod+D"],
      linux: ["Mod+Shift+D"],
      win32: ["Mod+Shift+D"]
    }
  },
  {
    id: "terminal.splitDown",
    title: "Split terminal down",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: ["shortcut", "pane", "split", "down"],
    defaultBindings: {
      darwin: ["Mod+Shift+D"],
      linux: ["Alt+Shift+D"],
      win32: ["Alt+Shift+D"]
    }
  },
  {
    id: "terminal.switchInputSource",
    title: "Switch input source / language (native)",
    group: "Terminal Panes",
    scope: "terminal",
    searchKeywords: [
      "shortcut",
      "input",
      "source",
      "language",
      "korean",
      "english",
      "ime",
      "switch",
      "hangul",
      "layout"
    ],
    defaultBindings: {
      darwin: [],
      linux: [],
      win32: []
    },
    // Why: macOS uses Shift+Space as an input-source shortcut; Orca otherwise rejects Shift-only bindings to avoid stealing typed text.
    allowShiftOnlyKeybindings: true
  },
  {
    id: "tab.moveLeft",
    title: "Move active tab left",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "move", "left", "reorder"],
    defaultBindings: platformBindings([])
  },
  {
    id: "tab.moveRight",
    title: "Move active tab right",
    group: "Tabs",
    scope: "tabs",
    searchKeywords: ["shortcut", "tab", "move", "right", "reorder"],
    defaultBindings: platformBindings([])
  },
  {
    id: "botItem.back",
    title: "Back to Items",
    group: "Bots",
    scope: "botItem",
    // Why: global and tab chords run first wherever focus is, so a rebind there would shadow this.
    conflictGroups: ["global", "tabs", "botItem"],
    searchKeywords: ["shortcut", "bot", "item", "items", "back", "list"],
    // Browser back's chords: Ctrl+[ is the terminal's previous-pane key off Mac.
    defaultBindings: {
      darwin: ["Mod+BracketLeft"],
      linux: ["Alt+ArrowLeft"],
      win32: ["Alt+ArrowLeft"]
    }
  },
  {
    id: "botItem.previous",
    title: "Previous item",
    group: "Bots",
    scope: "botItem",
    // Why: global and tab chords run first wherever focus is, so a rebind there would shadow this.
    conflictGroups: ["global", "tabs", "botItem"],
    searchKeywords: ["shortcut", "bot", "item", "items", "previous", "up"],
    defaultBindings: platformBindings(["Mod+Alt+ArrowUp"])
  },
  {
    id: "botItem.next",
    title: "Next item",
    group: "Bots",
    scope: "botItem",
    conflictGroups: ["global", "tabs", "botItem"],
    searchKeywords: ["shortcut", "bot", "item", "items", "next", "down"],
    defaultBindings: platformBindings(["Mod+Alt+ArrowDown"])
  }
];

// native/src/shared/keybindings/definitions.ts
function agentTabActionId(agent) {
  return `tab.newAgent.${agent}`;
}
function buildAgentTabKeybindingDefinitions() {
  return ALL_TUI_AGENTS.map((agent) => ({
    id: agentTabActionId(agent),
    title: `New ${TUI_AGENT_DISPLAY_NAMES[agent]} tab`,
    group: "Agents",
    scope: "tabs",
    searchKeywords: [
      "shortcut",
      "tab",
      "agent",
      "new",
      "launch",
      agent,
      TUI_AGENT_DISPLAY_NAMES[agent].toLowerCase()
    ],
    defaultBindings: { darwin: [], linux: [], win32: [] }
  }));
}
var KEYBINDING_DEFINITIONS = [
  ...KEYBINDING_DEFINITION_CORE_1,
  ...KEYBINDING_DEFINITION_CORE_2,
  ...KEYBINDING_DEFINITION_CORE_3,
  ...KEYBINDING_DEFINITION_CORE_4,
  ...buildAgentTabKeybindingDefinitions()
];
var DEFINITIONS_BY_ID = new Map(
  KEYBINDING_DEFINITIONS.map((definition) => [definition.id, definition])
);
var DEFINITION_IDS = new Set(
  KEYBINDING_DEFINITIONS.map((definition) => definition.id)
);

// native/src/shared/keybindings/parser.ts
var SIMPLE_KEY_TOKENS = new Map(
  Object.entries({
    "[": "BracketLeft",
    "]": "BracketRight",
    "{": "BracketLeft",
    "}": "BracketRight",
    "-": "Minus",
    _: "Underscore",
    "=": "Equal",
    "+": "Plus",
    ",": "Comma",
    ".": "Period",
    "/": "Slash",
    "\\": "Backslash",
    ";": "Semicolon",
    "'": "Quote",
    "`": "Backquote",
    RETURN: "Enter",
    ESC: "Escape",
    SPACEBAR: "Space",
    PGUP: "PageUp",
    PGDN: "PageDown",
    PLUS: "Plus",
    MINUS: "Minus",
    EQUAL: "Equal",
    UNDERSCORE: "Underscore",
    ARROWLEFT: "ArrowLeft",
    LEFT: "ArrowLeft",
    ARROWRIGHT: "ArrowRight",
    RIGHT: "ArrowRight",
    ARROWUP: "ArrowUp",
    UP: "ArrowUp",
    ARROWDOWN: "ArrowDown",
    DOWN: "ArrowDown",
    PAGEUP: "PageUp",
    PAGEDOWN: "PageDown",
    BACKSPACE: "Backspace",
    DELETE: "Delete",
    DEL: "Delete",
    INSERT: "Insert",
    INS: "Insert",
    ENTER: "Enter",
    TAB: "Tab",
    ESCAPE: "Escape",
    SPACE: "Space",
    BRACKETLEFT: "BracketLeft",
    BRACKETRIGHT: "BracketRight",
    NUMPADADD: "NumpadAdd",
    NUMPADSUBTRACT: "NumpadSubtract",
    ADD: "NumpadAdd",
    SUBTRACT: "NumpadSubtract",
    COMMA: "Comma",
    PERIOD: "Period",
    SLASH: "Slash",
    BACKSLASH: "Backslash",
    SEMICOLON: "Semicolon",
    QUOTE: "Quote",
    BACKQUOTE: "Backquote"
  })
);
function isFunctionKeyToken(key) {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}
function normalizeKeyToken(token) {
  if (token === " ") {
    return "Space";
  }
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  const upper = trimmed.toUpperCase();
  if (upper.length === 1 && upper >= "A" && upper <= "Z") {
    return upper;
  }
  if (upper.length === 1 && upper >= "0" && upper <= "9") {
    return upper;
  }
  if (isFunctionKeyToken(upper)) {
    return upper;
  }
  return SIMPLE_KEY_TOKENS.get(upper) ?? null;
}
function parseModifierToken(rawPart) {
  const part = rawPart.toLowerCase();
  if (part === "mod" || part === "cmdorctrl" || part === "commandorcontrol") {
    return "Mod";
  }
  if (part === "cmd" || part === "command" || part === "meta" || rawPart === "\u2318") {
    return "Cmd";
  }
  if (part === "ctrl" || part === "control" || rawPart === "\u2303") {
    return "Ctrl";
  }
  if (part === "alt" || part === "option" || part === "opt" || rawPart === "\u2325") {
    return "Alt";
  }
  if (part === "shift" || rawPart === "\u21E7") {
    return "Shift";
  }
  return null;
}
function applyModifierToken(parsed, modifier) {
  if (modifier === "Mod") {
    parsed.mod = true;
  } else if (modifier === "Cmd") {
    parsed.meta = true;
  } else if (modifier === "Ctrl") {
    parsed.control = true;
  } else if (modifier === "Alt") {
    parsed.alt = true;
  } else {
    parsed.shift = true;
  }
}
function emptyParsedKeybinding() {
  return { mod: false, meta: false, control: false, alt: false, shift: false, key: "" };
}
function parseDoubleTapKeybinding(rawParts) {
  const modifiers = [];
  let sawDoubleTap = false;
  for (const rawPart of rawParts) {
    if (rawPart.toLowerCase() === "doubletap") {
      if (sawDoubleTap) {
        return null;
      }
      sawDoubleTap = true;
      continue;
    }
    const modifier = parseModifierToken(rawPart);
    if (!modifier) {
      return null;
    }
    modifiers.push(modifier);
  }
  if (modifiers.length === 0) {
    return null;
  }
  const parsed = emptyParsedKeybinding();
  for (const modifier of modifiers) {
    applyModifierToken(parsed, modifier);
  }
  if (parsed.mod && (parsed.meta || parsed.control)) {
    parsed.doubleTapModifier = "Mod";
    return parsed;
  }
  if (modifiers.length > 1) {
    return null;
  }
  parsed.doubleTapModifier = modifiers[0];
  return parsed;
}
var PARSE_CACHE_LIMIT = 512;
var parseCache = /* @__PURE__ */ new Map();
function parseKeybinding(binding) {
  if (parseCache.has(binding)) {
    return parseCache.get(binding) ?? null;
  }
  const parsed = parseKeybindingUncached(binding);
  if (parseCache.size >= PARSE_CACHE_LIMIT) {
    parseCache.clear();
  }
  parseCache.set(binding, parsed ? Object.freeze(parsed) : null);
  return parsed;
}
function endsWithPlusKey(binding) {
  const trimmed = binding.trimEnd();
  if (!trimmed.endsWith("+")) {
    return false;
  }
  const beforeKey = trimmed.slice(0, -1).trimEnd();
  return beforeKey === "" || beforeKey.endsWith("+");
}
function parseKeybindingUncached(binding) {
  const rawParts = binding.split("+").map((part) => part.trim()).filter(Boolean);
  if (rawParts.some((part) => part.toLowerCase() === "doubletap")) {
    return parseDoubleTapKeybinding(rawParts);
  }
  const parsed = emptyParsedKeybinding();
  for (const rawPart of rawParts) {
    const modifier = parseModifierToken(rawPart);
    if (modifier) {
      applyModifierToken(parsed, modifier);
      continue;
    }
    if (parsed.key) {
      return null;
    }
    const key = normalizeKeyToken(rawPart);
    if (!key) {
      return null;
    }
    parsed.key = key;
  }
  if (!parsed.key && endsWithPlusKey(binding)) {
    parsed.key = "Plus";
  }
  return parsed.key ? parsed : null;
}
function canonicalizeParsedKeybinding(parsed) {
  if (parsed.doubleTapModifier) {
    return `DoubleTap+${parsed.doubleTapModifier}`;
  }
  const parts = [];
  if (parsed.mod) {
    parts.push("Mod");
  }
  if (parsed.meta) {
    parts.push("Cmd");
  }
  if (parsed.control) {
    parts.push("Ctrl");
  }
  if (parsed.alt) {
    parts.push("Alt");
  }
  if (parsed.shift) {
    parts.push("Shift");
  }
  parts.push(parsed.key);
  return parts.join("+");
}
function isSafeBareKey(parsed) {
  if (parsed.mod || parsed.meta || parsed.control || parsed.alt) {
    return false;
  }
  if (parsed.shift) {
    return isFunctionKeyToken(parsed.key);
  }
  return isFunctionKeyToken(parsed.key) || [
    "Backspace",
    "Delete",
    "Enter",
    "Escape",
    "Tab",
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "PageUp",
    "PageDown"
  ].includes(parsed.key);
}

// native/src/shared/keybindings/keybinding-diagnostic-copy.ts
var KEYBINDING_REASON_COPY = {
  invalidFormat: "Use a shortcut like Ctrl+Shift+P or Cmd+K.",
  mixedModifiers: "Use either Mod or a platform-specific modifier, not both.",
  modifierRequired: "Include at least one modifier key.",
  digitKeyRequired: "Pick a number key 1\u20139 with a modifier, like Cmd+1 or Ctrl+1.",
  modifierOnly: "Press a key, not only a modifier.",
  invalidBindingValue: "Use a string, string array, null, or false.",
  stringArrayRequired: "Use a string array.",
  fileNotObject: "Keybindings file must contain a JSON object."
};
function keybindingValidationFailure(errorCode) {
  return { ok: false, error: KEYBINDING_REASON_COPY[errorCode], errorCode };
}

// native/src/shared/keybindings/normalization.ts
function normalizeKeybindingWithOptions(binding, options = {}) {
  const parsed = parseKeybinding(binding);
  if (!parsed) {
    return keybindingValidationFailure("invalidFormat");
  }
  if (parsed.mod && (parsed.meta || parsed.control)) {
    return keybindingValidationFailure("mixedModifiers");
  }
  if (parsed.doubleTapModifier) {
    return { ok: true, value: canonicalizeParsedKeybinding(parsed) };
  }
  const isShiftInsert = parsed.shift && parsed.key === "Insert";
  const isBareAllowed = options.allowBareKeybindings === true && isSafeBareKey(parsed);
  const isShiftOnlyAllowed = options.allowShiftOnlyKeybindings === true && parsed.shift && !parsed.mod && !parsed.meta && !parsed.control && !parsed.alt;
  if (!parsed.mod && !parsed.meta && !parsed.control && !parsed.alt && !isShiftInsert && !isBareAllowed && !isShiftOnlyAllowed) {
    return keybindingValidationFailure("modifierRequired");
  }
  return { ok: true, value: canonicalizeParsedKeybinding(parsed) };
}
function normalizeKeybinding(binding) {
  return normalizeKeybindingWithOptions(binding);
}

// native/src/shared/plugins/contributions/plugin-file-match.ts
var import_zod7 = require("zod");
var PLUGIN_FILE_MATCH_LIMIT = 32;
var pluginFileExtensionSchema = lazyZodSchema(
  () => import_zod7.z.string().max(64).regex(/^\.[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*$/, "must look like .ext")
);
var pluginFileNameSchema = lazyZodSchema(
  () => import_zod7.z.string().min(1).max(128).refine(
    (name) => name !== "." && name !== ".." && !/[<>:"/\\|?*]/.test(name) && Array.from(name).every((character) => character.charCodeAt(0) >= 32),
    "must be a portable file name"
  )
);
function pluginFileMatchFields(subject, since, examples) {
  return {
    extensions: import_zod7.z.array(pluginFileExtensionSchema).max(PLUGIN_FILE_MATCH_LIMIT).default([]).meta(
      pluginFieldDoc(
        `File-name suffixes, with the dot, ${subject} opens, ignoring case. A longer suffix such as \`.excalidraw.json\` wins over a shorter one, and a file named only the suffix never matches. At most ${PLUGIN_FILE_MATCH_LIMIT}.`,
        since,
        [examples.extensions]
      )
    ),
    filenames: import_zod7.z.array(pluginFileNameSchema).max(PLUGIN_FILE_MATCH_LIMIT).default([]).meta(
      pluginFieldDoc(
        `Exact file names ${subject} opens, ignoring case; a name beats any extension. Names must be portable: no path separators, \`.\`, \`..\` or characters Windows forbids. At most ${PLUGIN_FILE_MATCH_LIMIT}.`,
        since,
        [examples.filenames]
      )
    )
  };
}

// native/src/shared/plugins/contributions/plugin-content-pack-contributions.ts
var PLUGIN_LANGUAGE_PACK_LIMIT = 16;
var PLUGIN_KEYBINDING_LIMIT = 256;
var PLUGIN_VM_RECIPE_LIMIT = 64;
var PLUGIN_THEME_LIMIT = 64;
var PLUGIN_TERMINAL_THEME_LIMIT = 64;
var PLUGIN_ICON_THEME_LIMIT = 32;
var PLUGIN_SYNTAX_LIMIT = 16;
function isWellFormedLocaleId(value) {
  try {
    Intl.getCanonicalLocales(value);
    return true;
  } catch {
    return false;
  }
}
var pluginLocaleIdSchema = lazyZodSchema(
  () => import_zod8.z.string().min(2).max(35).regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, "must be a portable locale identifier").refine(isWellFormedLocaleId, "must be a well-formed locale identifier")
);
var pluginLanguagePackContributionSchema = lazyZodSchema(
  () => import_zod8.z.object({
    locale: pluginLocaleIdSchema.meta(
      pluginFieldDoc(
        "BCP 47 locale the pack translates Orca into. Each locale appears once, ignoring case.",
        PLUGIN_SCHEMA_SINCE_V1,
        ["pt-BR"]
      )
    ),
    path: pluginRelativePathSchema.meta(
      pluginPathFieldDoc("JSON file of translated interface strings.", PLUGIN_SCHEMA_SINCE_V1, [
        "locales/pt-BR.json"
      ])
    ),
    displayName: safePluginDisplayText(import_zod8.z.string().trim().min(1).max(80)).optional().meta(
      pluginFieldDoc(
        "Native-language name for the Settings picker. Omitted packs show `{locale} \u2014 {pluginKey}`.",
        PLUGIN_MANIFEST_V2_SINCE,
        ["Portugu\xEAs (Brasil)"]
      )
    )
  }).strict().meta({ id: "LanguagePackContribution", description: "An interface translation." })
);
var pluginKeybindingContributionSchema = lazyZodSchema(
  () => import_zod8.z.object({
    command: pluginCommandIdSchema.meta(
      pluginFieldDoc(
        "Id of a command this plugin contributes in `contributes.commands`.",
        PLUGIN_SCHEMA_SINCE_V1,
        ["jupyter.restartKernel"]
      )
    ),
    key: import_zod8.z.string().min(1).max(128).meta(
      pluginFieldDoc(
        "Key chord Orca recognizes, such as `Mod+Shift+K`. `Mod` is Cmd on macOS and Ctrl elsewhere. Each chord may be bound once on every platform.",
        PLUGIN_SCHEMA_SINCE_V1,
        ["Mod+Shift+K"]
      )
    ).transform((value, ctx) => {
      const normalized = normalizeKeybinding(value);
      if (!normalized.ok) {
        ctx.addIssue({ code: "custom", message: normalized.error });
        return import_zod8.z.NEVER;
      }
      if (normalized.value.endsWith("+Plus") && !/\bplus\b/i.test(value)) {
        ctx.addIssue({ code: "custom", message: "write the + key as Plus, like Mod+Plus" });
        return import_zod8.z.NEVER;
      }
      return normalized.value;
    }),
    when: pluginCommandWhenSchema.optional().meta({
      ...pluginFieldDoc(
        "Where the shortcut is active; must match its command's `when`.",
        PLUGIN_SCHEMA_SINCE_V1
      ),
      ...PLUGIN_COMMAND_WHEN_SINCE
    })
  }).strict().meta({ id: "KeybindingContribution", description: "A keyboard shortcut for a command." })
);
var pluginVmRecipeContributionSchema = lazyZodSchema(
  () => import_zod8.z.object({
    path: pluginRelativePathSchema.meta(
      pluginPathFieldDoc("JSON environment recipe file, listed once.", PLUGIN_SCHEMA_SINCE_V1, [
        "recipes/ubuntu.json"
      ])
    )
  }).strict().meta({ id: "VmRecipeContribution", description: "A virtual machine environment recipe." })
);
var pluginThemeContributionSchema = lazyZodSchema(
  () => import_zod8.z.object({
    id: pluginIdSchema.meta(
      pluginFieldDoc(
        "Theme id, unique within its family in this plugin. The reserved names `constructor` and `prototype` are refused.",
        PLUGIN_MANIFEST_V2_SINCE,
        ["dusk"]
      )
    ),
    title: safePluginDisplayText(import_zod8.z.string().min(1).max(128)).meta(
      pluginFieldDoc("Name shown in the theme picker.", PLUGIN_MANIFEST_V2_SINCE, ["Dusk"])
    ),
    path: pluginRelativePathSchema.meta(
      pluginPathFieldDoc("JSON theme file, at most 16 KiB.", PLUGIN_MANIFEST_V2_SINCE, [
        "themes/dusk.json"
      ])
    )
  }).strict().meta({ id: "ThemeContribution", description: "A titled theme file." })
);
var pluginGrammarScopeSchema = lazyZodSchema(
  () => import_zod8.z.string().max(128).regex(/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/, "must be a TextMate scope name")
);
var pluginSyntaxContributionSchema = lazyZodSchema(
  () => import_zod8.z.object({
    id: pluginIdSchema.meta(
      pluginFieldDoc(
        "Language id, unique among this plugin's syntaxes. The reserved names `constructor` and `prototype` are refused.",
        PLUGIN_MANIFEST_V2_SINCE,
        ["gleam"]
      )
    ),
    title: safePluginDisplayText(import_zod8.z.string().min(1).max(128)).meta(
      pluginFieldDoc("Language name shown in the editor.", PLUGIN_MANIFEST_V2_SINCE, ["Gleam"])
    ),
    scopeName: pluginGrammarScopeSchema.meta(
      pluginFieldDoc(
        "The grammar's root TextMate scope, unique among this plugin's syntaxes.",
        PLUGIN_MANIFEST_V2_SINCE,
        ["source.gleam"]
      )
    ),
    path: pluginRelativePathSchema.meta(
      pluginPathFieldDoc("TextMate grammar JSON file.", PLUGIN_MANIFEST_V2_SINCE, [
        "syntaxes/gleam.tmLanguage.json"
      ])
    ),
    configuration: pluginRelativePathSchema.optional().meta(
      pluginPathFieldDoc(
        "Language configuration JSON file: comments, brackets and auto-closing pairs.",
        PLUGIN_MANIFEST_V2_SINCE,
        ["syntaxes/language-configuration.json"]
      )
    ),
    ...pluginFileMatchFields("this language", PLUGIN_MANIFEST_V2_SINCE, {
      extensions: [".gleam"],
      filenames: ["gleam.toml"]
    })
  }).strict().meta({ id: "SyntaxContribution", description: "Syntax highlighting for one language." })
);

// native/src/shared/plugins/contributions/plugin-event-contribution.ts
var import_zod11 = require("zod");

// native/src/shared/plugins/workers/plugin-host-api-editor-typography.ts
var import_zod10 = require("zod");

// native/src/shared/plugins/contributions/plugin-font-contribution.ts
var import_zod9 = require("zod");
var PLUGIN_FONTS_SINCE = "1.4.253";
var SINCE = PLUGIN_FONTS_SINCE;
var PLUGIN_FONT_LIMIT = 8;
var PLUGIN_FONT_FACE_LIMIT = 8;
var PLUGIN_FONT_FILE_MAX_BYTES = 2 * 1024 * 1024;
var PLUGIN_FONTS_TOTAL_MAX_BYTES = 8 * 1024 * 1024;
var FONT_FAMILY_RE = /^[A-Za-z0-9](?:[A-Za-z0-9 _.-]{0,46}[A-Za-z0-9])?$/;
var FONT_WEIGHT_RE = /^(?:[1-9]\d{0,2}|1000)(?: (?:[1-9]\d{0,2}|1000))?$/;
var pluginFontFaceSchema = import_zod9.z.object({
  path: pluginRelativePathSchema.regex(/\.woff2?$/i, "must be a .woff or .woff2 file").meta(
    pluginPathFieldDoc(
      `WOFF or WOFF2 file, at most ${PLUGIN_FONT_FILE_MAX_BYTES / 1024 / 1024} MB; its first bytes must match its extension. TTF, OTF and font collections are refused.`,
      SINCE,
      ["fonts/Geist-Variable.woff2"]
    )
  ),
  weight: import_zod9.z.string().regex(FONT_WEIGHT_RE, 'must be a weight from 1 to 1000, or a range such as "100 900"').refine((value) => {
    const [low, high = low] = value.split(" ").map(Number);
    return low <= high;
  }, "must list the lower weight first").optional().meta(
    pluginFieldDoc(
      "CSS weight this file draws, or a range for a variable font. Defaults to `400`.",
      SINCE,
      ["400", "100 900"]
    )
  ),
  style: import_zod9.z.enum(["normal", "italic"]).optional().meta(pluginFieldDoc("Whether this file is the italic face. Defaults to `normal`.", SINCE))
}).strict().meta({ id: "FontFaceContribution", description: "One file of a font family." });
var pluginFontContributionSchema = import_zod9.z.object({
  family: import_zod9.z.string().regex(
    FONT_FAMILY_RE,
    "must be 1-48 ASCII letters, digits, spaces, dots, dashes or underscores"
  ).meta(
    pluginFieldDoc(
      "Family name shown in the font pickers. Orca adds the plugin id, so a plugin font never replaces an installed or built-in font of the same name.",
      SINCE,
      ["Geist"]
    )
  ),
  faces: import_zod9.z.array(pluginFontFaceSchema).min(1).max(PLUGIN_FONT_FACE_LIMIT).meta(
    pluginFieldDoc(
      `The family's files, at most ${PLUGIN_FONT_FACE_LIMIT}. All of a plugin's font files together may be at most ${PLUGIN_FONTS_TOTAL_MAX_BYTES / 1024 / 1024} MB.`,
      SINCE
    )
  )
}).strict().meta({
  id: "FontContribution",
  description: "A font family the user can pick for the terminal, editor or interface. It applies only once picked."
});

// native/src/shared/styles/font-family-list.ts
var CSS_FONT_KEYWORDS = /* @__PURE__ */ new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "blinkmacsystemfont"
]);
function isCssFontKeyword(fontFamily) {
  return fontFamily.startsWith("-") || CSS_FONT_KEYWORDS.has(fontFamily.toLowerCase());
}
function quoteFontFamilyOrKeyword(fontFamily) {
  return isCssFontKeyword(fontFamily) ? fontFamily : JSON.stringify(fontFamily);
}
function prepareFontFallbacks(fallbacks) {
  return fallbacks.map((fallback) => ({
    lower: fallback.toLowerCase(),
    quoted: quoteFontFamilyOrKeyword(fallback)
  }));
}

// native/src/shared/styles/monospace-font-family.ts
var BUNDLED_SYMBOLS_FONT_FAMILY = "Orca Nerd Font Symbols";
var FALLBACK_FONTS = [
  "SF Mono",
  "Menlo",
  "Monaco",
  "Cascadia Mono",
  "Consolas",
  "DejaVu Sans Mono",
  "Liberation Mono",
  BUNDLED_SYMBOLS_FONT_FAMILY,
  "Symbols Nerd Font Mono",
  "MesloLGS Nerd Font",
  "JetBrainsMono Nerd Font",
  "Hack Nerd Font",
  "monospace"
];
var FALLBACKS = prepareFontFallbacks(FALLBACK_FONTS);

// native/src/shared/plugins/workers/plugin-host-api-editor-typography.ts
var PLUGIN_EDITOR_TYPOGRAPHY_SINCE = "1.4.257";
var FONT_FAMILY_MAX = 8 * 1024;
var pluginEditorTypographySchema = lazyZodSchema(
  () => import_zod10.z.object({
    /** The font family Orca gives its file editor, as configured (the terminal font when unset). */
    fontFamily: import_zod10.z.string().min(1).max(FONT_FAMILY_MAX),
    /** The same family as a full CSS `font-family` stack, with Orca's monospace fallbacks. */
    cssFontFamily: import_zod10.z.string().min(1).max(FONT_FAMILY_MAX),
    /** Pixels, with the editor zoom applied. */
    fontSize: import_zod10.z.number().finite().positive(),
    /** A CSS `font-weight`: `normal`, or `100` to `900`. */
    fontWeight: import_zod10.z.string().min(1).max(16),
    /** Pixels; 0 when Orca leaves line spacing automatic. */
    lineHeight: import_zod10.z.number().finite().nonnegative(),
    fontLigatures: import_zod10.z.boolean(),
    wordWrap: import_zod10.z.enum(["on", "off"]),
    minimap: import_zod10.z.boolean()
  }).strict()
);
var PLUGIN_EDITOR_TYPOGRAPHY_API = {
  "editor.readTypography": spec({
    summary: "The font family, size, weight, line height, ligatures, word wrap and minimap Orca's file editor uses now, editor zoom included. `editor.typography.changed` reports each change after.",
    since: 6,
    scope: "desktop",
    capability: null,
    mutation: false,
    surfaces: ALL_SURFACES,
    params: import_zod10.z.strictObject({}).optional(),
    result: pluginEditorTypographySchema
  })
};

// native/src/shared/plugins/contributions/plugin-event-contribution.ts
var PLUGIN_EVENT_NAMES = [
  "workspace.created",
  "workspace.removed",
  "agent.status.changed",
  "workspace.changed",
  "editor.typography.changed"
];
var PLUGIN_EVENT_SUBSCRIPTION_LIMIT = PLUGIN_EVENT_NAMES.length;
var PLUGIN_EVENT_SINCE = {
  "workspace.created": PLUGIN_MANIFEST_V2_SINCE,
  "workspace.removed": PLUGIN_MANIFEST_V2_SINCE,
  "agent.status.changed": PLUGIN_SCHEMA_SINCE_V1,
  "workspace.changed": PLUGIN_PANEL_BRIDGE_SINCE,
  "editor.typography.changed": PLUGIN_EDITOR_TYPOGRAPHY_SINCE
};
var PLUGIN_V1_EVENT_ALIASES = /* @__PURE__ */ new Map([
  ["worktree.created", "workspace.created"],
  ["worktree.removed", "workspace.removed"]
]);
var PLUGIN_EVENT_CAPABILITY = {
  "workspace.created": "workspace:read",
  "workspace.removed": "workspace:read",
  "agent.status.changed": "agent:read",
  "workspace.changed": "workspace:read",
  "editor.typography.changed": null
};
var pluginEventContributionSchema = import_zod11.z.object({
  on: import_zod11.z.enum(PLUGIN_EVENT_NAMES).meta({
    ...pluginFieldDoc("Event delivered to the plugin worker.", PLUGIN_SCHEMA_SINCE_V1),
    [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_EVENT_SINCE
  })
}).strict().meta({
  id: "EventContribution",
  description: "An event subscription. Requires `main`, the `trusted-worker` execution profile and the capability of the event's domain: `workspace:read` for workspace events, `agent:read` for agent events. Editor events need no capability."
});

// native/src/shared/plugins/contributions/plugin-hook-contribution.ts
var import_zod12 = require("zod");
var PLUGIN_HOOK_NAMES = [
  "terminal.send",
  "workspace.create.before",
  "workspace.create.after",
  "agent.launch.before",
  "agent.prompt.before",
  "agent.tool.before",
  "agent.tool.after",
  "editor.save.before"
];
var PLUGIN_HOOK_LIMIT = PLUGIN_HOOK_NAMES.length;
var PLUGIN_HOOK_SINCE = {
  "terminal.send": PLUGIN_HOOKS_SINCE,
  "workspace.create.before": PLUGIN_HOOKS_SINCE,
  "workspace.create.after": PLUGIN_HOOKS_SINCE,
  "agent.launch.before": PLUGIN_HOOKS_SINCE,
  "agent.prompt.before": PLUGIN_HOOKS_SINCE,
  "agent.tool.before": PLUGIN_HOOKS_SINCE,
  "agent.tool.after": PLUGIN_HOOKS_SINCE,
  "editor.save.before": PLUGIN_HOOKS_SINCE
};
var pluginHookContributionSchema = import_zod12.z.object({
  event: import_zod12.z.enum(PLUGIN_HOOK_NAMES).meta({
    ...pluginFieldDoc("Hook the worker handles with `orca.hooks.on`.", PLUGIN_HOOKS_SINCE),
    [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_HOOK_SINCE
  }),
  onError: import_zod12.z.enum(["pass", "deny"]).optional().meta(
    pluginFieldDoc(
      "What Orca does when this plugin's hook throws, times out, crashes or does not start: `pass` (the default) carries on as if it passed; `deny` refuses the action, naming the plugin, so a guard fails closed. Ignored for hooks that only observe.",
      PLUGIN_HOOKS_SINCE
    )
  )
}).strict().meta({
  id: "HookContribution",
  description: "A hook Orca runs through the worker before (or after) it acts. Requires `main` and the `trusted-worker` execution profile."
});

// native/src/shared/plugins/contributions/plugin-custom-editor-contribution.ts
var import_zod14 = require("zod");

// native/src/shared/plugins/images/plugin-image-fields.ts
var import_zod13 = require("zod");
var NEXT = PLUGIN_MANIFEST_V2_SINCE;
var PLUGIN_IMAGE_RULES = {
  icon: {
    formats: ["png", "webp"],
    maxBytes: 256 * 1024,
    minWidth: 128,
    minHeight: 128,
    square: true
  },
  cover: { formats: ["png", "jpeg", "webp"], maxBytes: 1024 * 1024, minWidth: 800, minHeight: 500 },
  screenshot: {
    formats: ["png", "jpeg", "webp"],
    maxBytes: 1536 * 1024,
    minWidth: 1280,
    minHeight: 800
  },
  // Why the cap: the image is one static layer under the whole window, decoded once per theme.
  "theme-background": {
    formats: ["png", "jpeg", "webp"],
    maxBytes: 2048 * 1024,
    minWidth: 640,
    minHeight: 360
  }
};
var PLUGIN_SCREENSHOT_LIMIT = 6;
var PLUGIN_IMAGES_TOTAL_MAX_BYTES = 8 * 1024 * 1024;
var altSchema = import_zod13.z.string().min(1).max(160).meta(
  pluginFieldDoc("What the image shows, for screen readers. Required.", NEXT, [
    "The Dusk theme on a terminal"
  ])
);
var imageRuleText = (kind) => {
  const rule = PLUGIN_IMAGE_RULES[kind];
  return `${rule.formats.join(", ").toUpperCase()}, static, at least ${rule.minWidth}\xD7${rule.minHeight}${rule.square ? ", square" : ""}, at most ${Math.round(rule.maxBytes / 1024)} KB.`;
};
var pluginManifestImageFields = {
  cover: import_zod13.z.strictObject({
    path: pluginRelativePathSchema.meta(
      pluginPathFieldDoc(
        `Cover image shown on the plugin page, 16:10 recommended (1600\xD71000). ${imageRuleText("cover")}`,
        NEXT,
        ["images/cover.png"]
      )
    ),
    alt: altSchema
  }).optional().meta(pluginFieldDoc("Wide image at the top of the plugin page.", NEXT)),
  screenshots: import_zod13.z.array(
    import_zod13.z.strictObject({
      path: pluginRelativePathSchema.meta(
        pluginPathFieldDoc(
          `Screenshot, 16:10 recommended (up to 2560\xD71600). ${imageRuleText("screenshot")}`,
          NEXT,
          ["images/editor.png"]
        )
      ),
      alt: altSchema,
      caption: import_zod13.z.string().min(1).max(120).optional().meta(
        pluginFieldDoc("Short caption under the screenshot.", NEXT, ["Gleam in the editor"])
      ),
      theme: import_zod13.z.enum(["light", "dark"]).optional().meta(
        pluginFieldDoc("Show this screenshot only with a light or dark Orca theme.", NEXT)
      )
    }).meta({ id: "Screenshot", description: "One screenshot of the plugin in use." })
  ).max(PLUGIN_SCREENSHOT_LIMIT).optional().meta(
    pluginFieldDoc(
      `Screenshots for the plugin page, at most ${PLUGIN_SCREENSHOT_LIMIT}. All images together may be at most ${PLUGIN_IMAGES_TOTAL_MAX_BYTES / 1024 / 1024} MB.`,
      NEXT
    )
  )
};
var PLUGIN_ICON_RULE_TEXT = imageRuleText("icon");
var PLUGIN_THEME_BACKGROUND_RULE_TEXT = imageRuleText("theme-background");
var catalogImageSchema = lazyZodSchema(
  () => import_zod13.z.strictObject({
    path: pluginRelativePathSchema.meta(
      pluginPathFieldDoc("File in the catalog repository, relative to its root.", NEXT, [
        "assets/acme.gleam/cover.png"
      ])
    ),
    alt: altSchema,
    sha256: import_zod13.z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase SHA-256 hex digest").meta(pluginFieldDoc("SHA-256 of the file's bytes; Orca refuses bytes that differ.", NEXT)),
    width: import_zod13.z.number().int().min(1).max(4096).meta(pluginFieldDoc("Width in pixels.", NEXT, [1600])),
    height: import_zod13.z.number().int().min(1).max(4096).meta(pluginFieldDoc("Height in pixels.", NEXT, [1e3]))
  }).meta({ id: "CatalogImage", description: "An image stored in the catalog repository." })
);
var pluginCatalogImagesSchema = lazyZodSchema(() => {
  const catalogImage = unwrapLazyZodSchema(catalogImageSchema);
  return import_zod13.z.strictObject({
    icon: catalogImage.optional(),
    cover: catalogImage.optional(),
    screenshots: import_zod13.z.array(catalogImage).max(PLUGIN_SCREENSHOT_LIMIT).optional().meta(pluginFieldDoc(`Screenshots, at most ${PLUGIN_SCREENSHOT_LIMIT}.`, NEXT))
  }).meta({
    id: "CatalogImages",
    description: `Images extracted from the release by catalog CI, which re-encodes them and strips metadata. Same rules as the manifest: icon ${imageRuleText("icon")} Cover ${imageRuleText("cover")} Screenshots ${imageRuleText("screenshot")} Images must not imitate Orca's trust badges.`
  });
});

// native/src/shared/plugins/contributions/plugin-custom-editor-contribution.ts
var PLUGIN_CUSTOM_EDITOR_LIMIT = 16;
var PLUGIN_CUSTOM_EDITOR_PRIORITIES = ["default", "option"];
var PLUGIN_CUSTOM_EDITOR_CONTENT_KINDS = ["text", "bytes"];
var PLUGIN_CUSTOM_EDITOR_FRAMES = ["any", "isolated"];
var pluginCustomEditorContributionSchema = import_zod14.z.object({
  id: pluginIdSchema.meta(
    pluginFieldDoc(
      "Editor id, unique among this plugin's custom editors. The reserved names `constructor` and `prototype` are refused.",
      PLUGIN_MANIFEST_V2_SINCE,
      ["excalidraw"]
    )
  ),
  title: safePluginDisplayText(import_zod14.z.string().min(1).max(64)).meta(
    pluginFieldDoc(
      "Name shown in the editor's view toggle beside Source, and on the tab of a file it opens.",
      PLUGIN_MANIFEST_V2_SINCE,
      ["Excalidraw"]
    )
  ),
  icon: pluginRelativePathSchema.optional().meta(
    pluginPathFieldDoc(
      `Square image shown on the tab of a file this editor opens. Defaults to the plugin icon. ${PLUGIN_ICON_RULE_TEXT}`,
      PLUGIN_MANIFEST_V2_SINCE,
      ["images/editor-icon.png"]
    )
  ),
  ...pluginFileMatchFields("this editor", PLUGIN_MANIFEST_V2_SINCE, {
    extensions: [".excalidraw", ".excalidraw.json"],
    filenames: []
  }),
  entry: pluginRelativePathSchema.meta(
    pluginPathFieldDoc(
      `HTML file rendered inside an editor frame, like a panel, or a \`.ts\`/\`.tsx\` module that Orca transpiles and loads in a generated page (needs \`engines.orca\` \`>=${PLUGIN_SOURCE_MODULES_SINCE}\`). It receives the open document and posts edits back; it never gets a file path or file system. It is trusted code: install editors you trust.`,
      PLUGIN_MANIFEST_V2_SINCE,
      ["editor/index.html"]
    )
  ),
  priority: import_zod14.z.enum(PLUGIN_CUSTOM_EDITOR_PRIORITIES).optional().meta(
    pluginFieldDoc(
      "`default` (the default) opens matching files in this editor; `option` only offers it in the view toggle, so files open in Source. Files Orca opens itself (such as `.json`, `.ts`, `.md`, `.csv`, `.yaml`, lockfiles and `.env` files) always behave as `option`; a longer suffix such as `.sketch.json` is not one of them and opens by default.",
      PLUGIN_MANIFEST_V2_SINCE,
      ["default"]
    )
  ),
  contentKind: import_zod14.z.enum(PLUGIN_CUSTOM_EDITOR_CONTENT_KINDS).optional().meta(
    pluginFieldDoc(
      "`text` (the default) sends the file as text and accepts full-text edits. `bytes` sends the file's raw bytes, for binary formats such as spreadsheets, and accepts full-byte edits.",
      PLUGIN_MANIFEST_V2_SINCE,
      ["bytes"]
    )
  ),
  frame: import_zod14.z.enum(PLUGIN_CUSTOM_EDITOR_FRAMES).optional().meta(
    pluginFieldDoc(
      "`any` (the default) runs in whatever frame the client gives. `isolated` runs only in the desktop app's isolated frame, never the browser-client fallback: browser clients, and desktop with isolated frames switched off, open the file in Source with a notice that the editor needs the Orca desktop app.",
      PLUGIN_EDITOR_FRAME_SINCE,
      ["isolated"]
    )
  )
}).strict().meta({
  id: "CustomEditorContribution",
  description: "An editor for the listed files, shown in the editor tab beside Source. It must list at least one extension or file name. Requires the `sandboxed-ui` execution profile or higher."
});

// native/src/shared/plugins/contributions/plugin-new-file-contribution.ts
var import_zod15 = require("zod");
var PLUGIN_NEW_FILE_LIMIT = 16;
var PLUGIN_NEW_FILE_TEMPLATE_MAX_BYTES = 256 * 1024;
var pluginNewFileContributionSchema = import_zod15.z.object({
  id: pluginIdSchema.meta(
    pluginFieldDoc(
      "New-file id, unique among this plugin's new files. The reserved names `constructor` and `prototype` are refused.",
      PLUGIN_MANIFEST_V2_SINCE,
      ["drawing"]
    )
  ),
  title: safePluginDisplayText(import_zod15.z.string().min(1).max(64)).meta(
    pluginFieldDoc(
      "Menu item shown in the tab bar + menu and the command palette.",
      PLUGIN_MANIFEST_V2_SINCE,
      ["New Excalidraw drawing"]
    )
  ),
  extension: pluginFileExtensionSchema.meta(
    pluginFieldDoc(
      "Suffix, with the dot, of the untitled file it creates. The file opens in whatever editor takes that suffix, such as a custom editor from this plugin.",
      PLUGIN_MANIFEST_V2_SINCE,
      [".excalidraw"]
    )
  ),
  template: pluginRelativePathSchema.optional().meta(
    pluginPathFieldDoc(
      `UTF-8 file copied into the new file, at most ${PLUGIN_NEW_FILE_TEMPLATE_MAX_BYTES / 1024} KB. Without one the file starts empty.`,
      PLUGIN_MANIFEST_V2_SINCE,
      ["templates/empty.excalidraw"]
    )
  ),
  icon: pluginRelativePathSchema.optional().meta(
    pluginPathFieldDoc(
      `Square image shown beside the menu item. Defaults to the plugin icon. ${PLUGIN_ICON_RULE_TEXT}`,
      PLUGIN_MANIFEST_V2_SINCE,
      ["images/editor-icon.png"]
    )
  )
}).strict().meta({
  id: "NewFileContribution",
  description: "A kind of untitled file the user can create from the tab bar + menu or the command palette, in the active workspace."
});

// native/src/shared/plugins/contributions/plugin-panel-contribution.ts
var import_zod17 = require("zod");

// native/src/shared/plugins/contributions/plugin-panel-path-icon.ts
var import_zod16 = require("zod");

// native/src/shared/plugins/contributions/plugin-panel-path-data.ts
var COMMAND_ARITY = {
  m: 2,
  l: 2,
  t: 2,
  h: 1,
  v: 1,
  c: 6,
  s: 4,
  q: 4,
  a: 7,
  z: 0
};
var SVG_WHITESPACE = /* @__PURE__ */ new Set([" ", "	", "\r", "\n", "\f"]);
var ARC_FLAG_ARGS = /* @__PURE__ */ new Set([3, 4]);
function isDigit(char) {
  return char !== void 0 && char >= "0" && char <= "9";
}
function skipWhitespace(data, at) {
  let index = at;
  while (SVG_WHITESPACE.has(data[index] ?? "")) {
    index++;
  }
  return index;
}
function skipSeparator(data, at) {
  let index = skipWhitespace(data, at);
  const comma = data[index] === ",";
  if (comma) {
    index = skipWhitespace(data, index + 1);
  }
  return { index, comma };
}
function skipDigits(data, at) {
  let index = at;
  while (isDigit(data[index])) {
    index++;
  }
  return index;
}
function readNumber(data, at) {
  let index = at;
  if (data[index] === "+" || data[index] === "-") {
    index++;
  }
  const integerEnd = skipDigits(data, index);
  let end = integerEnd;
  if (data[end] === ".") {
    end = skipDigits(data, end + 1);
  }
  if (integerEnd === index && end <= integerEnd + 1) {
    return -1;
  }
  if (data[end] === "e" || data[end] === "E") {
    const sign = data[end + 1] === "+" || data[end + 1] === "-" ? 1 : 0;
    const exponentEnd = skipDigits(data, end + 1 + sign);
    if (exponentEnd > end + 1 + sign) {
      end = exponentEnd;
    }
  }
  return end;
}
var FLOAT_MAX_EXPONENT = 38;
var MAX_INTEGER_DIGITS = 38;
var FLOAT_MAX = 34028234663852886e22;
var POSITIVE_EXPONENT = /[eE]\+?(\d+)$/;
var INTEGER_PART = /^[+-]?(\d*)/;
function numberIssue(literal2, at) {
  if (/\.(?!\d)/.test(literal2)) {
    return `has a number at position ${at + 1} that ends with a dot; write a digit after it or drop the dot`;
  }
  const exponent = POSITIVE_EXPONENT.exec(literal2)?.[1];
  const integerDigits = INTEGER_PART.exec(literal2)?.[1] ?? "";
  if (exponent !== void 0 && Number(exponent) > FLOAT_MAX_EXPONENT || integerDigits.length > MAX_INTEGER_DIGITS || Math.abs(Number(literal2)) >= FLOAT_MAX) {
    return `has a number at position ${at + 1} that is too large to draw`;
  }
  return null;
}
function startsNumber(char) {
  return isDigit(char) || char === "." || char === "+" || char === "-";
}
function svgPathDataIssue(data) {
  if (data[0] !== "M" && data[0] !== "m") {
    return "must start with M or m";
  }
  let index = 0;
  while (index < data.length) {
    const command = data[index] ?? "";
    const arity = COMMAND_ARITY[command.toLowerCase()];
    if (arity === void 0) {
      return `has an unexpected character at position ${index + 1}; expected a path command`;
    }
    const commandAt = index;
    index = skipWhitespace(data, index + 1);
    if (arity === 0) {
      continue;
    }
    for (; ; ) {
      for (let arg = 0; arg < arity; arg++) {
        if (arg > 0) {
          index = skipSeparator(data, index).index;
        }
        if (command.toLowerCase() === "a" && ARC_FLAG_ARGS.has(arg)) {
          if (data[index] !== "0" && data[index] !== "1") {
            return `has an arc flag at position ${index + 1} that is not 0 or 1`;
          }
          index++;
          continue;
        }
        const end = readNumber(data, index);
        if (end < 0) {
          return `command "${command}" at position ${commandAt + 1} needs ${arity} numbers per segment`;
        }
        const issue = numberIssue(data.slice(index, end), index);
        if (issue) {
          return issue;
        }
        index = end;
      }
      const next = skipSeparator(data, index);
      if (startsNumber(data[next.index])) {
        index = next.index;
        continue;
      }
      if (next.comma) {
        return `has a comma at position ${skipWhitespace(data, index) + 1} with no number after it`;
      }
      index = next.index;
      break;
    }
  }
  return null;
}

// native/src/shared/plugins/contributions/plugin-panel-path-icon.ts
var PLUGIN_PANEL_PATH_ICON_MODES = ["stroke", "fill"];
var PLUGIN_PANEL_PATH_ICON_MAX_LENGTH = 4096;
var PLUGIN_PANEL_PATH_ICON_DEFAULT_VIEW_BOX = "0 0 24 24";
var PATH_CHARACTERS = /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9 \t\r\n\f,.+\-eE]*$/;
var VIEW_BOX_SIDE = "(?:[1-9]\\d{0,2}|10[01]\\d|102[0-4])";
var VIEW_BOX = new RegExp(`^0 0 ${VIEW_BOX_SIDE} ${VIEW_BOX_SIDE}$`);
var PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX = 48;
var pluginPanelPathIconSchema = import_zod16.z.strictObject({
  path: import_zod16.z.string({ error: "must be a string" }).min(1, "must not be empty").max(PLUGIN_PANEL_PATH_ICON_MAX_LENGTH, {
    error: `must be at most ${PLUGIN_PANEL_PATH_ICON_MAX_LENGTH} characters`,
    abort: true
  }).regex(
    PATH_CHARACTERS,
    "must be SVG path data that starts with M and uses only path commands, numbers, commas and spaces"
  ).superRefine((data, ctx) => {
    const issue = svgPathDataIssue(data);
    if (issue) {
      ctx.addIssue({ code: "custom", message: issue });
    }
  }).meta({ description: "SVG path data (the `d` attribute of one `<path>`)." }),
  viewBox: import_zod16.z.string({ error: "must be a string" }).regex(VIEW_BOX, 'must be "0 0 W H" with W and H from 1 to 1024').optional().meta({
    description: `Coordinate box of \`path\`. Defaults to \`${PLUGIN_PANEL_PATH_ICON_DEFAULT_VIEW_BOX}\`.`
  }),
  mode: import_zod16.z.enum(PLUGIN_PANEL_PATH_ICON_MODES).optional().meta({
    description: `\`stroke\` (default) draws the outline 2 units wide with round caps and joins, like Lucide, which suits a viewBox of about 24; validation warns above ${PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX}. \`fill\` fills the shape.`
  })
}).meta({ "x-orca-since": PLUGIN_PANEL_PATH_ICON_SINCE });

// native/src/shared/plugins/contributions/plugin-panel-contribution.ts
var PLUGIN_PANEL_LIMIT = 64;
var PLUGIN_PANEL_ICONS = [
  "activity",
  "bar-chart-3",
  "bell",
  "blocks",
  "book",
  "bot",
  "bug",
  "calendar",
  "cloud",
  "code",
  "database",
  "file-text",
  "flag",
  "folder",
  "gauge",
  "globe",
  "hammer",
  "layers",
  "lightbulb",
  "package",
  "plug",
  "puzzle",
  "rocket",
  "star",
  "terminal",
  "wrench",
  "zap",
  "add",
  "remove",
  "delete",
  "edit",
  "refresh",
  "search",
  "settings",
  "check",
  "close",
  "info",
  "warning",
  "error",
  "open-external",
  "copy",
  "download",
  "upload",
  "play",
  "pause",
  "stop",
  "more",
  "expand",
  "collapse",
  "next",
  "filter",
  "branch",
  "file",
  "agent",
  "link"
];
var PLUGIN_PANEL_ICON_SINCE = Object.fromEntries(
  PLUGIN_PANEL_ICONS.slice(PLUGIN_PANEL_ICONS.indexOf("add")).map((name) => [
    name,
    PLUGIN_PANEL_UI_SINCE
  ])
);
var PANEL_ICON_BY_FOLDED_NAME = new Map(
  PLUGIN_PANEL_ICONS.map((name) => [name.replaceAll("-", ""), name])
);
function canonicalPluginPanelIcon(name) {
  return PANEL_ICON_BY_FOLDED_NAME.get(name.replaceAll("-", "").toLowerCase()) ?? null;
}
var PLUGIN_PANEL_UI_KINDS = ["html", "components"];
var PLUGIN_PANEL_WHEN_HIDDEN = ["close", "keep"];
var COMPONENTS_PANEL_ENTRY = /\.(?:m?js|tsx?|mts|jsx)$/i;
var pluginPanelIconSchema = lazyZodSchema(
  () => import_zod17.z.union([import_zod17.z.enum(PLUGIN_PANEL_ICONS), pluginPanelPathIconSchema])
);
var pluginPanelContributionSchema = import_zod17.z.object({
  id: pluginIdSchema.meta(
    pluginFieldDoc(
      "Panel id, unique among this plugin's panels. The reserved names `constructor` and `prototype` are refused.",
      PLUGIN_SCHEMA_SINCE_V1,
      ["dashboard"]
    )
  ),
  title: safePluginDisplayText(import_zod17.z.string().min(1).max(256)).meta(
    pluginFieldDoc("Title shown on the panel tab and its tooltip.", PLUGIN_SCHEMA_SINCE_V1, [
      "Dashboard"
    ])
  ),
  icon: pluginPanelIconSchema.optional().meta({
    ...pluginFieldDoc(
      `Icon shown in the right-sidebar activity bar. Defaults to \`puzzle\`. Either a built-in name, or (manifest format 2, needs \`engines.orca\` \`>=${PLUGIN_PANEL_PATH_ICON_SINCE}\`) an object with inline SVG path data that Orca draws in the theme color: \`path\` (required; up to ${PLUGIN_PANEL_PATH_ICON_MAX_LENGTH} characters of SVG path data starting with \`M\`, separated only by spaces, tabs, line breaks and commas), \`viewBox\` (\`"0 0 W H"\`, W and H from 1 to 1024; default \`"${PLUGIN_PANEL_PATH_ICON_DEFAULT_VIEW_BOX}"\`) and \`mode\` (\`stroke\`, the default, draws a 2-unit outline with round caps and joins like Lucide, which assumes a viewBox of about 24, so validation warns when W or H is above ${PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX}; \`fill\` fills the shape). Unknown keys are refused. SVG files are not supported. In format 2, an object icon that isn't a valid path icon, or a string ending in \`.svg\`, shows \`puzzle\` with a warning; any other value (a misspelled name, \`null\`, an array, a number or a boolean) is a manifest error. Format 1 shows \`puzzle\` with a warning for any icon that isn't a built-in name. Orca draws a single \`<path>\`: for an icon made of several \`<path>\` elements or other shapes (\`<circle>\`, \`<rect>\`, \`<line>\`), convert each shape to path commands and join every \`d\` into one \`path\`. Example: \`{ "path": "M4 4h16v16H4z", "mode": "stroke" }\`.`,
      PLUGIN_SCHEMA_SINCE_V1,
      ["database"]
    ),
    [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_PANEL_ICON_SINCE
  }),
  entry: pluginRelativePathSchema.meta(
    pluginPathFieldDoc(
      `What the panel runs: an HTML page for \`ui: "html"\`, a \`.js\`/\`.mjs\` module for \`ui: "components"\`. Either may instead be a \`.ts\`/\`.tsx\`/\`.mts\`/\`.jsx\` file, which Orca transpiles when it loads (needs \`engines.orca\` \`>=${PLUGIN_SOURCE_MODULES_SINCE}\`; an \`html\` panel then gets a generated page around it). It is trusted code: install panels you trust.`,
      PLUGIN_SCHEMA_SINCE_V1,
      ["dist/panel.html"]
    )
  ),
  ui: import_zod17.z.enum(PLUGIN_PANEL_UI_KINDS).optional().meta(
    pluginFieldDoc(
      "How the panel draws its UI. `html` (default) shows `entry` as a web page in an isolated frame; `components` runs `entry` as a hidden module and Orca draws the component tree it returns with its own controls.",
      PLUGIN_PANEL_UI_SINCE,
      ["components"]
    )
  ),
  whenHidden: import_zod17.z.enum(PLUGIN_PANEL_WHEN_HIDDEN).optional().meta(
    pluginFieldDoc(
      "What happens to the panel page while it is hidden (another sidebar tab is picked, or the sidebar is closed). `close` (default) closes the page; it loads again when the panel is shown. `keep` keeps the page running, so it comes back without reloading, with its scroll position and inputs. Only `html` panels keep a page: a `components` panel ignores `keep`, with a warning. `keep` is a hint, not a promise: Orca keeps only a few hidden pages and still closes one to make room for another, after it stays hidden for a long time, or when the plugin changes, is disabled or its page crashes. A closed page gets no notice. In an isolated frame (the desktop default) a hidden page is expected to see `document.visibilityState` `hidden` and slower timers (not yet confirmed inside a plugin frame, so do not rely on it alone), so save what matters and pause polling and animation on `visibilitychange` to `hidden`; with isolated frames turned off, or in a browser client, there is no such signal, so save as you go. A kept page holds its memory the whole time, so use `keep` only when a reload loses something people care about.",
      PLUGIN_PANEL_WHEN_HIDDEN_SINCE,
      ["keep"]
    )
  )
}).strict().refine((panel) => panel.ui !== "components" || COMPONENTS_PANEL_ENTRY.test(panel.entry), {
  path: ["entry"],
  message: "a components panel entry must be a .js, .mjs, .ts, .tsx, .mts or .jsx module"
}).meta({
  id: "PanelContribution",
  description: "A sidebar panel. Requires the `sandboxed-ui` execution profile or higher."
});

// native/src/shared/plugins/contributions/plugin-mcp-server-contribution.ts
var import_zod18 = require("zod");

// native/src/shared/bot-tools.ts
var z17 = __toESM(require("zod"));
var BOT_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
var BotToolName = lazyZodSchema(() => z17.string().regex(BOT_TOOL_NAME_PATTERN));
var BOT_TOOL_HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
var BOT_TOOL_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
var Text = lazyZodSchema(
  () => z17.string().max(4096).refine((value) => !value.includes("\0"))
);
function botToolUrlAuthority(value) {
  const authority = /^https?:\/\/[/\\]*([^/?#\\]*)/i.exec(value)?.[1];
  if (authority === void 0) {
    return null;
  }
  const at = authority.lastIndexOf("@");
  return { userinfo: at === -1 ? "" : authority.slice(0, at), hostPort: authority.slice(at + 1) };
}
var BotToolUrl = lazyZodSchema(
  () => z17.string().max(2048).refine((value) => {
    try {
      new URL(value);
      const authority = botToolUrlAuthority(value);
      return authority !== null && (authority.userinfo === "" || authority.userinfo === ":");
    } catch {
      return false;
    }
  }, "Use an HTTP or HTTPS URL without embedded credentials")
);
var Executable = lazyZodSchema(
  () => Text.pipe(z17.string().min(1).max(1024)).refine(
    (value) => value.trim() === value && !/[\r\n]/.test(value),
    "Enter one executable path"
  )
);
var BotToolServerSchema = lazyZodSchema(
  () => z17.union([
    z17.object({
      name: BotToolName,
      url: BotToolUrl,
      transport: z17.literal("http").optional(),
      headers: z17.record(
        z17.string().regex(BOT_TOOL_HEADER_NAME_PATTERN),
        Text.refine((value) => !/[\r\n]/.test(value))
      ).optional(),
      /** Its headers, kept by the host outside the bot's folder; the agent reaches it through Orca's relay. */
      credential: z17.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional()
    }),
    z17.object({
      name: BotToolName,
      command: Executable,
      args: z17.array(Text).max(64),
      env: z17.record(z17.string().regex(BOT_TOOL_ENV_NAME_PATTERN), Text).optional()
    })
  ])
);
var SecretRow = lazyZodSchema(
  () => z17.strictObject({
    key: z17.string().min(1).max(256),
    value: Text.optional(),
    keep: z17.literal(true).optional()
  }).refine(
    (row) => row.keep === true !== (row.value !== void 0),
    "Enter a value or keep a saved value"
  )
);
var Secrets = lazyZodSchema(() => z17.array(SecretRow).max(64));
var BotToolInputSchema = lazyZodSchema(
  () => z17.union([
    z17.strictObject({
      name: BotToolName,
      url: BotToolUrl,
      transport: z17.literal("http"),
      headers: Secrets
    }),
    z17.strictObject({
      name: BotToolName,
      command: Executable,
      args: z17.array(Text).max(64),
      env: Secrets
    })
  ])
);

// native/src/shared/plugins/contributions/plugin-mcp-server-contribution.ts
var PLUGIN_MCP_SERVERS_SINCE = "1.4.276";
var SINCE2 = PLUGIN_MCP_SERVERS_SINCE;
var PLUGIN_MCP_SERVER_LIMIT = 16;
var text = (max) => import_zod18.z.string().max(max).refine((value) => !value.includes("\0") && !/[\r\n]/.test(value), "must be one line");
var pluginMcpServerContributionSchema = import_zod18.z.object({
  name: import_zod18.z.string().regex(BOT_TOOL_NAME_PATTERN).meta(
    pluginFieldDoc(
      "Server name agents see, unique in this plugin: letters, digits, `-` and `_`, at most 64.",
      SINCE2,
      ["datadog"]
    )
  ),
  url: BotToolUrl.optional().meta(
    pluginFieldDoc(
      "Streamable HTTP address of a remote server. Give either `url` or `command`.",
      SINCE2,
      ["https://mcp.datadoghq.com/mcp"]
    )
  ),
  command: text(1024).refine((value) => value !== "" && value.trim() === value, "enter one executable").optional().meta(pluginFieldDoc("Executable that starts a local (stdio) server.", SINCE2, ["npx"])),
  args: import_zod18.z.array(text(4096)).max(64).optional().meta(pluginFieldDoc("Arguments for `command`.", SINCE2, [["-y", "@acme/mcp-server"]])),
  env: import_zod18.z.record(import_zod18.z.string().regex(BOT_TOOL_ENV_NAME_PATTERN), text(4096)).optional().meta(pluginFieldDoc("Environment variables for `command`; nothing secret.", SINCE2))
}).strict().superRefine((server, ctx) => {
  if (server.url === void 0 === (server.command === void 0)) {
    ctx.addIssue({ code: "custom", message: "give either url or command" });
  } else if (server.url !== void 0 && (server.args || server.env)) {
    ctx.addIssue({ code: "custom", message: "args and env are only for a command" });
  }
}).meta({
  id: "McpServerContribution",
  description: "An MCP server Orca offers to the agents it launches, beside the user\u2019s own."
});

// native/src/shared/plugins/contributions/plugin-status-bar-item-contribution.ts
var import_zod20 = require("zod");

// native/src/shared/plugins/declarative/plugin-declarative-prop-schemas.ts
var import_zod19 = require("zod");

// native/src/shared/plugins/declarative/plugin-declarative-limits.ts
var PLUGIN_DECLARATIVE_LIMITS = {
  maxNodes: 5e3,
  maxDepth: 64,
  /** Approximate serialized size: string lengths plus a fixed cost per node and prop. */
  maxTreeBytes: 512 * 1024,
  maxTextLength: 16 * 1024,
  maxLabelLength: 1024,
  maxPropsPerNode: 32,
  maxSelectOptions: 500,
  maxEventArgs: 8,
  maxCallbackIdLength: 64,
  maxRadioOptions: 50,
  maxTableColumns: 32,
  maxTableRows: 5e3,
  /** Items across every level of one Tree, and how deep it nests. */
  maxTreeItems: 2e3,
  maxTreeItemDepth: 16,
  maxKeyValueItems: 200,
  /** Markdown and CodeView text: more than one text child, still inside the tree byte budget. */
  maxDocumentLength: 64 * 1024,
  /** Keys or values in one object-shaped event argument (Table selection, sort). */
  maxEventArgItems: 5e3
};
var PLUGIN_DECLARATIVE_RENDER_LANE = {
  maxBytes: 640 * 1024,
  maxMessages: 200,
  perMs: 1e4,
  // Every tree the parser accepts must be metered, not refused: a node nests two levels (node,
  // children array) plus props. The byte cap still bounds the walk's work.
  maxDepth: PLUGIN_DECLARATIVE_LIMITS.maxDepth * 2 + 24,
  maxObjects: PLUGIN_DECLARATIVE_LIMITS.maxNodes * 8 + 1024
};

// native/src/shared/plugins/declarative/plugin-declarative-message-names.ts
var PLUGIN_DECLARATIVE_VALUE_CONTROLS = {
  Input: { value: "value", change: "onChange" },
  Textarea: { value: "value", change: "onChange" },
  Switch: { value: "checked", change: "onChange" },
  Checkbox: { value: "checked", change: "onChange" },
  Select: { value: "value", change: "onChange" },
  RadioGroup: { value: "value", change: "onChange" },
  Slider: { value: "value", change: "onChange" },
  Tabs: { value: "value", change: "onChange" },
  Collapsible: { value: "open", change: "onChange" },
  Table: { value: "selected", change: "onSelectionChange" },
  Tree: { value: "selected", change: "onSelect" }
};
var VALUE_CONTROL_BY_TYPE = new Map(
  Object.entries(PLUGIN_DECLARATIVE_VALUE_CONTROLS)
);
var PLUGIN_DECLARATIVE_EDIT_PROP = "$edit";

// native/src/shared/plugins/declarative/plugin-declarative-prop-schemas.ts
var PLUGIN_DECLARATIVE_CALLBACK_ID = /^[A-Za-z0-9_.:-]+$/;
var pluginDeclarativeCallbackSchema = lazyZodSchema(
  () => import_zod19.z.object({
    $callback: import_zod19.z.string().min(1).max(PLUGIN_DECLARATIVE_LIMITS.maxCallbackIdLength).regex(PLUGIN_DECLARATIVE_CALLBACK_ID)
  }).strict()
);
var PLUGIN_DECLARATIVE_TONES = [
  "neutral",
  "accent",
  "success",
  "warning",
  "danger"
];
var label = lazyZodSchema(() => import_zod19.z.string().max(PLUGIN_DECLARATIVE_LIMITS.maxLabelLength));
var requiredLabel = label.min(1);
var callback = lazyZodSchema(() => pluginDeclarativeCallbackSchema.optional());
var icon = lazyZodSchema(() => import_zod19.z.string().regex(/^[a-z0-9-]{1,64}$/));
var gap = lazyZodSchema(() => import_zod19.z.enum(["none", "xs", "sm", "md", "lg"]).optional());
var align = lazyZodSchema(() => import_zod19.z.enum(["start", "center", "end", "stretch"]).optional());
var tone = lazyZodSchema(() => import_zod19.z.enum(PLUGIN_DECLARATIVE_TONES).optional());
var size = lazyZodSchema(() => import_zod19.z.enum(["xs", "sm", "md"]).optional());
var variant = lazyZodSchema(() => import_zod19.z.enum(["solid", "outline", "ghost"]).optional());
var flag = lazyZodSchema(() => import_zod19.z.boolean().optional());
var text2 = lazyZodSchema(() => import_zod19.z.string().max(PLUGIN_DECLARATIVE_LIMITS.maxTextLength));
var maxHeight = lazyZodSchema(() => import_zod19.z.enum(["sm", "md", "lg", "none"]).optional());
var itemKey = lazyZodSchema(() => import_zod19.z.string().min(1).max(PLUGIN_DECLARATIVE_LIMITS.maxLabelLength));
var editAck = {
  [PLUGIN_DECLARATIVE_EDIT_PROP]: import_zod19.z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
};

// native/src/shared/plugins/contributions/plugin-status-bar-item-contribution.ts
var PLUGIN_STATUS_BAR_SINCE = "1.4.248";
var PLUGIN_STATUS_BAR_ITEM_LIMIT = 8;
var PLUGIN_STATUS_BAR_TEXT_MAX_LENGTH = 64;
var PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH = 256;
var SINCE3 = PLUGIN_STATUS_BAR_SINCE;
var pluginStatusBarItemDisplayFields = {
  text: safePluginDisplayText(import_zod20.z.string().max(PLUGIN_STATUS_BAR_TEXT_MAX_LENGTH)).optional().meta(pluginFieldDoc("Short label shown in the status bar.", SINCE3, ["3 blocked"])),
  icon: import_zod20.z.enum(PLUGIN_PANEL_ICONS).optional().meta(pluginFieldDoc("Icon shown before the text, from the panel icon set.", SINCE3, ["bell"])),
  tone: import_zod20.z.enum(PLUGIN_DECLARATIVE_TONES).optional().meta(pluginFieldDoc("Colour of the item. Defaults to `neutral`.", SINCE3, ["warning"])),
  tooltip: safePluginDisplayText(import_zod20.z.string().max(PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH)).optional().meta(pluginFieldDoc("Shown on hover. Defaults to the plugin name.", SINCE3))
};
var pluginStatusBarItemContributionSchema = lazyZodSchema(
  () => import_zod20.z.object({
    id: pluginIdSchema.meta(
      pluginFieldDoc(
        "Item id, unique among this plugin's status bar items; `statusBar.update` names it.",
        SINCE3,
        ["blocked-count"]
      )
    ),
    ...pluginStatusBarItemDisplayFields,
    command: pluginCommandIdSchema.optional().meta(
      pluginFieldDoc(
        "Id of a command this plugin contributes in `contributes.commands`, run when the item is pressed.",
        SINCE3,
        ["guard.showLog"]
      )
    )
  }).strict().meta({
    id: "StatusBarItemContribution",
    description: "An item in the status bar. Requires the `declarative` profile; a `trusted-worker` can change it with `statusBar.update`."
  })
);
var pluginStatusBarItemPatchSchema = lazyZodSchema(
  () => import_zod20.z.strictObject({
    ...pluginStatusBarItemDisplayFields,
    visible: import_zod20.z.boolean().optional()
  })
);
function validatePluginStatusBarItems(contributes, ctx) {
  const ids = /* @__PURE__ */ new Set();
  const commands = new Set(contributes.commands.map((command) => command.id));
  for (const [index, item] of contributes.statusBarItems.entries()) {
    if (ids.has(item.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "statusBarItems", index],
        message: `duplicate statusBarItems id: ${item.id}`
      });
    }
    ids.add(item.id);
    if (item.command !== void 0 && !commands.has(item.command)) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "statusBarItems", index, "command"],
        message: `unknown contributed command: ${item.command}`
      });
    }
  }
}

// native/src/shared/plugins/contributions/plugin-settings-contribution.ts
var import_zod21 = require("zod");
var PLUGIN_SETTING_LIMIT = 64;
var PLUGIN_SETTING_ENUM_LIMIT = 64;
var PLUGIN_SETTING_STRING_MAX_LENGTH = 1e4;
var SINCE4 = PLUGIN_PANEL_BRIDGE_SINCE;
var scalar = lazyZodSchema(
  () => import_zod21.z.union([import_zod21.z.string().max(PLUGIN_SETTING_STRING_MAX_LENGTH), import_zod21.z.number().finite(), import_zod21.z.boolean()])
);
var pluginSettingContributionSchema = lazyZodSchema(
  () => import_zod21.z.strictObject({
    key: import_zod21.z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, "starts with a letter; letters, digits, . _ -").meta(
      pluginFieldDoc("Key code reads and writes, unique in this plugin.", SINCE4, ["apiUrl"])
    ),
    title: safePluginDisplayText(import_zod21.z.string().min(1).max(120)).meta(
      pluginFieldDoc("Label shown in Settings.", SINCE4, ["Server URL"])
    ),
    description: safePluginDisplayText(import_zod21.z.string().max(1e3)).optional().meta(pluginFieldDoc("Help text shown under the label.", SINCE4)),
    type: import_zod21.z.enum(["string", "number", "integer", "boolean"]).meta(pluginFieldDoc("JSON Schema type of the value.", SINCE4, ["string"])),
    default: scalar.optional().meta(pluginFieldDoc("Value read while the person has not set one.", SINCE4)),
    enum: import_zod21.z.array(import_zod21.z.union([import_zod21.z.string().max(256), import_zod21.z.number().finite()])).min(1).max(PLUGIN_SETTING_ENUM_LIMIT).optional().meta(pluginFieldDoc("Allowed values; Settings shows a picker.", SINCE4)),
    enumLabels: import_zod21.z.array(safePluginDisplayText(import_zod21.z.string().min(1).max(120))).max(PLUGIN_SETTING_ENUM_LIMIT).optional().meta(pluginFieldDoc("Picker labels, one per `enum` value.", SINCE4)),
    minimum: import_zod21.z.number().finite().optional().meta(pluginFieldDoc("Numbers: smallest value.", SINCE4)),
    maximum: import_zod21.z.number().finite().optional().meta(pluginFieldDoc("Numbers: largest value.", SINCE4)),
    maxLength: import_zod21.z.number().int().min(1).max(PLUGIN_SETTING_STRING_MAX_LENGTH).optional().meta(pluginFieldDoc("Strings: most characters.", SINCE4)),
    multiline: import_zod21.z.boolean().optional().meta(pluginFieldDoc("Strings: a multi-line text box.", SINCE4)),
    placeholder: safePluginDisplayText(import_zod21.z.string().max(120)).optional().meta(pluginFieldDoc("Strings and numbers: hint shown while empty.", SINCE4))
  }).superRefine((setting, ctx) => {
    if (setting.enumLabels && setting.enumLabels.length !== setting.enum?.length) {
      ctx.addIssue({
        code: "custom",
        path: ["enumLabels"],
        message: "needs one label per enum value"
      });
    }
    for (const [index, value] of (setting.enum ?? []).entries()) {
      if (pluginSettingValueIssue(setting, value, false)) {
        ctx.addIssue({
          code: "custom",
          path: ["enum", index],
          message: `is not a ${setting.type}`
        });
      }
    }
    const issue = setting.default === void 0 ? null : pluginSettingValueIssue(setting, setting.default);
    if (issue) {
      ctx.addIssue({ code: "custom", path: ["default"], message: issue });
    }
  }).meta({
    id: "SettingContribution",
    description: "A setting shown under the plugin in Settings. Requires the `settings:own` capability, which is also how code reads it."
  })
);
function pluginSettingValueIssue(setting, value, checkEnum = true) {
  const isNumber = typeof value === "number" && Number.isFinite(value);
  const typeOk = setting.type === "string" ? typeof value === "string" : setting.type === "boolean" ? typeof value === "boolean" : isNumber && (setting.type === "number" || Number.isInteger(value));
  if (!typeOk) {
    return `must be ${setting.type === "integer" ? "an integer" : `a ${setting.type}`}`;
  }
  if (checkEnum && setting.enum && !setting.enum.some((allowed) => allowed === value)) {
    return `must be one of ${setting.enum.map((allowed) => JSON.stringify(allowed)).join(", ")}`;
  }
  if (isNumber && setting.minimum !== void 0 && value < setting.minimum) {
    return `must be at least ${setting.minimum}`;
  }
  if (isNumber && setting.maximum !== void 0 && value > setting.maximum) {
    return `must be at most ${setting.maximum}`;
  }
  const maxLength = setting.maxLength ?? PLUGIN_SETTING_STRING_MAX_LENGTH;
  if (typeof value === "string" && value.length > maxLength) {
    return `must be at most ${maxLength} characters`;
  }
  return null;
}

// native/src/shared/plugins/contributions/plugin-contribution-points.ts
var PLUGIN_CONTRIBUTION_POINTS = [
  "panels",
  "commands",
  "events",
  "hooks",
  "languagePacks",
  "keybindings",
  "vmRecipes",
  "themes",
  "terminalThemes",
  "iconThemes",
  "fonts",
  "syntaxes",
  "customEditors",
  "newFiles",
  "settings",
  "statusBarItems",
  "mcpServers"
];
var PLUGIN_RESERVED_CONTRIBUTION_POINTS = {
  agentHarnesses: "coding-agent harness definitions",
  skills: "agent skills",
  taskSources: "task sources",
  connections: "account connections",
  sidebarCards: "sidebar cards"
};
function reservedList(purpose) {
  return import_zod22.z.array(import_zod22.z.unknown()).refine((list) => list.length === 0, `is reserved for ${purpose} and must be empty for now`).optional().meta({
    ...pluginFieldDoc(
      `Reserved for ${purpose}; must be empty until their format is defined.`,
      PLUGIN_MANIFEST_V2_SINCE
    ),
    maxItems: 0
  });
}
function contributionList(item, limit, description, since) {
  return import_zod22.z.array(item).max(limit).default([]).meta(pluginFieldDoc(`${description} At most ${limit}.`, since));
}
var V1 = PLUGIN_SCHEMA_SINCE_V1;
var NEXT2 = PLUGIN_MANIFEST_V2_SINCE;
var pluginContributesFields = {
  panels: contributionList(
    pluginPanelContributionSchema,
    PLUGIN_PANEL_LIMIT,
    "Sidebar panels.",
    V1
  ),
  commands: contributionList(
    pluginCommandContributionSchema,
    PLUGIN_COMMAND_LIMIT,
    "Command palette entries.",
    V1
  ),
  events: contributionList(
    pluginEventContributionSchema,
    PLUGIN_EVENT_SUBSCRIPTION_LIMIT,
    "Events delivered to the plugin worker.",
    V1
  ),
  hooks: contributionList(
    pluginHookContributionSchema,
    PLUGIN_HOOK_LIMIT,
    "Hooks the worker runs before or after Orca acts; Orca waits only on plugins that list one.",
    PLUGIN_HOOKS_SINCE
  ),
  languagePacks: contributionList(
    pluginLanguagePackContributionSchema,
    PLUGIN_LANGUAGE_PACK_LIMIT,
    "Interface translations.",
    V1
  ),
  keybindings: contributionList(
    pluginKeybindingContributionSchema,
    PLUGIN_KEYBINDING_LIMIT,
    "Keyboard shortcuts for contributed commands.",
    V1
  ),
  vmRecipes: contributionList(
    pluginVmRecipeContributionSchema,
    PLUGIN_VM_RECIPE_LIMIT,
    "Virtual machine environment recipes.",
    V1
  ),
  themes: contributionList(
    pluginThemeContributionSchema,
    PLUGIN_THEME_LIMIT,
    "App color themes.",
    NEXT2
  ),
  terminalThemes: contributionList(
    pluginThemeContributionSchema,
    PLUGIN_TERMINAL_THEME_LIMIT,
    "Terminal ANSI palettes.",
    NEXT2
  ),
  iconThemes: contributionList(
    pluginThemeContributionSchema,
    PLUGIN_ICON_THEME_LIMIT,
    "File icon themes.",
    NEXT2
  ),
  fonts: contributionList(
    pluginFontContributionSchema,
    PLUGIN_FONT_LIMIT,
    "Font families for the terminal, editor and interface font pickers.",
    PLUGIN_FONTS_SINCE
  ),
  syntaxes: contributionList(
    pluginSyntaxContributionSchema,
    PLUGIN_SYNTAX_LIMIT,
    "Syntax highlighting for editor languages.",
    NEXT2
  ),
  customEditors: contributionList(
    pluginCustomEditorContributionSchema,
    PLUGIN_CUSTOM_EDITOR_LIMIT,
    "Editors that open files of given types in the editor tab.",
    NEXT2
  ),
  newFiles: contributionList(
    pluginNewFileContributionSchema,
    PLUGIN_NEW_FILE_LIMIT,
    "Untitled files the user can create from the + menu and the command palette.",
    NEXT2
  ),
  settings: contributionList(
    pluginSettingContributionSchema,
    PLUGIN_SETTING_LIMIT,
    "Settings Orca shows under the plugin in Settings; code reads them with `settings.get` (`settings:own`).",
    PLUGIN_PANEL_BRIDGE_SINCE
  ),
  statusBarItems: contributionList(
    pluginStatusBarItemContributionSchema,
    PLUGIN_STATUS_BAR_ITEM_LIMIT,
    "Items in the status bar; pressing one runs its `command`, and a worker changes them with `statusBar.update`. With `main`, the worker runs for as long as the plugin is enabled.",
    PLUGIN_STATUS_BAR_SINCE
  ),
  mcpServers: contributionList(
    pluginMcpServerContributionSchema,
    PLUGIN_MCP_SERVER_LIMIT,
    "MCP servers Orca offers to the agents it launches on this host, listed under From plugins in Settings \u2192 MCP servers.",
    PLUGIN_MCP_SERVERS_SINCE
  )
};
var pluginReservedContributesFields = {
  agentHarnesses: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.agentHarnesses),
  skills: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.skills),
  taskSources: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.taskSources),
  connections: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.connections),
  sidebarCards: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.sidebarCards)
};
var PLUGIN_CONTRIBUTION_POINT_POLICY = {
  panels: { execution: "sandboxed-ui", catalogType: "panel", bindsContent: false },
  // Why unbound: an alias command only names a built-in action; it carries no bytes.
  commands: { execution: "declarative", catalogType: "instructions", bindsContent: false },
  // Why no catalog type: events need a worker, which `main` already declares.
  events: { execution: "trusted-worker", catalogType: null, bindsContent: false },
  // Why trusted-worker: a hook changes or refuses what Orca does, which only full access may.
  hooks: { execution: "trusted-worker", catalogType: null, bindsContent: false },
  languagePacks: { execution: "data", catalogType: "interface-language", bindsContent: false },
  keybindings: { execution: "declarative", catalogType: "instructions", bindsContent: true },
  vmRecipes: { execution: "declarative", catalogType: "instructions", bindsContent: true },
  themes: { execution: "data", catalogType: "app-theme", bindsContent: false },
  terminalThemes: { execution: "data", catalogType: "terminal-theme", bindsContent: false },
  iconThemes: { execution: "data", catalogType: "icon-theme", bindsContent: false },
  // Why no catalog type: older catalogs would drop a release naming one, and a font is inert data.
  fonts: { execution: "data", catalogType: null, bindsContent: false },
  syntaxes: { execution: "data", catalogType: "syntax", bindsContent: false },
  customEditors: { execution: "sandboxed-ui", catalogType: "editor", bindsContent: false },
  // Why data and no catalog type: a template is inert text that seeds a file the user asked for;
  // whatever opens that file (a syntax, an editor) carries its own type.
  newFiles: { execution: "data", catalogType: null, bindsContent: false },
  // Why sandboxed-ui: only code reads a setting, and panels are the least code there is.
  settings: { execution: "sandboxed-ui", catalogType: null, bindsContent: false },
  // Why declarative: a static item only names its own command; updating it needs a worker.
  statusBarItems: { execution: "declarative", catalogType: null, bindsContent: false },
  // Why bound: a command server runs on the host for every agent session, so approval names it.
  mcpServers: { execution: "declarative", catalogType: "instructions", bindsContent: true }
};

// native/src/shared/plugins/catalog/plugin-detail-fields.ts
var import_zod23 = require("zod");
var PLUGIN_CHANGELOG_MAX_LENGTH = 2e3;
var SPDX_ID = String.raw`[A-Za-z0-9][A-Za-z0-9.+-]*`;
var SPDX_EXPRESSION_RE = new RegExp(
  `^\\(?${SPDX_ID}(?: (?:AND|OR|WITH) \\(?${SPDX_ID}\\)?)*\\)?$`
);
var spdxLicenseSchema = lazyZodSchema(
  () => import_zod23.z.string().max(128).regex(SPDX_EXPRESSION_RE, "must be an SPDX expression")
);
var httpsUrlSchema = lazyZodSchema(
  () => import_zod23.z.string().max(2048).regex(/^https:\/\/\S+$/, "must be an https URL").refine((value) => URL.canParse(value), "must be an https URL")
);
var releaseDateSchema = lazyZodSchema(
  () => import_zod23.z.union([import_zod23.z.iso.date(), import_zod23.z.iso.datetime({ offset: true })])
);
var changelogSchema = lazyZodSchema(() => import_zod23.z.string().min(1).max(PLUGIN_CHANGELOG_MAX_LENGTH));
var NEXT3 = PLUGIN_MANIFEST_V2_SINCE;
var pluginManifestDetailFields = {
  license: spdxLicenseSchema.optional().meta(pluginFieldDoc("SPDX license expression.", NEXT3, ["MIT", "Apache-2.0 OR MIT"])),
  homepage: httpsUrlSchema.optional().meta(pluginFieldDoc("Project homepage, https only.", NEXT3, ["https://example.com/gleam"]))
};
var pluginCatalogReleaseDetailFields = {
  license: spdxLicenseSchema.optional().catch(void 0).meta(pluginFieldDoc("SPDX license expression.", NEXT3, ["MIT"])),
  repository: httpsUrlSchema.optional().catch(void 0).meta(
    pluginFieldDoc(
      "Source repository page, https only. Orca links it when it is a github.com or gitlab.com repository of the plugin's publisher.",
      NEXT3,
      ["https://github.com/acme/orca-gleam-syntax"]
    )
  ),
  sourceUnavailable: import_zod23.z.literal(true).optional().catch(void 0).meta(
    pluginFieldDoc(
      "Set when the release's `repository` is gone and `source` serves an archived copy, so Orca links `source` instead.",
      PLUGIN_DERIVED_PUBLISHER_SINCE,
      [true]
    )
  ),
  homepage: httpsUrlSchema.optional().catch(void 0).meta(pluginFieldDoc("Project homepage, https only.", NEXT3, ["https://example.com/gleam"])),
  updatedAt: releaseDateSchema.optional().catch(void 0).meta(
    pluginFieldDoc("When this release was published, as an ISO 8601 date or date-time.", NEXT3, [
      "2026-10-20"
    ])
  ),
  changelog: changelogSchema.optional().catch(void 0).meta(
    pluginFieldDoc(
      `What changed in this release, as plain text. At most ${PLUGIN_CHANGELOG_MAX_LENGTH} characters.`,
      NEXT3,
      ["Adds highlighting for use expressions."]
    )
  )
};

// native/src/shared/keybindings/matching-key.ts
function platformModifiers(parsed, platform) {
  const isMac = platform === "darwin";
  return {
    meta: parsed.meta || parsed.mod && isMac,
    control: parsed.control || parsed.mod && !isMac,
    alt: parsed.alt,
    shift: parsed.shift
  };
}
var SHIFT_AGNOSTIC_KEY_TOKENS = /* @__PURE__ */ new Set(["Plus", "Underscore"]);
function isShiftAgnosticKeyToken(key) {
  return SHIFT_AGNOSTIC_KEY_TOKENS.has(key);
}
function resolveModifierToken(modifier, platform) {
  switch (modifier) {
    case "Mod":
      return platform === "darwin" ? "meta" : "control";
    case "Cmd":
      return "meta";
    case "Ctrl":
      return "control";
    case "Alt":
      return "alt";
    case "Shift":
      return "shift";
  }
}
function keybindingConflictIdentityForParsed(parsed, platform) {
  if (parsed.doubleTapModifier) {
    return `DoubleTap:${resolveModifierToken(parsed.doubleTapModifier, platform)}`;
  }
  const modifiers = platformModifiers(parsed, platform);
  return [
    modifiers.meta ? "Meta" : "",
    modifiers.control ? "Control" : "",
    modifiers.alt ? "Alt" : "",
    modifiers.shift && !isShiftAgnosticKeyToken(parsed.key) ? "Shift" : "",
    parsed.key
  ].join("+");
}
function getKeybindingConflictIdentity(binding, platform) {
  const parsed = parseKeybinding(binding);
  return parsed ? keybindingConflictIdentityForParsed(parsed, platform) : binding;
}

// native/src/shared/plugins/manifest/plugin-manifest-contribution-validation.ts
function rejectDuplicateValues(entries, valueOf, path, label2, ctx) {
  const seen = /* @__PURE__ */ new Set();
  for (const [index, entry] of entries.entries()) {
    const value = valueOf(entry);
    if (seen.has(value)) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", path, index],
        message: `duplicate ${label2}: ${value}`
      });
    }
    seen.add(value);
  }
}
function validatePluginManifestContributions(manifest, ctx) {
  for (const path of [
    "panels",
    "commands",
    "themes",
    "terminalThemes",
    "iconThemes",
    "syntaxes",
    "customEditors",
    "newFiles"
  ]) {
    rejectDuplicateValues(
      manifest.contributes[path],
      (entry) => entry.id,
      path,
      `${path} id`,
      ctx
    );
  }
  rejectDuplicateValues(
    manifest.contributes.syntaxes.map((syntax) => syntax.scopeName),
    String,
    "syntaxes",
    "syntax scope name",
    ctx
  );
  for (const point of ["syntaxes", "customEditors"]) {
    for (const [index, item] of manifest.contributes[point].entries()) {
      for (const field of ["extensions", "filenames"]) {
        const values = item[field].map((value) => value.toLowerCase());
        if (new Set(values).size !== values.length) {
          ctx.addIssue({
            code: "custom",
            path: ["contributes", point, index, field],
            message: `duplicate ${field === "extensions" ? "extension" : "file name"}`
          });
        }
      }
    }
  }
  for (const [index, editor] of manifest.contributes.customEditors.entries()) {
    if (editor.extensions.length === 0 && editor.filenames.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "customEditors", index, "extensions"],
        message: "must list at least one extension or file name"
      });
    }
  }
  rejectDuplicateValues(
    manifest.contributes.languagePacks,
    (entry) => entry.locale.toLowerCase(),
    "languagePacks",
    "language pack locale",
    ctx
  );
  rejectDuplicateValues(
    manifest.contributes.fonts.map((font) => font.family.toLowerCase()),
    String,
    "fonts",
    "font family",
    ctx
  );
  rejectDuplicateValues(
    manifest.contributes.settings.map((setting) => setting.key),
    String,
    "settings",
    "setting key",
    ctx
  );
  if (manifest.contributes.settings.length > 0 && !manifest.capabilities.some((capability) => capability.kind === "settings:own")) {
    ctx.addIssue({
      code: "custom",
      path: ["contributes", "settings"],
      message: 'needs the "settings:own" capability, which is how the plugin reads them'
    });
  }
  rejectDuplicateValues(
    manifest.contributes.mcpServers.map((server) => server.name),
    String,
    "mcpServers",
    "MCP server name",
    ctx
  );
  rejectDuplicateValues(
    manifest.contributes.vmRecipes,
    (entry) => entry.path,
    "vmRecipes",
    "vmRecipes path",
    ctx
  );
  const keybindingIdentities = /* @__PURE__ */ new Set();
  for (const [index, keybinding] of manifest.contributes.keybindings.entries()) {
    const identities = ["darwin", "linux", "win32"].map(
      (platform) => getKeybindingConflictIdentity(keybinding.key, platform)
    );
    if (identities.some((identity) => keybindingIdentities.has(identity))) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "keybindings", index],
        message: `duplicate keybinding: ${keybinding.key.toLowerCase()}`
      });
    }
    identities.forEach((identity) => keybindingIdentities.add(identity));
  }
  validatePluginStatusBarItems(manifest.contributes, ctx);
  const commands = new Map(manifest.contributes.commands.map((command) => [command.id, command]));
  for (const [index, command] of manifest.contributes.commands.entries()) {
    if (command.action !== void 0 && !isPluginCommandAliasActionId(command.action)) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "commands", index, "action"],
        message: `unknown built-in action: ${command.action}`
      });
    }
  }
  validateCommandReplacements(manifest.contributes.commands, ctx);
  for (const [index, keybinding] of manifest.contributes.keybindings.entries()) {
    const command = commands.get(keybinding.command);
    if (!command) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "keybindings", index, "command"],
        message: `unknown contributed command: ${keybinding.command}`
      });
      continue;
    }
    const commandWhen = command.when ?? "global";
    if (keybinding.when !== void 0 && keybinding.when !== commandWhen) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "keybindings", index, "when"],
        message: "must match its command's when"
      });
    }
  }
  if (!manifest.main && manifest.contributes.commands.some((command) => command.action === void 0)) {
    ctx.addIssue({
      code: "custom",
      path: ["main"],
      message: "required when contributes.commands contains a worker command"
    });
  }
  rejectDuplicateValues(
    manifest.contributes.hooks.map((hook) => hook.event),
    String,
    "hooks",
    "hook",
    ctx
  );
  if (!manifest.main && manifest.contributes.hooks.length > 0) {
    ctx.addIssue({
      code: "custom",
      path: ["main"],
      message: "required when contributes.hooks is non-empty"
    });
  }
  if (!manifest.main && manifest.contributes.events.length > 0) {
    ctx.addIssue({
      code: "custom",
      path: ["main"],
      message: "required when contributes.events is non-empty"
    });
  }
  for (const [index, subscription] of manifest.contributes.events.entries()) {
    const required = PLUGIN_EVENT_CAPABILITY[subscription.on];
    if (required !== null && !manifest.capabilities.some((capability) => capability.kind === required)) {
      ctx.addIssue({
        code: "custom",
        path: ["contributes", "events", index, "on"],
        message: `${subscription.on} requires the ${required} capability`
      });
    }
  }
}
function validateCommandReplacements(commands, ctx) {
  const replaced = /* @__PURE__ */ new Set();
  for (const [index, command] of commands.entries()) {
    if (command.replaces === void 0) {
      continue;
    }
    const path = ["contributes", "commands", index, "replaces"];
    if (!isPluginCommandAliasActionId(command.replaces)) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `unknown built-in action: ${command.replaces}`
      });
    } else if (command.action !== void 0) {
      ctx.addIssue({
        code: "custom",
        path,
        message: "a replacing command runs the worker; drop action"
      });
    } else if (replaced.has(command.replaces)) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `another command already replaces ${command.replaces}`
      });
    }
    replaced.add(command.replaces);
  }
}

// native/src/shared/plugins/manifest/plugin-engine-floor.ts
var import_zod24 = require("zod");

// native/src/shared/plugins/manifest/plugin-json-object.ts
function isPluginJsonObject(value) {
  return typeof value === "object" && value !== null;
}

// native/src/shared/plugins/manifest/plugin-schema-issues.ts
function formatPluginSchemaPath(path) {
  let formatted = "";
  for (const segment of path) {
    formatted += typeof segment === "number" ? `[${segment}]` : `${formatted ? "." : ""}${String(segment)}`;
  }
  return formatted || "(root)";
}

// native/src/shared/plugins/manifest/plugin-engine-floor.ts
function newer(current, version, path) {
  if (typeof version !== "string") {
    return current;
  }
  return current === null || !satisfiesOrcaEngineRange(current.version, `>=${version}`) ? { version, path } : current;
}
function sinceOf(schema, value, path, floor) {
  const meta = import_zod24.z.globalRegistry.get(schema);
  let next = newer(floor, meta?.["x-orca-since"], path);
  const enumSince = meta?.[PLUGIN_ENUM_SINCE_KEY];
  if (typeof value === "string" && isPluginJsonObject(enumSince)) {
    next = newer(next, enumSince[value], path);
  }
  return next;
}
function walk(schema, value, path, floor) {
  const current = sinceOf(schema, value, path, floor);
  if (schema instanceof import_zod24.z.ZodOptional || schema instanceof import_zod24.z.ZodDefault || schema instanceof import_zod24.z.ZodPrefault || schema instanceof import_zod24.z.ZodCatch) {
    return walk(schema.def.innerType, value, path, current);
  }
  if (schema instanceof import_zod24.z.ZodPipe) {
    return walk(schema.def.in, value, path, current);
  }
  if (schema instanceof import_zod24.z.ZodUnion) {
    const options = schema.def.options;
    const option = options.find((candidate) => import_zod24.z.safeParse(candidate, value).success);
    return option ? walk(option, value, path, current) : current;
  }
  if (schema instanceof import_zod24.z.ZodArray && Array.isArray(value)) {
    return value.reduce(
      (acc, item, index) => walk(schema.def.element, item, [...path, index], acc),
      current
    );
  }
  if (schema instanceof import_zod24.z.ZodObject && isPluginJsonObject(value)) {
    return Object.entries(schema.def.shape).reduce((acc, [key, field]) => {
      const child = value[key];
      if (child === void 0 || Array.isArray(child) && child.length === 0) {
        return acc;
      }
      return walk(field, child, [...path, key], acc);
    }, current);
  }
  return current;
}
function pluginEngineFloor(schema, manifest) {
  const floor = walk(schema, manifest, [], null);
  return floor ? { version: floor.version, field: formatPluginSchemaPath(floor.path) } : null;
}
function validatePluginEngineFloor(schema, manifest, ctx) {
  if (!orcaEngineRangeSchema.safeParse(manifest.engines.orca).success) {
    return;
  }
  const floor = pluginEngineFloor(schema, manifest);
  const declared = manifest.engines.orca.slice(2);
  if (floor && !satisfiesOrcaEngineRange(declared, `>=${floor.version}`)) {
    ctx.addIssue({
      code: "custom",
      path: ["engines", "orca"],
      message: `must be at least >=${floor.version}, because ${floor.field} needs Orca ${floor.version}`
    });
  }
}

// native/src/shared/plugins/contributions/plugin-execution-profile.ts
var import_zod25 = require("zod");
var PLUGIN_EXECUTION_PROFILES = [
  "data",
  "declarative",
  "sandboxed-ui",
  "trusted-worker"
];
var pluginExecutionProfileSchema = lazyZodSchema(() => import_zod25.z.enum(PLUGIN_EXECUTION_PROFILES));
function rank(profile) {
  return PLUGIN_EXECUTION_PROFILES.indexOf(profile);
}
function pluginExecutionAllows(profile, required) {
  return rank(profile) >= rank(required);
}
function derivePluginExecutionProfile(manifest) {
  if (manifest.main !== void 0) {
    return "trusted-worker";
  }
  let required = manifest.capabilities.length > 0 ? "declarative" : "data";
  for (const point of PLUGIN_CONTRIBUTION_POINTS) {
    const profile = PLUGIN_CONTRIBUTION_POINT_POLICY[point].execution;
    if ((manifest.contributes[point]?.length ?? 0) > 0 && rank(profile) > rank(required)) {
      required = profile;
    }
  }
  return required;
}
function validatePluginExecutionProfile(manifest, ctx) {
  const required = derivePluginExecutionProfile(manifest);
  if (!pluginExecutionAllows(manifest.execution, required)) {
    ctx.addIssue({
      code: "custom",
      path: ["execution"],
      message: `${manifest.execution} cannot carry contributions that need ${required}`
    });
  }
  if (manifest.execution === "trusted-worker" && manifest.main === void 0) {
    ctx.addIssue({
      code: "custom",
      path: ["main"],
      message: "trusted-worker requires a Node entry"
    });
  }
}

// native/src/shared/plugins/capabilities/plugin-capability-reach.ts
var WORKER_ONLY_CAPABILITIES = /* @__PURE__ */ new Set([
  "terminal:send",
  "terminal:read",
  "workspace:write",
  "agent:launch",
  "appearance:write",
  "workspace:create",
  "automation:read",
  "automation:write",
  "history:read"
]);
function pluginCapabilityReachable(kind, execution) {
  return execution === "trusted-worker" || !WORKER_ONLY_CAPABILITIES.has(kind);
}

// native/src/shared/plugins/frames/plugin-frame-source-modules.ts
var PLUGIN_SOURCE_MODULE_EXTENSIONS = [".ts", ".tsx", ".mts", ".jsx"];
function isPluginSourceModulePath(path) {
  const lower = path.toLowerCase();
  return PLUGIN_SOURCE_MODULE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}
function isPluginWorkerSourcePath(path) {
  const lower = path.toLowerCase();
  return lower.endsWith(".ts") || lower.endsWith(".mts");
}

// native/src/shared/plugins/manifest/plugin-manifest-v2-rules.ts
function validatePluginManifestV2Rules(manifest, ctx) {
  if (manifest.pluginApi !== void 0 && !pluginExecutionAllows(manifest.execution, "sandboxed-ui")) {
    ctx.addIssue({
      code: "custom",
      path: ["pluginApi"],
      message: `${manifest.execution} plugins never call the host API; remove pluginApi`
    });
  }
  manifest.capabilities.forEach((capability, index) => {
    if (!pluginCapabilityReachable(capability.kind, manifest.execution)) {
      ctx.addIssue({
        code: "custom",
        path: ["capabilities", index, "kind"],
        message: `${capability.kind} needs the trusted-worker execution profile; ${manifest.execution} plugins can't use it, so remove it or add a worker`
      });
    }
  });
}
function validateOmittedPublisherFloor(manifest, ctx) {
  if (manifest.publisher !== void 0 || !orcaEngineRangeSchema.safeParse(manifest.engines.orca).success || satisfiesOrcaEngineRange(manifest.engines.orca.slice(2), `>=${PLUGIN_DERIVED_PUBLISHER_SINCE}`)) {
    return;
  }
  ctx.addIssue({
    code: "custom",
    path: ["engines", "orca"],
    message: `must be at least >=${PLUGIN_DERIVED_PUBLISHER_SINCE} when publisher is left out, because older Orca requires publisher`
  });
}
var engineBelow = (range, version) => orcaEngineRangeSchema.safeParse(range).success && !satisfiesOrcaEngineRange(range.slice(2), `>=${version}`);
function validateSourceModuleEntryFloor(manifest, ctx) {
  const { panels, customEditors } = manifest.contributes;
  const usesSource = [...panels, ...customEditors].some(
    (item) => isPluginSourceModulePath(item.entry)
  );
  if (usesSource && engineBelow(manifest.engines.orca, PLUGIN_SOURCE_MODULES_SINCE)) {
    ctx.addIssue({
      code: "custom",
      path: ["engines", "orca"],
      message: `must be at least >=${PLUGIN_SOURCE_MODULES_SINCE} when a panel or editor entry is a .ts, .tsx, .mts or .jsx file, because older Orca does not transpile it`
    });
  }
  const main = manifest.main?.toLowerCase();
  if (main === void 0 || !isPluginSourceModulePath(main)) {
    return;
  }
  if (!isPluginWorkerSourcePath(main)) {
    ctx.addIssue({
      code: "custom",
      path: ["main"],
      message: "a worker runs in Node with no JSX; use a .ts, .mts, .js or .mjs file"
    });
  } else if (engineBelow(manifest.engines.orca, PLUGIN_SOURCE_MODULES_SINCE)) {
    ctx.addIssue({
      code: "custom",
      path: ["engines", "orca"],
      message: `must be at least >=${PLUGIN_SOURCE_MODULES_SINCE} when main is a .ts or .mts file, because older Orca does not transpile it`
    });
  }
}

// native/src/shared/plugins/manifest/plugin-manifest-v1-names.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function mapRecords(list, map) {
  return Array.isArray(list) ? list.flatMap((entry) => isRecord(entry) ? map(entry) : [entry]) : list;
}
function renameField(field, from, to) {
  return (entry) => [
    entry[field] === from ? { ...entry, [field]: to } : entry
  ];
}
function labelToTitle({ label: label2, ...entry }) {
  return [label2 === void 0 ? entry : { ...entry, title: label2 }];
}
function upgradePluginManifestV1Names(raw) {
  if (!isRecord(raw) || raw.manifestVersion !== 1) {
    return raw;
  }
  const capabilities = mapRecords(raw.capabilities, (capability) => {
    const kinds = PLUGIN_V1_CAPABILITY_ALIASES.get(String(capability.kind));
    return kinds ? kinds.map((kind) => ({ ...capability, kind })) : [capability];
  });
  if (!isRecord(raw.contributes)) {
    return { ...raw, capabilities };
  }
  const {
    agents: _inert,
    panels,
    commands,
    keybindings,
    events,
    customEditors,
    themes,
    terminalThemes,
    iconThemes,
    syntaxes,
    ...contributes
  } = raw.contributes;
  return {
    ...raw,
    capabilities,
    contributes: {
      ...contributes,
      // Why: format 1 took any icon name and showed `plug` for unknown ones; keep that.
      panels: mapRecords(panels, ({ icon: icon2, ...panel }) => {
        const known = typeof icon2 === "string" ? canonicalPluginPanelIcon(icon2) : null;
        return [known ? { ...panel, icon: known } : panel];
      }),
      commands: mapRecords(commands, ({ context, ...command }) => [
        context === void 0 ? command : { ...command, when: context === "worktree" ? "workspace" : context }
      ]),
      keybindings: mapRecords(keybindings, renameField("when", "worktree", "workspace")),
      themes: mapRecords(themes, labelToTitle),
      terminalThemes: mapRecords(terminalThemes, labelToTitle),
      iconThemes: mapRecords(iconThemes, labelToTitle),
      syntaxes: mapRecords(syntaxes, labelToTitle),
      customEditors: mapRecords(customEditors, ({ fileTypes, ...editor }) => [
        Array.isArray(fileTypes) ? { ...editor, extensions: fileTypes.map((fileType) => `.${String(fileType)}`) } : editor
      ]),
      events: mapRecords(events, (event) => {
        const on = PLUGIN_V1_EVENT_ALIASES.get(String(event.on));
        return [on ? { ...event, on } : event];
      })
    }
  };
}

// native/src/shared/plugins/manifest/plugin-panel-icon-fallback.ts
var BUILT_IN_ICONS = new Set(PLUGIN_PANEL_ICONS);

// native/src/shared/plugins/workers/plugin-host-api-major.ts
var import_zod26 = require("zod");
var PLUGIN_HOST_API_MAJOR = 1;
var pluginApiMajorSchema = import_zod26.z.number().refine((major) => major === PLUGIN_HOST_API_MAJOR, {
  error: (issue) => typeof issue.input === "number" && issue.input > PLUGIN_HOST_API_MAJOR ? `targets host API ${issue.input}, but this Orca supports only ${PLUGIN_HOST_API_MAJOR}; update Orca` : `must be ${PLUGIN_HOST_API_MAJOR}`
}).meta({ const: PLUGIN_HOST_API_MAJOR });

// native/src/shared/plugins/frames/plugin-tab-key.ts
function isQualifiedPluginKey(value) {
  const parts = value.split(".");
  if (parts.length !== 2) {
    return false;
  }
  return isSafePluginId(parts[0]) && isSafePluginId(parts[1]);
}

// native/src/shared/plugins/manifest/plugin-manifest.ts
var SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
var V12 = PLUGIN_SCHEMA_SINCE_V1;
var NEXT4 = PLUGIN_MANIFEST_V2_SINCE;
var authorFields = {
  name: safePluginDisplayText(import_zod27.z.string().min(1).max(256)).meta(
    pluginFieldDoc("Author or organization name.", V12, ["Acme"])
  ),
  url: import_zod27.z.string().max(2048).optional().meta(pluginFieldDoc("Author homepage.", V12, ["https://example.com"]))
};
var authorDoc = pluginFieldDoc("Who maintains the plugin.", V12);
var enginesFields = {
  orca: orcaEngineRangeSchema.meta(
    pluginFieldDoc(
      `Oldest Orca release this plugin runs on, as \`>=x.y.z\`. Raise it to the newest "Since" of any field you use; a format 2 manifest needs at least \`>=${NEXT4}\`, because older Orca cannot read format 2.`,
      V12,
      [`>=${NEXT4}`]
    )
  )
};
var enginesDoc = pluginFieldDoc(
  "Host versions this plugin supports. Older hosts refuse to load it.",
  V12
);
var pluginManifestFields = {
  id: pluginIdSchema.meta(
    pluginFieldDoc(
      "Plugin id, kebab-case. The install identity is `<publisher>.<id>`, where Orca derives the publisher from the repository owner. The reserved names `constructor` and `prototype` are refused.",
      V12,
      ["gleam-syntax"]
    )
  ),
  // Why both ids: bare-id global uniqueness is unverifiable without a registry.
  publisher: pluginIdSchema.meta(
    pluginFieldDoc(
      "Publisher slug, kebab-case. Must be the GitHub or GitLab user or organization that owns the repository (`acme` for `github.com/acme/gleam-syntax`), or the official and community catalogs reject the listing. The reserved names `constructor` and `prototype` are refused. The publishers `stablyai`, `official`, `anthropic`, `openai`, `github` and any starting `orca` (any case), and ids starting `orca-`, install only from Orca's official catalog.",
      V12,
      ["acme"]
    )
  ),
  name: safePluginDisplayText(import_zod27.z.string().min(1).max(256)).meta(
    pluginFieldDoc("Display name.", V12, ["Gleam"])
  ),
  version: import_zod27.z.string().regex(SEMVER_RE, "must be semver").meta(pluginFieldDoc("Plugin version, semver.", V12, ["1.2.0"])),
  description: safePluginDisplayText(import_zod27.z.string().max(4096)).optional().meta(pluginFieldDoc("One or two sentences shown in the plugin list.", V12)),
  author: import_zod27.z.object(authorFields).optional().meta(authorDoc),
  repository: import_zod27.z.string().max(2048).optional().meta(
    pluginFieldDoc("Source repository URL.", V12, ["https://github.com/acme/orca-gleam-syntax"])
  ),
  ...pluginManifestDetailFields,
  icon: pluginRelativePathSchema.optional().meta(
    pluginPathFieldDoc(
      `Square image shown beside the plugin name. ${PLUGIN_ICON_RULE_TEXT}`,
      V12,
      ["assets/icon.png"]
    )
  ),
  engines: import_zod27.z.object(enginesFields).meta(enginesDoc),
  main: pluginRelativePathSchema.optional().meta(
    pluginPathFieldDoc(
      `Node entry run in an out-of-process plugin worker: a \`.js\`/\`.mjs\` module, or a \`.ts\`/\`.mts\` module that Orca transpiles when it loads (needs \`engines.orca\` \`>=${PLUGIN_SOURCE_MODULES_SINCE}\`). Requires the \`trusted-worker\` execution profile, and is required by it, by \`contributes.events\`, by \`contributes.hooks\` and by any command without an \`action\`.`,
      V12,
      ["dist/main.mjs"]
    )
  ),
  contributes: import_zod27.z.object({ ...pluginContributesFields, ...pluginReservedContributesFields }).strict().prefault({}).meta(pluginFieldDoc("What the plugin adds to Orca. Every point defaults to empty.", V12)),
  capabilities: import_zod27.z.array(pluginCapabilitySchema).max(32).default([]).meta(pluginFieldDoc("Host APIs the plugin asks the user to grant. At most 32.", V12))
};
var pluginApiDoc = "Major version of the plugin host API this plugin targets.";
var pluginManifestV1Object = import_zod27.z.object({
  manifestVersion: import_zod27.z.literal(1),
  ...pluginManifestFields,
  pluginApi: pluginApiMajorSchema.meta(pluginFieldDoc(pluginApiDoc, V12))
});
var pluginManifestV2Object = import_zod27.z.object({
  $schema: import_zod27.z.string().max(2048).optional().meta(pluginFieldDoc("JSON Schema URL for editor completion. Ignored by Orca.", NEXT4)),
  manifestVersion: import_zod27.z.literal(2).meta(pluginFieldDoc("Manifest format. Use 2 for new plugins.", NEXT4)),
  execution: pluginExecutionProfileSchema.meta(
    pluginFieldDoc(
      "Most authority the plugin needs, least first: `data` (themes, syntaxes, translations), `declarative` (commands, shortcuts, recipes), `sandboxed-ui` (panels), `trusted-worker` (`main`, events and hooks). Contributions beyond it fail validation.",
      NEXT4,
      ["data"]
    )
  ),
  ...pluginManifestFields,
  // Why optional: Orca derives the publisher (plugin-publisher-derivation.ts), so a value is ignored.
  publisher: pluginIdSchema.optional().meta({
    deprecated: true,
    ...pluginFieldDoc(
      `Deprecated: leave it out. Orca derives the publisher from where the plugin comes from, the way a Go module is named by its repository path: the repository owner for the official and community catalogs and for Git URL installs (\`acme\` for \`github.com/acme/gleam-syntax\`), and \`local\` for a folder. A value here is ignored for catalog and Git installs. Leaving it out needs \`engines.orca\` of at least \`>=${PLUGIN_DERIVED_PUBLISHER_SINCE}\`, because older Orca requires it; if you keep it for older Orca, it must equal the repository owner. Reserved owners (\`stablyai\`, \`official\`, \`anthropic\`, \`openai\`, \`github\` and any starting \`orca\`) and ids starting \`orca-\` install only from Orca's official catalog.`,
      V12,
      ["acme"]
    )
  }),
  ...pluginManifestImageFields,
  // Why strict here too: format 2 refuses unknown keys at every level; format 1 never did.
  author: import_zod27.z.strictObject(authorFields).optional().meta(authorDoc),
  engines: import_zod27.z.strictObject(enginesFields).meta(enginesDoc),
  // Why optional: only code calls the host API, so data and declarative plugins leave it out.
  pluginApi: pluginApiMajorSchema.optional().meta(
    pluginFieldDoc(
      `${pluginApiDoc} Optional (defaults to 1), and refused on \`data\` and \`declarative\` plugins, which never call it.`,
      V12
    )
  )
}).strict();
function buildPluginManifestSchema(enforceEngineFloor) {
  return import_zod27.z.preprocess(
    upgradePluginManifestV1Names,
    import_zod27.z.discriminatedUnion("manifestVersion", [
      pluginManifestV1Object.superRefine(validatePluginManifestContributions),
      pluginManifestV2Object.superRefine((manifest, ctx) => {
        validatePluginManifestContributions(manifest, ctx);
        validatePluginExecutionProfile(manifest, ctx);
        validatePluginManifestV2Rules(manifest, ctx);
        if (enforceEngineFloor) {
          validatePluginEngineFloor(pluginManifestV2Object, manifest, ctx);
          validateOmittedPublisherFloor(manifest, ctx);
          validateSourceModuleEntryFloor(manifest, ctx);
        }
      })
    ])
  );
}
var pluginManifestSchema = buildPluginManifestSchema(true);
var hostPluginManifestSchema = buildPluginManifestSchema(false);

// native/src/shared/plugins/installation/plugin-install-lockfile.ts
var PLUGIN_CONTENT_HASH_PATTERN = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/;
var PLUGIN_COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
var pluginInstallSourceSchema = lazyZodSchema(
  () => import_zod28.z.discriminatedUnion("kind", [
    import_zod28.z.object({
      kind: import_zod28.z.literal("local-path"),
      path: import_zod28.z.string().min(1).max(32 * 1024)
    }),
    import_zod28.z.object({
      kind: import_zod28.z.literal("git"),
      url: import_zod28.z.string().min(1).max(32 * 1024).refine(isAllowedPluginGitUrl, "git URL must use HTTPS or SSH"),
      /** Requested ref (`#ref` suffix); empty means the remote default branch. */
      ref: import_zod28.z.string().max(4096).default("")
    }),
    import_zod28.z.object({
      kind: import_zod28.z.literal("marketplace"),
      marketplace: import_zod28.z.object({
        url: import_zod28.z.string().min(1).max(32 * 1024).refine(isAllowedPluginGitUrl, "marketplace Git URL must use HTTPS or SSH"),
        ref: import_zod28.z.string().min(1).max(4096),
        resolvedCommit: import_zod28.z.string().regex(PLUGIN_COMMIT_PATTERN)
      }),
      plugin: import_zod28.z.object({
        url: import_zod28.z.string().min(1).max(32 * 1024).refine(isAllowedPluginGitUrl, "plugin Git URL must use HTTPS or SSH"),
        ref: import_zod28.z.string().min(1).max(4096),
        /** Plugin directory inside the repository; absent means the repository root. */
        path: import_zod28.z.string().max(1024).refine(isPluginRepositoryPath).optional()
      })
    }),
    import_zod28.z.object({
      kind: import_zod28.z.literal("bundled"),
      bundleId: import_zod28.z.string().refine(isQualifiedPluginKey, "invalid bundled plugin identity")
    })
  ])
);
function isAllowedPluginGitUrl(value) {
  const url = value.trim();
  const scp = /^([^\s@/:]+)@([A-Za-z0-9.-]+):[^\s]+$/.exec(url);
  if (scp) {
    return isSafeGitAuthority(scp[1], scp[2]);
  }
  try {
    const parsed = new URL(url);
    if (!parsed.hostname || parsed.password || !isSafeGitAuthority(parsed.username, parsed.hostname)) {
      return false;
    }
    if (parsed.protocol === "https:") {
      return parsed.username.length === 0;
    }
    return parsed.protocol === "ssh:";
  } catch {
    return false;
  }
}
function isSafeGitAuthority(user, host) {
  return !user.startsWith("-") && !host.startsWith("-") && !host.includes("..");
}
var pluginLockEntrySchema = lazyZodSchema(
  () => import_zod28.z.object({
    /** Qualified `<publisher>.<id>` key. */
    pluginKey: import_zod28.z.string().refine(isQualifiedPluginKey, "invalid qualified plugin key"),
    version: import_zod28.z.string().min(1).max(128),
    source: pluginInstallSourceSchema,
    /** Commit the git source resolved to at install time; null for local. */
    resolvedCommit: import_zod28.z.string().regex(PLUGIN_COMMIT_PATTERN).nullable(),
    /** Deterministic hash of the installed file tree (also the install dir name). */
    contentHash: import_zod28.z.string().regex(PLUGIN_CONTENT_HASH_PATTERN),
    /** New descriptive name, accepted for forward compatibility. */
    consentFingerprint: import_zod28.z.string().min(1).max(256).optional(),
    /** v1 on-disk name retained so existing Orca builds can read new lockfiles. */
    capabilityHash: import_zod28.z.string().min(1).max(256).optional(),
    /** The catalog's repository claim for this release; not verified authorship. */
    authorRepository: import_zod28.z.string().max(2048).optional().catch(void 0),
    installedAt: import_zod28.z.number().finite().nonnegative()
  }).refine((entry) => entry.consentFingerprint || entry.capabilityHash, {
    message: "consent fingerprint is required"
  }).transform(({ capabilityHash, consentFingerprint, ...entry }) => ({
    ...entry,
    consentFingerprint: consentFingerprint ?? capabilityHash
  }))
);
var pluginLockfileSchema = lazyZodSchema(
  () => import_zod28.z.object({
    version: import_zod28.z.literal(1),
    plugins: import_zod28.z.record(import_zod28.z.string(), pluginLockEntrySchema)
  }).superRefine((lock, ctx) => {
    for (const [key, entry] of Object.entries(lock.plugins)) {
      if (!isQualifiedPluginKey(key) || entry.pluginKey !== key) {
        ctx.addIssue({
          code: import_zod28.z.ZodIssueCode.custom,
          path: ["plugins", key],
          message: "lockfile key must match its qualified plugin identity"
        });
      }
    }
  })
);

// native/src/shared/plugins/catalog/plugin-catalog-release.ts
var import_zod31 = require("zod");

// native/src/shared/plugins/catalog/plugin-catalog-types.ts
var PLUGIN_CATALOG_TYPES = [
  "interface-language",
  "app-theme",
  "terminal-theme",
  "icon-theme",
  "syntax",
  "instructions",
  "panel",
  "editor",
  "worker"
];
var PLUGIN_CATALOG_TYPE_PROFILE = {
  instructions: "declarative",
  panel: "sandboxed-ui",
  editor: "sandboxed-ui",
  worker: "trusted-worker"
};

// native/src/shared/plugins/contributions/plugin-contribution-summary.ts
var import_zod29 = require("zod");
var PLUGIN_CONTRIBUTION_SUMMARY_LIMIT = 64;
var NEXT5 = PLUGIN_MANIFEST_V2_SINCE;
var pluginContributionSummarySchema = import_zod29.z.array(
  import_zod29.z.object({
    kind: import_zod29.z.enum(PLUGIN_CONTRIBUTION_POINTS).meta(pluginFieldDoc("Contribution point.", NEXT5, ["themes"])),
    name: safePluginDisplayText(import_zod29.z.string().min(1).max(160)).meta(
      pluginFieldDoc("What the item is called in Orca.", NEXT5, ["Dusk"])
    ),
    detail: import_zod29.z.string().min(1).max(160).optional().meta(pluginFieldDoc("Extra context, such as file extensions.", NEXT5))
  }).meta({ id: "CatalogContribution", description: "One thing the release adds to Orca." }).optional().catch(void 0)
).max(PLUGIN_CONTRIBUTION_SUMMARY_LIMIT).transform((items) => {
  const known = items.filter((item) => item !== void 0);
  return known.length === 0 && items.length > 0 ? void 0 : known;
});

// native/src/shared/plugins/contributions/plugin-file-type.ts
var import_zod30 = require("zod");
var pluginFileTypeSchema = lazyZodSchema(
  () => import_zod30.z.string().regex(/^[a-z0-9][a-z0-9+_-]{0,15}$/, "must be a lowercase extension without the dot")
);

// native/src/shared/plugins/catalog/plugin-catalog-release.ts
var NEXT6 = PLUGIN_MANIFEST_V2_SINCE;
var hexColor = (description) => import_zod31.z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb color").meta(pluginFieldDoc(description, NEXT6, ["#1b1430"]));
var pluginCatalogReleaseSchema = import_zod31.z.object({
  version: import_zod31.z.string().min(1).max(128).meta(pluginFieldDoc("The manifest's `version` for this release.", NEXT6, ["1.2.0"])),
  // Why SHA-1 only: plugin materialization rejects SHA-256 repositories.
  commit: import_zod31.z.string().regex(/^[0-9a-f]{40}$/, "must be a full lowercase SHA-1 commit").meta(pluginFieldDoc("Full SHA-1 commit Orca checks out for this release.", NEXT6)),
  contentHash: import_zod31.z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase SHA-256 hex digest").meta(
    pluginFieldDoc(
      "SHA-256 of the plugin's installed files, as Orca computes it at install.",
      NEXT6
    )
  ),
  execution: pluginExecutionProfileSchema.meta(
    pluginFieldDoc("The manifest's `execution` profile.", NEXT6, ["data"])
  ),
  minimumOrca: import_zod31.z.string().regex(/^\d+\.\d+\.\d+$/, "must be an x.y.z version").meta(
    pluginFieldDoc(
      "The manifest's `engines.orca` without `>=`. Older Orca lists the plugin but will not install it.",
      NEXT6,
      [NEXT6]
    )
  ),
  types: import_zod31.z.array(import_zod31.z.enum(PLUGIN_CATALOG_TYPES)).min(1).max(PLUGIN_CATALOG_TYPES.length).refine((types) => new Set(types).size === types.length, "duplicate contribution type").optional().meta({
    ...pluginFieldDoc(
      "Optional; Orca derives it from `contributes` and `execution`. When present, every kind of contribution the release carries, matching its manifest exactly. `instructions` needs the `declarative` profile or higher, `panel` and `editor` need `sandboxed-ui`, and `worker` needs `trusted-worker`.",
      NEXT6,
      [["syntax"]]
    ),
    uniqueItems: true
  }),
  name: safePluginDisplayText(import_zod31.z.string().min(1).max(128)).optional().meta(
    pluginFieldDoc(
      "The manifest's `name`, so Orca can suggest the plugin before downloading it.",
      NEXT6,
      ["Gleam"]
    )
  ),
  ...pluginCatalogReleaseDetailFields,
  images: pluginCatalogImagesSchema.optional().catch(void 0).meta(
    pluginFieldDoc(
      "Icon, cover and screenshots for the listing, shown before anything is downloaded.",
      NEXT6
    )
  ),
  themePreview: import_zod31.z.array(
    import_zod31.z.strictObject({
      label: safePluginDisplayText(import_zod31.z.string().min(1).max(128)).meta(
        pluginFieldDoc("Theme name.", NEXT6, ["Dusk"])
      ),
      base: import_zod31.z.enum(["light", "dark"]).meta(pluginFieldDoc("Light or dark theme.", NEXT6)),
      background: hexColor("Window background."),
      foreground: hexColor("Main text."),
      accent: hexColor("Accent, such as buttons."),
      surface: hexColor("Cards and sidebars.")
    }).meta({
      id: "CatalogThemePreview",
      description: "Colors to draw a theme card before install."
    })
  ).max(4).optional().catch(void 0).meta(
    pluginFieldDoc(
      "Up to 4 theme palettes for listing art. Display only; the installed theme files decide the real colors.",
      NEXT6
    )
  ),
  contributes: pluginContributionSummarySchema.optional().catch(void 0).meta(
    pluginFieldDoc(
      "What the release adds, as the listing shows it. Generate it with the catalog tooling; Orca refuses an install whose manifest says otherwise.",
      NEXT6
    )
  ),
  capabilities: import_zod31.z.array(import_zod31.z.enum(PLUGIN_CAPABILITY_KINDS)).max(PLUGIN_CAPABILITY_KINDS.length).optional().catch(void 0).meta(
    pluginFieldDoc(
      "Every capability the release asks for. Orca refuses an install whose manifest asks for different ones.",
      NEXT6,
      [["notifications:show"]]
    )
  ),
  /** Invalid entries are dropped, not fatal, so a newer catalog never hides the plugin. */
  fileTypes: import_zod31.z.array(pluginFileTypeSchema.optional().catch(void 0)).transform(
    (entries) => [...new Set(entries)].filter((entry) => entry !== void 0).slice(0, 32)
  ).optional().meta(
    pluginFieldDoc(
      "Extensions, without the dot, that this release opens. Orca suggests the plugin when such a file has no viewer.",
      NEXT6,
      [["gleam"]]
    )
  ),
  /** Invalid entries are dropped, not fatal, so a newer catalog never hides the plugin. */
  editorFileTypes: import_zod31.z.array(pluginFileTypeSchema.optional().catch(void 0)).transform(
    (entries) => [...new Set(entries)].filter((entry) => entry !== void 0).slice(0, 32)
  ).optional().meta(
    pluginFieldDoc(
      "The `fileTypes` this release opens in a custom editor. Orca suggests the plugin for such a file even when it already opens it as text.",
      NEXT6,
      [["excalidraw"]]
    )
  )
}).superRefine((release, ctx) => {
  for (const [index, type] of (release.types ?? []).entries()) {
    const required = PLUGIN_CATALOG_TYPE_PROFILE[type];
    if (required && !pluginExecutionAllows(release.execution, required)) {
      ctx.addIssue({
        code: "custom",
        path: ["types", index],
        message: `${release.execution} cannot declare ${type}`
      });
    }
  }
}).meta({
  id: "CatalogRelease",
  description: "The exact release the catalog vouches for. Orca refuses bytes that differ."
});

// native/src/shared/plugins/catalog/plugin-marketplace.ts
var NEXT7 = PLUGIN_MANIFEST_V2_SINCE;
var PLUGIN_MARKETPLACE_ENTRY_LIMIT = 2048;
var PLUGIN_MARKETPLACE_CATEGORY_LIMIT = 16;
var marketplaceOwnerSchema = import_zod32.z.string().min(1).max(128).regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/, "invalid marketplace owner");
var marketplaceCategorySchema = import_zod32.z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "categories must be lowercase slugs");
var gitSourceFields = {
  kind: import_zod32.z.literal("git").meta(pluginFieldDoc("Source kind. Only `git` is supported.", NEXT7)),
  url: import_zod32.z.string().trim().min(1).max(32 * 1024).refine(isAllowedPluginGitUrl, "git URL must use HTTPS or SSH").meta(
    pluginFieldDoc("HTTPS or SSH URL of the plugin repository.", NEXT7, [
      "https://github.com/acme/orca-gleam-syntax.git"
    ])
  ),
  // Why: marketplace installs must first resolve a named ref to an exact
  // commit; an omitted remote default would make the listing irreproducible.
  ref: import_zod32.z.string().trim().min(1).max(4096).meta(
    pluginFieldDoc(
      "Branch or tag the author publishes from. Each release pins an exact commit.",
      NEXT7,
      ["main"]
    )
  )
};
var pluginMarketplaceGitSourceSchema = import_zod32.z.strictObject(gitSourceFields);
var catalogGitSourceFields = {
  ...gitSourceFields,
  path: import_zod32.z.string().max(1024).regex(PLUGIN_REPOSITORY_PATH_RE, "must be a relative directory using / without . or ..").refine(
    (path) => !PLUGIN_REPOSITORY_PATH_RE.test(path) || isPluginRepositoryPath(path),
    "path segment is a Windows reserved device name"
  ).optional().meta(
    pluginFieldDoc(
      "Directory inside the repository that holds `orca-plugin.json`, so one repository can publish many plugins. Use `/` separators, with no leading `/`, `.` or `..`. Omit when the plugin is the repository root.",
      NEXT7,
      ["plugins/gleam-syntax"]
    )
  )
};
var catalogV2GitSourceSchema = import_zod32.z.object(catalogGitSourceFields).meta({ id: "CatalogGitSource", description: "Where the plugin source lives." });
var QUALIFIED_PLUGIN_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/;
var marketplaceEntryFields = {
  /** Canonical `<publisher>.<id>` install identity; the manifest must carry the same `id`. */
  id: import_zod32.z.string().regex(QUALIFIED_PLUGIN_KEY_RE, "invalid qualified plugin key").refine(
    (key) => !QUALIFIED_PLUGIN_KEY_RE.test(key) || isQualifiedPluginKey(key),
    "invalid qualified plugin key"
  ).meta(
    pluginFieldDoc(
      "`<publisher>.<id>`: the publisher is the repository owner, lowercased (Orca installs under this key, whatever the manifest's deprecated `publisher` says), and the id is the manifest's `id`. Each half is at most 64 characters, and the reserved names `constructor` and `prototype` are refused.",
      NEXT7,
      ["acme.gleam-syntax"]
    )
  ),
  source: pluginMarketplaceGitSourceSchema,
  description: safePluginDisplayText(import_zod32.z.string().min(1).max(4096)).optional().meta(pluginFieldDoc("Listing text shown in the marketplace.", NEXT7)),
  categories: import_zod32.z.array(marketplaceCategorySchema).max(PLUGIN_MARKETPLACE_CATEGORY_LIMIT).default([]).meta({
    ...pluginFieldDoc("Lowercase slugs used to filter the marketplace, each listed once.", NEXT7, [
      ["themes"]
    ]),
    uniqueItems: true
  })
};
function rejectDuplicateCategories(entry, context) {
  const seen = /* @__PURE__ */ new Set();
  for (const [index, category] of entry.categories.entries()) {
    if (seen.has(category)) {
      context.addIssue({
        code: import_zod32.z.ZodIssueCode.custom,
        path: ["categories", index],
        message: `duplicate category: ${category}`
      });
    }
    seen.add(category);
  }
}
function rejectDuplicatePluginIds(marketplace, context) {
  const seen = /* @__PURE__ */ new Set();
  for (const [index, plugin] of marketplace.plugins.entries()) {
    if (seen.has(plugin.id)) {
      context.addIssue({
        code: import_zod32.z.ZodIssueCode.custom,
        path: ["plugins", index, "id"],
        message: `duplicate plugin id: ${plugin.id}`
      });
    }
    seen.add(plugin.id);
  }
}
var pluginMarketplaceEntrySchema = import_zod32.z.strictObject(marketplaceEntryFields).superRefine(rejectDuplicateCategories);
var pluginMarketplaceListingEntrySchema = import_zod32.z.strictObject({
  ...marketplaceEntryFields,
  source: import_zod32.z.strictObject(catalogGitSourceFields),
  releases: import_zod32.z.array(pluginCatalogReleaseSchema).min(1).optional()
}).superRefine(rejectDuplicateCategories);
var marketplaceHeaderFields = {
  name: safePluginDisplayText(import_zod32.z.string().min(1).max(256)).meta(
    pluginFieldDoc("Catalog display name.", NEXT7, ["Orca Plugins"])
  ),
  owner: marketplaceOwnerSchema.meta(
    pluginFieldDoc("Account that publishes the catalog.", NEXT7, ["stablyai"])
  )
};
var pluginMarketplaceSchema = import_zod32.z.strictObject({
  ...marketplaceHeaderFields,
  plugins: import_zod32.z.array(pluginMarketplaceEntrySchema).max(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
}).superRefine(rejectDuplicatePluginIds);
var pluginMarketplaceListingSchema = import_zod32.z.strictObject({
  ...marketplaceHeaderFields,
  plugins: import_zod32.z.array(pluginMarketplaceListingEntrySchema).max(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
}).superRefine(rejectDuplicatePluginIds);
var pluginMarketplaceTrustMetadataSchema = import_zod32.z.strictObject({
  official: import_zod32.z.boolean(),
  bundled: import_zod32.z.boolean()
}).refine((metadata) => !metadata.bundled || metadata.official, {
  message: "bundled plugins must be official",
  path: ["bundled"]
});

// native/src/shared/app-lifecycle/identity/app-version.ts
function parseVersion(value) {
  const normalized = value.trim().replace(/^v/i, "");
  const match = normalized.match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-.]+))?(?:\+([0-9A-Za-z-.]+))?$/
  );
  if (!match) {
    return null;
  }
  return {
    core: [match[1], match[2], match[3]],
    prerelease: match[4]?.split(".") ?? []
  };
}
function isValidAppVersion(value) {
  return parseVersion(value) !== null;
}

// native/src/shared/orca-profiles/orca-cloud-team-policy.ts
var ORCA_CLOUD_TEAM_SETTINGS = "team_settings";
var ORCA_CLOUD_TEAM_POLICY_FLAGS = {
  mobileRelay: "relay.use",
  bots: "desktop.bots",
  computerUse: "desktop.computerUse",
  browserUse: "desktop.browserUse",
  keepAwake: "desktop.keepAwake",
  artifactSharing: "artifacts.share",
  plugins: "desktop.plugins",
  officialPlugins: "plugins.official",
  communityPlugins: "plugins.community",
  allowMemberSources: "plugins.memberSources"
};
function getGoverningTeamCapabilities(capabilities) {
  return capabilities?.flags[ORCA_CLOUD_TEAM_SETTINGS] === true && capabilities.teamPolicy?.orgIds?.length ? capabilities : void 0;
}
var requiredPluginRuleSchema = lazyZodSchema(
  () => import_zod33.z.object({
    pluginKey: import_zod33.z.string().refine(isQualifiedPluginKey),
    catalog: import_zod33.z.union([import_zod33.z.enum(["official", "community"]), pluginMarketplaceGitSourceSchema]),
    version: import_zod33.z.string().max(128).refine((range) => range.trim().length > 0 && (0, import_semver.validRange)(range) !== null)
  })
);
var orcaCloudTeamPolicySchema = lazyZodSchema(
  () => import_zod33.z.object({
    orgIds: import_zod33.z.array(import_zod33.z.string().min(1)).min(1),
    reportingOrgIds: import_zod33.z.array(import_zod33.z.string().min(1)).optional(),
    internalCatalogs: import_zod33.z.array(pluginMarketplaceGitSourceSchema).optional(),
    internalCatalogAttribution: import_zod33.z.array(
      import_zod33.z.object({ catalog: pluginMarketplaceGitSourceSchema, teamNames: import_zod33.z.array(import_zod33.z.string()) })
    ).optional(),
    requiredPlugins: import_zod33.z.array(import_zod33.z.string().refine(isQualifiedPluginKey)).optional(),
    requiredPluginRules: import_zod33.z.array(requiredPluginRuleSchema).optional(),
    blockedPlugins: import_zod33.z.array(import_zod33.z.string().refine(isQualifiedPluginKey)).optional(),
    updateChannel: import_zod33.z.enum(["stable", "rc"]).optional(),
    updateDelayDays: import_zod33.z.number().int().min(0).max(90).optional(),
    minimumVersion: import_zod33.z.string().max(64).refine(isValidAppVersion).optional(),
    disableUpdates: import_zod33.z.boolean().optional(),
    forceUpdates: import_zod33.z.boolean().optional(),
    forceUpdateDelayDays: import_zod33.z.number().int().min(0).max(30).optional(),
    forceUsesMemberDelay: import_zod33.z.boolean().optional(),
    restartDeadlineHours: import_zod33.z.number().int().min(1).max(168).optional(),
    disableTelemetry: import_zod33.z.boolean().optional()
  })
);

// native/src/shared/orca-profiles/orca-managed-policy.ts
var DEFAULT_MANAGED_OFFLINE_GRACE_HOURS = 72;

// native/src/shared/orca-profiles/orca-managed-auth-gate.ts
var MAX_CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1e3;
function sessionMatchesAllowedOrgs(organizations, activeOrgId, allowedOrgIds) {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return true;
  }
  if (!activeOrgId) {
    return false;
  }
  const allowed = new Set(allowedOrgIds);
  if (!allowed.has(activeOrgId)) {
    return false;
  }
  if (organizations && organizations.length > 0) {
    return organizations.some((org) => org.orgId === activeOrgId);
  }
  return true;
}
function findPreferredAllowedOrgId(organizations, activeOrgId, allowedOrgIds) {
  if (!allowedOrgIds || allowedOrgIds.length === 0) {
    return activeOrgId;
  }
  const allowed = new Set(allowedOrgIds);
  if (activeOrgId && allowed.has(activeOrgId)) {
    return activeOrgId;
  }
  return organizations?.find((org) => allowed.has(org.orgId))?.orgId;
}
function evaluateManagedAuthGate(loadState, auth, now = Date.now()) {
  if (loadState.status === "none") {
    return void 0;
  }
  if (loadState.status === "invalid") {
    return {
      managed: true,
      blocked: true,
      reason: "policy-invalid",
      offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
      source: loadState.source,
      error: loadState.error
    };
  }
  const { policy } = loadState;
  if (!policy.requireSignIn) {
    return void 0;
  }
  const base = {
    managed: true,
    ...policy.allowedOrgIds ? { allowedOrgIds: policy.allowedOrgIds } : {},
    ...policy.ssoDomainHint ? { ssoDomainHint: policy.ssoDomainHint } : {},
    offlineGraceHours: policy.offlineGraceHours,
    source: policy.source
  };
  if (auth.state !== "connected" || !auth.cloud) {
    return { ...base, blocked: true, reason: "sign-in-required" };
  }
  if (!sessionMatchesAllowedOrgs(auth.organizations, auth.cloud.activeOrgId, policy.allowedOrgIds)) {
    const suggestedOrgId = findPreferredAllowedOrgId(
      auth.organizations,
      auth.cloud.activeOrgId,
      policy.allowedOrgIds
    );
    if (suggestedOrgId) {
      return { ...base, blocked: true, reason: "org-switch-required", suggestedOrgId };
    }
    return { ...base, blocked: true, reason: "org-mismatch" };
  }
  const refreshedAt = auth.capabilities?.refreshedAt;
  const graceMs = policy.offlineGraceHours * 60 * 60 * 1e3;
  if (typeof refreshedAt === "number" && Number.isFinite(refreshedAt) && (now - refreshedAt > graceMs || refreshedAt - now > MAX_CLOCK_ROLLBACK_TOLERANCE_MS)) {
    return { ...base, blocked: true, reason: "offline-grace-expired" };
  }
  return { ...base, blocked: false };
}

// native/src/main/orca-profiles/cloud-session/profile-cloud-session-identity.ts
function sessionBelongsToProfile(session, cloud) {
  return !session.identity || !cloud || session.identity.userId === cloud.userId;
}

// native/src/packages/process-host/src/windows-cmd-shim-resolution.ts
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

// native/src/packages/process-host/src/native-executable-resolution.ts
var import_node_fs = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_path = require("node:path");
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
    stats = (0, import_node_fs.statSync)(file);
  } catch (error) {
    return statFailure(error);
  }
  if (!stats.isFile()) {
    return NATIVE_LOOKUP;
  }
  try {
    (0, import_node_fs.accessSync)(file, import_node_fs.constants.X_OK);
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
    await (0, import_promises.access)(file, import_node_fs.constants.X_OK);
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
    return this.platform === "darwin" && program.length > 0 && !program.includes("/") && !program.includes("\0") && typeof path === "string" && path.length > 0 && path.split(":").every((entry) => import_node_path.posix.isAbsolute(entry)) ? JSON.stringify([program, path]) : null;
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
    const walk2 = this.lookup(program, env.PATH, this.key(program, env));
    let step = walk2.next();
    while (!step.done) {
      step = walk2.next(probeSync(step.value));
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
      const walk2 = this.lookup(program, path, key);
      let step = walk2.next();
      while (!step.done) {
        step = walk2.next(await probeAsync(step.value));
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

// native/src/packages/process-host/src/process-tree-termination.ts
var MAX_PS_OUTPUT_BYTES = 8 * 1024 * 1024;

// native/src/packages/process-host/src/process-spec.ts
var DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// native/src/shared/runtime/install-sibling-require.ts
var import_node_module = require("node:module");
var import_node_path2 = require("node:path");

// native/src/shared/runtime/bun-compiled-executable.ts
function isBunCompiledExecutable(scriptPath = process.argv[1]) {
  if (!("bun" in process.versions) || !scriptPath) {
    return false;
  }
  return scriptPath.startsWith("/$bunfs/") || /^[A-Za-z]:\\~BUN\\/.test(scriptPath);
}

// native/src/shared/runtime/install-sibling-require.ts
function installSiblingRequire(fallbackFilename) {
  return (0, import_node_module.createRequire)(
    isBunCompiledExecutable() ? (0, import_node_path2.join)((0, import_node_path2.dirname)(process.execPath), "package.json") : fallbackFilename
  );
}

// native/src/main/windows/windows-native-registry.ts
var requireFromMain = installSiblingRequire(__filename);

// native/src/main/orca-profiles/managed-policy/managed-policy-state.ts
var currentState = { status: "none" };
function getManagedPolicyState() {
  return currentState;
}

// native/src/main/orca-profiles/cloud-auth/active-team-capabilities.ts
var active;
function getActiveCloudSession() {
  const cloud = active?.profile.cloud;
  const session = active?.session;
  return cloud && session && sessionBelongsToProfile(session, cloud) ? session : void 0;
}
function getActiveTeamCapabilities() {
  return getGoverningTeamCapabilities(getActiveCloudSession()?.capabilities);
}
function getActiveTeamProfileScope() {
  const profile = active?.profile;
  if (active && profile?.cloud && getActiveTeamCapabilities()) {
    return {
      profileId: profile.id,
      userId: profile.cloud.userId,
      cloudProfileId: profile.cloud.cloudProfileId,
      root: active.root
    };
  }
  return void 0;
}
function getActiveManagedAuthGate(now = Date.now()) {
  const loadState = getManagedPolicyState();
  if (loadState.status === "none") {
    return void 0;
  }
  const session = getActiveCloudSession();
  const cloud = active?.profile.cloud;
  return evaluateManagedAuthGate(
    loadState,
    {
      state: cloud && session ? "connected" : cloud ? "reconnect-required" : "local",
      cloud,
      organizations: session?.organizations,
      capabilities: session?.capabilities
    },
    now
  );
}
function isActiveManagedAuthBlocked(now = Date.now()) {
  return getActiveManagedAuthGate(now)?.blocked === true;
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

// native/src/main/computer/computer-team-policy.ts
function assertTeamAllowsComputerUse() {
  if (getActiveTeamCapabilities()?.flags[ORCA_CLOUD_TEAM_POLICY_FLAGS.computerUse] === false) {
    throw new RuntimeClientError(
      "computer_use_disabled",
      "Computer Use is turned off by your team."
    );
  }
}

// native/src/main/runtime/rpc/methods/orchestration/messaging/send-params.ts
var import_zod35 = require("zod");

// native/src/shared/rpc-contract/rpc-param-primitives.ts
var z35 = __toESM(require("zod"));

// native/src/shared/browser/client-hosting/browser-expected-url.ts
var z34 = __toESM(require("zod"));
var MAX_URL_CHARS = 8192;
var BrowserExpectedUrlMismatch = lazyZodSchema(
  () => z34.object({
    expectedUrl: z34.string().max(MAX_URL_CHARS),
    actualUrl: z34.string().max(MAX_URL_CHARS),
    browserPageId: z34.string().min(1).max(256),
    /** True once a step of the command may have reached the page. */
    mayHaveStarted: z34.boolean()
  })
);
var HOST_AND_PORT_WITHOUT_SCHEME = /^[^/:]+:\d/;
function isAbsoluteBrowserUrl(raw) {
  return raw.length <= MAX_URL_CHARS && !HOST_AND_PORT_WITHOUT_SCHEME.test(raw) && parsedHref(raw) !== null;
}
function parsedHref(raw) {
  try {
    return new URL(raw).href;
  } catch {
    return null;
  }
}

// native/src/shared/collections/string-result-cache.ts
function memoizeStringResult(compute, maxEntries) {
  const cache = /* @__PURE__ */ new Map();
  return (key) => {
    const cached = cache.get(key);
    if (cached) {
      return cached.value;
    }
    const value = compute(key);
    if (cache.size >= maxEntries) {
      const oldest = cache.keys().next();
      if (!oldest.done) {
        cache.delete(oldest.value);
      }
    }
    cache.set(key, { value });
    return value;
  };
}

// native/src/shared/rpc-contract/rpc-param-primitives.ts
var MAX_CACHED_VALIDATION_MESSAGES = 256;
var OptionalFiniteNumber = lazyZodSchema(
  () => z35.unknown().transform((value) => typeof value === "number" && Number.isFinite(value) ? value : void 0).pipe(z35.union([z35.number(), z35.undefined()])).optional()
);
var OptionalPositiveInt = lazyZodSchema(
  () => z35.unknown().transform(
    (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0
  ).pipe(z35.union([z35.number(), z35.undefined()])).optional()
);
var OptionalString = lazyZodSchema(
  () => z35.unknown().transform((value) => typeof value === "string" && value.length > 0 ? value : void 0).pipe(z35.union([z35.string(), z35.undefined()])).optional()
);
var OptionalPlainString = lazyZodSchema(
  () => z35.unknown().transform((value) => typeof value === "string" ? value : void 0).pipe(z35.union([z35.string(), z35.undefined()])).optional()
);
var OptionalBoolean = lazyZodSchema(
  () => z35.unknown().transform((value) => typeof value === "boolean" ? value : void 0).pipe(z35.union([z35.boolean(), z35.undefined()])).optional()
);
var TriStateLinkedIssue = lazyZodSchema(
  () => z35.unknown().transform((value) => {
    if (value === null) {
      return null;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    return void 0;
  }).pipe(z35.union([z35.number(), z35.null(), z35.undefined()])).optional()
);
var BrowserTarget = lazyZodSchema(
  () => z35.object({
    worktree: OptionalPlainString,
    page: OptionalString
  })
);
var ExpectUrlBrowserTarget = lazyZodSchema(
  () => BrowserTarget.extend({
    expectUrl: z35.custom((v) => typeof v === "string" && isAbsoluteBrowserUrl(v), {
      message: "--expect-url must be an absolute URL, like https://example.com/chat/a"
    }).optional()
  })
);
var requiredString = memoizeStringResult(
  (message) => z35.unknown().transform((value) => typeof value === "string" ? value : "").pipe(z35.string().min(1, message)),
  MAX_CACHED_VALIDATION_MESSAGES
);
var requiredStringAllowingEmpty = memoizeStringResult(
  (message) => z35.unknown().refine((value) => typeof value === "string", { message }),
  MAX_CACHED_VALIDATION_MESSAGES
);
var requiredNumber = memoizeStringResult(
  (message) => z35.unknown().transform(
    (value) => typeof value === "number" && Number.isFinite(value) ? value : Number.NaN
  ).pipe(z35.number().refine((v) => Number.isFinite(v), { message })),
  MAX_CACHED_VALIDATION_MESSAGES
);

// native/src/main/runtime/orchestration/addressing/groups/group-addressing.ts
function isGroupAddress(to) {
  return to.startsWith("@");
}

// native/src/main/runtime/orchestration/db/orchestration-records.ts
var MESSAGE_TYPES = [
  "status",
  "dispatch",
  "worker_done",
  "merge_ready",
  "escalation",
  "handoff",
  "decision_gate",
  "question",
  "heartbeat"
];

// native/src/shared/rpc-contract/orchestration/orchestration-params.ts
var import_zod34 = require("zod");
function isDispatchMutationMessageType(type) {
  return type === "worker_done" || type === "heartbeat" || type === "escalation" || type === "decision_gate";
}
function getLifecycleGroupRecipientError(type) {
  return `${type} messages belong to one exact Dispatch and cannot target a group address.`;
}
function sendInterruptArgumentError(params) {
  if (isDispatchMutationMessageType(params.type)) {
    return `--interrupt cannot be used with --type ${params.type}.`;
  }
  if (params.on !== void 0 || params.onClient !== void 0) {
    return "--interrupt targets a worker Dispatch (`--to dispatch:<id>`), not --on or --on-client peer mail.";
  }
  if (!params.to?.startsWith("dispatch:") || params.to.length <= "dispatch:".length) {
    return "--interrupt requires --to dispatch:<id>.";
  }
  return void 0;
}
var WORKER_DONE_BLANK_BODY_ERROR = "worker_done body is empty, so nothing was sent. Pass the completion summary with --body or --body-file.";
var CheckParams = lazyZodSchema(
  () => import_zod34.z.object({
    terminal: OptionalString,
    terminalPaneKey: OptionalString,
    unread: OptionalBoolean,
    peek: OptionalBoolean,
    // all skips mark-read; legacy clients encoded it as unread:false.
    all: OptionalBoolean,
    types: OptionalString,
    format: OptionalBoolean,
    // Why: one-release RPC compatibility only; the public CLI uses --format because no terminal input is injected.
    inject: OptionalBoolean,
    ack: OptionalString,
    compatibilityAck: OptionalString,
    compatibilityQuestionAck: OptionalString,
    compatibilityCliCommand: import_zod34.z.enum(["orca", "orca-ide", "orca-dev"]).optional(),
    run: OptionalString,
    wait: OptionalBoolean,
    timeoutMs: OptionalFiniteNumber
  }).superRefine((params, ctx) => {
    const modes = [
      params.unread === true,
      params.peek === true,
      params.all === true || params.unread === false && params.peek !== true
    ].filter(Boolean);
    if (modes.length > 1) {
      ctx.addIssue({
        code: import_zod34.z.ZodIssueCode.custom,
        message: "Choose at most one message read mode: --unread, --peek, or --all."
      });
    }
  })
);
var ReplyParams = lazyZodSchema(
  () => import_zod34.z.object({
    id: requiredString("Missing --id"),
    body: requiredString("Missing --body"),
    from: OptionalString,
    run: OptionalString,
    // Optional check: mail from a paired server always answers there.
    on: OptionalString
  })
);
var InboxParams = lazyZodSchema(
  () => import_zod34.z.object({
    limit: OptionalFiniteNumber,
    // Filter inbox by handle to agree with check --all.
    terminal: OptionalString,
    // Only this Run's mail; a paired Orca's inbox is always narrowed to its Run.
    run: OptionalString
  })
);
var TaskCreateParams = lazyZodSchema(
  () => import_zod34.z.object({
    spec: requiredString("Missing --spec"),
    taskTitle: OptionalString,
    displayName: OptionalString,
    deps: OptionalString,
    parent: OptionalString,
    callerTerminalHandle: OptionalString,
    run: OptionalString
  })
);
var TaskListParams = lazyZodSchema(
  () => import_zod34.z.object({
    status: import_zod34.z.enum(["pending", "ready", "dispatched", "completed", "failed", "blocked"]).optional(),
    ready: OptionalBoolean,
    // Why: server-side truncation keeps --brief cheap over SSH/relay instead of shipping full specs the CLI throws away.
    brief: OptionalBoolean,
    run: OptionalString,
    callerTerminalHandle: OptionalString
  })
);
var DispatchParams = lazyZodSchema(
  () => import_zod34.z.object({
    task: requiredString("Missing --task"),
    // Why: --to is optional so --dry-run can preview without a target; the handler enforces presence before any side-effecting work.
    to: OptionalString,
    from: OptionalString,
    inject: OptionalBoolean,
    dryRun: OptionalBoolean,
    returnPreamble: OptionalBoolean,
    devMode: OptionalBoolean,
    run: OptionalString
  })
);
var SessionAddressParams = lazyZodSchema(
  () => import_zod34.z.object({
    sessionId: requiredString("Missing sessionId")
  })
);
var PartyLocationParams = lazyZodSchema(
  () => import_zod34.z.object({
    address: requiredString("Missing address"),
    messageIds: import_zod34.z.array(import_zod34.z.string().min(1).max(256)).max(50).optional()
  })
);
var WorkerTranscriptParams = lazyZodSchema(
  () => import_zod34.z.object({
    dispatch: requiredString("Missing dispatch")
  })
);
var DispatchShowParams = lazyZodSchema(
  () => import_zod34.z.object({
    task: OptionalString,
    preamble: OptionalBoolean,
    from: OptionalString,
    devMode: OptionalBoolean
  })
);
var BriefParams = lazyZodSchema(
  () => import_zod34.z.object({
    dispatch: requiredString("Missing --dispatch"),
    devMode: OptionalBoolean
  })
);
var AskParams = lazyZodSchema(
  () => import_zod34.z.object({
    to: OptionalString,
    question: OptionalString,
    resume: OptionalString,
    options: OptionalString,
    timeoutMs: OptionalFiniteNumber,
    /** false records a new question and returns at once; omitted keeps the older waiting form. */
    wait: OptionalBoolean,
    from: OptionalString,
    run: OptionalString,
    compatibilityCliCommand: import_zod34.z.enum(["orca", "orca-ide", "orca-dev"]).optional(),
    compatibilityWindowsCommand: import_zod34.z.enum(["orca", "orca-ide"]).optional()
  }).superRefine((params, ctx) => {
    if ((params.question ? 1 : 0) + (params.resume ? 1 : 0) !== 1) {
      ctx.addIssue({
        code: import_zod34.z.ZodIssueCode.custom,
        message: "Choose exactly one of --question or --resume."
      });
    }
  })
);
var ResetParams = lazyZodSchema(
  () => import_zod34.z.object({
    all: OptionalBoolean,
    tasks: OptionalBoolean,
    messages: OptionalBoolean
  }).superRefine((params, ctx) => {
    const selectedScopeCount = [params.all, params.tasks, params.messages].filter(
      (scope) => scope === true
    ).length;
    if (selectedScopeCount !== 1) {
      ctx.addIssue({
        code: import_zod34.z.ZodIssueCode.custom,
        message: "Choose exactly one reset scope: --all, --tasks, or --messages."
      });
    }
  })
);

// native/src/shared/orchestration/mailbox/background-wake-sender.ts
var BACKGROUND_WAKE_SENDER = "orca:background-tasks";
function isBackgroundWakeSender(from) {
  return from === BACKGROUND_WAKE_SENDER || from === "orca-bg-wake";
}
function storedSenderName(from) {
  return isBackgroundWakeSender(from) ? BACKGROUND_WAKE_SENDER : from;
}

// native/src/main/runtime/rpc/methods/orchestration/messaging/send-params.ts
var SEND_MESSAGE_TYPE_ERROR = [
  `Invalid --type. Expected one of: ${MESSAGE_TYPES.join(", ")}.`,
  "To answer a worker question, use the same Orca CLI executable with orchestration reply --id <msg_id> --body <text>."
].join(" ");
var SendParams = lazyZodSchema(
  () => import_zod35.z.object({
    to: OptionalString,
    subject: requiredString("Missing --subject"),
    from: OptionalString,
    // Kept as '' until the worker_done check below runs, then normalized to undefined.
    body: OptionalPlainString,
    type: import_zod35.z.enum(MESSAGE_TYPES, {
      error: SEND_MESSAGE_TYPE_ERROR
    }).optional(),
    priority: import_zod35.z.enum(["normal", "high", "urgent"]).optional(),
    threadId: OptionalString,
    payload: OptionalString,
    // Use remint-stable pane keys to attest worker_done/heartbeat; from handles only route.
    senderPaneKey: OptionalString,
    run: OptionalString,
    /** With `to: bot:<name>`, the one of that bot's chats the mail lands in instead of its Home Chat;
     *  `new` starts a new chat for it. */
    chat: OptionalString,
    /** With `to: bot:<name>`, an item number: the mail lands in the chat that owns it. With
     *  `to: dispatch:<id>` of a finished worker, its follow-up is for that item, as `worker-start --item`. */
    item: OptionalString,
    /** With `item`: files on this computer, sent with the mail into the item's chat. */
    files: import_zod35.z.array(import_zod35.z.string().min(1).max(4096)).max(30).optional(),
    // A paired server: this Orca carries the mail there and the replies back (`send --on`).
    on: OptionalString,
    // A paired computer's agent: it pulls the mail while connected and decides there (`send --on-client`).
    // Supplied but empty is refused, never read as a local send.
    onClient: import_zod35.z.string().trim().min(1, "Missing --on-client computer").optional(),
    /** Stop a busy worker's current turn (its chat interrupt or terminal Stop key) so this message delivers as its next turn. */
    interrupt: OptionalBoolean,
    waitForLifecycleSettlement: OptionalBoolean,
    devMode: OptionalBoolean
  }).superRefine((params, ctx) => {
    if (isDispatchMutationMessageType(params.type) && params.to && isGroupAddress(params.to)) {
      ctx.addIssue({
        code: import_zod35.z.ZodIssueCode.custom,
        message: getLifecycleGroupRecipientError(params.type),
        path: ["to"]
      });
    }
    if (params.interrupt) {
      const message = sendInterruptArgumentError(params);
      if (message) {
        ctx.addIssue({ code: import_zod35.z.ZodIssueCode.custom, message, path: ["interrupt"] });
      }
    }
    if (params.type === "worker_done" && params.body?.trim() === "") {
      ctx.addIssue({
        code: import_zod35.z.ZodIssueCode.custom,
        message: WORKER_DONE_BLANK_BODY_ERROR,
        path: ["body"]
      });
    }
  }).transform((params) => ({
    ...params,
    ...params.from === void 0 ? {} : { from: storedSenderName(params.from) },
    ...params.body === "" ? { body: void 0 } : {}
  }))
);

// native/src/main/runtime/rpc/methods/orchestration/messaging/message-payload.ts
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

// live/agent/native-policy.entry.ts
function nativeTeamAllowsComputerUse(binding) {
  try {
    assertTeamAllowsComputerUse();
    const current = getActiveTeamProfileScope();
    return !!current && current.userId === binding.userId && !isActiveManagedAuthBlocked() && getActiveTeamCapabilities()?.flags[ORCA_CLOUD_TEAM_POLICY_FLAGS.computerUse] === true;
  } catch {
    return false;
  }
}
function nativeMessage(binding, mail) {
  const result = SendParams.parse(mail);
  const keys = ["subject", "body", "type", "priority", "to", "run", "payload", "interrupt"];
  if (Object.keys(mail).length !== keys.length || !keys.every((k) => Object.hasOwn(mail, k)) || result.interrupt !== false || result.run !== binding.runId || result.to !== binding.workerId || parseMessageTaskId(result.payload) !== binding.taskId || !["question", "status"].includes(result.type ?? ""))
    throw Error("unbound worker mail");
  return Object.freeze(result);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  nativeMessage,
  nativeTeamAllowsComputerUse
});
