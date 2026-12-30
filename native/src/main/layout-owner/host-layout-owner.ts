import {
  LAYOUT_OWNER_BUILD_ENABLED,
  LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_RESOLVED_ENV,
  layoutOwnerBuildProfile,
  resolveHostLayoutOwner,
  type LayoutOwnerBuildProfile
} from '../../shared/workspace-layout/layout-owner-startup'

// orcad imports this before anything else: never import the switch module here, or it evaluates first.
export { resolveHostLayoutOwner }

type Env = Record<string, string | undefined>

/** orcad's own value: only the server setting, never one inherited from desktop. */
export function settleServerLayoutOwnerEnv(
  env: Env = process.env,
  buildEnabled: boolean | LayoutOwnerBuildProfile = LAYOUT_OWNER_BUILD_ENABLED
): void {
  const buildProfile = layoutOwnerBuildProfile(buildEnabled)
  if (buildProfile === 'stock') {
    return
  }
  // The shared resolver refuses unqualified product candidates before any env change.
  const { owner, warning } = resolveHostLayoutOwner({
    server: true,
    env,
    readFlag: () => undefined,
    buildProfile
  })
  if (warning) {
    console.warn(warning)
  }
  delete env[LAYOUT_OWNER_ENV]
  env[LAYOUT_OWNER_RESOLVED_ENV] = owner
}