// Internal startup setting that picks the layout path; delete with the old path once main owns layout everywhere.
// Each host resolves it once into LAYOUT_OWNER_RESOLVED_ENV before any of its modules evaluate (desktop and
// Electron serve: the index.js banner; orcad: its first import); children inherit it, renderers copy their host.

export type LayoutOwner = 'window' | 'main'

/** Substituted by the dark builds (config/dark-build-switches.cjs); undeclared elsewhere. */
declare const ORCA_LAYOUT_OWNER: 'window' | 'main' | undefined

/** Only a build made with ORCA_LAYOUT_OWNER=main can take the new path; packaging refuses such a build. */
export const LAYOUT_OWNER_BUILD_ENABLED =
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside dark builds; a bare read throws.
  typeof ORCA_LAYOUT_OWNER !== 'undefined' && ORCA_LAYOUT_OWNER === 'main'

/** Why a host on a shipped build stays on the window path when its setting asks for main. */
export const LAYOUT_OWNER_BUILD_DISABLED_WARNING =
  '[layout-owner] this build was made without ORCA_LAYOUT_OWNER=main; using the window path'

/** The desktop's override, either way; without it the desktop reads LAYOUT_OWNER_FLAG_FILE_NAME in userData. */
export const LAYOUT_OWNER_ENV = 'ORCA_LAYOUT_OWNER'
/** orcad and Electron serve read only this, so a desktop's choice never flips a server. */
export const SERVER_LAYOUT_OWNER_ENV = 'ORCA_SERVER_LAYOUT_OWNER'
/** The host's resolved value; every host recomputes it, so an inherited copy is a parent's. */
export const LAYOUT_OWNER_RESOLVED_ENV = 'ORCA_LAYOUT_OWNER_RESOLVED'
/** Every layout-owner variable: none may reach a user's terminal or agent, where it would switch their Orca or Vitest. */
export const LAYOUT_OWNER_ENV_KEYS = [
  LAYOUT_OWNER_ENV,
  SERVER_LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_RESOLVED_ENV
] as const
export const LAYOUT_OWNER_FLAG_FILE_NAME = 'layout-owner-mode'
/** Where the desktop banner read the flag from; main compares it with the final userData. */
export const LAYOUT_OWNER_FLAG_DIR_KEY = '__orcaLayoutOwnerFlagDir'
/** Where an Electron renderer finds its main's value: preload copies it from argv. */
export const LAYOUT_OWNER_GLOBAL = '__orcaLayoutOwner'
/** Where the web client finds its serving host's value. */
export const LAYOUT_OWNER_META_NAME = 'orca-layout-owner'

const ARGUMENT_PREFIX = '--orca-layout-owner='

export function parseLayoutOwner(value: unknown): LayoutOwner | null {
  const word = typeof value === 'string' ? value.trim() : ''
  return word === 'main' || word === 'window' ? word : null
}

export function formatLayoutOwnerArgument(owner: LayoutOwner): string {
  return `${ARGUMENT_PREFIX}${owner}`
}

/** A missing or unknown argument is the old path: a renderer must never guess main. */
export function readLayoutOwnerArgument(argv: readonly string[]): {
  owner: LayoutOwner
  problem: string | null
} {
  const argument = argv.find((entry) => entry.startsWith(ARGUMENT_PREFIX))
  if (argument === undefined) {
    return { owner: 'window', problem: 'main passed no layout owner' }
  }
  const owner = parseLayoutOwner(argument.slice(ARGUMENT_PREFIX.length))
  return owner
    ? { owner, problem: null }
    : { owner: 'window', problem: `unknown layout owner ${JSON.stringify(argument)}` }
}

// Separate build qualification from user/renderer startup settings. Product candidate
// is not an environment setting and not a dark build. Until the actual release
// qualifier is wired, evaluating that profile must abort before profile reads/mutations.
export type LayoutOwnerBuildProfile = 'stock' | 'dark-test' | 'product-candidate'
type HostLayoutOwnerEnv = Record<string, string | undefined>

export function layoutOwnerBuildProfile(
  value: boolean | LayoutOwnerBuildProfile = LAYOUT_OWNER_BUILD_ENABLED
): LayoutOwnerBuildProfile {
  if (typeof value === 'boolean') {
    return value ? 'dark-test' : 'stock'
  }
  if (value === 'stock' || value === 'dark-test' || value === 'product-candidate') {
    return value
  }
  throw new Error('unknown layout owner build profile')
}

/**
 * Product-supported owner-main requires signed product build authority, actual profile
 * migration/compatibility qualification, and the main-owned startup lifecycle. No
 * such product authority source exists yet. A prospective packaging entry must call
 * this gate, not set ORCA_LAYOUT_OWNER=main or a renderer startup value.
 */
export function requireQualifiedLayoutOwnerProfile(profile: LayoutOwnerBuildProfile): void {
  if (profile === 'product-candidate') {
    throw new Error('layout-owner product candidate lacks verified build and profile migration qualification')
  }
}

/** Single host resolver for desktop's pre-module banner and orcad startup. */
export function resolveHostLayoutOwner(input: {
  server: boolean
  env: HostLayoutOwnerEnv
  readFlag: () => string | undefined
  /** Existing tests stand in for a stock or dark test build. */
  buildEnabled?: boolean
  /** Internal build caller only, not an environment, CLI, renderer or RPC input. */
  buildProfile?: LayoutOwnerBuildProfile
}): { owner: LayoutOwner; warning: string | null } {
  const profile = layoutOwnerBuildProfile(input.buildProfile ?? input.buildEnabled)
  requireQualifiedLayoutOwnerProfile(profile)
  if (input.buildProfile !== undefined && input.buildEnabled !== undefined &&
      profile !== layoutOwnerBuildProfile(input.buildEnabled)) {
    throw new Error('conflicting layout owner build profile')
  }
  const name = input.server ? SERVER_LAYOUT_OWNER_ENV : LAYOUT_OWNER_ENV
  let raw = input.env[name] || undefined
  let source = name
  if (raw === undefined && !input.server) {
    raw = input.readFlag()
    source = LAYOUT_OWNER_FLAG_FILE_NAME
  }
  if (raw === undefined) {
    return { owner: 'window', warning: null }
  }
  const owner = parseLayoutOwner(raw)
  if (owner === 'main' && profile !== 'dark-test') {
    return { owner: 'window', warning: LAYOUT_OWNER_BUILD_DISABLED_WARNING }
  }
  return owner
    ? { owner, warning: null }
    : {
        owner: 'window',
        warning: '[layout-owner] unknown ' + source + ' value ' + JSON.stringify(raw) + '; using the window path'
      }
}
export type LayoutOwnerStartupScope = {
  [LAYOUT_OWNER_GLOBAL]?: unknown
  [LAYOUT_OWNER_FLAG_DIR_KEY]?: unknown
  document?: {
    querySelector(selector: string): { getAttribute(name: string): string | null } | null
  }
  process?: { env?: Record<string, string | undefined> }
}

/** Preload global, then the served meta tag, then the env (hosts' resolved value, or the override in tests). */
export function readStartupLayoutOwner(
  scope: LayoutOwnerStartupScope,
  warn: (message: string) => void
): LayoutOwner {
  const raw = readRawStartupLayoutOwner(scope)
  if (raw === undefined) {
    return 'window'
  }
  const owner = parseLayoutOwner(raw)
  if (!owner) {
    warn(`[layout-owner] unknown layout owner ${JSON.stringify(raw)}; using the window path`)
  }
  return owner ?? 'window'
}

function readRawStartupLayoutOwner(scope: LayoutOwnerStartupScope): unknown {
  if (scope[LAYOUT_OWNER_GLOBAL] !== undefined) {
    return scope[LAYOUT_OWNER_GLOBAL]
  }
  const meta = scope.document?.querySelector(`meta[name="${LAYOUT_OWNER_META_NAME}"]`)
  if (meta) {
    return meta.getAttribute('content') ?? undefined
  }
  const env = scope.process?.env
  return env?.[LAYOUT_OWNER_RESOLVED_ENV] ?? env?.[LAYOUT_OWNER_ENV]
}
